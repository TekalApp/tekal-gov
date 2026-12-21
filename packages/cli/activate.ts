const context='tekal/governance'
const name='Tekal governance required checks'
const positive=(n:number)=>Number.isSafeInteger(n)&&n>0
const sha=(s:string)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
function need(ok:unknown,message:string):asserts ok {if(!ok) throw Error(message)}
export function numeric(value:string|undefined){
  need(value && /^[1-9]\d*$/.test(value) && positive(Number(value)),'缺少或无效的可信 App ID 或检查样例 ID')
  return Number(value)
}
function bindings(rules:any[]){
  return rules.filter(r=>r.type==='required_status_checks').flatMap(r=>r.parameters.required_status_checks)
    .filter(c=>c.context===context)
}
export function bound(rules:any[],app:number){
  const all=bindings(rules)
  return all.length>0 && all.every(c=>c.integration_id===app)
}
type Options={
  id:number,root:string,app:number,main:string,apply:boolean,env:NodeJS.ProcessEnv,
  get:(path:string)=>Promise<any>,create:(body:unknown)=>Promise<any>
}
export async function activate({id,root,app,main,apply,env,get,create}:Options){
  const path=root+'/rulesets'
  const effective=()=>get(root+'/rules/branches/main?per_page=100')
  const desired={
    name,target:'branch',enforcement:'active',bypass_actors:[],
    conditions:{ref_name:{include:['refs/heads/main'],exclude:[]}},
    rules:[{type:'required_status_checks',parameters:{
      strict_required_status_checks_policy:true,required_status_checks:[{context,integration_id:app}]
    }}]
  }
  async function find(){
    const list=await get(path+'?includes_parents=true&per_page=100')
    const matches=list.filter((r:any)=>r.name===name)
    need(matches.length<=1,'存在同名规则集冲突')
    if(!matches.length) return
    const row=matches[0]
    need(positive(row.id)&&row.source_type==='Repository'&&row.source===root.slice(7),'规则集来源不匹配')
    const actual=await get(path+'/'+row.id)
    const ref=actual.conditions?.ref_name
    need(actual.id===row.id&&actual.name===name&&actual.target==='branch'&&actual.enforcement==='active'&&
      Array.isArray(actual.bypass_actors)&&!actual.bypass_actors.length&&
      JSON.stringify(ref?.include)==='["refs/heads/main"]'&&JSON.stringify(ref.exclude)==='[]'&&
      actual.rules?.length===1&&bound(actual.rules,app)&&
      actual.rules[0].parameters.required_status_checks.length===1&&
      actual.rules[0].parameters.strict_required_status_checks_policy===true&&
      actual.rules[0].parameters.do_not_enforce_on_create!==true&&
      bound(await effective(),app),'独立规则集或实际绑定不符，禁止覆盖')
    return row.id as number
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
  const rules=await effective()
  need(!bindings(rules).length,'已有同名必需检查，禁止重复创建')
  need((await get(root)).id===id&&(await get(root+'/branches/main')).commit.sha===main,'仓库或 main 已变化')
  if(!apply) return {status:'would-create',desired}
  const created=await create(desired)
  need(positive(created?.id)&&await find()===created.id,'创建后回读失败，请先审计')
  return {status:'created',rulesetId:created.id}
}
