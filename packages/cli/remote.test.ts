import test from 'node:test'
import assert from 'node:assert/strict'
import {remote} from './remote.ts'
import {desiredRuleset,CHECKS_NAME} from '../core/policy.ts'
import {files} from '../core/files.ts'
const repo='sample'
const target={id:42,owner:{login:'TekalApp'},archived:false,fork:false,allow_auto_merge:false,full_name:'TekalApp/sample',private:false,visibility:'public',default_branch:'main',
  has_issues:true,allow_squash_merge:true,allow_merge_commit:false,allow_rebase_merge:false}
const source={source_type:'Repository',source:'TekalApp/sample'}
const baseline={...desiredRuleset(),...source,id:1} as any
const active={id:88,...source,name:CHECKS_NAME,enforcement:'active',target:'branch',conditions:baseline.conditions,
  bypass_actors:[],rules:[{type:'required_status_checks',parameters:{
    strict_required_status_checks_policy:true,required_status_checks:[{context:'tekal/governance',integration_id:12}]
  }}]}
function mock(){
  const state={writes:0,reads:0,count:1,drift:false}
  const env:NodeJS.ProcessEnv={TEKAL_GOVERNANCE_APP_ID:'12',TEKAL_GOVERNANCE_TOKEN:'ghs_mock1',TEKAL_AUTOMATION_TOKEN:'ghs_mock2'}
  const request:typeof fetch=async(url,init)=>{
    state.reads++
    assert.equal(init?.method,'GET')
    assert.equal(init.redirect,'error')
    const u=new URL(String(url))
    assert.equal(u.origin,'https://api.github.com')
    if(u.pathname==='/installation/repositories') return Response.json({total_count:state.count,repositories:[target]})
    const path=u.pathname.slice('/repos/TekalApp/sample'.length)
    if(!path) return Response.json(target)
    if(path==='/hash-algorithm') return Response.json({hash_algorithm:'sha256'})
    if(path==='/rulesets') return Response.json([baseline,active])
    if(path==='/rulesets/1') return Response.json(baseline)
    if(path==='/rulesets/88') return Response.json(active)
    if(path==='/branches/main') return Response.json({commit:{sha:'a'.repeat(64)}})
    if(path.startsWith('/contents/')){
      assert.equal(u.searchParams.get('ref'),'a'.repeat(64))
      const value=files(repo)[path.slice(10)]
      return Response.json({type:'file',encoding:'base64',content:Buffer.from(state.drift?'other':value).toString('base64')})
    }
    assert.equal(path,'/rules/branches/main')
    return Response.json([...baseline.rules,...active.rules])
  }
  async function apply(name:string,g:string,a:string,event:Record<string,unknown>,options:{governanceAppId?:number}){
    assert.deepEqual(options,env.TEKAL_GOVERNANCE_APP_ID?{governanceAppId:12}:{})
    state.writes++
    assert.equal(name,repo)
    assert.equal(g,env.TEKAL_GOVERNANCE_TOKEN)
    assert.equal(a,env.TEKAL_AUTOMATION_TOKEN)
    assert.deepEqual(event.repository,target)
    return {sensitive:g}
  }
  return {state,env,request,apply}
}
const args=(cmd:string,...options:string[])=>[cmd,'--repo',repo,...options]
test('只读命令与默认预演不需要自动化令牌',async()=>{
  const io=mock()
  delete io.env.TEKAL_AUTOMATION_TOKEN
  for(const cmd of ['plan','audit','verify','provision','upgrade']){
    const result=await remote(args(cmd),io)
    assert.ok('ok' in result && result.ok)
  }
  io.state.drift=true
  const result=await remote(args('verify'),io)
  assert.ok('failed' in result && result.failed && result.drift.includes('conflict:AGENTS.md'))
  assert.equal(io.state.writes,0)
})
test('拒绝歧义、跨仓、通用令牌与越权',async()=>{
  const io=mock()
  for(const argv of [args('plan','--apply'),args('audit','--apply'),args('verify','--apply'),
    args('upgrade','--dry-run','--apply'),['provision','--repo','../other','--apply']])
    await assert.rejects(remote(argv,io))
  assert.equal(io.state.reads,0)
  io.state.count=2
  await assert.rejects(remote(args('upgrade','--apply'),io))
  io.env.GITHUB_TOKEN='ghs_mock'
  delete io.env.TEKAL_GOVERNANCE_TOKEN
  await assert.rejects(remote(args('plan'),io))
  assert.equal(io.state.writes,0)
})
test('仅显式执行一次，过滤返回值及异常',async()=>{
  const io=mock()
  for(const cmd of ['provision','upgrade']){
    const result=await remote(args(cmd,'--apply'),io)
    assert.ok(!JSON.stringify(result).includes('ghs_'))
  }
  assert.equal(io.state.writes,2)
  await assert.rejects(remote(args('upgrade','--apply'),{...io,apply:async()=>{throw Error('sensitive')}}),/^Error: 治理执行失败/)
})
test('写入预检拒绝跨域重定向，自动化令牌仅用于安装范围查询',async()=>{
  const io=mock()
  const original=io.request
  const calls:string[]=[]
  io.request=async(url,init)=>{
    const u=new URL(String(url))
    calls.push(u.origin)
    assert.equal(init?.redirect,'error')
    if(new Headers(init?.headers).get('Authorization')==='Bearer '+io.env.TEKAL_AUTOMATION_TOKEN){
      assert.equal(u.pathname,'/installation/repositories')
      return Response.redirect('https://example.invalid/',307)
    }
    return original(url,init)
  }
  await assert.rejects(remote(args('provision','--apply'),io))
  assert.deepEqual(calls,Array(4).fill('https://api.github.com'))
  assert.equal(io.state.writes,0)
})
test('检查绑定必须全部匹配可信 ID',async()=>{
  const io=mock()
  io.env.TEKAL_GOVERNANCE_APP_ID='13'
  const result=await remote(args('verify'),io)
  assert.ok('failed' in result && result.failed)
  delete io.env.TEKAL_GOVERNANCE_APP_ID
  await assert.rejects(remote(args('verify'),io))
  const {bound}=await import('./activate.ts')
  assert.equal(bound([{type:'required_status_checks',parameters:{required_status_checks:
    [12,13].map(integration_id=>({context:'tekal/governance',integration_id}))}}],12),false)
})
function activation(fault=''){
  const io=mock()
  const original=io.request
  delete io.env.TEKAL_AUTOMATION_TOKEN
  Object.assign(io.env,{TEKAL_SUCCESS_RUN_ID:'51',TEKAL_FAILURE_RUN_ID:'52'})
  const main='a'.repeat(64)
  let detail:any
  const run=(n:number)=>{
    const head_sha=(n===51?'b':'c').repeat(64)
    const base={repo:{id:42},sha:main,ref:'main'}
    const head={repo:{id:fault==='fork'?99:42},sha:head_sha}
    return {id:n,head_sha,name:'tekal/governance',app:{id:fault==='app'?88:12},
      conclusion:n===51||fault==='positive'?'success':'failure',status:'completed',
      output:{summary:fault==='infra'?'GitHub 数据无效':'无效 Issue 或类型'},
      pull_requests:[{number:n,base,head}]}
  }
  io.request=async(url,init)=>{
    const u=new URL(String(url))
    assert.equal(u.origin,'https://api.github.com')
    assert.equal(init?.redirect,'error')
    const path=u.pathname.slice('/repos/TekalApp/sample'.length)
    const reply=Response.json.bind(Response)
    if(init?.method==='POST'){
      assert.equal(path,'/rulesets')
      io.state.writes++
      detail={...JSON.parse(String(init.body)),id:88,source:'TekalApp/sample',source_type:'Repository'}
      assert.deepEqual(detail.rules,[{type:'required_status_checks',parameters:{
        strict_required_status_checks_policy:true,required_status_checks:[{context:'tekal/governance',integration_id:12}]
      }}])
      return reply(detail,{status:201})
    }
    assert.equal(init?.method,'GET')
    if(path==='/rulesets') return reply([baseline,...(detail?[detail]:[])])
    if(path==='/rulesets/88') return reply(fault==='readback'?{...detail,enforcement:'disabled'}:detail)
    if(path==='/rules/branches/main'){
      const rules=await (await original(url,init)).json() as any[]
      return reply([...rules.slice(0,-1),...(detail?.rules??[])])
    }
    if(path.startsWith('/check-runs/')) return reply(run(Number(path.split('/').pop())))
    if(path.startsWith('/pulls/')) return reply(run(Number(path.split('/').pop())).pull_requests[0])
    if(path.startsWith('/commits/')){
      const hash=path.split('/')[2]
      if(path.endsWith('/check-runs')) return reply({check_runs:[run(fault==='stale'?53:hash[0]==='b'?51:52)]})
      return reply({sha:hash,commit:{verification:{verified:fault!=='unsigned',reason:'valid'}}})
    }
    return original(url,init)
  }
  return io
}
test('第二阶段默认只读，独立创建并回读，重复执行不写',async()=>{
  const io=activation()
  const result=await remote(args('activate'),io)
  assert.ok('status' in result&&result.status==='would-create')
  assert.equal(io.state.writes,0)
  for(const expected of ['created','active']){
    const r=await remote(args('activate','--apply'),io)
    assert.ok('status' in r&&r.status===expected)
    assert.equal(io.state.writes,1)
  }
})
test('拒绝错误来源、反例、签名、过期结果与回读偏差',async()=>{
  for(const fault of ['app','fork','positive','infra','unsigned','stale','readback']){
    const io=activation(fault)
    await assert.rejects(remote(args('activate','--apply'),io))
    assert.equal(io.state.writes,fault==='readback'?1:0)
  }
})

function replaceResponse(io:ReturnType<typeof mock>,path:string,change:(value:any)=>any){
  const original=io.request
  io.request=async(url,init)=>{
    const res=await original(url,init)
    if(new URL(String(url)).pathname!=='/repos/TekalApp/sample'+path) return res
    const replacement=change(await res.json())
    return replacement instanceof Response?replacement:Response.json(replacement)
  }
}
test('#6 基线可用但未激活时，审计区分阶段，最终验证不通过',async()=>{
  const io=activation()
  const audit=await remote(args('audit'),io)
  assert.ok('baselineReady' in audit&&audit.baselineReady&&audit.activation==='pending'&&!audit.failed)
  const verify=await remote(args('verify'),io)
  assert.ok('failed' in verify&&verify.failed&&verify.activation==='pending')
  assert.equal(io.state.writes,0)
})
test('#6 托管文件保留合法扩展并区分更新和冲突',async()=>{
  const io=mock()
  const file=(text:string)=>({type:'file',encoding:'base64',content:Buffer.from(text).toString('base64')})
  replaceResponse(io,'/contents/.gitignore',()=>file('dist/\n'+files(repo)['.gitignore']))
  replaceResponse(io,'/contents/.claude/settings.json',()=>file(JSON.stringify({custom:true,attribution:{commit:'',pr:''}})))
  const first=await remote(args('verify'),io)
  assert.ok('ok' in first&&first.ok)
  replaceResponse(io,'/contents/.gitignore',()=>file('dist/\n'))
  replaceResponse(io,'/contents/.claude/settings.json',()=>file('{'))
  replaceResponse(io,'/contents/AGENTS.md',()=>new Response(null,{status:404}))
  const second=await remote(args('verify'),io)
  assert.ok('failed' in second&&second.failed)
  assert.deepEqual(second.drift.sort(),['conflict:.claude/settings.json','create:AGENTS.md','update:.gitignore'])
})
test('#6 规则详情和生效规则分别检查审批、绑定和严格模式',async()=>{
  for(const effective of [false,true]){
    for(const field of ['required_approving_review_count','require_last_push_approval','dismiss_stale_reviews_on_push',
      'strict_required_status_checks_policy','do_not_enforce_on_create','integration_id']){
      const pr=field.includes('approv')||field.includes('reviews')
      const io=mock()
      replaceResponse(io,effective?'/rules/branches/main':pr?'/rulesets/1':'/rulesets/88',data=>{
        const rule=(effective?data:data.rules).find((r:any)=>r.type===(pr?'pull_request':'required_status_checks'))
        if(field==='integration_id') rule.parameters.required_status_checks[0].integration_id=33
        else rule.parameters[field]=field==='required_approving_review_count'?1:!rule.parameters[field]
        return data
      })
      const result=await remote(args('verify'),io)
      assert.ok('failed' in result&&result.failed,field)
      await assert.rejects(remote(args('activate','--apply'),io))
      assert.equal(io.state.writes,0)
    }
  }
})
test('#6 重定向、公有仓资格及 SHA-256 校验在所有写入前执行',async()=>{
  for(const cmd of ['audit','provision','upgrade','activate']){
    for(const fault of ['private','fork','owner','redirect','sha1','unknown']){
      const io=mock()
      if(fault==='sha1'||fault==='unknown') replaceResponse(io,'/hash-algorithm',()=>({hash_algorithm:fault}))
      else replaceResponse(io,'',r=>{
        if(fault==='redirect') return Object.defineProperty(Response.json(r),'redirected',{value:true})
        if(fault==='owner') r.owner.login='Other'
        else r[fault]=true
        return r
      })
      await assert.rejects(remote(args(cmd,...(cmd==='audit'?[]:['--apply'])),io))
      assert.equal(io.state.writes,0)
    }
  }
})
test('#6 激活前回读拒绝可见性变更，应用 ID 可按需传递给核心',async()=>{
  const io=activation()
  let reads=0
  replaceResponse(io,'',r=>++reads===1?r:{...r,visibility:'private'})
  await assert.rejects(remote(args('activate','--apply'),io))
  assert.equal(io.state.writes,0)
  const first=mock()
  delete first.env.TEKAL_GOVERNANCE_APP_ID
  await remote(args('provision','--apply'),first)
  first.env.TEKAL_GOVERNANCE_APP_ID='0'
  await assert.rejects(remote(args('upgrade','--apply'),first))
  assert.equal(first.state.writes,1)
})
test('#27 allow_auto_merge: true 不计为漂移，其他仓库设置漂移仍严格检出',async()=>{
  const ro=mock()
  replaceResponse(ro,'',r=>({...r,allow_auto_merge:true}))
  for(const cmd of ['audit','verify']){
    const result=await remote(args(cmd),ro)
    assert.ok('ok' in result && result.ok && !result.failed)
    assert.deepEqual(result.drift,[])
  }
  assert.equal(ro.state.writes,0)
  const act=activation()
  replaceResponse(act,'',r=>({...r,allow_auto_merge:true}))
  const dry=await remote(args('activate'),act)
  assert.ok('status' in dry && dry.status==='would-create')
  assert.equal(act.state.writes,0)
  const applied=await remote(args('activate','--apply'),act)
  assert.ok('status' in applied && applied.status==='created')
  assert.equal(act.state.writes,1)
  const second=await remote(args('activate','--apply'),act)
  assert.ok('status' in second && second.status==='active')
  assert.equal(act.state.writes,1)
  const drifts:[string,unknown][]=[
    ['allow_merge_commit',true],
    ['allow_rebase_merge',true],
    ['allow_squash_merge',false],
    ['has_issues',false],
    ['default_branch','develop'],
  ]
  for(const [key,value] of drifts){
    const io=mock()
    replaceResponse(io,'',r=>({...r,[key]:value}))
    for(const cmd of ['audit','verify']){
      const result=await remote(args(cmd),io)
      assert.ok('failed' in result && result.failed && !result.ok,key)
      assert.ok(result.drift.includes(key),`${cmd}:${key}`)
    }
    await assert.rejects(remote(args('activate'),io),/基线存在偏差/)
    await assert.rejects(remote(args('activate','--apply'),io),/基线存在偏差/)
    assert.equal(io.state.writes,0)
  }
})

test('bound 与 inspectRules 兼容仓库加严型 CI 必需检查并拒绝重复或非严格配置',async()=>{
  const {bound,inspectRules}=await import('./activate.ts')
  const govRule={type:'required_status_checks',parameters:{
    strict_required_status_checks_policy:true,
    required_status_checks:[{context:'tekal/governance',integration_id:12}]
  }}
  const ciRule={type:'required_status_checks',parameters:{
    strict_required_status_checks_policy:true,
    required_status_checks:[{context:'Node.js 24 检查',integration_id:15368}]
  }}
  assert.equal(bound([govRule,ciRule],12),true)
  assert.equal(bound([govRule,{...ciRule,parameters:{...ciRule.parameters,strict_required_status_checks_policy:false}}],12),false)
  assert.equal(bound([govRule,{...ciRule,parameters:{...ciRule.parameters,required_status_checks:[{context:'Node.js 24 检查',integration_id:null}]}}],12),false)
  assert.equal(bound([govRule,{...ciRule,parameters:{...ciRule.parameters,required_status_checks:[{context:'tekal/governance',integration_id:12}]}}],12),false)
  assert.equal(bound([govRule,{...ciRule,parameters:{...ciRule.parameters,required_status_checks:[{context:'Tekal/Governance',integration_id:15368}]}}],12),false)
  assert.equal(bound([govRule,{...ciRule,parameters:{...ciRule.parameters,required_status_checks:[{context:' Node.js 24 检查 ',integration_id:15368}]}}],12),false)
  assert.equal(bound([govRule,{...ciRule,parameters:{...ciRule.parameters,required_status_checks:[
    {context:'Node.js 24 检查',integration_id:15368},
    {context:'node.js 24 检查',integration_id:15368}
  ]}}],12),false)
  assert.equal(bound([ciRule],12),false)

  const repoChecks={
    id:99,name:'Tekal repository required checks',target:'branch',enforcement:'active',
    bypass_actors:[],source:'TekalApp/sample',source_type:'Repository',
    conditions:{ref_name:{include:['refs/heads/main'],exclude:[]}},rules:[ciRule]
  }
  const govChecks={
    id:88,name:'Tekal governance required checks',target:'branch',enforcement:'active',
    bypass_actors:[],source:'TekalApp/sample',source_type:'Repository',
    conditions:{ref_name:{include:['refs/heads/main'],exclude:[]}},rules:[govRule]
  }
  const makeGet=(withGov:boolean)=>async(path:string)=>{
    if(path.endsWith('/rulesets?includes_parents=true&per_page=100')) return withGov?[baseline,govChecks,repoChecks]:[baseline,repoChecks]
    if(path.endsWith('/rulesets/1')) return baseline
    if(path.endsWith('/rulesets/88')) return govChecks
    if(path.endsWith('/rulesets/99')) return repoChecks
    if(path.endsWith('/rules/branches/main?per_page=100')) return [...baseline.rules,...(withGov?[govRule]:[]),ciRule]
    throw Error(path)
  }
  const pending=await inspectRules('/repos/TekalApp/sample',12,makeGet(false))
  assert.equal(pending.baselineReady,true)
  assert.equal(pending.activation,'pending')
  assert.deepEqual(pending.drift,[])
  const active=await inspectRules('/repos/TekalApp/sample',12,makeGet(true))
  assert.equal(active.baselineReady,true)
  assert.equal(active.activation,'active')
  assert.deepEqual(active.drift,[])

  const legacyRule={type:'required_status_checks',parameters:{
    strict_required_status_checks_policy:false,
    required_status_checks:[{context:'legacy/ci',integration_id:null}]
  }}
  const extraStrictRule={type:'required_status_checks',parameters:{
    strict_required_status_checks_policy:true,
    required_status_checks:[{context:'extra/ci',integration_id:15368}]
  }}
  const makeCustomGet=(details:any[],effectiveChecks:any[])=>async(path:string)=>{
    if(path.endsWith('/rulesets?includes_parents=true&per_page=100')) return details
    if(path.endsWith('/rulesets/1')) return baseline
    if(path.endsWith('/rulesets/88')) return govChecks
    if(path.endsWith('/rulesets/99')) return repoChecks
    if(path.endsWith('/rules/branches/main?per_page=100')) return [...baseline.rules,...effectiveChecks]
    throw Error(path)
  }
  // !independent with no REPO_CHECKS_NAME but legacy/undeclared effective required_status_checks must fail.
  for(const badEffective of [legacyRule,extraStrictRule]){
    const res=await inspectRules('/repos/TekalApp/sample',12,makeCustomGet([baseline],[badEffective]))
    assert.equal(res.activation,'invalid')
    assert.ok(res.drift.includes('rule:required_status_checks'))
  }
  // !independent with REPO_CHECKS_NAME but mismatched effective checks (extra or missing) must fail.
  for(const badEffective of [[],[ciRule,extraStrictRule]]){
    const res=await inspectRules('/repos/TekalApp/sample',12,makeCustomGet([baseline,repoChecks],badEffective))
    assert.equal(res.activation,'invalid')
    assert.ok(res.drift.includes('rule:required_status_checks'))
  }
  // active with an undeclared extra strict check on effective rules must fail.
  const activeWithExtra=await inspectRules('/repos/TekalApp/sample',12,makeCustomGet([baseline,govChecks,repoChecks],[govRule,ciRule,extraStrictRule]))
  assert.equal(activeWithExtra.activation,'invalid')
  assert.ok(activeWithExtra.drift.includes('rule:required_status_checks'))
})
