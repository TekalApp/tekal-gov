import {activate,bound,numeric} from './activate.ts'
import {files} from '../core/files.ts'

type Runtime = {
  env:NodeJS.ProcessEnv
  request:typeof fetch
  apply:(repo:string,gov:string,auto:string,event:Record<string,unknown>)=>Promise<unknown>
}
const runtime:Runtime={
  env:process.env,
  request:fetch,
  apply:async (...args)=>(await import('../core/index.ts')).reconcile(...args)
}
function requireThat(ok:unknown,msg:string):asserts ok {
  if(!ok) throw Error(msg)
}
export async function remote(args:string[],io:Runtime=runtime){
  const [command,flag,repo,mode]=args
  const stage2=command==='activate'
  const writable=stage2||['provision','upgrade'].includes(command)
  requireThat((writable||['plan','audit','verify'].includes(command)) &&
    flag==='--repo' && repo && /^[a-z0-9_.-]{1,100}$/i.test(repo) && !['.','..'].includes(repo)
    && args.length<=4 && (mode===undefined||mode==='--dry-run'||(writable&&mode==='--apply')),
    '远端命令格式错误或不允许写入')
  const apply=mode==='--apply'
  const gov=io.env.TEKAL_GOVERNANCE_TOKEN
  const auto=apply&&!stage2?io.env.TEKAL_AUTOMATION_TOKEN:undefined
  requireThat(gov && /^ghs_\S+$/.test(gov),'需要治理应用安装令牌')
  if(apply&&!stage2) requireThat(auto && /^ghs_\S+$/.test(auto) && auto!==gov,'需要独立自动化应用安装令牌')
  const root='/repos/TekalApp/'+repo
  async function get(path:string,token=gov,optional=false):Promise<any>{
    try{
      const response=await io.request('https://api.github.com'+path,{
        method:'GET',redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','User-Agent':'Tekal-CLI'}
      })
      if(optional && response.status===404) return null
      if(!response.ok||response.headers.get('link')?.includes('rel="next"')) throw Error()
      return await response.json()
    }catch{throw Error('读取远端失败或结果不完整')}
  }
  async function scope(token:string){
    const list=await get('/installation/repositories?per_page=2',token)
    const r=list.repositories?.[0]
    requireThat(list.total_count===1 && list.repositories.length===1 && r?.full_name==='TekalApp/'+repo &&
      r.private===false && Number.isSafeInteger(r.id) && r.id>0,'安装令牌必须仅授权目标公开仓库')
    return r.id
  }
  const id=await scope(gov)
  const r=await get(root)
  requireThat(r.id===id && r.full_name==='TekalApp/'+repo && r.visibility==='public' &&
    r.private===false && !r.archived && !r.disabled,'仓库身份或状态不符合要求')
  const info={command,repo,id,apply}
  if(apply && auto){
    requireThat(await scope(auto)===id,'两个应用的仓库授权不一致')
    let report:any
    try{report=await io.apply(repo,gov,auto,{action:command,repository:r})}
    catch(e:any){throw Error(e?.code==='ERR_MODULE_NOT_FOUND'?'治理核心模块缺失':'治理执行失败，重新审计后再试')}
    requireThat(!report?.skipped && report?.status!=='failed','治理核心跳过或执行失败')
    const status=['needs-review','pending-live-validation'].includes(report?.status)?report.status:'reconcile-returned'
    const issue=Number.isSafeInteger(report?.issue)?report.issue:undefined
    return {...info,status,issue}
  }
  const app=numeric(io.env.TEKAL_GOVERNANCE_APP_ID)
  const drift:string[]=[]
  const settings={default_branch:'main',has_issues:true,allow_squash_merge:true,allow_merge_commit:false,allow_rebase_merge:false}
  for(const [key,value] of Object.entries(settings)) if(r[key]!==value) drift.push(key)
  const branch=await get(root+'/branches/main',gov,true)
  const sha=branch?.commit?.sha
  if(!sha) drift.push('missing:main')
  else if(!/^[a-f0-9]{64}$/.test(sha)) drift.push('object-format')
  else {
    for(const [path,expected] of Object.entries(files(repo))){
      const f=await get(root+'/contents/'+path+'?ref='+sha,gov,true)
      if(!f) drift.push('missing:'+path)
      else if(f.type!=='file'||f.encoding!=='base64'||!Buffer.from(f.content,'base64').equals(Buffer.from(expected))) drift.push('different:'+path)
    }
    const rules=await get(root+'/rules/branches/main?per_page=100')
    for(const type of ['deletion','non_fast_forward','required_linear_history','required_signatures','pull_request']){
      if(!rules.some((rule:any)=>rule.type===type &&
        (type!=='pull_request'||rule.parameters?.required_review_thread_resolution===true)))
        drift.push('rule:'+type)
    }
    if(!stage2&&!bound(rules,app)) drift.push('rule:required_status_checks')
  }
  if(stage2){
    requireThat(!drift.length,'基线存在偏差，请先执行 audit')
    const create=async(body:unknown)=>{
      requireThat(apply,'预演禁止写入')
      try{
        const response=await io.request('https://api.github.com'+root+'/rulesets',{
          method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
          headers:{Authorization:'Bearer '+gov,Accept:'application/vnd.github+json',
            'Content-Type':'application/json','User-Agent':'Tekal-CLI'},body:JSON.stringify(body)
        })
        if(response.status!==201) throw Error()
        return await response.json()
      }catch{throw Error('独立规则集创建结果不确定，请先预演回读')}
    }
    return {...info,...await activate({id,root,app,main:sha,apply,env:io.env,get,create})}
  }
  const ok=drift.length===0
  return {...info,ok,drift,failed:!ok && ['audit','verify'].includes(command)}
}
