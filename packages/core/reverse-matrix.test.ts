import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { digest, type Binding } from '../checks/acceptance.ts'
import { check, primaryReference } from '../checks/index.ts'
import { version as checkVersion } from '../checks/policy.ts'
import { files, mergeManagedFile } from './files.ts'
import { reconcile } from './index.ts'
import { desiredRuleset } from './policy.ts'

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')

function withMockFetch(t: test.TestContext, handler: typeof fetch) {
  const original = globalThis.fetch
  globalThis.fetch = handler
  t.after(() => { globalThis.fetch = original })
}

// --- Helpers for offline checks() ---

function makeCheckHarness(options: {
  prBody: string
  issueType?: string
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

  async function seedAdminApproval(commandOverride?: 'approve' | 'approve-close') {
    const closesIssue = /^\s*Closes\s+/im.test(options.prBody)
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
      version: checkVersion,
      issueDigest,
      risk: 'low',
      closesIssue
    }
    const verb = commandOverride ?? (closesIssue ? 'approve-close' : 'approve')
    const approveAt = new Date((now - 30) * 1000).toISOString()
    comments.push({
      id: comments.length + 1,
      body: `/tekal ${verb} ` + await digest(binding),
      user: { id: 55, login: 'owner', type: 'User' },
      created_at: approveAt,
      updated_at: approveAt
    })
    return { binding }
  }

  return { handler, seedAdminApproval, revocations, getLatestRun: () => latestRun }
}

// --- Reverse Test #18: reconcile settings & checks ruleset failure injection ---

test('#18 reconcile aborts safely when private-vulnerability-reporting or checks ruleset write fails', async t => {
  const repository = {
    id: 5, name: 'demo', full_name: 'TekalApp/demo', owner: { login: 'TekalApp', id: 3 },
    private: false, visibility: 'public', fork: false, archived: false, disabled: false,
    size: 1, default_branch: 'main', allow_squash_merge: true, allow_merge_commit: false,
    allow_rebase_merge: false, allow_auto_merge: false, delete_branch_on_merge: true,
    security_and_analysis: {
      secret_scanning: { status: 'enabled' },
      secret_scanning_push_protection: { status: 'enabled' }
    }
  }
  const managedFiles = files('demo')
  const blobs = new Map<string, string>()
  const entries = Object.entries({ 'README.md': '# demo\n', ...managedFiles }).map(([path, content]) => {
    const encoded = Buffer.from(content, 'utf8').toString('base64')
    const sha = sha256(Buffer.from(encoded, 'base64'))
    blobs.set(sha, encoded)
    return { path, mode: '100644', type: 'blob', sha }
  })
  const treeSha = sha256(JSON.stringify(entries))
  const mainSha = sha256(JSON.stringify(['main', treeSha]))
  const baseline = { ...desiredRuleset(), id: 1, source: 'TekalApp/demo', source_type: 'Repository' }
  const issue = {
    id: 1, number: 1, state: 'open', title: '治理接入：demo',
    body: '<!-- tekal-governance:onboarding:v1 -->\n验收任务', type: { name: 'Task' },
    user: { id: 101, login: 'tekal-governance[bot]', type: 'Bot' },
    performed_via_github_app: { id: 1, slug: 'tekal-governance' },
    milestone: { number: 1, title: 'M0 组织治理搭建与新仓自动接入' }
  }
  let pvrFail = true
  let rulesetPostFail = false
  const rulesets: any[] = [baseline]
  withMockFetch(t, async (input, init) => {
    const path = new URL(typeof input === 'string' ? input : input.toString()).pathname
    const method = init?.method ?? 'GET'
    const root = '/repos/TekalApp/demo'
    if (path === root) return Response.json(repository)
    if (path === `${root}/hash-algorithm`) return Response.json({ hash_algorithm: 'sha256' })
    if (path === `${root}/git/ref/heads/main`) return Response.json({ ref: 'refs/heads/main', object: { sha: mainSha } })
    if (path === `${root}/git/commits/${mainSha}`) return Response.json({ sha: mainSha, tree: { sha: treeSha }, parents: [], message: 'chore: seed', verification: { verified: true } })
    if (path === `${root}/git/trees/${treeSha}`) return Response.json({ sha: treeSha, tree: entries, truncated: false })
    if (path.startsWith(`${root}/git/blobs/`)) {
      const sha = path.split('/').pop()!
      return Response.json({ sha, content: blobs.get(sha), encoding: 'base64' })
    }
    if (path === `${root}/private-vulnerability-reporting`) {
      if (method === 'PUT') return Response.json({ message: 'fault' }, { status: pvrFail ? 500 : 204 })
      return Response.json({ enabled: !pvrFail })
    }
    if (path === `${root}/actions/permissions/workflow`) return Response.json({ default_workflow_permissions: 'read', can_approve_pull_request_reviews: false })
    if (path === `${root}/vulnerability-alerts`) return new Response(null, { status: 204 })
    if (path === `${root}/automated-security-fixes`) return Response.json({ enabled: true, paused: false })
    if (path === `${root}/issues` && method === 'GET') return Response.json([issue])
    if (path === `${root}/issues/1` && method === 'PATCH') {
      Object.assign(issue, JSON.parse(String(init?.body)))
      return Response.json(issue)
    }
    if (path === `${root}/rulesets` && method === 'GET') return Response.json(rulesets)
    if (path === `${root}/rulesets/1` && method === 'GET') return Response.json(baseline)
    if (path === `${root}/rulesets` && method === 'POST') {
      if (rulesetPostFail) return Response.json({ message: 'fault' }, { status: 500 })
      const created = { ...JSON.parse(String(init?.body)), id: 2, source: 'TekalApp/demo', source_type: 'Repository' }
      rulesets.push(created)
      return Response.json(created, { status: 201 })
    }
    if (path === `${root}/pulls`) return Response.json([])
    throw Error(`unexpected mock ${method} ${path}`)
  })

  await assert.rejects(
    reconcile('demo', 'ghs_gov_pvr', 'ghs_auto_pvr', {}, { governanceAppId: 1, governanceBotId: 101 }),
    (err: any) => err.status === 500
  )
  assert.equal(rulesets.length, 1)
  assert.equal(issue.state, 'open')

  pvrFail = false
  rulesetPostFail = true
  await assert.rejects(
    reconcile('demo', 'ghs_gov_rs', 'ghs_auto_rs', {}, { governanceAppId: 1, governanceBotId: 101 }),
    (err: any) => err.status === 500
  )
  assert.deepEqual(rulesets, [baseline])
  assert.equal(issue.state, 'open')
})

// --- Reverse Test #19: cross-version & Refs vs Closes approval matrix ---

test('#19 tekal-v4 binding digest rejects old, downgraded, and unknown future governance versions', async () => {
  const baseBinding: Omit<Binding, 'version'> = {
    repositoryId: 5, issueRepositoryId: 5, issue: 1, pr: 4,
    base: 'b'.repeat(64), head: 'a'.repeat(64), issueDigest: 'c'.repeat(64), risk: 'low', closesIssue: false
  }
  assert.equal(checkVersion, 'tekal-v4')
  const currentDigest = await digest({ ...baseBinding, version: 'tekal-v4' })
  for (const oldOrFuture of ['tekal-v1', 'tekal-v2', 'tekal-v3', 'tekal-v5']) {
    assert.notEqual(await digest({ ...baseBinding, version: oldOrFuture }), currentDigest)
  }
  assert.notEqual(await digest({ ...baseBinding, version: 'tekal-v4', closesIssue: true }), currentDigest)
})

test('#19 tekal-v4 check allows Refs with approve, rejects Closes with approve, and allows Closes with approve-close', async t => {
  const now = 1800000000
  t.mock.method(Date, 'now', () => now * 1000)

  const refsHarness = makeCheckHarness({ prBody: 'Refs #1\n', now })
  withMockFetch(t, refsHarness.handler)
  await refsHarness.seedAdminApproval('approve')
  assert.equal((await check('demo', 'gov-token', '', 4, {}, refsHarness.revocations)).passed, true)

  const closesWrongVerb = makeCheckHarness({ prBody: 'Closes #1\n', now })
  globalThis.fetch = closesWrongVerb.handler
  await closesWrongVerb.seedAdminApproval('approve')
  const closesWrongResult = await check('demo', 'gov-token', '', 4, {}, closesWrongVerb.revocations)
  assert.equal(closesWrongResult.passed, false)
  assert.match(closesWrongResult.reason, /Closes 需所有者确认最终交付.*\/tekal approve-close /)

  const closesOk = makeCheckHarness({ prBody: 'Closes #1\n', now })
  globalThis.fetch = closesOk.handler
  await closesOk.seedAdminApproval('approve-close')
  assert.equal((await check('demo', 'gov-token', '', 4, {}, closesOk.revocations)).passed, true)
})

test('#19 mergeManagedFile preserves PROJECT.md, rejects tampered or unknown versions, migrates template names, and safely retires legacy core file', () => {
  const customProject = '# demo 项目指南\n\n仅本仓维护。\n'
  assert.deepEqual(mergeManagedFile('demo', 'PROJECT.md', customProject), { status: 'unchanged' })

  const currentAgents = files('demo')['AGENTS.md']
  const tampered = currentAgents + '\n## 未授权追加\n'
  assert.deepEqual(mergeManagedFile('demo', 'AGENTS.md', tampered), {
    status: 'conflict',
    reason: 'managed-file-modified'
  })

  for (const version of ['tekal-v0', 'tekal-v99']) {
    const unknownVersion = currentAgents.replace('version="tekal-v2"', `version="${version}"`)
    assert.deepEqual(mergeManagedFile('demo', 'AGENTS.md', unknownVersion), {
      status: 'conflict',
      reason: 'unrecognized-managed-version'
    })
  }

  const migrated = mergeManagedFile('demo', 'AGENTS.md', files('tekal-app')['AGENTS.md'])
  assert.equal(migrated.status, 'update')
  assert.ok(migrated.content?.includes('TekalApp/demo'))
  assert.ok(!migrated.content?.includes('适用仓库：TekalApp/tekal-app'))

  const legacyCore = `# 离线核心规则

- 适用仓库：TekalApp/tekal-app；治理规则版本：tekal-v1。
- 完整规范由 TekalApp/tekal-gov 维护，固定版本为 v0.1.0，提交为 f2a034d5ed764cb80dc92aca5e4ce1d96f2b285e52124d490572f6fa8ca6204e。尚未回填固定 SHA 时，人工与 AI 操作者不得从本仓发起远端治理操作；治理服务自身执行的巡检与受管文件分发不受此限。
- 每个 PR 关联一个主 Issue；跨仓引用使用完整仓库名。先核实 Issue、依赖、授权、验收条件及允许修改的文件范围。
- 主会话负责范围与协调；执行者只在授权范围内修改并报告实际自测；验收须独立核对行为和证据。小任务精简分工，高风险任务分离角色。
- 工作树保持整洁；临时材料放 staging 对应 Issue 目录，仅 staging/README.md 可进入 Git。实验材料默认放 staging，正式保留时再纳入 experiments。
- 仓库使用 SHA-256、main 和短期分支。正式提交使用真实身份签名并遵循 Conventional Commits；main 禁止强推和删除，正式变更经 PR Squash 合并。
- 禁止 Claude 作为作者、提交者、共同贡献者，或出现在提交及 PR 的自动署名中；本地检查不能替代远端逐提交核验。
- 不得伪造签名、批准、验收或部署结果，不读取或输出凭据，不通过放宽检查掩盖失败。
- 同一验收条件连续两轮失败后停止重复修改，独立复现并按根因处理；目标或验收条件变化须所有者决定。
- 新提交使旧验收和批准失效。无法取得适用证据时标记未验证并暂停自动合并。
- 仓库扩展只能加严核心规则，通过本仓 PR 维护；例外须记录范围、原因、补偿、批准和到期恢复方式。
`
  assert.deepEqual(mergeManagedFile('demo', 'docs/GOVERNANCE-CORE.md', legacyCore), { status: 'delete' })
  assert.deepEqual(mergeManagedFile('demo', 'docs/GOVERNANCE-CORE.md', legacyCore + '\n## 仓库自定义扩展\n'), {
    status: 'conflict',
    reason: 'legacy-managed-file-customized'
  })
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
    delete_branch_on_merge: true,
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
    if (path === `${root}/private-vulnerability-reporting`) return Response.json({ enabled: true })
    if (path === `${root}/actions/permissions/workflow`) return Response.json({ default_workflow_permissions: 'read', can_approve_pull_request_reviews: false })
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
  await okHarness.seedAdminApproval()
  assert.equal((await check('demo', 'gov-token', '', 4, {}, okHarness.revocations)).passed, true)

  const missingRefHarness = makeCheckHarness({ prBody: '## 消费仓自定义模板\n\n无主引用。\n', issueType: 'Task', now })
  globalThis.fetch = missingRefHarness.handler
  await missingRefHarness.seedAdminApproval()
  const missingResult = await check('demo', 'gov-token', '', 4, {}, missingRefHarness.revocations)
  assert.equal(missingResult.passed, false)
  assert.match(missingResult.reason, /仅允许一条独立的 Refs 或 Closes 主 Issue 引用/)

  const extraFixHarness = makeCheckHarness({ prBody: '## 消费仓自定义模板\n\nRefs #1\nFixes #2\n', issueType: 'Task', now })
  globalThis.fetch = extraFixHarness.handler
  await extraFixHarness.seedAdminApproval()
  const extraFixResult = await check('demo', 'gov-token', '', 4, {}, extraFixHarness.revocations)
  assert.equal(extraFixResult.passed, false)
  assert.match(extraFixResult.reason, /正文仅允许主 Issue 行包含关闭指令/)

  const badTypeHarness = makeCheckHarness({ prBody: compliantBody, issueType: 'Discussion', now })
  globalThis.fetch = badTypeHarness.handler
  await badTypeHarness.seedAdminApproval()
  const badTypeResult = await check('demo', 'gov-token', '', 4, {}, badTypeHarness.revocations)
  assert.equal(badTypeResult.passed, false)
  assert.match(badTypeResult.reason, /无效 Issue 或类型/)
})
