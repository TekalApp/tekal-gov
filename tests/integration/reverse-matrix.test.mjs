import assert from 'node:assert/strict'
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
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
const { reconcile } = await import(pathToFileURL(`${root}/packages/core/index.ts`).href)
const { files } = await import(pathToFileURL(`${root}/packages/core/files.ts`).href)
const { desiredRuleset } = await import(pathToFileURL(`${root}/packages/core/policy.ts`).href)
const { context } = await import(pathToFileURL(`${root}/packages/checks/index.ts`).href)
const { digest } = await import(pathToFileURL(`${root}/packages/checks/acceptance.ts`).href)

const rsa = () => generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ format: 'pem', type: 'pkcs8' })
const account = { login: 'TekalApp', id: 3 }
const ownerUser = { id: 55, login: 'owner', type: 'User' }
const externalUser = { id: 77, login: 'external-user', type: 'User' }
const sha256 = value => createHash('sha256').update(value).digest('hex')

function harness(t) {
  const github = createGitHub()
  const db = createD1(root)
  const jobs = [], delays = []
  const env = {
    GOV_KEY: rsa(), AUTO_KEY: rsa(), GOV_ID: '1', AUTO_ID: '2', GOV_INSTALL: '11', AUTO_INSTALL: '22',
    QUEUE_SECRET: randomBytes(32).toString('hex'),
    ORG_ID: '3', BOT_IDS: '101,102', WEBHOOK_SECRET: randomBytes(32).toString('hex'),
    DB: db, EVENTS: { async send(job, options) { jobs.push(structuredClone(job)); delays.push(options.delaySeconds) } }
  }
  installFetchGuard(github.handle)
  t.after(() => installFetchGuard(noNetwork))
  async function post(payload, event = 'repository', delivery = randomUUID()) {
    const raw = JSON.stringify(payload)
    const signature = createHmac('sha256', env.WEBHOOK_SECRET).update(raw).digest('hex')
    return worker.fetch(new Request('https://worker.test/github', { method: 'POST', body: raw, headers: {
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

const repositoryPayload = (repo, action = 'created', sender = ownerUser) => ({
  action, organization: account, installation: { id: 11 }, repository: repo, sender
})

function assertNoPrivilegedGrants(grants) {
  for (const grant of grants) {
    for (const permission of ['contents', 'pull_requests', 'administration', 'issues']) {
      assert.notEqual(grant?.[permission], 'write', `unexpected privileged grant ${permission}: write`)
    }
  }
}

function assertOnlyCheckAndTokenWrites(writes) {
  const unexpected = writes.filter(w =>
    !/^\/app\/installations\/(?:11|22)\/access_tokens$/.test(w.path) &&
    !/^\/repos\/TekalApp\/demo\/check-runs(?:\/\d+)?$/.test(w.path)
  )
  assert.deepEqual(unexpected, [])
}

function seedInitializedRepo(github, filesMap, options = {}) {
  github.addOnboardingIssue()
  Object.assign(github.state.repository, {
    size: 1,
    allow_squash_merge: true,
    allow_merge_commit: false,
    allow_rebase_merge: false,
    allow_auto_merge: false,
    delete_branch_on_merge: true,
    security_and_analysis: {
      secret_scanning: { status: 'enabled' },
      secret_scanning_push_protection: { status: 'enabled' }
    }
  })
  github.state.alerts = true
  github.state.fixes = { enabled: true, paused: false }
  github.state.privateVulnerabilityReporting = true

  const entries = []
  for (const [path, content] of Object.entries(filesMap)) {
    const encoded = Buffer.from(content, 'utf8').toString('base64')
    const blobSha = sha256(Buffer.from(encoded, 'base64'))
    github.state.blobs.set(blobSha, encoded)
    entries.push({ path, mode: '100644', type: 'blob', sha: blobSha })
  }
  const treeSha = sha256(JSON.stringify(entries))
  github.state.trees.set(treeSha, entries)
  const commitSha = sha256(JSON.stringify(['seed-main', treeSha]))
  github.state.commits.set(commitSha, {
    sha: commitSha,
    tree: { sha: treeSha },
    parents: [],
    message: 'chore(seed): 初始化基线',
    verification: { verified: options.verified !== false }
  })
  github.state.main = commitSha
  github.state.baseTree = treeSha
  github.state.refs.set('main', commitSha)

  const baseline = options.ruleset ?? {
    ...desiredRuleset(),
    id: github.state.nextRuleset++,
    source: github.state.repository.full_name,
    source_type: 'Repository'
  }
  github.state.rulesets.push(baseline)
  return { commitSha, treeSha, baseline }
}

function readReport(body) {
  const match = body.match(/<!-- tekal-governance:report -->\s*```json\s*([\s\S]*?)\s*```\s*<!-- \/tekal-governance:report -->/)
  assert.ok(match, 'expected sanitized JSON report in onboarding issue body')
  return JSON.parse(match[1])
}

async function createValidCommands(repo = 'demo', pr = 4) {
  const binding = await context(repo, 'test-token', pr)
  const bindingDigest = await digest(binding)
  return {
    binding,
    approveCommand: '/tekal approve ' + bindingDigest,
    approveCloseCommand: '/tekal approve-close ' + bindingDigest
  }
}

// --- Reverse Test #12: external contributor attempts to trigger write operations ---

test('#12 external contributor commands cannot write revocations, escalate grants, or pass checks', async t => {
  const h = harness(t)
  h.github.addOnboardingIssue()
  const now = 1800000000
  t.mock.method(Date, 'now', () => now * 1000)
  t.mock.method(globalThis, 'setTimeout', callback => { callback(); return 0 })

  const { approveCommand, approveCloseCommand } = await createValidCommands()
  const base = { ...repositoryPayload(h.github.state.repository, 'created', externalUser),
    issue: { number: 4, pull_request: {} } }

  for (const [offset, body] of [[0, approveCommand], [5, approveCloseCommand], [10, '/tekal revoke']]) {
    const comment = h.github.addComment(body, now - 30 + offset, externalUser)
    assert.equal((await h.post({ ...base, comment }, 'issue_comment')).status, 202)
    assert.equal(await h.consume(), 'ack')
    assert.equal(h.github.state.checkRuns.at(-1).conclusion, 'failure')
    assert.equal(h.db.rows('revocations').length, 0)
    assertNoPrivilegedGrants(h.github.grants)
    assertOnlyCheckAndTokenWrites(h.github.writes)
  }

  // Non-PR /tekal sync from external contributor must not escalate grants or write anything.
  const syncComment = h.github.addComment('/tekal sync', now, externalUser)
  assert.equal((await h.post({
    ...repositoryPayload(h.github.state.repository, 'created', externalUser),
    issue: { number: 1 },
    comment: syncComment
  }, 'issue_comment')).status, 202)
  assert.equal(await h.consume(), 'ack')
  assertNoPrivilegedGrants(h.github.grants)
  assertOnlyCheckAndTokenWrites(h.github.writes)

  // Also ensure fork PR metadata with external author association fails safely with zero privileged writes.
  h.github.setPull(4, {
    author_association: 'NONE',
    head: { repo: { ...h.github.state.repository, id: 999, full_name: 'external-user/demo' } }
  })
  const forkComment = h.github.addComment(approveCommand, now - 5, externalUser)
  assert.equal((await h.post({ ...base, comment: forkComment }, 'issue_comment')).status, 202)
  assert.equal(await h.consume(), 'ack')
  assert.equal(h.github.state.checkRuns.at(-1).conclusion, 'failure')
  assert.equal(h.db.rows('revocations').length, 0)
  assertNoPrivilegedGrants(h.github.grants)
  assertOnlyCheckAndTokenWrites(h.github.writes)
})

test('#12 external non-command comment, fork repo event, and non-admin repo action return 204 with zero writes', async t => {
  const h = harness(t)
  const comment = h.github.addComment('hello from external contributor', 1800000000, externalUser)
  const commentPayload = {
    ...repositoryPayload(h.github.state.repository, 'created', externalUser),
    issue: { number: 4, pull_request: {} },
    comment
  }
  assert.equal((await h.post(commentPayload, 'issue_comment')).status, 204)

  const forkRepoPayload = repositoryPayload({ ...h.github.state.repository, fork: true }, 'created', externalUser)
  assert.equal((await h.post(forkRepoPayload, 'repository')).status, 204)

  const editedRepoPayload = repositoryPayload(h.github.state.repository, 'edited', externalUser)
  assert.equal((await h.post(editedRepoPayload, 'repository')).status, 204)

  assert.equal(h.jobs.length, 0)
  assert.equal(h.github.calls.length, 0)
  assert.equal(h.github.writes.length, 0)
  assert.equal(h.db.rows('revocations').length, 0)
})

test('#12 positive control: legitimate admin approval passes tekal/governance', async t => {
  const h = harness(t)
  h.github.addOnboardingIssue()
  const now = 1800000000
  t.mock.method(Date, 'now', () => now * 1000)
  t.mock.method(globalThis, 'setTimeout', callback => { callback(); return 0 })

  const { approveCommand } = await createValidCommands()
  const approve = h.github.addComment(approveCommand, now - 30, ownerUser)
  const payload = {
    ...repositoryPayload(h.github.state.repository, 'created', ownerUser),
    issue: { number: 4, pull_request: {} },
    comment: approve
  }
  assert.equal((await h.post(payload, 'issue_comment')).status, 202)
  assert.equal(await h.consume(), 'ack')
  assert.equal(h.github.state.checkRuns.at(-1).conclusion, 'success')
  assertNoPrivilegedGrants(h.github.grants)
  assertOnlyCheckAndTokenWrites(h.github.writes)
})

// --- Reverse Test #18: reconcile failure injection & safe recovery ---

test('#18 reconcile POST /pulls 500 writes sanitized failed report, keeps baseline ruleset, and recovers without duplicates', async t => {
  const github = createGitHub()
  installFetchGuard(github.handle)
  t.after(() => installFetchGuard(noNetwork))

  const govToken = 'ghs_gov_secret_token_case18'
  const autoToken = 'ghs_auto_secret_token_case18'
  const { baseline } = seedInitializedRepo(github, {
    'README.md': '# demo\n',
    'AGENTS.md': files('tekal-app')['AGENTS.md'] + '\n## 仓库自定义扩展\n\n保留内容。\n'
  })
  const baselineSnapshot = structuredClone(baseline)
  const options = { governanceAppId: 1, governanceBotId: 101 }

  github.failNextWrite('POST', '/repos/TekalApp/demo/pulls', 500)
  await assert.rejects(
    reconcile('demo', govToken, autoToken, { action: 'upgrade' }, options),
    error => {
      assert.equal(error.status, 500)
      assert.ok(!error.message.includes(govToken))
      assert.ok(!error.message.includes(autoToken))
      return true
    }
  )

  const failedBody = github.state.issues[0].body
  assert.ok(!failedBody.includes(govToken))
  assert.ok(!failedBody.includes(autoToken))
  assert.ok(!failedBody.includes('ghs_'))
  const failedReport = readReport(failedBody)
  assert.equal(failedReport.status, 'failed')
  assert.equal(failedReport.error, '治理接入失败；请检查权限、API 可用性及脱敏日志后重试')
  assert.deepEqual(github.state.rulesets, [baselineSnapshot])
  assert.equal(github.state.pulls.length, 0)

  const recovered = await reconcile('demo', govToken, autoToken, { action: 'upgrade' }, options)
  assert.equal(recovered.status, 'needs-review')
  assert.equal(recovered.pullRequest.state, 'created')
  assert.equal(recovered.requiredChecksActivated, false)
  assert.equal(github.state.issues.length, 1)
  assert.equal(github.state.pulls.length, 1)
  assert.equal(github.writes.filter(w => w.method === 'POST' && w.path === '/repos/TekalApp/demo/issues').length, 0)
  assert.equal(github.writes.filter(w => w.method === 'POST' && w.path === '/repos/TekalApp/demo/rulesets').length, 0)
  assert.deepEqual(github.state.rulesets, [baselineSnapshot])
  assert.equal(readReport(github.state.issues[0].body).status, 'needs-review')
})

test('#18 reconcile 403 permission error aborts without overwriting issue report or weakening ruleset', async t => {
  const github = createGitHub()
  installFetchGuard(github.handle)
  t.after(() => installFetchGuard(noNetwork))

  const { baseline } = seedInitializedRepo(github, {
    'README.md': '# demo\n',
    'AGENTS.md': files('tekal-app')['AGENTS.md']
  })
  const baselineSnapshot = structuredClone(baseline)
  const initialIssueBody = github.state.issues[0].body

  github.failNextWrite('POST', '/repos/TekalApp/demo/pulls', 403)
  await assert.rejects(
    reconcile('demo', 'ghs_gov_403', 'ghs_auto_403', { action: 'upgrade' }, { governanceAppId: 1, governanceBotId: 101 }),
    error => error.status === 403 && error.message === 'GitHub 请求失败'
  )

  assert.equal(github.writes.filter(w => w.method === 'PATCH' && w.path === '/repos/TekalApp/demo/issues/1').length, 0)
  assert.equal(github.state.issues[0].body, initialIssueBody)
  assert.deepEqual(github.state.rulesets, [baselineSnapshot])
})

test('#18 reconcile managed file conflict aborts before any blob, tree, commit, PR, or ruleset write', async t => {
  const github = createGitHub()
  installFetchGuard(github.handle)
  t.after(() => installFetchGuard(noNetwork))

  const { baseline } = seedInitializedRepo(github, {
    'README.md': '# demo\n',
    'AGENTS.md': files('demo')['AGENTS.md'].replace('禁止读取、输出或提交凭据。', '已篡改受管规则。')
  })
  const baselineSnapshot = structuredClone(baseline)

  await assert.rejects(
    reconcile('demo', 'ghs_gov_conflict', 'ghs_auto_conflict', { action: 'upgrade' }, { governanceAppId: 1, governanceBotId: 101 }),
    /受管文件冲突：AGENTS\.md（unrecognized-managed-block）/
  )

  const forbidden = github.writes.filter(w =>
    /^\/repos\/TekalApp\/demo\/(?:git\/|pulls|rulesets)/.test(w.path)
  )
  assert.deepEqual(forbidden, [])
  assert.deepEqual(github.state.rulesets, [baselineSnapshot])
})

test('#18 reconcile never auto-activates required checks when main commit is unverified or ruleset drifted', async t => {
  const unverified = createGitHub()
  installFetchGuard(unverified.handle)
  t.after(() => installFetchGuard(noNetwork))
  seedInitializedRepo(unverified, { 'README.md': '# demo\n', ...files('demo') }, { verified: false })
  const r1 = await reconcile('demo', 'ghs_gov_unv', 'ghs_auto_unv', {}, { governanceAppId: 1, governanceBotId: 101 })
  assert.equal(r1.requiredChecksActivated, false)
  assert.equal(r1.status, 'needs-review')
  assert.ok(r1.drift.includes('existing-main-commit-unverified'))
  assert.equal(unverified.state.rulesets.length, 1)
  assert.equal(unverified.state.issues[0].state, 'open')

  const drifted = createGitHub()
  installFetchGuard(drifted.handle)
  seedInitializedRepo(drifted, { 'README.md': '# demo\n', ...files('demo') }, {
    ruleset: {
      id: drifted.state.nextRuleset++, name: 'Custom drifted', target: 'branch',
      enforcement: 'active', bypass_actors: [], source: 'TekalApp/demo', source_type: 'Repository',
      conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } },
      rules: [{ type: 'deletion' }]
    }
  })
  const r2 = await reconcile('demo', 'ghs_gov_drf', 'ghs_auto_drf', {}, { governanceAppId: 1, governanceBotId: 101 })
  assert.equal(r2.requiredChecksActivated, false)
  assert.equal(r2.status, 'needs-review')
  assert.ok(r2.drift.includes('existing-main-protection-not-managed'))
  assert.equal(drifted.state.rulesets.length, 1)
  assert.equal(drifted.state.issues[0].state, 'open')
})
