import {evaluateRulesets} from '../core/index.ts'
import {RULESET_NAME,CHECKS_NAME as name,REPO_CHECKS_NAME,desiredRuleset} from '../core/policy.ts'
const context='tekal/governance'
const positive=(n:number)=>Number.isSafeInteger(n)&&n>0
const sha=(s:string)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
function need(ok:unknown,message:string):asserts ok {if(!ok) throw Error(message)}
export function numeric(value:string|undefined){
  need(value && /^[1-9]\d*$/.test(value) && positive(Number(value)),'缺少或无效的可信 App ID 或检查样例 ID')
  return Number(value)
}
function strict(rule:any){
  const p=rule?.parameters
  return p?.strict_required_status_checks_policy===true &&
    (p.do_not_enforce_on_create===undefined||p.do_not_enforce_on_create===false)
}
function normalizeCheckRule(rule:any):string|null{
  if(!rule||rule.type!=='required_status_checks'||!strict(rule)) return null
  const entries=rule.parameters?.required_status_checks
  if(!Array.isArray(entries)||!entries.length) return null
  const normalized:string[]=[]
  for(const e of entries){
    if(!e||typeof e.context!=='string'||!e.context.trim()||e.context!==e.context.trim()||!positive(e.integration_id)) return null
    normalized.push(JSON.stringify([e.context.toLowerCase(),e.context,e.integration_id]))
  }
  return JSON.stringify(normalized.sort())
}
function effectiveChecksMatch(effective:any[],expectedRulesets:any[]){
  const actual=effective.filter(r=>r.type==='required_status_checks')
  if(actual.length!==expectedRulesets.length) return false
  const actualKeys=actual.map(normalizeCheckRule)
  if(actualKeys.some(k=>k===null)) return false
  const expectedKeys=expectedRulesets.map(rs=>Array.isArray(rs?.rules)&&rs.rules.length===1?normalizeCheckRule(rs.rules[0]):null)
  if(expectedKeys.some(k=>k===null)) return false
  actualKeys.sort()
  expectedKeys.sort()
  return actualKeys.every((k,i)=>k===expectedKeys[i])
}
export function bound(rules:any[],app:number){
  const checks=rules.filter(r=>r.type==='required_status_checks')
  if(!positive(app)||!checks.length||checks.some(c=>!strict(c)||!Array.isArray(c.parameters?.required_status_checks)||!c.parameters.required_status_checks.length)) return false
  const entries=checks.flatMap(c=>c.parameters.required_status_checks)
  const seen=new Set<string>()
  for(const e of entries){
    if(!e||typeof e.context!=='string'||!e.context.trim()||e.context!==e.context.trim()||!positive(e.integration_id)) return false
    const key=e.context.toLowerCase()
    if(seen.has(key)) return false
    seen.add(key)
  }
  const gov=entries.filter(e=>e.context.toLowerCase()===context)
  return gov.length===1&&gov[0].context===context&&gov[0].integration_id===app
}
export async function inspectRules(root:string,app:number,get:(path:string)=>Promise<any>){
  const path=root+'/rulesets'
  const list=await get(path+'?includes_parents=true&per_page=100')
  need(Array.isArray(list),'规则集列表无效')
  const details:any[]=[]
  for(const row of list){
    need(positive(row?.id),'规则集编号无效')
    const detail=await get(path+'/'+row.id)
    need(detail?.id===row.id&&detail.name===row.name&&typeof detail.name==='string'&&
      typeof detail.target==='string'&&Array.isArray(detail.rules),'规则集详情不完整')
    need(['source','source_type','target'].every(k=>row[k]===undefined||detail[k]===undefined||row[k]===detail[k]),'规则集来源不一致')
    details.push({...detail,source:detail.source??row.source,source_type:detail.source_type??row.source_type})
  }
  const repo=root.slice('/repos/TekalApp/'.length)
  const baseline=details.filter(r=>r.name!==name)
  const base=evaluateRulesets(baseline,repo,app)
  const full=evaluateRulesets(details,repo,app)
  const effective=await get(root+'/rules/branches/main?per_page=100')
  need(Array.isArray(effective),'生效规则响应无效')
  const drift=[...base.drift]
  if(base.status!=='compliant') drift.push('baseline:'+base.status)
  const managed=baseline.find(r=>r.name===RULESET_NAME)
  if(!managed||managed.enforcement!=='active'||managed.source_type!=='Repository'||managed.source!==root.slice(7))
    drift.push('baseline:source-or-enforcement')
  for(const expected of desiredRuleset().rules as any[]){
    const matches=effective.filter(r=>r.type===expected.type)
    const rule=matches[0]
    if(matches.length!==1||Object.entries(expected.parameters??{}).some(([k,v])=>
      JSON.stringify(rule.parameters?.[k])!==JSON.stringify(v))) drift.push('rule:'+expected.type)
  }
  const baselineReady=drift.length===0
  for(const reason of full.drift) if(!drift.includes(reason)) drift.push(reason)
  const independent=details.find(r=>r.name===name)
  const repoChecks=details.find(r=>r.name===REPO_CHECKS_NAME)
  const expectedPending=repoChecks?[repoChecks]:[]
  const expectedActive=[independent,repoChecks].filter(Boolean)
  const hasGovEffective=effective.some(r=>r.type==='required_status_checks' &&
    Array.isArray(r.parameters?.required_status_checks) &&
    r.parameters.required_status_checks.some((e:any)=>typeof e?.context==='string' && e.context.toLowerCase()===context))
  const pending=!independent&&!hasGovEffective&&effectiveChecksMatch(effective,expectedPending)
  const active=!!independent&&full.status==='compliant'&&bound(effective,app)&&effectiveChecksMatch(effective,expectedActive)
  if(!pending&&!active) drift.push('rule:required_status_checks')
  return {drift,baselineReady,activation:pending?'pending':active?'active':'invalid',rulesetId:independent?.id}
}
type Options={
  id:number,root:string,app:number,main:string,apply:boolean,env:NodeJS.ProcessEnv,
  get:(path:string)=>Promise<any>,create:(body:unknown)=>Promise<any>
}
export async function activate({id,root,app,main,apply,env,get,create}:Options){

  const desired={
    name,target:'branch',enforcement:'active',bypass_actors:[],
    conditions:{ref_name:{include:['refs/heads/main'],exclude:[]}},
    rules:[{type:'required_status_checks',parameters:{
      strict_required_status_checks_policy:true,required_status_checks:[{context,integration_id:app}]
    }}]
  }
  async function find(){
    const r=await get(root)
    need(r?.id===id&&r.full_name===root.slice(7)&&r.owner?.login==='TekalApp'&&r.private===false&&
      r.visibility==='public'&&r.fork===false&&r.archived===false&&!r.disabled&&r.default_branch==='main'&&
      (await get(root+'/hash-algorithm')).hash_algorithm==='sha256'&&
      (await get(root+'/branches/main')).commit.sha===main,'仓库或 main 已变化')
    const state=await inspectRules(root,app,get)
    need(!state.drift.length,'基线或独立规则集异常，禁止覆盖')
    return state.rulesetId
  }
  async function signed(hash:string){
    need(sha(hash),'提交必须使用 SHA-256')
    const c=await get(root+'/commits/'+hash)
    need(c.sha===hash&&c.commit?.verification?.verified===true&&c.commit.verification.reason==='valid','提交签名未验证')
  }
  await signed(main)
  const existing=await find()
  if(existing) return {status:'active',rulesetId:existing}
  const success=numeric(env.TEKAL_SUCCESS_RUN_ID)
  const failure=numeric(env.TEKAL_FAILURE_RUN_ID)
  need(success!==failure,'正反样例不能相同')
  async function sample(runId:number,conclusion:string){
    const run=await get(root+'/check-runs/'+runId)
    need(run.id===runId&&run.app?.id===app&&run.name===context&&run.status==='completed'&&
      run.conclusion===conclusion&&sha(run.head_sha)&&run.head_sha!==main,'检查样例来源或结论不匹配')
    if(conclusion==='failure') need([
      '仅允许一条独立的 Refs 或 Closes 主 Issue 引用','无效 Issue 或类型',
      'Issue 仍受阻或依赖不可见','缺少有效的所有者验收凭据'
    ].includes(run.output?.summary),'反例须为明确的治理拒绝，不能是基础设施错误')
    const links=run.pull_requests?.filter((p:any)=>p.base?.repo?.id===id&&p.head?.repo?.id===id&&
      p.base.ref==='main'&&p.base.sha===main&&p.head.sha===run.head_sha&&positive(p.number))
    need(links?.length===1,'检查须唯一关联本仓 main PR')
    const p=await get(root+'/pulls/'+links[0].number)
    need(p.number===links[0].number&&p.base?.repo?.id===id&&p.head?.repo?.id===id&&
      p.base.ref==='main'&&p.base.sha===main&&p.head.sha===run.head_sha,'样例 PR 或基线已变化')
    await signed(run.head_sha)
    const latest=await get(root+'/commits/'+run.head_sha+'/check-runs?filter=latest&per_page=100')
    const checks=latest.check_runs.filter((c:any)=>c.app?.id===app&&c.name===context)
    need(checks.length===1&&checks[0].id===runId&&checks[0].status==='completed'&&checks[0].conclusion===conclusion,'检查已被替代')
    return run.head_sha
  }
  need(await sample(success,'success')!==await sample(failure,'failure'),'正反样例须使用不同提交')
  need(!await find(),'规则集已变化，请重新预演')
  if(!apply) return {status:'would-create',desired}
  const created=await create(desired)
  need(positive(created?.id)&&await find()===created.id,'创建后回读失败，请先审计')
  return {status:'created',rulesetId:created.id}
}
