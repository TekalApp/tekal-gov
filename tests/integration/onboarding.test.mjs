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
const verifier = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
const verifierPem = '-----BEGIN PUBLIC KEY-----\n' +
  Buffer.from(await crypto.subtle.exportKey('spki', verifier.publicKey)).toString('base64') +
  '\n-----END PUBLIC KEY-----\n'
const account = { login: 'TekalApp', id: 3 }

function harness(t) {
  const github = createGitHub()
  const db = createD1(root)
  const jobs = [], delays = []
  const env = {
    GOV_KEY: rsa(), AUTO_KEY: rsa(), GOV_ID: '1', AUTO_ID: '2', GOV_INSTALL: '11', AUTO_INSTALL: '22',
    VERIFIER_PUBLIC_KEY: verifierPem, QUEUE_SECRET: randomBytes(32).toString('hex'),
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

const repositoryPayload = (github, action = 'created') => ({ action, organization: account,
  installation: { id: 11 }, repository: github.state.repository, sender: { id: 99, login: 'owner' } })
const count = (github, method, path) => github.writes.filter(call => call.method === method && call.path === path).length
const criticalCounts = github => ({
  milestone: count(github, 'POST', '/repos/TekalApp/demo/milestones'),
  issue: count(github, 'POST', '/repos/TekalApp/demo/issues'),
  root: count(github, 'PUT', '/repos/TekalApp/demo/contents/README.md'),
  ruleset: count(github, 'POST', '/repos/TekalApp/demo/rulesets'),
  pr: count(github, 'POST', '/repos/TekalApp/demo/pulls')
})
const onboarding = { milestone: 1, issue: 1, root: 1, ruleset: 1, pr: 1 }

test('signed webhook → real Queue → D1 → reconcile; replay performs no GitHub writes', async t => {
  const h = harness(t)
  assert.equal((await h.post(repositoryPayload(h.github))).status, 202)
  assert.equal(h.delays[0], 0)
  assert.match(h.jobs[0].id, /^5:/)
  assert.equal(await h.consume(), 'ack')

  assert.equal(h.github.state.issues[0].type.name, 'Task')
  assert.equal(h.github.state.issues[0].milestone.number, 1)
  assert.deepEqual(criticalCounts(h.github), onboarding)
  assert.deepEqual(h.db.rows('deliveries').map(row => row.state), ['done'])
  const contentWrites = h.github.writes.filter(call => /\/contents\/|\/git\//.test(call.path))
  assert.ok(contentWrites.length > 0)
  assert.ok(contentWrites.every(call => call.role === 'AUTO'))
  assert.ok(h.github.installations.length > 0)
  assert.ok(h.github.installations.every(app => app.id === (app.app_id === 1 ? 11 : 22)))

  const before = h.github.calls.length
  assert.equal(await h.consume(h.jobs[0]), 'ack')
  assert.equal(h.github.calls.length, before)
  assert.deepEqual(criticalCounts(h.github), onboarding)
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
  const { digest, sign } = await import(pathToFileURL(`${root}/packages/checks/acceptance.ts`).href)
  const binding = await context('demo', 'test-token', 4)
  const envelope = await sign({ ...binding, result: 'pass', managedConfigVerified: true,
    evidence: 'https://example.test/evidence', issuedAt: now - 22, expiresAt: now + 600 }, verifier.privateKey)
  h.github.addComment('/tekal approve ' + await digest(binding), now - 30)
  h.github.addComment('/tekal receipt ' + JSON.stringify(envelope), now - 20)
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
