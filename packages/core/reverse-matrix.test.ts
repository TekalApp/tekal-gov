import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { remote } from '../cli/remote.ts'
import { digest, sign, validFinalDelivery, verify, type Binding, type FinalDelivery, type Receipt } from '../checks/acceptance.ts'
import { check, configureVerifier, primaryReference } from '../checks/index.ts'
import { files, mergeManagedFile } from './files.ts'
import { reconcile } from './index.ts'
import { desiredRuleset } from './policy.ts'

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const verifierKeyPair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair
configureVerifier(verifierKeyPair.publicKey)

function withMockFetch(t: test.TestContext, handler: typeof fetch) {
  const original = globalThis.fetch
  globalThis.fetch = handler
  t.after(() => { globalThis.fetch = original })
}

// --- Reverse Test #18: CLI upgrade --apply failure injection ---

function cliMock() {
  const state = { applyCalls: 0, reads: 0, status: 200 }
  const target = {
    id: 42,
    owner: { login: 'TekalApp' },
    archived: false,
    fork: false,
    allow_auto_merge: false,
    full_name: 'TekalApp/sample',
    private: false,
    visibility: 'public',
    default_branch: 'main',
    has_issues: true,
    allow_squash_merge: true,
    allow_merge_commit: false,
    allow_rebase_merge: false
  }
  const env: NodeJS.ProcessEnv = {
    TEKAL_GOVERNANCE_APP_ID: '12',
    TEKAL_GOVERNANCE_BOT_ID: '101',
    TEKAL_GOVERNANCE_TOKEN: 'ghs_gov_cli_test',
    TEKAL_AUTOMATION_TOKEN: 'ghs_auto_cli_test'
  }
  const request: typeof fetch = async (url, init) => {
    state.reads++
    assert.equal(init?.method, 'GET')
    assert.equal(init?.redirect, 'error')
    if (state.status !== 200) return Response.json({ message: 'fault' }, { status: state.status })
    const u = new URL(String(url))
    assert.equal(u.origin, 'https://api.github.com')
    if (u.pathname === '/installation/repositories') {
      return Response.json({ total_count: 1, repositories: [target] })
    }
    if (u.pathname === '/repos/TekalApp/sample') return Response.json(target)
    if (u.pathname === '/repos/TekalApp/sample/hash-algorithm') {
      return Response.json({ hash_algorithm: 'sha256' })
    }
    throw Error(`unexpected CLI request ${u.pathname}`)
  }
  const apply = async () => {
    state.applyCalls++
    return { status: 'needs-review', issue: 7 }
  }
  return { state, env, request, apply }
}

test('#18 CLI upgrade --apply rejects preflight HTTP 500/503 with zero apply writes', async () => {
  for (const status of [500, 503]) {
    const io = cliMock()
    io.state.status = status
    await assert.rejects(
      remote(['upgrade', '--repo', 'sample', '--apply'], io),
      /^Error: 读取远端失败或结果不完整$/
    )
    assert.equal(io.state.applyCalls, 0)
  }
})

test('#18 CLI upgrade --apply sanitizes sensitive errors, handles missing core, and rejects skipped/failed reports', async () => {
  const secretIo = cliMock()
  await assert.rejects(
    remote(['upgrade', '--repo', 'sample', '--apply'], {
      ...secretIo,
      apply: async () => { throw Error('ghs_secret_leak') }
    }),
    error => {
      assert.ok(error instanceof Error)
      assert.equal(error.message, '治理执行失败，重新审计后再试')
      assert.ok(!error.message.includes('ghs_secret_leak'))
      assert.ok(!error.message.includes('ghs_'))
      return true
    }
  )

  const missingIo = cliMock()
  await assert.rejects(
    remote(['upgrade', '--repo', 'sample', '--apply'], {
      ...missingIo,
      apply: async () => {
        const err = Error('cannot find core') as Error & { code?: string }
        err.code = 'ERR_MODULE_NOT_FOUND'
        throw err
      }
    }),
    /^Error: 治理核心模块缺失$/
  )

  for (const badReport of [{ skipped: true }, { status: 'failed' }]) {
    const reportIo = cliMock()
    await assert.rejects(
      remote(['upgrade', '--repo', 'sample', '--apply'], {
        ...reportIo,
        apply: async () => badReport
      }),
      /^Error: 治理核心跳过或执行失败$/
    )
  }

  const okIo = cliMock()
  const result = await remote(['upgrade', '--repo', 'sample', '--apply'], okIo)
  assert.deepEqual(result, {
    command: 'upgrade',
    repo: 'sample',
    id: 42,
    apply: true,
    status: 'needs-review',
    issue: 7
  })
  assert.equal(okIo.state.applyCalls, 1)
})

// --- Helpers for offline checks() ---

function makeFinalDelivery(): FinalDelivery {
  return {
    result: 'pass',
    releasePending: false,
    deploymentPending: false,
    crossRepositoryPending: false,
    evidence: {
      algorithm: 'SHA-256',
      digest: 'd'.repeat(64),
      description: 'offline final delivery evidence'
    }
  }
}

function makeCheckHarness(options: {
  prBody: string
  issueType?: string
  withFinalDelivery?: boolean
  now?: number
}) {
  const now = options.now ?? 1800000000
  const repo = 'demo'
  const repoId = 5
  const baseSha = 'b'.repeat(64)
  const headSha = 'a'.repeat(64)
  const repository = {
    id: repoId,
    name: repo,
    full_name: `TekalApp/${repo}`,
    visibility: 'public',
    private: false
  }
  const pr = {
    number: 4,
    state: 'open',
    draft: false,
    title: 'docs: 更新说明',
    body: options.prBody,
    user: { id: 55, login: 'owner', type: 'User' },
    author_association: 'MEMBER',
    changed_files: 1,
    commits: 1,
    head: { sha: headSha, ref: 'docs-update', repo: repository },
    base: { sha: baseSha, ref: 'main', repo: repository }
  }
  const issue = {
    id: 100,
    number: 1,
    state: 'open',
    title: 'task',
    body: 'acceptance criteria',
    type: { name: options.issueType ?? 'Task' },
    milestone: { id: 1 }
  }
  const comments: Array<{
    id: number
    body: string
    user: { id: number; login: string; type: string }
    created_at: string
    updated_at: string
  }> = []
  let runId = 10
  let latestRun: Record<string, unknown> | undefined
  const revocations = async (_r: number, _p: number, observedAt: number) => observedAt

  const handler: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.toString())
    assert.equal(url.origin, 'https://api.github.com')
    const path = url.pathname
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    if (path === '/repos/TekalApp/demo/pulls/4' && method === 'GET') return Response.json(pr)
    if (path === '/repos/TekalApp/demo/pulls/4/commits' && method === 'GET') {
      const author = { name: 'Owner', email: 'owner@example.test' }
      return Response.json([{
        sha: headSha,
        commit: { author, committer: author, message: 'docs: 更新说明', verification: { verified: true } }
      }])
    }
    if (path === '/repos/TekalApp/demo/pulls/4/files' && method === 'GET') {
      return Response.json([{ filename: 'docs/notes/update.txt', status: 'modified', patch: '+hello\n-world', changes: 2 }])
    }
    if (path === '/repos/TekalApp/demo/issues/1' && method === 'GET') return Response.json(issue)
    if (path === '/repos/TekalApp/demo/issues/1/dependencies/blocked_by' && method === 'GET') return Response.json([])
    if (path === '/repos/TekalApp/demo/issues/4/comments' && method === 'GET') return Response.json(comments)
    if (path === '/repos/TekalApp/demo/rules/branches/main' && method === 'GET') return Response.json([])
    if (path === '/orgs/TekalApp/memberships/owner' && method === 'GET') {
      return Response.json({ role: 'admin', state: 'active', user: { id: 55, login: 'owner', type: 'User' } })
    }
    if (path === '/repos/TekalApp/demo/check-runs' && method === 'POST') {
      latestRun = { ...body, id: ++runId, app: { id: 1 }, status: 'in_progress' }
      return Response.json(latestRun, { status: 201 })
    }
    if (path.startsWith('/repos/TekalApp/demo/check-runs/') && method === 'PATCH') {
      latestRun = { ...latestRun, ...body }
      return Response.json(latestRun)
    }
    throw Error(`unexpected mock fetch ${method} ${path}`)
  }

  async function seedAdminComments() {
    const issueDigest = await digest([
      issue.id, issue.title, issue.body, issue.type.name, issue.milestone.id,
      [], pr.title, pr.body, pr.user.id
    ])
    const binding: Binding = {
      repositoryId: repoId,
      issueRepositoryId: repoId,
      issue: 1,
      pr: 4,
      base: baseSha,
      head: headSha,
      version: 'tekal-v3',
      issueDigest,
      risk: 'low'
    }
    const finalDelivery = options.withFinalDelivery ? makeFinalDelivery() : undefined
    const receipt: Receipt = {
      ...binding,
      result: 'pass',
      managedConfigVerified: true,
      evidence: 'https://example.test/evidence',
      issuedAt: now - 20,
      expiresAt: now + 600,
      ...(finalDelivery ? {
        finalDelivery,
        evidenceDigest: finalDelivery.evidence.digest,
        evidenceDescription: finalDelivery.evidence.description
      } : {})
    }
    const envelope = await sign(receipt, verifierKeyPair.privateKey)
    const approveAt = new Date((now - 30) * 1000).toISOString()
    const receiptAt = new Date((now - 20) * 1000).toISOString()
    comments.push(
      { id: 1, body: '/tekal approve ' + await digest(binding), user: { id: 55, login: 'owner', type: 'User' }, created_at: approveAt, updated_at: approveAt },
      { id: 2, body: '/tekal receipt ' + JSON.stringify(envelope), user: { id: 55, login: 'owner', type: 'User' }, created_at: receiptAt, updated_at: receiptAt }
    )
    return { binding, envelope }
  }

  return { handler, seedAdminComments, revocations, getLatestRun: () => latestRun }
}

// --- Reverse Test #19: cross-version upgrade/downgrade compatibility matrix ---

test('#19 acceptance verify rejects old, downgraded, and unknown future governance versions', async () => {
  const now = 1800000000
  const baseBinding: Omit<Binding, 'version'> = {
    repositoryId: 5,
    issueRepositoryId: 5,
    issue: 1,
    pr: 4,
    base: 'b'.repeat(64),
    head: 'a'.repeat(64),
    issueDigest: 'c'.repeat(64),
    risk: 'low'
  }
  const receiptFor = async (version: string, withFinalDelivery = false) => {
    const finalDelivery = withFinalDelivery ? makeFinalDelivery() : undefined
    const receipt: Receipt = {
      ...baseBinding,
      version,
      result: 'pass',
      managedConfigVerified: true,
      evidence: 'https://example.test/evidence',
      issuedAt: now - 10,
      expiresAt: now + 600,
      ...(finalDelivery ? {
        finalDelivery,
        evidenceDigest: finalDelivery.evidence.digest,
        evidenceDescription: finalDelivery.evidence.description
      } : {})
    }
    return sign(receipt, verifierKeyPair.privateKey)
  }

  const expectedV3: Binding = { ...baseBinding, version: 'tekal-v3' }
  for (const oldOrFuture of ['tekal-v1', 'tekal-v2', 'tekal-v4']) {
    const env = await receiptFor(oldOrFuture)
    assert.equal(await verify(env, verifierKeyPair.publicKey, expectedV3, now), false,
      `receipt ${oldOrFuture} must be rejected against tekal-v3`)
  }
  for (const invalidExpected of ['tekal-v1', 'tekal-v2', 'tekal-v4']) {
    const env = await receiptFor(invalidExpected)
    assert.equal(await verify(env, verifierKeyPair.publicKey, { ...baseBinding, version: invalidExpected }, now), false,
      `expected version ${invalidExpected} must be rejected`)
  }

  const v3NoFinal = await receiptFor('tekal-v3', false)
  assert.equal(await verify(v3NoFinal, verifierKeyPair.publicKey, expectedV3, now), true)
  assert.equal(validFinalDelivery(undefined), false)

  const v3WithFinal = await receiptFor('tekal-v3', true)
  assert.equal(await verify(v3WithFinal, verifierKeyPair.publicKey, expectedV3, now), true)
})

test('#19 tekal-v3 check allows Refs without finalDelivery, rejects Closes without it, and allows Closes with valid finalDelivery', async t => {
  const now = 1800000000
  t.mock.method(Date, 'now', () => now * 1000)

  const refsHarness = makeCheckHarness({ prBody: 'Refs #1\n', withFinalDelivery: false, now })
  withMockFetch(t, refsHarness.handler)
  await refsHarness.seedAdminComments()
  const refsResult = await check('demo', 'gov-token', '', 4, {}, refsHarness.revocations)
  assert.equal(refsResult.passed, true)

  const closesNoFinal = makeCheckHarness({ prBody: 'Closes #1\n', withFinalDelivery: false, now })
  globalThis.fetch = closesNoFinal.handler
  await closesNoFinal.seedAdminComments()
  const closesNoFinalResult = await check('demo', 'gov-token', '', 4, {}, closesNoFinal.revocations)
  assert.equal(closesNoFinalResult.passed, false)
  assert.match(closesNoFinalResult.reason, /Closes 需可信签发者绑定最终交付/)

  const closesWithFinal = makeCheckHarness({ prBody: 'Closes #1\n', withFinalDelivery: true, now })
  globalThis.fetch = closesWithFinal.handler
  await closesWithFinal.seedAdminComments()
  const closesWithFinalResult = await check('demo', 'gov-token', '', 4, {}, closesWithFinal.revocations)
  assert.equal(closesWithFinalResult.passed, true)
})

test('#19 mergeManagedFile preserves extensions on tekal-v1, rejects unknown versions, and migrates cross-repo template names', () => {
  const currentCore = files('demo')['docs/GOVERNANCE-CORE.md']
  const withExtension = currentCore + '\n## 仓库自定义扩展\n\n仅加严本仓规则。\n'
  assert.deepEqual(mergeManagedFile('demo', 'docs/GOVERNANCE-CORE.md', withExtension), { status: 'unchanged' })

  for (const version of ['tekal-v0', 'tekal-v2']) {
    const unknownVersion = currentCore.replace('tekal-v1', version)
    assert.deepEqual(mergeManagedFile('demo', 'docs/GOVERNANCE-CORE.md', unknownVersion), {
      status: 'conflict',
      reason: 'unrecognized-managed-block'
    })
  }

  const fromTemplate = files('tekal-app')['docs/GOVERNANCE-CORE.md'] + '\n## 仓库自定义扩展\n\n迁移保留。\n'
  const migrated = mergeManagedFile('demo', 'docs/GOVERNANCE-CORE.md', fromTemplate)
  assert.equal(migrated.status, 'update')
  assert.ok(migrated.content?.includes('TekalApp/demo'))
  assert.ok(!migrated.content?.includes('适用仓库：TekalApp/tekal-app'))
  assert.ok(migrated.content?.includes('## 仓库自定义扩展\n\n迁移保留。\n'))
})

// --- Reverse Test #23: consumer repo template override precedence ---

test('#23 files(repo) excludes issue and PR templates, and reconcile preserves consumer overrides verbatim', async t => {
  const managed = files('demo')
  for (const path of Object.keys(managed)) {
    assert.ok(!path.startsWith('.github/ISSUE_TEMPLATE/'), `managed files must not include ${path}`)
    assert.notEqual(path, '.github/PULL_REQUEST_TEMPLATE.md')
  }

  const customTemplates: Record<string, string> = {
    '.github/ISSUE_TEMPLATE/01-task.yml': 'name: Custom Task\ndescription: consumer template\n',
    '.github/ISSUE_TEMPLATE/config.yml': 'blank_issues_enabled: false\n',
    '.github/PULL_REQUEST_TEMPLATE.md': '## 消费仓自定义模板\n\nRefs #\n'
  }
  const repository = {
    id: 5,
    name: 'demo',
    full_name: 'TekalApp/demo',
    owner: { login: 'TekalApp', id: 3 },
    private: false,
    visibility: 'public',
    fork: false,
    archived: false,
    disabled: false,
    size: 1,
    default_branch: 'main',
    allow_squash_merge: true,
    allow_merge_commit: false,
    allow_rebase_merge: false,
    allow_auto_merge: false,
    security_and_analysis: {
      secret_scanning: { status: 'enabled' },
      secret_scanning_push_protection: { status: 'enabled' }
    }
  }

  const blobs = new Map<string, string>()
  const trees = new Map<string, Array<{ path: string; mode: string; type: string; sha: string }>>()
  const commits = new Map<string, Record<string, any>>()
  const refs = new Map<string, string>()
  const pulls: Record<string, any>[] = []
  const baseEntries: Array<{ path: string; mode: string; type: string; sha: string }> = []
  const templateShas = new Map<string, string>()

  for (const [path, content] of Object.entries({ 'README.md': '# demo\n', ...customTemplates })) {
    const encoded = Buffer.from(content, 'utf8').toString('base64')
    const blobSha = sha256(Buffer.from(encoded, 'base64'))
    blobs.set(blobSha, encoded)
    baseEntries.push({ path, mode: '100644', type: 'blob', sha: blobSha })
    if (path in customTemplates) templateShas.set(path, blobSha)
  }
  const baseTreeSha = sha256(JSON.stringify(baseEntries))
  trees.set(baseTreeSha, baseEntries)
  const mainSha = sha256(JSON.stringify(['main', baseTreeSha]))
  commits.set(mainSha, {
    sha: mainSha,
    tree: { sha: baseTreeSha },
    parents: [],
    message: 'chore: seed consumer templates',
    verification: { verified: true }
  })
  refs.set('main', mainSha)

  const issue = {
    id: 1,
    number: 1,
    state: 'open',
    title: '治理接入：demo',
    body: '<!-- tekal-governance:onboarding:v1 -->\n验收任务',
    type: { name: 'Task' },
    user: { id: 101, login: 'tekal-governance[bot]', type: 'Bot' },
    performed_via_github_app: { id: 1, slug: 'tekal-governance' },
    milestone: { number: 1, title: 'M0 组织治理搭建与新仓自动接入' }
  }
  const baseline = { ...desiredRuleset(), id: 1, source: 'TekalApp/demo', source_type: 'Repository' }

  withMockFetch(t, async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.toString())
    const path = url.pathname
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    const root = '/repos/TekalApp/demo'
    if (path === root && method === 'GET') return Response.json(repository)
    if (path === `${root}/hash-algorithm`) return Response.json({ hash_algorithm: 'sha256' })
    if (path === `${root}/vulnerability-alerts`) return new Response(null, { status: 204 })
    if (path === `${root}/automated-security-fixes`) return Response.json({ enabled: true, paused: false })
    if (path === `${root}/issues` && method === 'GET') return Response.json([issue])
    if (path === `${root}/issues/1` && method === 'PATCH') {
      Object.assign(issue, body)
      return Response.json(issue)
    }
    if (path === `${root}/rulesets` && method === 'GET') return Response.json([baseline])
    if (path === `${root}/rulesets/1` && method === 'GET') return Response.json(baseline)
    const refMatch = path.match(new RegExp(`^${root}/git/ref/heads/(.+)$`))
    if (refMatch && method === 'GET') {
      const value = refs.get(refMatch[1])
      return value ? Response.json({ ref: `refs/heads/${refMatch[1]}`, object: { sha: value } }) : Response.json({ message: 'Not Found' }, { status: 404 })
    }
    if (path === `${root}/git/refs` && method === 'POST') {
      refs.set(body.ref.replace('refs/heads/', ''), body.sha)
      return Response.json({ ref: body.ref, object: { sha: body.sha } }, { status: 201 })
    }
    const commitMatch = path.match(new RegExp(`^${root}/git/commits/([a-f0-9]{64})$`))
    if (commitMatch && method === 'GET') return Response.json(commits.get(commitMatch[1]))
    if (path === `${root}/git/commits` && method === 'POST') {
      const sha = sha256(JSON.stringify([body.message, body.tree, body.parents ?? []]))
      const created = { sha, message: body.message, tree: { sha: body.tree }, parents: (body.parents ?? []).map((p: string) => ({ sha: p })), verification: { verified: true } }
      commits.set(sha, created)
      return Response.json(created, { status: 201 })
    }
    if (path === `${root}/git/blobs` && method === 'POST') {
      const sha = sha256(Buffer.from(body.content, 'base64'))
      blobs.set(sha, body.content)
      return Response.json({ sha, content: body.content, encoding: 'base64' }, { status: 201 })
    }
    const blobMatch = path.match(new RegExp(`^${root}/git/blobs/([a-f0-9]{64})$`))
    if (blobMatch && method === 'GET') return Response.json({ sha: blobMatch[1], content: blobs.get(blobMatch[1]), encoding: 'base64' })
    const treeMatch = path.match(new RegExp(`^${root}/git/trees/([a-f0-9]{64})$`))
    if (treeMatch && method === 'GET') return Response.json({ sha: treeMatch[1], tree: trees.get(treeMatch[1]), truncated: false })
    if (path === `${root}/git/trees` && method === 'POST') {
      const map = new Map<string, { path: string; mode: string; type: string; sha: string }>(
        (trees.get(body.base_tree) ?? []).map(entry => [entry.path, entry])
      )
      for (const entry of body.tree as Array<{ path: string; mode: string; type: string; sha: string }>) {
        map.set(entry.path, entry)
      }
      const merged = [...map.values()]
      const treeDigest = sha256(JSON.stringify(merged))
      trees.set(treeDigest, merged)
      return Response.json({ sha: treeDigest, tree: merged, truncated: false }, { status: 201 })
    }
    if (path === `${root}/pulls` && method === 'GET') return Response.json(pulls)
    if (path === `${root}/pulls` && method === 'POST') {
      const created = {
        ...body,
        number: 2,
        state: 'open',
        head: { ref: body.head, sha: refs.get(body.head), repo: repository },
        base: { ref: body.base, sha: refs.get(body.base), repo: repository },
        html_url: 'https://example.test/pull/2'
      }
      pulls.push(created)
      return Response.json(created, { status: 201 })
    }
    throw Error(`unexpected reconcile mock ${method} ${path}`)
  })

  const report = await reconcile('demo', 'ghs_gov_tpl', 'ghs_auto_tpl', { action: 'upgrade' }, { governanceAppId: 1, governanceBotId: 101 })
  assert.equal((report as any).status, 'needs-review')
  assert.equal(pulls.length, 1)
  const prCommit = commits.get(pulls[0].head.sha) as { tree: { sha: string } } | undefined
  assert.ok(prCommit)
  const prTree = trees.get(prCommit.tree.sha)
  assert.ok(prTree)
  for (const [tplPath, expectedSha] of templateShas.entries()) {
    const entry: { path: string; mode: string; type: string; sha: string } | undefined =
      prTree.find((item: { path: string; mode: string; type: string; sha: string }) => item.path === tplPath)
    assert.ok(entry, `consumer template ${tplPath} must remain in PR tree`)
    assert.equal(entry.sha, expectedSha, `consumer template ${tplPath} blob must be untouched`)
  }
})

test('#23 consumer template overrides cannot relax primary reference or issue type enforcement', async t => {
  const now = 1800000000
  t.mock.method(Date, 'now', () => now * 1000)

  const compliantBody = '## 消费仓自定义模板\n\n摘要说明。\n\nRefs #1\n'
  assert.deepEqual(primaryReference(compliantBody, 'demo'), { source: 'demo', issue: 1, closes: false })
  assert.throws(() => primaryReference('## 消费仓自定义模板\n\n遗漏引用。\n', 'demo'), /仅允许一条独立的 Refs 或 Closes 主 Issue 引用/)
  assert.throws(() => primaryReference('## 消费仓自定义模板\n\nRefs #1\nFixes #2\n', 'demo'), /正文仅允许主 Issue 行包含关闭指令/)

  const okHarness = makeCheckHarness({ prBody: compliantBody, issueType: 'Task', now })
  withMockFetch(t, okHarness.handler)
  await okHarness.seedAdminComments()
  assert.equal((await check('demo', 'gov-token', '', 4, {}, okHarness.revocations)).passed, true)

  const missingRefHarness = makeCheckHarness({ prBody: '## 消费仓自定义模板\n\n无主引用。\n', issueType: 'Task', now })
  globalThis.fetch = missingRefHarness.handler
  await missingRefHarness.seedAdminComments()
  const missingResult = await check('demo', 'gov-token', '', 4, {}, missingRefHarness.revocations)
  assert.equal(missingResult.passed, false)
  assert.match(missingResult.reason, /仅允许一条独立的 Refs 或 Closes 主 Issue 引用/)

  const extraFixHarness = makeCheckHarness({ prBody: '## 消费仓自定义模板\n\nRefs #1\nFixes #2\n', issueType: 'Task', now })
  globalThis.fetch = extraFixHarness.handler
  await extraFixHarness.seedAdminComments()
  const extraFixResult = await check('demo', 'gov-token', '', 4, {}, extraFixHarness.revocations)
  assert.equal(extraFixResult.passed, false)
  assert.match(extraFixResult.reason, /正文仅允许主 Issue 行包含关闭指令/)

  const badTypeHarness = makeCheckHarness({ prBody: compliantBody, issueType: 'Discussion', now })
  globalThis.fetch = badTypeHarness.handler
  await badTypeHarness.seedAdminComments()
  const badTypeResult = await check('demo', 'gov-token', '', 4, {}, badTypeHarness.revocations)
  assert.equal(badTypeResult.passed, false)
  assert.match(badTypeResult.reason, /无效 Issue 或类型/)
})
