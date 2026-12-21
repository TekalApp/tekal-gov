import {digest,verify,validFinalDelivery,type Binding} from './acceptance.ts'
import {risk,mergePolicy,validCommit,version} from './policy.ts'

// Call once from trusted Worker startup with a pinned Ed25519 public key.
let pinned:CryptoKey|undefined
export function configureVerifier(key:CryptoKey) {
  if (pinned || key.type!=='public' || key.algorithm.name!=='Ed25519') throw Error('Invalid verifier configuration')
  pinned=key
}
const sha = (s:string)=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s)
const name='tekal/governance'
const org='TekalApp'
const slug=/^[a-z0-9_.-]+$/i
function validRepo(s:string) {return slug.test(s) && s!=='.' && s!=='..'}
const id=(n:any)=>Number.isSafeInteger(n)&&n>0
const closing=/\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)(?::[ \t]*|[ \t]+)(?:#\d+|[\w.-]+\/[\w.-]+#\d+|https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+)/i
export function primaryReference(body:string,repo:string) {
  const text=String(body??'').replaceAll('\r\n','\n')
  const refs=[...text.matchAll(/^(Refs|Closes) +(?:TekalApp\/([\w.-]+))?#([1-9]\d*) *$/gim)]
  need(refs.length===1,'仅允许一条独立的 Refs 或 Closes 主 Issue 引用')
  const ref=refs[0], source=ref[2]||repo, issue=Number(ref[3])
  need(validRepo(source)&&id(issue),'主 Issue 引用无效')
  const closingLine=ref[1].toLowerCase()==='closes'
  const extra=text.replace(ref[0],'')
  // Narrative auxiliary numbers are fine, but never another GitHub closing directive.
  need(!closing.test(extra),'正文仅允许主 Issue 行包含关闭指令')
  return {source,issue,closes:closingLine}
}
class Blocked extends Error {}
function need(ok:unknown,message:string):asserts ok {
  if(!ok) throw new Blocked(message)
}
export type ResolveReadToken = (repo:string)=>Promise<string>
function client(repo:string,token:string,n:number,resolveReadToken?:ResolveReadToken) {
  need(validRepo(repo)&&id(n),'无效目标')
  const root='/repos/'+org+'/'+repo
  const pull=root+'/pulls/'+n
  const readTokens=new Map<string,Promise<string>>()
  async function api(path:string,method='GET',body?:unknown) {
    let auth=token,target=root
    const m=path.match(/^\/repos\/TekalApp\/([\w.-]+)(?:\/|$)/)
    if(m?.[1] && m[1]!==repo) {
      target='/repos/'+org+'/'+m[1]
      need(method==='GET','跨仓仅允许只读取证')
      need(typeof resolveReadToken==='function','缺少跨仓只读令牌解析器')
      let pending=readTokens.get(target)
      if(!pending) {
        pending=(async()=>{
          let value:string
          try { value=await resolveReadToken(target.slice('/repos/'.length)) }
          catch { throw new Blocked('跨仓只读令牌解析失败') }
          need(typeof value==='string' && value.trim().length>0,'跨仓只读令牌无效')
          const ir=await request(target,'GET',value)
          need(ir.full_name===target.slice('/repos/'.length) && ir.visibility==='public' && id(ir.id),
            '跨仓只读令牌身份或公开性不匹配')
          return value
        })()
        readTokens.set(target,pending)
        pending.catch(()=>readTokens.delete(target))
      }
      auth=await pending
    }
    return request(path,method,auth,body)
  }
  async function request(path:string,method:string,auth:string,body?:unknown) {
    let res:Response
    try {
      res=await fetch('https://api.github.com'+path,{method,redirect:'error',
        headers:{Authorization:'Bearer '+auth,Accept:'application/vnd.github+json',
          'X-GitHub-Api-Version':'2026-03-10','User-Agent':'Tekal-Governance','Content-Type':'application/json'},
        body:body===undefined?undefined:JSON.stringify(body)})
    } catch { throw new Blocked('GitHub 取证失败') }
    if(!res.ok) {
      const e=new Blocked('GitHub 取证失败') as Blocked & {status:number}
      e.status=res.status
      throw e
    }
    need(!/rel="next"/.test(res.headers.get('link')||''),'GitHub 取证失败或数据超过单页')
    try { return await res.json() as any } catch { throw new Blocked('GitHub 响应无效') }
  }
  async function current() {
    const p=await api(pull)
    need(p.number===n && p.base.repo.full_name===org+'/'+repo && p.base.repo.visibility==='public'
      && id(p.base.repo.id) && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(p.head.sha),'无效 PR')
    return p
  }
  async function collect(p:any) {
    need(p.state==='open' && p.draft===false && p.base.ref==='main' && sha(p.head.sha) &&
      sha(p.base.sha) && p.head.sha!==p.base.sha,'需开放的非草稿 PR、main 和 SHA-256')
    const body=String(p.body??'')
    const {source,issue,closes}=primaryReference(body,repo)
    const issueRoot='/repos/'+org+'/'+source
    const ir=source===repo?p.base.repo:await api(issueRoot)
    need(ir.full_name===org+'/'+source && ir.visibility==='public' && id(ir.id),'Issue 仓库无效')
    const path=issueRoot+'/issues/'+issue
    const i=await api(path)
    need(id(i.id)&&i.number===issue && !i.pull_request && i.state==='open' && i.body?.trim() &&
      ['Task','Bug','Feature','Design','Spike'].includes(i.type?.name),'无效 Issue 或类型')
    const deps=await api(path+'/dependencies/blocked_by?per_page=100')
    need(Array.isArray(deps) && deps.every(d=>id(d.id)&&d.state==='closed') &&
      (!i.issue_dependencies_summary || i.issue_dependencies_summary.blocked_by===deps.length),'Issue 仍受阻或依赖不可见')
    const commits=await api(pull+'/commits?per_page=100')
    need(commits.length===p.commits && commits.at(-1)?.sha===p.head.sha &&
      commits.every((c:any)=>sha(c.sha)&&validCommit(c.commit)),'提交不完整、签名或署名不合规')
    need(!closing.test(String(p.title??'')) && commits.every((c:any)=>!closing.test(c.commit.message)),
      '标题或引入提交不能包含 GitHub 关闭指令')
    const files=await api(pull+'/files?per_page=100')
    need(files.length>0 && files.length===p.changed_files,'差异不完整')
    const level=risk(files,p.head.repo?.id===p.base.repo.id && ['MEMBER','OWNER'].includes(p.author_association))
    // Comments change updated_at. Bind actual issue fields and PR text instead.
    const issueDigest=await digest([i.id,i.title,i.body,i.type.name,i.milestone?.id??null,
      deps.map(d=>d.id).sort(),p.title,body,p.user.id])
    return {repositoryId:p.base.repo.id,issueRepositoryId:ir.id,issue,pr:n,base:p.base.sha,
      head:p.head.sha,version,issueDigest,risk:level,closesIssue:closes}
  }
  return {root,pull,api,current,collect}
}
function publicBinding(binding:Binding & {closesIssue:boolean}) {
  const {closesIssue,...rest}=binding
  void closesIssue
  return rest
}
export async function context(repo:string,token:string,n:number,resolveReadToken?:ResolveReadToken) {
  const c=client(repo,token,n,resolveReadToken)
  const {closesIssue,...binding}=await c.collect(await c.current())
  return binding
}
// Trusted service dependency, never supplied by a webhook. Zero means read only.
export type RevocationStore = (repositoryId:number, pr:number, observedAt:number)=>Promise<number>

export async function check(repo:string, governanceToken:string, automationToken:string, number:number, event:any, revocations?:RevocationStore, resolveReadToken?:ResolveReadToken) {
  void automationToken
  void event // Webhooks trigger re-evaluation only.
  const {api,root,current,collect}=client(repo,governanceToken,number,resolveReadToken)
  const first=await current()
  const head=first.head.sha
  const run=await api(root+'/check-runs','POST',{name,head_sha:head,status:'in_progress'})
  need(id(run.id),'缺少检查 ID')
  let requiredCheckBound:boolean|null=null
  let passed=false,reason='GitHub 数据无效'
  try {
    need(pinned,'缺少可信公钥')
    const key=pinned
    need(run.name===name && run.head_sha===head && id(run.app?.id),'检查来源异常')
    async function rules() {
      const rules=await api(root+'/rules/branches/main?per_page=100')
      // Only an authoritative absence permits pre-activation verification.
      need(Array.isArray(rules),'main 规则响应无效')
      let bound=false
      for(const rule of rules) {
        need(typeof rule?.type==='string' && rule.type.length>0,'main 规则响应无效')
        if(rule.type!=='required_status_checks') continue
        const checks=rule.parameters?.required_status_checks
        need(Array.isArray(checks) && checks.length>0,'main 必需检查配置不完整')
        for(const item of checks) {
          need(typeof item?.context==='string' && item.context.trim(),'main 检查名称无效')
          if(item.context!==name) continue
          need(item.integration_id===run.app.id,'main 必需检查须绑定 Governance App ID')
          bound=true
        }
      }
      return bound
    }
    const initialBinding=await rules()
    if(!initialBinding) requiredCheckBound=false
    const {closesIssue,...binding}=await collect(first)
    const command='/tekal approve '+await digest(binding)
    let cutoff=0
    async function syncRevocations(observedAt=0) {
      need(typeof revocations==='function','缺少可信撤销存储')
      let stored:number
      try { stored=await revocations(binding.repositoryId,binding.pr,observedAt) }
      catch { throw new Blocked('撤销记录不可用') }
      need(Number.isSafeInteger(stored) && stored>=Math.max(cutoff,observedAt),'撤销时间无效或回退')
      cutoff=stored
    }
    async function evidence() {
      const comments=await api(root+'/issues/'+number+'/comments?per_page=100')
      let approvedAt=0,postedAt=0,raw=''
      const receipt='/tekal receipt '
      for(const c of comments) {
        if(c.user?.type!=='User'|| !id(c.user.id) || !c.created_at || c.created_at!==c.updated_at ||
          !(c.body===command || c.body==='/tekal revoke' || c.body?.startsWith(receipt))) continue
        let m:any
        try { m=await api('/orgs/'+org+'/memberships/'+encodeURIComponent(c.user.login)) }
        catch(e) { if(e instanceof Blocked && (e as Blocked & {status?:number}).status===404) continue
          throw e }
        if(m.role!=='admin'||m.state!=='active'||m.user.id!==c.user.id) continue
        const at=Math.floor(Date.parse(c.created_at)/1000)
        need(id(at),'所有者评论时间无效')
        if(c.body==='/tekal revoke') await syncRevocations(at)
        else if(c.body===command) approvedAt=Math.max(approvedAt,at)
        else {postedAt=at;raw=c.body.slice(receipt.length)}
      }
      await syncRevocations()
      need(mergePolicy(binding.risk,approvedAt>cutoff).allowed,'需所有者授权主 Issue 和本次变更，评论 '+command)
      need(postedAt>cutoff,'需撤销后重新发布验收凭据')
      let envelope
      try { envelope=JSON.parse(raw) } catch { throw new Blocked('验收凭据格式无效') }
      need(await verify(envelope,key,binding),'缺少有效的所有者验收凭据')
      const signed=JSON.parse(envelope.payload)
      need(!closesIssue || validFinalDelivery(signed.finalDelivery),
        'Closes 需可信签发者绑定最终交付、无待验事项及证据摘要')
      const issuedAt=signed.issuedAt
      need(issuedAt>cutoff,'撤销后须重新签发凭据')
      return {envelope,validAfter:Math.min(approvedAt,postedAt,issuedAt)}
    }
    const proof=await evidence()
    const latest=await current()
    need(latest.head.sha===head && latest.base.sha===first.base.sha &&
      await digest(await publicBinding(await collect(latest)))===await digest(binding),'PR 或 Issue 已变化')
    need(await digest(await evidence())===await digest(proof),'凭据变化')
    need(await rules()===initialBinding,'检查期间绑定变化，请重检')
    requiredCheckBound=initialBinding
    const final=await current()
    await syncRevocations()
    need(proof.validAfter>cutoff,'验收已撤销')
    need(final.base.repo.id===binding.repositoryId && final.head.sha===head && final.base.sha===binding.base && final.base.ref==='main' &&
      final.state==='open' && final.draft===false && final.body===first.body && final.title===first.title &&
      await verify(proof.envelope,key,binding),'提交变化或凭据过期')
    passed=true
    reason=binding.risk+(requiredCheckBound?' · 已验收，main 已绑定本 App，仅所有者手动合并':' · 已验收，仅供激活验证，main 未绑定必需检查')
  } catch(e) { if(e instanceof Blocked) reason=e.message }
  const status=requiredCheckBound===false?'预检 · 未绑定':requiredCheckBound===true?'已绑定本 App':'绑定未确认'
  await api(root+'/check-runs/'+run.id,'PATCH',{status:'completed',conclusion:passed?'success':'failure',
    output:{title:status+(passed?' · 治理检查通过':' · 治理检查未通过'),summary:reason}})
  return {passed,reason,requiredCheckBound,autoMerge:false}
}
