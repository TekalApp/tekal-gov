import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { installFetchGuard } from './offline-guard.mjs'
import { createD1 } from './d1.mjs'
import { createGitHub } from './github-mock.mjs'

const root = resolve(import.meta.dirname, '../..')
const noNetwork = async () => { throw Error('Offline harness: no GitHub mock installed') }
installFetchGuard(noNetwork)
const { default: worker } = await import(pathToFileURL(`${root}/services/index.ts`).href)

const rsa = () => generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ format: 'pem', type: 'pkcs8' })
const account = { login: 'TekalApp', id: 3 }
const ownerUser = { id: 55, login: 'owner', type: 'User' }

function harness(t) {
  const github = createGitHub()
  const db = createD1(root)
  const jobs = [], delays = []
  const env = {
    GOV_KEY: rsa(), AUTO_KEY: rsa(), GOV_ID: '1', AUTO_ID: '2', GOV_INSTALL: '11', AUTO_INSTALL: '22',
    QUEUE_SECRET: randomBytes(32).toString('hex'),
    ROUTE_PREFIX: '/tekal-gov/governance',
    ORG_ID: '3', BOT_IDS: '101,102', WEBHOOK_SECRET: randomBytes(32).toString('hex'),
    DB: db, EVENTS: { async send(job, options) { jobs.push(structuredClone(job)); delays.push(options.delaySeconds) } }
  }
  installFetchGuard(github.handle)
  t.after(() => installFetchGuard(noNetwork))
  async function post(payload, event = 'repository', delivery = randomUUID()) {
    const raw = JSON.stringify(payload)
    const signature = createHmac('sha256', env.WEBHOOK_SECRET).update(raw).digest('hex')
    return worker.fetch(new Request('https://cfworker-tekalapp.ipzz.net/tekal-gov/governance/github', { method: 'POST', body: raw, headers: {
      'content-type': 'application/json', 'x-github-event': event,
      'x-github-delivery': delivery, 'x-hub-signature-256': `sha256=${signature}`
    } }), env)
  }
  async function consume(job = jobs.at(-1)) {
    let outcome
    await worker.queue({ messages: [{ body: job, ack: () => { outcome = 'ack' },
      retry: () => { outcome = 'retry' } }] }, env)
    return outcome
  }
  return { github, db, env, jobs, delays, post, consume }
}

const repositoryPayload = (github, action = 'created') => ({ action, organization: account,
  installation: { id: 11 }, repository: github.state.repository, sender: ownerUser })
const count = (github, method, path) => github.writes.filter(call => call.method === method && call.path === path).length
const criticalCounts = github => ({
  milestone: count(github, 'POST', '/repos/TekalApp/demo/milestones'),
  issue: count(github, 'POST', '/repos/TekalApp/demo/issues'),
  root: count(github, 'PUT', '/repos/TekalApp/demo/contents/README.md'),
  ruleset: count(github, 'POST', '/repos/TekalApp/demo/rulesets'),
  pr: count(github, 'POST', '/repos/TekalApp/demo/pulls')
})
const onboarding = { milestone: 1, issue: 1, root: 1, ruleset: 1, pr: 1 }

test('signed webhook → real Queue → D1 → reconcile; merge onboarding PR auto-activates checks and closes issue', async t => {
  const h = harness(t)
  assert.equal((await h.post(repositoryPayload(h.github))).status, 202)
  assert.equal(h.delays[0], 0)
  assert.match(h.jobs[0].id, /^5:/)
  assert.equal(await h.consume(), 'ack')

  assert.equal(h.github.state.issues[0].type.name, 'Task')
  assert.equal(h.github.state.issues[0].milestone.number, 1)
  assert.equal(h.github.state.repository.delete_branch_on_merge, true)
  assert.equal(h.github.state.privateVulnerabilityReporting, true)
  assert.deepEqual(criticalCounts(h.github), onboarding)
  assert.equal(h.github.state.rulesets.length, 1)
  assert.equal(h.github.state.rulesets[0].name, 'Tekal main baseline')
  assert.equal(h.github.state.issues[0].state, 'open')
  assert.deepEqual(h.db.rows('deliveries').map(row => row.state), ['done'])
  const contentWrites = h.github.writes.filter(call => /\/contents\/|\/git\//.test(call.path))
  assert.ok(contentWrites.length > 0)
  assert.ok(contentWrites.every(call => call.role === 'AUTO'))
  assert.ok(h.github.installations.length > 0)
  assert.ok(h.github.installations.every(app => app.id === (app.app_id === 1 ? 11 : 22)))

  // Replay performs no additional GitHub writes.
  const before = h.github.calls.length
  assert.equal(await h.consume(h.jobs[0]), 'ack')
  assert.equal(h.github.calls.length, before)
  assert.deepEqual(criticalCounts(h.github), onboarding)

  // Simulate Squash merging the onboarding PR into main.
  const pr = h.github.state.pulls[0]
  const prCommit = h.github.state.commits.get(pr.head.sha)
  const mergedSha = 'f'.repeat(64)
  h.github.state.commits.set(mergedSha, {
    sha: mergedSha, tree: prCommit.tree, parents: [{ sha: pr.base.sha }],
    message: 'chore(governance): 接入 demo (#1)', verification: { verified: true }
  })
  h.github.state.main = mergedSha
  h.github.state.refs.set('main', mergedSha)
  h.github.state.baseTree = prCommit.tree.sha
  pr.state = 'closed'
  pr.merged = true

  assert.equal((await h.post({
    ...repositoryPayload(h.github, 'closed'),
    pull_request: { number: pr.number, merged: true, base: { ref: 'main' } }
  }, 'pull_request')).status, 202)
  assert.match(h.jobs.at(-1).id, /^5:sync:/)
  assert.equal(h.delays.at(-1), 0)
  assert.equal(await h.consume(), 'ack')

  assert.equal(h.github.state.rulesets.length, 2)
  const checksRuleset = h.github.state.rulesets.find(r => r.name === 'Tekal governance required checks')
  assert.ok(checksRuleset)
  assert.equal(checksRuleset.rules[0].parameters.required_status_checks[0].context, 'tekal/governance')
  assert.equal(checksRuleset.rules[0].parameters.required_status_checks[0].integration_id, 1)
  assert.equal(h.github.state.issues[0].state, 'closed')
  assert.equal(h.github.state.issues[0].state_reason, 'completed')
  assert.equal(h.github.state.milestones[0].state, 'closed')
  const checkedItems = (h.github.state.issues[0].body.match(/^- \[x\] /gm) ?? []).length
  assert.equal(checkedItems, 6)
  assert.equal(h.github.state.issueComments.length, 1)
  assert.equal(h.github.state.issueComments[0].issue_number, h.github.state.issues[0].number)
  assert.match(h.github.state.issueComments[0].body, /<!-- tekal-governance:completed:v1 -->/)
  assert.match(h.github.state.issueComments[0].body, /已完成工作清单/)
  assert.match(h.github.state.issueComments[0].body, /Tekal governance required checks/)
  assert.match(h.github.state.issueComments[0].body, /已同步自动关闭/)
})

test('admin /tekal sync issue comment triggers reconcile', async t => {
  const h = harness(t)
  const comment = h.github.addComment('/tekal sync', 1800000000, ownerUser)
  assert.equal((await h.post({
    ...repositoryPayload(h.github, 'created'),
    issue: { number: 1 },
    comment
  }, 'issue_comment')).status, 202)
  assert.match(h.jobs[0].id, /^5:sync-cmd:/)
  assert.equal(h.delays[0], 0)
  assert.equal(await h.consume(), 'ack')
  assert.deepEqual(criticalCounts(h.github), onboarding)
  assert.equal(h.github.state.repository.delete_branch_on_merge, true)
  assert.equal(h.github.state.privateVulnerabilityReporting, true)
})

test('crash after GitHub writes retries one signed job without duplicate resources', async t => {
  const h = harness(t)
  h.db.failNextDoneUpdate()
  assert.equal((await h.post(repositoryPayload(h.github))).status, 202)
  assert.equal(await h.consume(), 'retry')
  assert.equal(h.db.rows('deliveries')[0].state, 'failed')
  assert.deepEqual(criticalCounts(h.github), onboarding)

  assert.equal(await h.consume(h.jobs[0]), 'ack')
  assert.deepEqual(criticalCounts(h.github), onboarding)
  assert.equal(h.github.state.issues.length, 1)
  assert.equal(h.github.state.pulls.length, 1)
  const before = h.github.calls.length
  assert.equal(await h.consume(h.jobs[0]), 'ack')
  assert.equal(h.github.calls.length, before)
})

test('tampered queue payload is retried without contacting GitHub', async t => {
  const h = harness(t)
  assert.equal((await h.post(repositoryPayload(h.github))).status, 202)
  const before = h.github.calls.length
  assert.equal(await h.consume({ ...h.jobs[0], repo: 6 }), 'retry')
  assert.equal(h.github.calls.length, before)
  assert.equal(h.db.rows('deliveries').length, 0)
})

async function trustedCheck(t) {
  const h = harness(t)
  h.github.addOnboardingIssue()
  const now = 1800000000
  let clock = now * 1000
  t.mock.method(Date, 'now', () => clock)
  t.mock.method(globalThis, 'setTimeout', callback => { callback(); return 0 })
  const { context } = await import(pathToFileURL(`${root}/packages/checks/index.ts`).href)
  const { digest } = await import(pathToFileURL(`${root}/packages/checks/acceptance.ts`).href)
  const binding = await context('demo', 'test-token', 4)
  h.github.addComment('/tekal approve ' + await digest(binding), now - 30)
  const base = { ...repositoryPayload(h.github), issue: { number: 4, pull_request: {} } }
  assert.equal((await h.post({ ...base, comment: h.github.state.comments[0] }, 'issue_comment')).status, 202)
  assert.equal(h.delays.at(-1), 10)
  assert.equal(h.jobs.at(-1).raw, '{}')
  assert.equal(await h.consume(), 'ack')
  assert.equal(h.github.state.checkRuns.at(-1).conclusion, 'success')
  return { h, now, base, advance: seconds => { clock += seconds * 1000 } }
}

test('later-window revocation persists in D1 and produces a failing recheck', async t => {
  const { h, now, base, advance } = await trustedCheck(t)
  advance(11)
  h.github.addComment('/tekal revoke', now + 11)
  assert.equal((await h.post({ ...base, comment: h.github.state.comments.at(-1) }, 'issue_comment')).status, 202)
  assert.notEqual(h.jobs[0].id, h.jobs[1].id)
  assert.equal(await h.consume(h.jobs[1]), 'ack')
  assert.equal(h.github.state.checkRuns.at(-1).conclusion, 'failure')
  assert.equal(h.db.rows('revocations')[0].revoked_at, now + 11)
})

test('same-window revocation rechecks instead of acknowledging a completed job id', async t => {
  const { h, now, base } = await trustedCheck(t)
  h.github.addComment('/tekal revoke', now)
  assert.equal((await h.post({ ...base, comment: h.github.state.comments.at(-1) }, 'issue_comment')).status, 202)
  assert.equal(h.jobs.length, 2)
  assert.notEqual(h.jobs[0].id, h.jobs[1].id, 'critical PR events use independent delivery IDs within one window')
  assert.equal(h.db.rows('revocations')[0].revoked_at, now)
  assert.equal(await h.consume(h.jobs[1]), 'ack')
  assert.equal(h.github.state.checkRuns.at(-1).conclusion, 'failure',
    'a completed check must not suppress a same-window revocation recheck')
})

test('failed revocation lookup retries a minimal signed job and rechecks', async t => {
  const h = harness(t)
  const now = 1800000000
  t.mock.method(Date, 'now', () => now * 1000)
  t.mock.method(globalThis, 'setTimeout', callback => { callback(); return 0 })
  h.github.addComment('/tekal revoke', now)
  h.github.failMemberships(2)
  const payload = { ...repositoryPayload(h.github), action: 'created',
    issue: { number: 4, pull_request: {} }, comment: h.github.state.comments[0] }
  assert.equal((await h.post(payload, 'issue_comment')).status, 202)
  const job = h.jobs[0]
  assert.match(job.id, /:revoke:/)
  assert.deepEqual(JSON.parse(job.raw), { issue: { pull_request: {} }, comment: {
    body: '/tekal revoke', created_at: new Date(now * 1000).toISOString(),
    updated_at: new Date(now * 1000).toISOString(), user: { id: 55, type: 'User', login: 'owner' }
  } })
  assert.equal(await h.consume(job), 'retry')
  assert.equal(await h.consume(job), 'ack')
  assert.equal(h.db.rows('revocations')[0].revoked_at, now)
  assert.equal(await h.consume(h.jobs[1]), 'ack')
  assert.equal(h.github.state.checkRuns.at(-1).conclusion, 'failure')
})

test('cron drift on repo with closed onboarding issue creates one sanitized drift Task without duplicates', async t => {
  const h = harness(t)
  const onboardingIssue = h.github.addOnboardingIssue()
  onboardingIssue.state = 'closed'
  Object.assign(h.github.state.repository, {
    size: 1, allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false,
    delete_branch_on_merge: true,
    security_and_analysis: {
      secret_scanning: { status: 'enabled' },
      secret_scanning_push_protection: { status: 'enabled' }
    }
  })
  h.github.state.alerts = true
  h.github.state.fixes = { enabled: true, paused: false }
  h.github.state.privateVulnerabilityReporting = true
  const { createHash } = await import('node:crypto')
  const { files } = await import(pathToFileURL(`${root}/packages/core/files.ts`).href)
  const hash = value => createHash('sha256').update(value).digest('hex')
  const entries = []
  for (const [path, content] of Object.entries({ 'README.md': '# demo\n', ...files('demo') })) {
    const encoded = Buffer.from(content, 'utf8').toString('base64')
    const blobSha = hash(Buffer.from(encoded, 'base64'))
    h.github.state.blobs.set(blobSha, encoded)
    entries.push({ path, mode: '100644', type: 'blob', sha: blobSha })
  }
  const treeSha = hash(JSON.stringify(entries))
  h.github.state.trees.set(treeSha, entries)
  const commitSha = hash(JSON.stringify(['seed', treeSha]))
  h.github.state.commits.set(commitSha, { sha: commitSha, tree: { sha: treeSha }, parents: [],
    message: 'chore(seed): 初始化基线', verification: { verified: true } })
  h.github.state.refs.set('main', commitSha)
  h.github.state.main = commitSha
  h.github.state.baseTree = treeSha
  // Inject a drifted non-managed ruleset on main.
  h.github.state.rulesets.push({
    id: h.github.state.nextRuleset++, name: 'Custom drifted ruleset', target: 'branch',
    enforcement: 'active', bypass_actors: [], source: 'TekalApp/demo', source_type: 'Repository',
    conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } },
    rules: [{ type: 'deletion' }]
  })

  const warnings = []
  t.mock.method(console, 'warn', line => warnings.push(line))

  // First cron baseline run creates exactly one drift Task issue.
  await worker.scheduled({ scheduledTime: 17 * 60000 }, h.env)
  const cronJob1 = h.jobs.find(j => j.id.includes(':cron:'))
  assert.ok(cronJob1)
  assert.equal(await h.consume(cronJob1), 'ack')
  const driftIssues = () => h.github.state.issues.filter(i => i.body?.includes('<!-- tekal-governance:drift:v1 -->'))
  assert.equal(driftIssues().length, 1)
  assert.equal(driftIssues()[0].type.name, 'Task')
  assert.equal(driftIssues()[0].title, '治理配置漂移告警：demo')
  assert.ok(!driftIssues()[0].body.includes('ghs_'))
  assert.equal(warnings.length, 1)
  const parsedLog = JSON.parse(warnings[0])
  assert.equal(parsedLog.event, 'tekal.drift')
  assert.ok(parsedLog.drift.includes('existing-main-protection-not-managed'))

  // Second cron baseline run with identical drift performs zero duplicate issue creation or updates.
  await worker.scheduled({ scheduledTime: (6 * 60 + 17) * 60000 }, h.env)
  const cronJob2 = h.jobs.filter(j => j.id.includes(':cron:')).at(-1)
  assert.notEqual(cronJob1.id, cronJob2.id)
  const issueWritesBefore = h.github.writes.filter(w => w.path.startsWith('/repos/TekalApp/demo/issues')).length
  assert.equal(await h.consume(cronJob2), 'ack')
  assert.equal(driftIssues().length, 1)
  assert.equal(h.github.writes.filter(w => w.path.startsWith('/repos/TekalApp/demo/issues')).length, issueWritesBefore)
})
