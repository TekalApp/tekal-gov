import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {Worker} from 'node:worker_threads'

registerHooks({resolve(specifier, context, next) {
  if (context.parentURL?.endsWith('/packages/core/index.ts') && specifier === './files.ts') {
    return {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export const RETIRED_MANAGED_PATHS=(globalThis.__coreRetiredPaths??=[]); export const files=repo=>globalThis.__coreFiles(repo); export const mergeManagedFile=(...args)=>globalThis.__coreMerge(...args)')}
  }
  if (context.parentURL?.endsWith('/packages/core/index.ts') && specifier === '../checks/index.ts') {
    return {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export const check=(...args)=>globalThis.__coreCheck(...args)')}
  }
  return next(specifier, context)
}})
globalThis.__coreFiles = () => ({'AGENTS.md': '治理入口\n'})
globalThis.__coreMerge = (repo, path, content) => ({status: content === '治理入口\n' ? 'unchanged' : 'update', content: '治理入口\n'})
globalThis.__coreCheck = async () => ({passed: true, autoMerge: false})
const APP = {id: 123, login: 'tekal-governance[bot]', type: 'Bot'}
const GOV_APP_ID = 1
const APP_META = {id: GOV_APP_ID, slug: 'tekal-governance'}
const {reconcile, evaluateRulesets} = await import('./index.ts')

const ORG = 'TekalApp', REPO = 'demo', ROOT = '/repos/TekalApp/demo'
const sha = char => char.repeat(64)
const BASE = sha('b'), TREE = sha('c'), ROOT_COMMIT = sha('d'), OLD_BLOB = sha('e'), NEW_TREE = sha('f'), HEAD = sha('1'), ADVANCED = sha('2'), MERGED_COMMIT = sha('3')
const m0 = {number:17,title:'M0',state:'open'}
const ISSUE_MARKER = '<!-- tekal-governance:onboarding:v1 -->'
const PR_MARKER = '<!-- tekal-governance:pull-request:v1 -->'
const desiredSettings = {allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false, allow_auto_merge: false, delete_branch_on_merge: true}
const repository = (extra = {}) => ({
  id: 5, name: REPO, full_name: `${ORG}/${REPO}`, owner: {login: ORG}, private: false,
  visibility: 'public', fork: false, archived: false, disabled: false, size: 1,
  security_and_analysis:{secret_scanning:{status:'enabled'},secret_scanning_push_protection:{status:'enabled'}},
  default_branch: 'main', ...desiredSettings, ...extra
})
const commit = (extra = {}) => ({
  sha: BASE, tree: {sha: TREE}, parents: [{sha: sha('a')}],
  message: 'chore: 初始化', verification: {verified: true}, ...extra
})
const issue = (body = `${ISSUE_MARKER}\n接入\n`, extra = {}) => ({milestone:m0, number: 2, state: 'open', body, user: APP, performed_via_github_app: APP_META, ...extra})
const rulesetBody = () => ({
  name: 'Tekal main baseline', target: 'branch', enforcement: 'active', bypass_actors: [],
  conditions: {ref_name: {include: ['refs/heads/main'], exclude: []}},
  rules: [
    {type: 'deletion'}, {type: 'non_fast_forward'}, {type: 'required_linear_history'},
    {type: 'pull_request', parameters: {
      required_approving_review_count: 0, dismiss_stale_reviews_on_push: true,
      require_code_owner_review: false, require_last_push_approval: false,
      required_review_thread_resolution: true, allowed_merge_methods: ['squash']
    }}, {type: 'required_signatures'}
  ]
})
const json = (value, status = 200) => Response.json(value, {status})
const b64 = value => Buffer.from(value, 'utf8').toString('base64')
const pathOf = url => new URL(url).pathname

function harness(options = {}) {
  const state = {
    repo: repository(options.repo), main: options.empty ? null : {object: {sha: BASE}},
    milestones:[], issues: options.issue ? [options.issue] : [], rulesets: options.rulesets || [], pulls: [],
    issueBody: options.issue?.body, rootVerified: options.rootVerified !== false,
    fileMatches: options.fileMatches !== false, treeTruncated: false, branch: null,
    workflow: options.workflow ?? {default_workflow_permissions:'read',can_approve_pull_request_reviews:false},
    pvr: options.pvr !== false,
    issueComments: [],
    ...options.state
  }
  let pvrPutDone = false
  let pvrLagLeft = options.pvrReadbackLag ?? 0
  const calls = []
  globalThis.__coreFiles = () => options.files || {'AGENTS.md': '治理入口\n'}
  globalThis.__coreRetiredPaths ??= []
  globalThis.__coreRetiredPaths.splice(0, globalThis.__coreRetiredPaths.length, ...(options.retired || []))
  globalThis.__coreMerge = options.merge || ((repo, path, content) => ({
    status: content === '治理入口\n' ? 'unchanged' : 'update', content: '治理入口\n'
  }))
  async function fetchMock(url, init = {}) {
    const raw = pathOf(url)
    const path = raw.replace('/repos/' + state.repo.full_name, ROOT), method = init.method || 'GET'
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({path, method, body, headers: init.headers})
    const auto = /\/(git|pulls|contents)(\/|$)/.test(path)
    const shared = raw === '/repos/TekalApp/tekal-gov' || raw === '/repos/TekalApp/tekal-gov/issues/1'
    const readToken = options.readToken
    const ownSharedRepo = shared && (raw === '/repos/' + state.repo.full_name || raw.startsWith('/repos/' + state.repo.full_name + '/'))
    const expected = shared && !ownSharedRepo ? (readToken ? 'Bearer ' + readToken : undefined) : 'Bearer ' + (auto ? 'auto-test-value' : 'gov-test-value')
    if (ownSharedRepo) assert([undefined, expected].includes(init.headers.Authorization))
    else assert.equal(init.headers.Authorization, expected)
    if (options.deny === path) return json({},403)
    if (path.endsWith('/hash-algorithm') && method === 'GET') {
      return json(Object.hasOwn(options, 'algorithm') ? options.algorithm : {hash_algorithm: 'sha256'})
    }
    if (raw === '/repos/TekalApp/tekal-gov' && method === 'GET') {
      if (ownSharedRepo) return json(state.repo)
      return json({id: 1, full_name: 'TekalApp/tekal-gov', owner: {login: ORG}, private: false,
        visibility: 'public', fork: false, ...options.sharedRepo})
    }
    if (raw === '/repos/TekalApp/tekal-gov/issues/1' && method === 'GET') return json(issue('初始化',{number:1,state:options.sharedIssueState ?? 'open'}))
    if (path === ROOT + '/contents/README.md' && method === 'PUT') {
      assert.equal(body.branch,'main')
      assert.equal(body.content,b64('# demo\n'))
      state.main = {object:{sha:ROOT_COMMIT}}
      return json({commit:{sha:ROOT_COMMIT}},201)
    }
    if (path === ROOT + '/actions/permissions/workflow') {
      if (options.workflowError) return json({}, options.workflowError)
      if (method === 'PUT') state.workflow = body
      return json(state.workflow)
    }
    if (path === ROOT + '/vulnerability-alerts') {
      if (method === 'PUT') state.alerts = true
      return state.alerts === false ? json({message:'Vulnerability alerts are disabled.'},404) : new Response(null,{status:204})
    }
    if (path === ROOT + '/automated-security-fixes') {
      if (method === 'PUT') state.fixes = true
      return json({enabled:state.fixes !== false,paused:false})
    }
    if (path === ROOT + '/private-vulnerability-reporting') {
      if (options.pvrError) return json({}, options.pvrError)
      if (method === 'PUT') {
        pvrPutDone = true
        if (!options.pvrReadbackFail) state.pvr = true
        return new Response(null, {status: 204})
      }
      if (pvrPutDone && pvrLagLeft > 0) {
        pvrLagLeft--
        return json({enabled: false})
      }
      return json({enabled: state.pvr})
    }
    if (path === ROOT && method === 'GET') return json(state.repo)
    if (path === ROOT && method === 'PATCH') {
      Object.assign(state.repo, body)
      return json(state.repo)
    }
    if (path === `${ROOT}/git/ref/heads/main` && method === 'GET') return state.main ? json(state.main) : json({message:'Git Repository is empty.'},409)
    if (path === ROOT + '/milestones') {
      if (method === 'GET') return json(state.milestones)
      assert.equal(method,'POST')
      const item = {...m0,...body}
      state.milestones.push(item)
      return json(item,201)
    }
    const msMatch = path.match(new RegExp(`^${ROOT}/milestones/(\\d+)$`))
    if (msMatch) {
      const num = Number(msMatch[1])
      let item = state.milestones.find(m => m.number === num)
      if (!item && num === m0.number) { item = {...m0}; state.milestones.push(item) }
      if (!item) return json({message: 'Not Found'}, 404)
      if (method === 'PATCH') Object.assign(item, body)
      return json(item)
    }
    if (path === `${ROOT}/issues` && method === 'GET') {
      const parsed = new URL(url)
      const wantState = parsed.searchParams.get('state')
      const wantMilestone = parsed.searchParams.get('milestone')
      const rows = state.issues.filter(item =>
        (!wantState || wantState === 'all' || item.state === wantState) &&
        (!wantMilestone || item.milestone?.number === Number(wantMilestone))
      )
      return json(rows)
    }
    if (path === `${ROOT}/issues` && method === 'POST') {
      const nextNum = state.issues.length ? Math.max(...state.issues.map(item => item.number || 0)) + 1 : 2
      const created = issue(body.body,{number:nextNum,title:body.title,milestone:state.milestones.find(m=>m.number===body.milestone)})
      state.issues.push(created)
      return json(created)
    }
    const issuePatchMatch = path.match(new RegExp(`^${ROOT}/issues/(\\d+)$`))
    if (issuePatchMatch && method === 'PATCH') {
      const num = Number(issuePatchMatch[1])
      if (body.milestone && state.issues[0]) {
        state.issues[0].milestone = state.milestones.find(m=>m.number===body.milestone)
        return json(state.issues[0])
      }
      if (num === 2) state.issueBody = body.body ?? state.issueBody
      const current = state.issues.find(item => item.number === num)
      if (current) {
        if (body.body !== undefined) current.body = body.body
        if (body.state) current.state = body.state
      }
      else if (body.state && num === 2) state.issues.push(issue(state.issueBody, {number: num, state: body.state}))
      return json({milestone:m0, number: num, state: body.state ?? current?.state ?? 'open', body: current?.body ?? state.issueBody ?? ''})
    }
    const issueCommentMatch = path.match(new RegExp(`^${ROOT}/issues/(\\d+)/comments$`))
    if (issueCommentMatch && method === 'POST') {
      const comment = {id: state.issueComments.length + 1, issue_number: Number(issueCommentMatch[1]), ...body}
      state.issueComments.push(comment)
      return json(comment, 201)
    }
    if (path === `${ROOT}/rulesets` && method === 'GET') return json(state.rulesets.map(({id,name,target,enforcement})=>({id,name,target,enforcement})))
    if (path === `${ROOT}/rulesets` && method === 'POST') {
      const created = {...body, id: state.rulesets.length ? Math.max(...state.rulesets.map(r => r.id)) + 1 : 7,
        source: state.repo.full_name, source_type: 'Repository'}
      state.rulesets.push(created)
      return json(created)
    }
    if (path.startsWith(ROOT + '/rulesets/') && method === 'GET') return json(state.rulesets.find(item => item.id === Number(path.split("/").pop())))
    if (path === `${ROOT}/git/commits` && method === 'POST') {
      const created = body.parents ? HEAD : ROOT_COMMIT
      return json({sha: created})
    }
    if (path === `${ROOT}/git/commits/${BASE}` && method === 'GET') return json(commit())
    if (path === `${ROOT}/git/commits/${ADVANCED}` && method === 'GET') return json(commit({sha: ADVANCED}))
    if (path === `${ROOT}/git/commits/${ROOT_COMMIT}` && method === 'GET') {
      return json(commit({sha: ROOT_COMMIT, tree: {sha: TREE}, parents: [],
        message: 'chore(governance): 初始化仓库', verification: {verified: state.rootVerified}}))
    }
    if (path === `${ROOT}/git/commits/${HEAD}` && method === 'GET') {
      return json(commit({sha: HEAD, tree: {sha: NEW_TREE}, parents: [{sha: state.main?.object?.sha || ROOT_COMMIT}],
        message: 'chore(governance): 同步受管文件', verification: {verified: true}}))
    }
    if (path === `${ROOT}/git/commits/${MERGED_COMMIT}` && method === 'GET') {
      return json(commit({sha: MERGED_COMMIT, tree: {sha: NEW_TREE}, parents: [{sha: ROOT_COMMIT}],
        message: 'chore(governance): 接入 demo (#3)', verification: {verified: state.mergeVerified !== false}}))
    }
    if (path === `${ROOT}/git/trees` && method === 'POST') {
      return json({sha: body.base_tree ? NEW_TREE : TREE, truncated: false, tree: []})
    }
    if (path === `${ROOT}/git/trees/${TREE}` && method === 'GET') {
      const tree = state.tree || (state.fileMatches ? [{path: 'AGENTS.md', mode: '100644', type: 'blob', sha: OLD_BLOB}] : [])
      return json({sha: TREE, truncated: state.treeTruncated, tree})
    }
    if (path === `${ROOT}/git/trees/${NEW_TREE}` && method === 'GET') {
      return json({sha: NEW_TREE, truncated: false, tree: [{path: 'AGENTS.md', mode: '100644', type: 'blob', sha: OLD_BLOB}]})
    }
    if (path === `${ROOT}/git/blobs` && method === 'POST') return json({sha: NEW_TREE})
    if (path === `${ROOT}/git/blobs/${OLD_BLOB}` && method === 'GET') {
      return json({sha: OLD_BLOB, content: b64('治理入口\n'), encoding: 'base64'})
    }
    if (path === `${ROOT}/git/refs` && method === 'POST') {
      const ref = body.ref
      if (ref === 'refs/heads/main') state.main = {object: {sha: body.sha}}
      else state.branch = {object: {sha: body.sha}}
      return json({ref, object: {sha: body.sha}})
    }
    if (path.startsWith(`${ROOT}/git/ref/heads/tekal/`) && method === 'GET') {
      return state.branch ? json(state.branch) : new Response(null, {status: 404})
    }
    if (path === `${ROOT}/pulls` && method === 'GET') {
      const wantState = new URL(url).searchParams.get('state')
      const rows = wantState && wantState !== 'all' ? state.pulls.filter(item => item.state === wantState) : state.pulls
      return json(rows)
    }
    if (path === `${ROOT}/pulls` && method === 'POST') {
      const created = {number: 3, state: 'open', title: body.title, body: body.body, html_url: 'https://example.test/pr/3',
        base: {ref: 'main', sha: state.main?.object?.sha || ROOT_COMMIT}, head: {ref: body.head, sha: HEAD, repo: {id: 5}}}
      state.pulls.push(created)
      return json(created)
    }
    const pullMergeMatch = path.match(new RegExp(`^${ROOT}/pulls/(\\d+)/merge$`))
    if (pullMergeMatch && method === 'PUT') {
      assert.equal(body.merge_method, 'squash')
      assert.equal(body.sha, HEAD)
      const pr = state.pulls.find(item => item.number === Number(pullMergeMatch[1]))
      assert.ok(pr && pr.state === 'open')
      pr.state = 'closed'
      pr.merged = true
      state.main = {object: {sha: MERGED_COMMIT}}
      state.fileMatches = true
      return json({sha: MERGED_COMMIT, merged: true})
    }
    throw Error('Unexpected mock request: ' + method + ' ' + path)
  }
  return {state, calls, fetchMock}
}

test('参数、目标仓库与 PR 委派 fail closed', async t => {
  let fetchCount = 0
  t.mock.method(globalThis, 'fetch', async () => { fetchCount++; throw Error('不应请求') })
  await assert.rejects(reconcile('../bad', 'gov-test-value', 'auto-test-value', {}))
  await assert.rejects(reconcile(REPO, '', 'auto-test-value', {}))
  assert.equal(fetchCount, 0)
  const event = {number: 8, pull_request: {number: 8}}
  let received
  globalThis.__coreCheck = async (...args) => { received = args; return {passed: true, autoMerge: false} }
  assert.deepEqual(await reconcile(REPO, 'gov-test-value', 'auto-test-value', event), {passed: true, autoMerge: false})
  assert.deepEqual(received, [REPO, 'gov-test-value', 'auto-test-value', 8, event, undefined])
  assert.equal(fetchCount, 0)
})

test('跳过非目标仓且 SHA-1 在写入前停止', async t => {
  const h = harness({repo: {private: true}})
  const sha1 = harness({state: {main: {object: {sha: 'a'.repeat(40)}}}})
  let active = h.fetchMock
  t.mock.method(globalThis, 'fetch', (...args) => active(...args))
  assert.equal((await reconcile(REPO, 'gov-test-value', 'auto-test-value', {})).skipped, true)
  assert.equal(h.calls.filter(call => call.method !== 'GET').length, 0)
  active = sha1.fetchMock
  await assert.rejects(reconcile(REPO, 'gov-test-value', 'auto-test-value', {}), /SHA-256/)
  assert.equal(sha1.calls.filter(call => call.method !== 'GET').length, 0)
})

test('复用接入 Issue、保留已有保护且文件一致时零写入', async t => {
  const protectedRuleset = {id: 9, name: 'Owner protection', target: 'branch', enforcement: 'active',
    conditions: {ref_name: {include: ['main']}}, rules: [{type: 'deletion'}]}
  const h = harness({issue: issue(), rulesets: [protectedRuleset]})
  t.mock.method(globalThis, 'fetch', h.fetchMock)
  const first = await reconcile(REPO, 'gov-test-value', 'auto-test-value', {}, {governanceAppId: GOV_APP_ID})
  const writesAfterFirst = h.calls.filter(call => call.method !== 'GET').length
  const second = await reconcile(REPO, 'gov-test-value', 'auto-test-value', {}, {governanceAppId: GOV_APP_ID})
  assert.equal(first.ruleset.status, 'existing-protection-preserved')
  assert.equal(first.pullRequest, null)
  assert.equal(first.requiredChecksActivated, false)
  assert.equal(first.autoMerge, false)
  assert(first.drift.includes('existing-main-protection-not-managed'))
  assert.equal(second.issueCreated, false)
  assert.equal(writesAfterFirst, 1)
  assert.equal(h.calls.filter(call => call.method !== 'GET').length, writesAfterFirst)
  assert(h.calls.filter(call => call.method === 'PATCH').every(call => call.path === `${ROOT}/issues/2`))
  assert.match(h.state.issueBody, /existing-main-protection-not-managed/)
})

test('空仓签名根提交、规则集回读、自动 Squash 合并与幂等', async t => {
  const h = harness({empty: true, fileMatches: false,
    repo: {size: 0, allow_auto_merge: true}, state: {main: null}})
  t.mock.method(globalThis, 'fetch', h.fetchMock)
  const first = await reconcile(REPO, 'gov-test-value', 'auto-test-value', {repository: {id: 5, full_name: `${ORG}/${REPO}`}}, {governanceAppId: GOV_APP_ID})
  assert.equal(first.rootCommit, ROOT_COMMIT)
  assert.equal(first.ruleset.status, 'baseline-and-checks-active')
  assert.equal(first.pullRequest, null)
  assert.equal(first.requiredChecksActivated, true)
  assert.equal(first.autoMerge, true)
  assert.equal(first.status, 'active')
  assert.equal(h.state.issues[0].state, 'closed')
  assert.equal(h.state.milestones[0].state, 'closed')
  const commits = h.calls.filter(call => call.path === `${ROOT}/git/commits` && call.method === 'POST')
  assert.equal(commits.length, 1)
  assert.equal(h.calls.filter(c=>c.path.endsWith('/contents/README.md')).length,1)
  assert.deepEqual(Object.keys(commits[0].body).sort(), ['message', 'parents', 'tree'])
  const createdRulesets = h.calls.filter(call => call.path === `${ROOT}/rulesets` && call.method === 'POST')
  assert.equal(createdRulesets.length, 2)
  assert(!JSON.stringify(createdRulesets[0].body).includes('required_status_checks'))
  assert(JSON.stringify(createdRulesets[1].body).includes('required_status_checks'))
  const createdPull = h.calls.find(call => call.path === `${ROOT}/pulls` && call.method === 'POST')
  assert.equal(createdPull.body.base, 'main')
  assert.equal(createdPull.body.draft, false)
  assert.match(createdPull.body.body, /^Refs #2$/m)
  const merges = h.calls.filter(call => call.path === `${ROOT}/pulls/3/merge` && call.method === 'PUT')
  assert.equal(merges.length, 1)
  assert.equal(merges[0].body.merge_method, 'squash')
  assert.equal(merges[0].body.sha, HEAD)

  const writesAfterFirst = h.calls.filter(call => call.method !== 'GET').length
  const second = await reconcile(REPO, 'gov-test-value', 'auto-test-value', {}, {governanceAppId: GOV_APP_ID})
  assert.equal(second.issueCreated, false)
  assert.equal(second.pullRequest, null)
  assert.equal(second.autoMerge, false)
  assert.equal(second.requiredChecksActivated, true)
  assert.equal(second.status, 'active')
  assert.equal(h.calls.filter(call => call.method !== 'GET').length, writesAfterFirst)
  const count = (path, method) => h.calls.filter(call => call.path === path && call.method === method).length
  assert.equal(count(`${ROOT}/issues`, 'POST'), 1)
  assert.equal(count(`${ROOT}/rulesets`, 'POST'), 2)
  assert.equal(count(`${ROOT}/pulls`, 'POST'), 1)
  assert.equal(count(`${ROOT}/pulls/3/merge`, 'PUT'), 1)
  assert.equal(count(`${ROOT}/git/commits`, 'POST'), 1)
  assert.equal(count(`${ROOT}/git/refs`, 'POST'), 1)
})

test('已有接入 PR 的 base 变化可恢复，不强推不重复开 PR 不丢失用户更改', async t => {
  const h = harness({fileMatches: false})
  t.mock.method(globalThis, 'fetch', h.fetchMock)
  const first = await execute()
  assert.equal(first.pullRequest.state, 'created')
  assert.equal(first.autoMerge, false)
  const original = structuredClone(h.state.pulls[0])
  h.state.main = {object: {sha: ADVANCED}}
  const second = await execute()
  assert.equal(second.pullRequest.state, 'needs-rebase')
  assert.equal(second.pullRequest.number, original.number)
  assert.match(second.pullRequest.recovery, /禁止强推/)
  assert(second.drift.includes(`existing-pull-base-or-tree-changed:${original.number}`))
  assert.deepEqual(h.state.pulls, [original])
  assert.equal(h.calls.filter(call => call.path === ROOT + '/pulls' && call.method === 'POST').length, 1)
  assert.equal(h.calls.filter(call => call.path === ROOT + '/git/commits' && call.method === 'POST').length, 1)
  assert.equal(h.calls.filter(call => call.path === ROOT + '/git/refs' && call.method === 'POST').length, 1)
  assert(!h.calls.some(call => call.method === 'PATCH' && call.path.startsWith(ROOT + '/git/ref/')))
})

test('根提交未 verified 时停止后续规则和 PR 写入', async t => {
  const h = harness({empty: true, rootVerified: false, issue: issue(),
    repo: {size: 0}, state: {main: null}})
  t.mock.method(globalThis, 'fetch', h.fetchMock)
  await assert.rejects(reconcile(REPO, 'gov-test-value', 'auto-test-value', {}, {governanceAppId: GOV_APP_ID}), /签名/)
  assert.equal(h.calls.filter(call => call.path === `${ROOT}/git/refs` && call.method === 'POST').length, 0)
  assert.equal(h.calls.filter(call => call.path === `${ROOT}/rulesets` && call.method === 'POST').length, 0)
  assert.equal(h.calls.filter(call => call.path === `${ROOT}/pulls` && call.method === 'POST').length, 0)
  assert.match(h.state.issueBody, /"status": "failed"/)
  await assert.rejects(reconcile(REPO,'gov-test-value','auto-test-value',{}, {governanceAppId: GOV_APP_ID}), /签名/)
  assert.equal(h.calls.filter(c=>c.path.endsWith('/contents/README.md')).length,1)
})

test('非法受管路径和不完整文件树在写入前停止', async t => {
  const invalid = harness({files: {'../escape': 'x'}})
  t.mock.method(globalThis, 'fetch', invalid.fetchMock)
  await assert.rejects(reconcile(REPO, 'gov-test-value', 'auto-test-value', {}), /受管文件/)
  assert.equal(invalid.calls.filter(call => call.method !== 'GET').length, 0)

  const truncated = harness({issue: issue(), state: {treeTruncated: true}})
  t.mock.method(globalThis, 'fetch', truncated.fetchMock)
  await assert.rejects(reconcile(REPO, 'gov-test-value', 'auto-test-value', {}, {governanceAppId: GOV_APP_ID}), /文件树不完整/)
  assert.equal(truncated.calls.filter(call => call.path === `${ROOT}/pulls` && call.method === 'POST').length, 0)
})

test('hash-algorithm 元数据门禁先于所有写入，异常值零写', async t => {
  for (const algorithm of [{hash_algorithm: 'sha1'}, {hash_algorithm: ''}, {}, null, {hash_algorithm: 'unknown'}]) {
    const h = harness({algorithm})
    const mock = t.mock.method(globalThis, 'fetch', h.fetchMock)
    await assert.rejects(execute(), /hash_algorithm=sha256/)
    assert.deepEqual(h.calls.map(call => call.path), [ROOT, ROOT + '/hash-algorithm'])
    assert(h.calls.every(call => call.method === 'GET'))
    mock.mock.restore()
  }
  const h = harness({deny: ROOT + '/hash-algorithm'})
  t.mock.method(globalThis, 'fetch', h.fetchMock)
  await assert.rejects(execute(), {status: 403})
  assert(h.calls.every(call => call.method === 'GET'))
})

test('伪造接入标记与缺少可信治理 App/Bot ID 在写入前拒绝', async t => {
  const cases = [
    [issue(undefined, {performed_via_github_app: {id: 999, slug: 'other'}}), {governanceAppId: GOV_APP_ID}, /标记来源不可信/],
    [issue(undefined, {performed_via_github_app: null}), {governanceAppId: GOV_APP_ID}, /缺少可信治理 Bot ID/],
    [issue(undefined, {performed_via_github_app: null, user: {id: 999, login: 'other[bot]', type: 'Bot'}}), {governanceAppId: GOV_APP_ID, governanceBotId: APP.id}, /标记来源不可信/],
    [issue(undefined, {performed_via_github_app: APP_META, user: {id: 999, login: 'other[bot]', type: 'Bot'}}), {governanceAppId: GOV_APP_ID, governanceBotId: APP.id}, /标记来源不可信/],
    [issue(undefined, {user: {id: 123, login: 'owner', type: 'User'}}), {governanceAppId: GOV_APP_ID}, /标记来源不可信/],
    [issue(undefined, {user: {id: 123, login: 'tekal-governance', type: 'Bot'}}), {governanceAppId: GOV_APP_ID}, /标记来源不可信/],
    [issue(), undefined, /缺少可信治理 App ID/]
  ]
  for (const [candidate, opts, expected] of cases) {
    const forged = harness({state: {issues: [candidate]}})
    const mock = t.mock.method(globalThis, 'fetch', forged.fetchMock)
    await assert.rejects(reconcile(REPO, 'gov-test-value', 'auto-test-value', {}, opts), expected)
    assert(forged.calls.every(call => call.method === 'GET'))
    mock.mock.restore()
  }
  const realBotIssue = harness({
    issue: issue(undefined, {performed_via_github_app: null}),
    rulesets: [{...rulesetBody(), id: 7}]
  })
  t.mock.method(globalThis, 'fetch', realBotIssue.fetchMock)
  const reused = await reconcile(REPO, 'gov-test-value', 'auto-test-value', {}, {governanceAppId: GOV_APP_ID, governanceBotId: APP.id})
  assert.equal(reused.issue, 2)
  assert.equal(reused.issueCreated, false)
})

test('巡检保留已批准自动合并，不重置仓库自动合并设置', async t => {
  const h = harness({issue: issue(), repo: {allow_auto_merge: true}, rulesets: [{...rulesetBody(), id: 7}]})
  t.mock.method(globalThis, 'fetch', h.fetchMock)
  const result = await execute()
  assert.equal(result.autoMerge, false)
  assert.equal(h.state.repo.allow_auto_merge, true)
  assert(!h.calls.some(call => call.method === 'PATCH' && call.path === ROOT))
})

test('受管文件合并保留扩展与执行位，冲突停止后续写入', async t => {
  const merged = []
  const h = harness({issue: issue(), rulesets: [{...rulesetBody(), id: 7}], fileMatches: false,
    state: {tree: [{path: 'AGENTS.md', mode: '100755', type: 'blob', sha: OLD_BLOB}]},
    merge: (repo, path, current) => {
      merged.push([repo, path, current])
      return {status: 'update', content: current + '用户扩展\n'}
    }})
  const mock = t.mock.method(globalThis, 'fetch', h.fetchMock)
  await execute()
  assert.deepEqual(merged, [[REPO, 'AGENTS.md', '治理入口\n']])
  const blob = h.calls.find(call => call.path === ROOT + '/git/blobs' && call.method === 'POST')
  assert.equal(Buffer.from(blob.body.content, 'base64').toString(), '治理入口\n用户扩展\n')
  const tree = h.calls.find(call => call.path === ROOT + '/git/trees' && call.method === 'POST')
  assert.equal(tree.body.tree[0].mode, '100755')
  mock.mock.restore()

  const conflict = harness({issue: issue(), fileMatches: true,
    files: {'AGENTS.md': '治理入口\n', 'CLAUDE.md': '工具入口\n'},
    state: {tree: [
      {path: 'AGENTS.md', mode: '100644', type: 'blob', sha: OLD_BLOB},
      {path: 'CLAUDE.md', mode: '100644', type: 'blob', sha: OLD_BLOB}
    ]},
    merge: (repo, path) => path === 'AGENTS.md'
      ? {status: 'update', content: '治理入口\n用户扩展\n'}
      : {status: 'conflict', reason: '用户修改受管块'}})
  t.mock.method(globalThis, 'fetch', conflict.fetchMock)
  await assert.rejects(execute(), /冲突.*用户修改受管块/)
  assert(!conflict.calls.some(call => call.method === 'POST' && call.path === ROOT + '/git/blobs'))
  assert(!conflict.calls.some(call => call.method !== 'GET' && call.path !== ROOT + '/issues/2'))
})

test('退役受管文件自动以 sha:null 删除，冲突在任何写入前中止', async t => {
  const retiredPath = 'docs/GOVERNANCE-CORE.md'
  const h = harness({issue: issue(), rulesets: [{...rulesetBody(), id: 7}],
    retired: [retiredPath],
    state: {tree: [
      {path: 'AGENTS.md', mode: '100644', type: 'blob', sha: OLD_BLOB},
      {path: retiredPath, mode: '100644', type: 'blob', sha: OLD_BLOB}
    ]},
    merge: (repo, path) => path === retiredPath
      ? {status: 'delete'}
      : {status: 'unchanged'}})
  const mock = t.mock.method(globalThis, 'fetch', h.fetchMock)
  const result = await execute()
  assert.deepEqual(result.managedFiles, [retiredPath])
  assert(result.drift.includes(`managed-file:${retiredPath}`))
  assert.equal(h.calls.filter(call => call.path === ROOT + '/git/blobs' && call.method === 'POST').length, 0)
  const tree = h.calls.find(call => call.path === ROOT + '/git/trees' && call.method === 'POST')
  assert.deepEqual(tree.body.tree, [{path: retiredPath, mode: '100644', type: 'blob', sha: null}])
  mock.mock.restore()

  const conflict = harness({issue: issue(), rulesets: [{...rulesetBody(), id: 7}],
    retired: [retiredPath],
    state: {tree: [
      {path: 'AGENTS.md', mode: '100644', type: 'blob', sha: OLD_BLOB},
      {path: retiredPath, mode: '100644', type: 'blob', sha: OLD_BLOB}
    ]},
    merge: (repo, path) => path === retiredPath
      ? {status: 'conflict', reason: 'legacy-managed-file-customized'}
      : {status: 'update', content: '治理入口\n新内容\n'}})
  t.mock.method(globalThis, 'fetch', conflict.fetchMock)
  await assert.rejects(execute(), /受管文件冲突：docs\/GOVERNANCE-CORE\.md（legacy-managed-file-customized）/)
  assert(!conflict.calls.some(call => call.method === 'POST' && /^\/repos\/TekalApp\/demo\/(?:git\/|pulls|rulesets)/.test(call.path)))
})

test('已关闭接入单升级受管文件时自动创建并回收升级 Task，且拒绝伪造升级标记', async t => {
  const closedOnboarding = issue(`${ISSUE_MARKER}\n接入完成\n`, {number: 1, state: 'closed'})
  const h = harness({
    rulesets: [{...rulesetBody(), id: 7}],
    fileMatches: false,
    state: {issues: [closedOnboarding]}
  })
  const mock = t.mock.method(globalThis, 'fetch', h.fetchMock)
  const first = await execute()
  assert.equal(first.issue, 2)
  assert.equal(first.issueCreated, true)
  assert.equal(h.state.issues[0].state, 'closed')
  assert.equal(h.state.issues[1].number, 2)
  assert.match(h.state.issues[1].body, /tekal-governance:upgrade:v1/)
  assert.equal(h.state.pulls[0].title, 'chore(governance): 同步 demo 受管文件')
  assert.match(h.state.pulls[0].body, /^Refs #2$/m)

  // 二次执行不重复建单或建 PR。
  await execute()
  assert.equal(h.state.issues.length, 2)
  assert.equal(h.state.pulls.length, 1)

  // 合并后无受管文件差异时自动关闭升级 Task 并发表完成评论。
  h.state.pulls = []
  h.state.fileMatches = true
  h.state.tree = [{path: 'AGENTS.md', mode: '100644', type: 'blob', sha: OLD_BLOB}]
  await execute()
  assert.equal(h.state.issues[1].state, 'closed')
  assert(h.state.issueComments.some(c => c.issue_number === 2 && c.body.includes('tekal-governance:upgrade-completed:v1')))
  mock.mock.restore()

  // 共享仓（TekalApp/tekal-gov#1 已关闭）也走目标仓升级 Task。
  const sh = harness({
    repo: {full_name: ORG + '/.github'},
    sharedIssueState: 'closed',
    rulesets: [{...rulesetBody(), id: 7}],
    fileMatches: false
  })
  const mockShared = t.mock.method(globalThis, 'fetch', sh.fetchMock)
  const sharedRes = await execute('.github')
  assert.equal(sharedRes.issue, 2)
  assert.equal(sharedRes.issueCreated, true)
  assert.match(sh.state.pulls[0].body, /^Refs #2$/m)
  mockShared.mock.restore()

  // 反向：外部用户伪造升级标记在任何 git/PR/ruleset 写入前中止。
  const forged = harness({
    rulesets: [{...rulesetBody(), id: 7}],
    fileMatches: false,
    state: {issues: [
      issue(`${ISSUE_MARKER}\n接入完成\n`, {number: 1, state: 'closed'}),
      issue('<!-- tekal-governance:upgrade:v1 -->\n伪造\n', {number: 2, state: 'open', user: {id: 999, login: 'evil', type: 'User'}, performed_via_github_app: null})
    ]}
  })
  t.mock.method(globalThis, 'fetch', forged.fetchMock)
  await assert.rejects(execute(), /治理升级 Issue 标记来源不可信/)
  assert(!forged.calls.some(call => call.method !== 'GET'))
})

test('evaluateRulesets 仅接受完整严格基线，无 App 时拒绝检查规则', () => {
  const baseline = {...rulesetBody(), id: 7}
  assert.deepEqual(evaluateRulesets([baseline], REPO), {status: 'compliant', drift: []})
  const ghDefaults = structuredClone(baseline)
  Object.assign(ghDefaults.rules[3].parameters, {
    required_reviewers: [],
    dismissal_restriction: {enabled: false, allowed_actors: []},
    require_extra_approval_for_unattributed_changes: true
  })
  assert.deepEqual(evaluateRulesets([ghDefaults], REPO), {status: 'compliant', drift: []})
  assert.deepEqual(evaluateRulesets([], REPO), {status: 'missing', drift: []})
  assert.equal(evaluateRulesets([baseline, {...baseline, id: 8}], REPO).status, 'conflict')
  const changes = [
    rule => {rule.enforcement = 'disabled'},
    rule => {rule.target = 'tag'},
    rule => {rule.bypass_actors = [{actor_id: 1}]},
    rule => {rule.conditions.ref_name.include = ['main']},
    rule => {rule.conditions.ref_name.exclude = ['refs/heads/main']},
    rule => {rule.rules[3].parameters.required_approving_review_count = 1},
    rule => {rule.rules[3].parameters.allowed_merge_methods = ['merge']},
    rule => {rule.rules[3].parameters.required_reviewers = [{id: 1}]},
    rule => {rule.rules[3].parameters.dismissal_restriction = {enabled: true, allowed_actors: []}},
    rule => {rule.rules[3].parameters.require_extra_approval_for_unattributed_changes = 'yes'},
    rule => {rule.rules[3].parameters.extra = true},
    rule => {rule.rules[4] = {type: 'required_signatures', parameters: {}}},
  ]
  for (const change of changes) {
    const rule = structuredClone(baseline)
    change(rule)
    assert.equal(evaluateRulesets([rule], REPO).status, 'drift')
  }
  const params = {strict_required_status_checks_policy: true,
    required_status_checks: [{context: 'tekal/governance', integration_id: 123}]}
  const checks = {...rulesetBody(), id: 8, name: 'Tekal governance required checks',
    source_type: 'Repository', source: 'TekalApp/demo', rules: [{type: 'required_status_checks', parameters: params}]}
  assert.equal(evaluateRulesets([baseline, checks], REPO).status, 'drift')
  assert.equal(evaluateRulesets([baseline, checks], REPO, 123).status, 'compliant')
  assert.equal(evaluateRulesets([baseline, checks], REPO, 456).status, 'drift')
  assert.equal(evaluateRulesets([baseline], '../bad').status, 'conflict')
  assert.equal(evaluateRulesets([null], REPO).status, 'conflict')
  const extraRuleKey = structuredClone(checks)
  extraRuleKey.rules[0].unexpected = true
  assert.equal(evaluateRulesets([baseline, extraRuleKey], REPO, 123).status, 'drift')
  const extraParam = structuredClone(checks)
  extraParam.rules[0].parameters.unexpected = true
  assert.equal(evaluateRulesets([baseline, extraParam], REPO, 123).status, 'drift')
})

test('共享 Issue 仅用限定只读令牌读取一次，缺失时匿名并验证身份', async t => {
  const tokenCalls = []
  const h = harness({repo: {full_name: ORG + '/.github'}, readToken: 'read-test-value',
    rulesets: [{...rulesetBody(), id: 7}], fileMatches: false})
  t.mock.method(globalThis, 'fetch', h.fetchMock)
  const result = await execute('.github', {resolveReadToken: async repo => {tokenCalls.push(repo); return 'read-test-value'}})
  assert.equal(result.issue, 1)
  assert.deepEqual(tokenCalls, ['tekal-gov'])
  const shared = h.calls.filter(call => call.path.startsWith('/repos/TekalApp/tekal-gov'))
  assert.equal(shared.length, 2)
  assert(shared.every(call => call.method === 'GET' && call.headers.Authorization === 'Bearer read-test-value'))
  assert(h.calls.filter(call => call.path !== '/repos/TekalApp/tekal-gov' && call.path !== '/repos/TekalApp/tekal-gov/issues/1')
    .every(call => call.headers.Authorization !== 'Bearer read-test-value'))
})

test('匿名共享读取仍核验仓库身份，身份异常零写', async t => {
  const h = harness({repo: {full_name: ORG + '/.github'}, sharedRepo: {id: 0}})
  t.mock.method(globalThis, 'fetch', h.fetchMock)
  await assert.rejects(execute('.github'), /共享 Issue 仓库身份/)
  assert(h.calls.every(call => call.method === 'GET'))
  assert(h.calls.filter(call => call.path.startsWith('/repos/TekalApp/tekal-gov'))
    .every(call => call.headers.Authorization === undefined))
})

test('PR 事件把只读解析器作为 check 第七参数', async t => {
  let received
  globalThis.__coreCheck = async (...args) => {received = args; return {passed: true, autoMerge: false}}
  const resolveReadToken = async () => 'read-test-value'
  const revocations = async () => 0
  const event = {number: 8, pull_request: {number: 8}}
  await reconcile(REPO, 'gov-test-value', 'auto-test-value', event, {resolveReadToken, revocations})
  assert.equal(received.length, 7)
  assert.equal(received[5], revocations)
  assert.equal(received[6], resolveReadToken)
})

test('Worker 可原生导入 reconcile', async () => {
  const url = new URL('./index.ts', import.meta.url)
  const worker = new Worker(`import {parentPort} from 'node:worker_threads'; import {reconcile} from ${JSON.stringify(url.href)}; reconcile('../bad','gov-test-value','auto-test-value',{}).then(()=>parentPort.postMessage('unexpected'),error=>parentPort.postMessage(error.message))`, {eval: true})
  try {
    const message = await new Promise((resolve, reject) => {
      worker.once('message', resolve)
      worker.once('error', reject)
    })
    assert.equal(message, '仓库短名无效')
  } finally { await worker.terminate() }
})

const execute = (repo = REPO, options = {governanceAppId: GOV_APP_ID}) => reconcile(repo,'gov-test-value','auto-test-value',{},options)
test('三仓只引用共享 Task，规则列表缺少条件时读取详情，不重复创建',async t=>{
  for (const name of ['tekal-app','.github','tekal-gov']) {
    const rule = {...rulesetBody(),id:7}
    rule.conditions.ref_name = {exclude:[],include:['refs/heads/main']}
    const h = harness({repo:{full_name:ORG+'/'+name},rulesets:[rule],fileMatches:false})
    const mock = t.mock.method(globalThis,'fetch',h.fetchMock)
    assert.deepEqual(h.state.repo, repository({full_name: ORG + '/' + name}))
    const result = await execute(name)
    assert.equal(result.ruleset?.status,'existing-and-verified',JSON.stringify(result))
    assert.equal(result.issue,1)
    assert.match(h.state.pulls[0].body,/Refs TekalApp\/tekal-gov#1/)
    assert(!h.calls.some(c=>c.method!=='GET' && /issues|rulesets/.test(c.path)))
    mock.mock.restore()
  }
})

test('保留关闭状态，识别规则参数漂移，修复安全设置并回读',async t=>{
  const rule = {...rulesetBody(),id:7}
  rule.rules[3].parameters.required_review_thread_resolution = false
  const h = harness({rulesets:[rule],repo:{security_and_analysis:{}},
    state:{issues:[issue(undefined,{state:'closed'})],alerts:false,fixes:false}})
  t.mock.method(globalThis,'fetch',h.fetchMock)
  const result = await execute()
  assert.equal(result.ruleset.status,'existing-protection-preserved')
  assert(!h.calls.some(c=>c.method!=='GET' && /issues|rulesets/.test(c.path)))
  assert.equal(h.state.repo.security_and_analysis.secret_scanning_push_protection.status,'enabled')
  assert(h.state.alerts && h.state.fixes)
  const writes = ()=>h.calls.filter(c=>c.method!=='GET').length
  assert.equal(writes(),3)
  await execute()
  assert.equal(writes(),3)
})

test('Actions 工作流权限按需修复，读取失败保守拒绝',async t=>{
 const rules=[{...rulesetBody(),id:7}]
 const clean=harness({issue:issue(),rulesets:rules})
 let active=clean.fetchMock
 t.mock.method(globalThis,'fetch',(...args)=>active(...args))
 await execute()
 assert.equal(clean.calls.filter(c=>c.path===ROOT+'/actions/permissions/workflow'&&c.method==='PUT').length,0)
 for(const workflow of [
   {default_workflow_permissions:'write',can_approve_pull_request_reviews:false},
   {default_workflow_permissions:'read',can_approve_pull_request_reviews:true}
 ]) {
   const h=harness({issue:issue(),rulesets:rules,state:{workflow}})
   active=h.fetchMock
   await execute()
   const puts=h.calls.filter(c=>c.path===ROOT+'/actions/permissions/workflow'&&c.method==='PUT')
   assert.equal(puts.length,1)
   assert.deepEqual(puts[0].body,{default_workflow_permissions:'read',can_approve_pull_request_reviews:false})
   assert.deepEqual(h.state.workflow,puts[0].body)
   await execute()
   assert.equal(h.calls.filter(c=>c.path===ROOT+'/actions/permissions/workflow'&&c.method==='PUT').length,1)
 }
 for(const status of [403,404]) {
   const h=harness({issue:issue(),rulesets:rules,workflowError:status})
   active=h.fetchMock
   await assert.rejects(execute(),{status})
 }
})

test('拒绝交叉使用凭据，权限不足立即停止',async t=>{
  const h = harness({deny:ROOT+'/git/blobs',fileMatches:false})
  t.mock.method(globalThis,'fetch',h.fetchMock)
  await assert.rejects(reconcile(REPO,'same','same',{}))
  assert.equal(h.calls.length,0)
  await assert.rejects(execute(),{status:403})
  assert.equal(h.calls.at(-1).path,ROOT+'/git/blobs')
})

test('并发接入仅允许一次创建',async t=>{
  const h = harness()
  t.mock.method(globalThis,'fetch',h.fetchMock)
  const pending = execute()
  await assert.rejects(execute(),/正在接入/)
  await pending
  assert.equal(h.state.issues.length,1)
  assert.equal(h.state.issues[0].milestone.title,'M0 组织治理搭建与新仓自动接入')
  assert.equal(h.state.milestones.length,1)
})

test('复用旧 M0 的仓库内编号，补挂未分配的接入 Task，不重复写入',async t=>{
  const h = harness({state:{milestones:[{...m0}],issues:[issue(undefined,{milestone:null})]}})
  t.mock.method(globalThis,'fetch',h.fetchMock)
  await execute()
  await execute()
  assert.equal(h.state.issues[0].milestone.number,17)
  assert.equal(h.calls.filter(c=>c.body?.milestone).length,1)
  assert(!h.calls.some(c=>c.method==='POST' && /\/(milestones|issues)$/.test(c.path)))
  assert.equal(h.state.issueComments.length,1)
})

test('关闭的 M0 不重开、不重复创建',async t=>{
  const h = harness({state:{milestones:[{...m0,state:'closed'}]}})
  t.mock.method(globalThis,'fetch',h.fetchMock)
  await assert.rejects(execute(),/M0 已关闭/)
  assert(h.calls.every(c=>c.method==='GET'))
})

test('双规则仅接受可信 App 的独立严格检查，仍严格核验主基线',async t=>{
  const h = harness({issue:issue(undefined, {performed_via_github_app: {id: 123, slug: 'tekal-governance'}})})
  t.mock.method(globalThis,'fetch',h.fetchMock)
  const run = async (change, expected=false, appId=123)=>{
    const base = {...rulesetBody(),id:7}
    const params = {strict_required_status_checks_policy:true,
      required_status_checks:[{context:'tekal/governance',integration_id:123}]}
    const checks = {...rulesetBody(),id:8,name:'Tekal governance required checks',
      source_type:'Repository',source:'TekalApp/demo',rules:[{type:'required_status_checks',parameters:params}]}
    h.state.issues[0].performed_via_github_app = {id: appId, slug: 'tekal-governance'}
    h.state.rulesets = [checks,base]
    change(checks,params,base)
    const result = await execute(REPO, {governanceAppId: appId})
    assert.equal(result.ruleset.status,expected?'baseline-and-checks-active':'existing-protection-preserved',String(change)+JSON.stringify(result.drift))
    assert.equal(result.drift.includes('existing-main-protection-not-managed'),!expected)
    assert.equal(result.requiredChecksActivated,expected)
  }
  await run(()=>{},true,123)
  await run(()=>{},false,456)
  await run(c=>c.name='Other')
  await run(c=>c.source='TekalApp/other')
  await run(c=>c.enforcement='disabled')
  await run(c=>c.bypass_actors.push({actor_id:7}))
  await run(c=>c.conditions.ref_name.include=['refs/heads/dev'])
  await run(c=>c.rules.push({type:'deletion'}))
  await run((c,p)=>p.strict_required_status_checks_policy=false)
  await run((c,p)=>p.do_not_enforce_on_create=true)
  await run((c,p)=>p.required_status_checks[0].integration_id=456)
  await run((c,p)=>p.required_status_checks[0].context='other')
  await run((c,p)=>p.required_status_checks.push(p.required_status_checks[0]))
  await run((c,p,b)=>b.rules[3].parameters.required_review_thread_resolution=false)
  await run(c=>h.state.rulesets.push({...c,id:9}))
  assert(!h.calls.some(c=>c.path.includes('/rulesets') && c.method!=='GET'))
})

test('evaluateRulesets 兼容加严型仓库 CI 必需检查并拒绝篡改或冒充', () => {
  const baseline = {...rulesetBody(), id: 7}
  const checks = {...rulesetBody(), id: 8, name: 'Tekal governance required checks',
    source_type: 'Repository', source: 'TekalApp/demo',
    rules: [{type: 'required_status_checks', parameters: {
      strict_required_status_checks_policy: true,
      required_status_checks: [{context: 'tekal/governance', integration_id: 123}]
    }}]}
  const repoChecks = {...rulesetBody(), id: 9, name: 'Tekal repository required checks',
    source_type: 'Repository', source: 'TekalApp/demo',
    rules: [{type: 'required_status_checks', parameters: {
      strict_required_status_checks_policy: true,
      do_not_enforce_on_create: false,
      required_status_checks: [{context: 'Node.js 24 检查', integration_id: 15368}]
    }}]}
  assert.deepEqual(evaluateRulesets([baseline, checks, repoChecks], REPO, 123), {status: 'compliant', drift: []})
  assert.equal(evaluateRulesets([baseline, checks, repoChecks, {...repoChecks, id: 10}], REPO, 123).status, 'conflict')
  const mutations = [
    r => {r.bypass_actors = [{actor_id: 1}]},
    r => {r.source = 'TekalApp/other'},
    r => {r.rules[0].parameters.strict_required_status_checks_policy = false},
    r => {r.rules[0].parameters.do_not_enforce_on_create = true},
    r => {r.rules[0].parameters.required_status_checks = [{context: 'tekal/governance', integration_id: 15368}]},
    r => {r.rules[0].parameters.required_status_checks = [{context: 'Tekal/Governance', integration_id: 15368}]},
    r => {r.rules[0].parameters.required_status_checks = [{context: ' Node.js 24 检查 ', integration_id: 15368}]},
    r => {r.rules[0].parameters.required_status_checks = [{context: 'Node.js 24 检查', integration_id: null}]},
    r => {r.rules[0].parameters.required_status_checks = []},
    r => {r.rules[0].parameters.required_status_checks = [
      {context: 'Node.js 24 检查', integration_id: 15368},
      {context: 'Node.js 24 检查', integration_id: 15368}
    ]},
    r => {r.rules[0].parameters.required_status_checks = [
      {context: 'Node.js 24 检查', integration_id: 15368},
      {context: 'node.js 24 检查', integration_id: 15368}
    ]},
    r => {r.rules.push({type: 'deletion'})}
  ]
  for (const mutate of mutations) {
    const bad = structuredClone(repoChecks)
    mutate(bad)
    assert.equal(evaluateRulesets([baseline, checks, bad], REPO, 123).status, 'drift', String(mutate))
  }
})

test('受管文件齐备且基线合规时自动激活必需检查并关闭接入 Issue，漂移时禁止激活', async t => {
  const clean = harness({issue: issue(), rulesets: [{...rulesetBody(), id: 7}], fileMatches: true})
  let active = clean.fetchMock
  t.mock.method(globalThis, 'fetch', (...args) => active(...args))
  const activated = await execute()
  assert.equal(activated.status, 'active')
  assert.equal(activated.requiredChecksActivated, true)
  assert.equal(activated.ruleset.status, 'baseline-and-checks-active')
  assert.equal(clean.state.rulesets.length, 2)
  assert.equal(clean.state.rulesets[1].name, 'Tekal governance required checks')
  assert.equal(clean.state.rulesets[1].rules[0].parameters.required_status_checks[0].integration_id, GOV_APP_ID)
  const closePatch = clean.calls.find(c => c.method === 'PATCH' && c.path === ROOT + '/issues/2')
  assert.equal(closePatch.body.state, 'closed')
  assert.equal(closePatch.body.state_reason, 'completed')
  assert.equal(clean.state.issueComments.length, 1)
  assert.match(clean.state.issueComments[0].body, /<!-- tekal-governance:completed:v1 -->/)
  assert.match(clean.state.issueComments[0].body, /### 已完成工作清单/)
  assert.match(clean.state.issueComments[0].body, /- \[x\] 必需检查规则集 `Tekal governance required checks`/)
  assert.match(clean.state.issueComments[0].body, /Ruleset ID：8/)
  assert.equal(clean.state.milestones[0].state, 'closed')
  assert.match(clean.state.issueComments[0].body, /里程碑 `M0`（#17）已同步自动关闭/)

  // Idempotent rerun does not create duplicate rulesets or completion comments.
  const rerun = await execute()
  assert.equal(rerun.status, 'active')
  assert.equal(rerun.requiredChecksActivated, true)
  assert.equal(clean.state.rulesets.length, 2)
  assert.equal(clean.state.issueComments.length, 1)

  // When another open issue shares M0, keep M0 open.
  const keepOpen = harness({
    rulesets: [{...rulesetBody(), id: 7}],
    fileMatches: true,
    state: {
      milestones: [{...m0, state: 'open'}],
      issues: [
        issue(),
        {number: 9, state: 'open', body: 'other task', milestone: m0, user: {id: 55, login: 'owner', type: 'User'}}
      ]
    }
  })
  active = keepOpen.fetchMock
  await execute()
  assert.equal(keepOpen.state.issues[0].state, 'closed')
  assert.equal(keepOpen.state.milestones[0].state, 'open')
  assert.match(keepOpen.state.issueComments[0].body, /仍有 1 个未关闭 Issue，保持开放/)

  // With missing managed files, checks ruleset must NOT be created.
  const pending = harness({issue: issue(), rulesets: [{...rulesetBody(), id: 7}], fileMatches: false})
  active = pending.fetchMock
  const rPending = await execute()
  assert.equal(rPending.status, 'needs-review')
  assert.equal(rPending.requiredChecksActivated, false)
  assert.equal(pending.state.rulesets.length, 1)
  assert.equal(pending.calls.some(c => c.method === 'PATCH' && c.path === ROOT + '/issues/2' && c.body.state === 'closed'), false)
})

test('delete_branch_on_merge 与 private-vulnerability-reporting 自动开启及回读失败中止', async t => {
  const h = harness({
    issue: issue(), rulesets: [{...rulesetBody(), id: 7}],
    repo: {delete_branch_on_merge: false}, pvr: false
  })
  let active = h.fetchMock
  t.mock.method(globalThis, 'fetch', (...args) => active(...args))
  await execute()
  assert.equal(h.state.repo.delete_branch_on_merge, true)
  assert.equal(h.state.pvr, true)
  assert.equal(h.calls.filter(c => c.path === ROOT + '/private-vulnerability-reporting' && c.method === 'PUT').length, 1)

  const readbackFail = harness({
    issue: issue(), rulesets: [{...rulesetBody(), id: 7}],
    pvr: false, pvrReadbackFail: true
  })
  active = readbackFail.fetchMock
  await assert.rejects(execute(), /私密漏洞报告未生效/)

  const pvrDenied = harness({
    issue: issue(), rulesets: [{...rulesetBody(), id: 7}],
    pvrError: 403
  })
  active = pvrDenied.fetchMock
  await assert.rejects(execute(), {status: 403})
})

test('reconcileSettings 回读短暂延迟重试成功，失败时清单不误勾受管文件同步', async t => {
  t.mock.method(globalThis, 'setTimeout', callback => { callback(); return 0 })
  const lagged = harness({
    issue: issue(), rulesets: [{...rulesetBody(), id: 7}],
    pvr: false, pvrReadbackLag: 1
  })
  let active = lagged.fetchMock
  t.mock.method(globalThis, 'fetch', (...args) => active(...args))
  const ok = await execute()
  assert.equal(ok.status, 'active')
  assert.equal(lagged.calls.filter(c => c.path === ROOT + '/private-vulnerability-reporting' && c.method === 'PUT').length, 1)
  assert.equal(lagged.calls.filter(c => c.path === ROOT + '/private-vulnerability-reporting' && c.method === 'GET').length, 3)

  const checklistBody = `${ISSUE_MARKER}\n# 治理接入：demo\n\n` +
    '<!-- tekal-governance:checklist -->\n' +
    '- [ ] 核对仓库身份\n' +
    '- [ ] 主分支 `main` 签名提交核验\n' +
    '- [ ] 仓库配置与安全基线\n' +
    '- [ ] 基线分支规则集 `Tekal main baseline`\n' +
    '- [ ] 受管文件同步（6 个受管文件）\n' +
    '- [ ] 必需检查规则集 `Tekal governance required checks`\n' +
    '<!-- /tekal-governance:checklist -->\n'
  const failed = harness({
    issue: issue(checklistBody), rulesets: [{...rulesetBody(), id: 7}],
    fileMatches: false, pvr: false, pvrReadbackFail: true
  })
  active = failed.fetchMock
  await assert.rejects(execute(), /私密漏洞报告未生效/)
  assert.match(failed.state.issueBody, /- \[ \] 仓库配置与安全基线/)
  assert.match(failed.state.issueBody, /- \[ \] 受管文件同步（6 个受管文件）/)
  assert.doesNotMatch(failed.state.issueBody, /- \[x\] 受管文件同步（6 个受管文件）/)
})
