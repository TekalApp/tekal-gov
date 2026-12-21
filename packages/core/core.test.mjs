import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {Worker} from 'node:worker_threads'

registerHooks({resolve(specifier, context, next) {
  if (context.parentURL?.endsWith('/packages/core/index.ts') && specifier === './files.ts') {
    return {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export const files=repo=>globalThis.__coreFiles(repo)')}
  }
  if (context.parentURL?.endsWith('/packages/core/index.ts') && specifier === '../checks/index.ts') {
    return {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export const check=(...args)=>globalThis.__coreCheck(...args)')}
  }
  return next(specifier, context)
}})
globalThis.__coreFiles = () => ({'AGENTS.md': '治理入口\n'})
globalThis.__coreCheck = async () => ({passed: true, autoMerge: false})
const {reconcile} = await import('./index.ts')

const ORG = 'TekalApp', REPO = 'demo', ROOT = '/repos/TekalApp/demo'
const sha = char => char.repeat(64)
const BASE = sha('b'), TREE = sha('c'), ROOT_COMMIT = sha('d'), OLD_BLOB = sha('e'), NEW_TREE = sha('f'), HEAD = sha('1')
const m0 = {number:17,title:'M0',state:'open'}
const ISSUE_MARKER = '<!-- tekal-governance:onboarding:v1 -->'
const PR_MARKER = '<!-- tekal-governance:pull-request:v1 -->'
const desiredSettings = {allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false, allow_auto_merge: false}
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
const issue = (body = `${ISSUE_MARKER}\n接入\n`, extra = {}) => ({milestone:m0, number: 2, state: 'open', body, ...extra})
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
    milestones:[], issues: options.issue ? [issue()] : [], rulesets: options.rulesets || [], pulls: [],
    issueBody: options.issue?.body, rootVerified: options.rootVerified !== false,
    fileMatches: options.fileMatches !== false, treeTruncated: false, branch: null, ...options.state
  }
  const calls = []
  globalThis.__coreFiles = () => options.files || {'AGENTS.md': '治理入口\n'}
  async function fetchMock(url, init = {}) {
    const raw = pathOf(url)
    const path = raw.replace('/repos/' + state.repo.full_name, ROOT), method = init.method || 'GET'
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({path, method, body})
    const auto = /\/(git|pulls|contents)(\/|$)/.test(path)
    assert.equal(init.headers.Authorization, 'Bearer ' + (auto ? 'auto-test-value' : 'gov-test-value'))
    if (options.deny === path) return json({},403)
    if (raw === '/repos/TekalApp/tekal-gov/issues/1' && method === 'GET') return json(issue('初始化',{number:1,state:'closed'}))
    if (path === ROOT + '/contents/README.md' && method === 'PUT') {
      assert.equal(body.branch,'main')
      assert.equal(body.content,b64('# demo\n'))
      state.main = {object:{sha:ROOT_COMMIT}}
      return json({commit:{sha:ROOT_COMMIT}},201)
    }
    if (path === ROOT + '/vulnerability-alerts') {
      if (method === 'PUT') state.alerts = true
      return state.alerts === false ? json({message:'Vulnerability alerts are disabled.'},404) : new Response(null,{status:204})
    }
    if (path === ROOT + '/automated-security-fixes') {
      if (method === 'PUT') state.fixes = true
      return json({enabled:state.fixes !== false,paused:false})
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
    if (path === `${ROOT}/issues` && method === 'GET') return json(state.issues)
    if (path === `${ROOT}/issues` && method === 'POST') {
      const created = issue(body.body,{milestone:state.milestones.find(m=>m.number===body.milestone)})
      state.issues.push(created)
      return json(created)
    }
    if (path === `${ROOT}/issues/2` && method === 'PATCH') {
      if (body.milestone) {
        state.issues[0].milestone = state.milestones.find(m=>m.number===body.milestone)
        return json(state.issues[0])
      }
      state.issueBody = body.body
      const current = state.issues.find(item => item.number === 2)
      if (current) current.body = body.body
      else if (body.state) state.issues.push(issue(state.issueBody, {state: body.state}))
      return json({milestone:m0, number: 2, state: 'open', body: state.issueBody || ''})
    }
    if (path === `${ROOT}/rulesets` && method === 'GET') return json(state.rulesets.map(({id,name,target,enforcement})=>({id,name,target,enforcement})))
    if (path === `${ROOT}/rulesets` && method === 'POST') {
      const created = {...body, id: 7}
      state.rulesets.push(created)
      return json(created)
    }
    if (path.startsWith(ROOT + '/rulesets/') && method === 'GET') return json(state.rulesets.find(item => item.id === Number(path.split("/").pop())))
    if (path === `${ROOT}/git/commits` && method === 'POST') {
      const created = body.parents ? HEAD : ROOT_COMMIT
      return json({sha: created})
    }
    if (path === `${ROOT}/git/commits/${BASE}` && method === 'GET') return json(commit())
    if (path === `${ROOT}/git/commits/${ROOT_COMMIT}` && method === 'GET') {
      return json(commit({sha: ROOT_COMMIT, tree: {sha: TREE}, parents: [],
        message: 'chore(governance): 初始化仓库', verification: {verified: state.rootVerified}}))
    }
    if (path === `${ROOT}/git/commits/${HEAD}` && method === 'GET') {
      return json(commit({sha: HEAD, tree: {sha: NEW_TREE}, parents: [{sha: state.main?.object?.sha || ROOT_COMMIT}],
        message: 'chore(governance): 同步受管文件', verification: {verified: true}}))
    }
    if (path === `${ROOT}/git/trees` && method === 'POST') {
      return json({sha: body.base_tree ? NEW_TREE : TREE, truncated: false, tree: []})
    }
    if (path === `${ROOT}/git/trees/${TREE}` && method === 'GET') {
      const tree = state.fileMatches ? [{path: 'AGENTS.md', mode: '100644', type: 'blob', sha: OLD_BLOB}] : []
      return json({sha: TREE, truncated: state.treeTruncated, tree})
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
    if (path === `${ROOT}/pulls` && method === 'GET') return json(state.pulls)
    if (path === `${ROOT}/pulls` && method === 'POST') {
      const created = {number: 3, state: 'open', body: body.body, html_url: 'https://example.test/pr/3',
        base: {ref: 'main'}, head: {ref: body.head, sha: HEAD, repo: {id: 5}}}
      state.pulls.push(created)
      return json(created)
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
  assert.deepEqual(received, [REPO, 'gov-test-value', 'auto-test-value', 8, event])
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
  const first = await reconcile(REPO, 'gov-test-value', 'auto-test-value', {})
  const writesAfterFirst = h.calls.filter(call => call.method !== 'GET').length
  const second = await reconcile(REPO, 'gov-test-value', 'auto-test-value', {})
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

test('空仓签名根提交、规则集回读与受管 PR 幂等', async t => {
  const h = harness({empty: true, fileMatches: false,
    repo: {size: 0, allow_auto_merge: true}, state: {main: null}})
  t.mock.method(globalThis, 'fetch', h.fetchMock)
  const first = await reconcile(REPO, 'gov-test-value', 'auto-test-value', {repository: {id: 5, full_name: `${ORG}/${REPO}`}})
  assert.equal(first.rootCommit, ROOT_COMMIT)
  assert.equal(first.ruleset.status, 'created-and-verified')
  assert.equal(first.pullRequest.state, 'created')
  assert.equal(first.requiredChecksActivated, false)
  assert.equal(first.autoMerge, false)
  const commits = h.calls.filter(call => call.path === `${ROOT}/git/commits` && call.method === 'POST')
  assert.equal(commits.length, 1)
  assert.equal(h.calls.filter(c=>c.path.endsWith('/contents/README.md')).length,1)
  assert.deepEqual(Object.keys(commits[0].body).sort(), ['message', 'parents', 'tree'])
  const createdRuleset = h.calls.find(call => call.path === `${ROOT}/rulesets` && call.method === 'POST')
  assert(!JSON.stringify(createdRuleset.body).includes('required_status_checks'))
  const createdPull = h.calls.find(call => call.path === `${ROOT}/pulls` && call.method === 'POST')
  assert.equal(createdPull.body.base, 'main')
  assert.equal(createdPull.body.draft, false)
  assert.match(createdPull.body.body, /^Refs #2$/m)
  assert(!h.calls.some(call => call.path.endsWith('/merge')))

  const second = await reconcile(REPO, 'gov-test-value', 'auto-test-value', {})
  assert.equal(second.issueCreated, false)
  assert.equal(second.pullRequest.state, 'existing')
  const count = (path, method) => h.calls.filter(call => call.path === path && call.method === method).length
  assert.equal(count(`${ROOT}/issues`, 'POST'), 1)
  assert.equal(count(`${ROOT}/rulesets`, 'POST'), 1)
  assert.equal(count(`${ROOT}/pulls`, 'POST'), 1)
  assert.equal(count(`${ROOT}/git/commits`, 'POST'), 1)
  assert.equal(count(`${ROOT}/git/refs`, 'POST'), 1)
})

test('根提交未 verified 时停止后续规则和 PR 写入', async t => {
  const h = harness({empty: true, rootVerified: false, issue: issue(),
    repo: {size: 0}, state: {main: null}})
  t.mock.method(globalThis, 'fetch', h.fetchMock)
  await assert.rejects(reconcile(REPO, 'gov-test-value', 'auto-test-value', {}), /签名/)
  assert.equal(h.calls.filter(call => call.path === `${ROOT}/git/refs` && call.method === 'POST').length, 0)
  assert.equal(h.calls.filter(call => call.path === `${ROOT}/rulesets` && call.method === 'POST').length, 0)
  assert.equal(h.calls.filter(call => call.path === `${ROOT}/pulls` && call.method === 'POST').length, 0)
  assert.match(h.state.issueBody, /"status": "failed"/)
  await assert.rejects(reconcile(REPO,'gov-test-value','auto-test-value',{}), /签名/)
  assert.equal(h.calls.filter(c=>c.path.endsWith('/contents/README.md')).length,1)
})

test('非法受管路径和不完整文件树在写入前停止', async t => {
  const invalid = harness({files: {'../escape': 'x'}})
  t.mock.method(globalThis, 'fetch', invalid.fetchMock)
  await assert.rejects(reconcile(REPO, 'gov-test-value', 'auto-test-value', {}), /受管文件/)
  assert.equal(invalid.calls.filter(call => call.method !== 'GET').length, 0)

  const truncated = harness({issue: issue(), state: {treeTruncated: true}})
  t.mock.method(globalThis, 'fetch', truncated.fetchMock)
  await assert.rejects(reconcile(REPO, 'gov-test-value', 'auto-test-value', {}), /文件树不完整/)
  assert.equal(truncated.calls.filter(call => call.path === `${ROOT}/pulls` && call.method === 'POST').length, 0)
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

const execute = (repo = REPO) => reconcile(repo,'gov-test-value','auto-test-value',{})
test('三仓只引用共享 Task，规则列表缺少条件时读取详情，不重复创建',async t=>{
  for (const name of ['tekal-app','.github','tekal-gov']) {
    const rule = {...rulesetBody(),id:7}
    rule.conditions.ref_name = {exclude:[],include:['refs/heads/main']}
    const h = harness({repo:{full_name:ORG+'/'+name},rulesets:[rule],fileMatches:false})
    const mock = t.mock.method(globalThis,'fetch',h.fetchMock)
    const result = await execute(name)
    assert.equal(result.ruleset.status,'existing-and-verified')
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
  const h = harness({state:{milestones:[m0],issues:[issue(undefined,{milestone:null})]}})
  t.mock.method(globalThis,'fetch',h.fetchMock)
  await execute()
  await execute()
  assert.equal(h.state.issues[0].milestone.number,17)
  assert.equal(h.calls.filter(c=>c.body?.milestone).length,1)
  assert(!h.calls.some(c=>c.method==='POST' && /milestones|issues/.test(c.path)))
})

test('关闭的 M0 不重开、不重复创建',async t=>{
  const h = harness({state:{milestones:[{...m0,state:'closed'}]}})
  t.mock.method(globalThis,'fetch',h.fetchMock)
  await assert.rejects(execute(),/M0 已关闭/)
  assert(h.calls.every(c=>c.method==='GET'))
})

test('双规则仅接受可信 App 的独立严格检查，仍严格核验主基线',async t=>{
  const old = process.env.TEKAL_GOVERNANCE_APP_ID
  t.after(()=>{
    if (old === undefined) delete process.env.TEKAL_GOVERNANCE_APP_ID
    else process.env.TEKAL_GOVERNANCE_APP_ID = old
  })
  const h = harness({issue:issue()})
  t.mock.method(globalThis,'fetch',h.fetchMock)
  const run = async (change, expected=false)=>{
    const base = {...rulesetBody(),id:7}
    const params = {strict_required_status_checks_policy:true,
      required_status_checks:[{context:'tekal/governance',integration_id:123}]}
    const checks = {...rulesetBody(),id:8,name:'Tekal governance required checks',
      source_type:'Repository',source:'TekalApp/demo',rules:[{type:'required_status_checks',parameters:params}]}
    h.state.rulesets = [checks,base]
    change(checks,params,base)
    const result = await execute()
    assert.equal(result.ruleset.status,expected?'existing-and-verified':'existing-protection-preserved',String(change))
    assert.equal(result.drift.includes('existing-main-protection-not-managed'),!expected)
    assert.equal(result.requiredChecksActivated,false)
  }
  delete process.env.TEKAL_GOVERNANCE_APP_ID
  await run(()=>{})
  process.env.TEKAL_GOVERNANCE_APP_ID = '123'
  await run(()=>{},true)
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
