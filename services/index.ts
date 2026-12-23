import { reconcile, ReconcileError } from "../packages/core/index.ts"

import { check, Blocked } from "../packages/checks/index.ts"
import { ledger, type Database } from "./revocations.ts"

type Env = {
  QUEUE_SECRET:string,
  GOV_ID:string, GOV_INSTALL:string, GOV_KEY:string,
  AUTO_ID:string, AUTO_INSTALL:string, AUTO_KEY:string,
  ORG_ID:string, BOT_IDS:string, WEBHOOK_SECRET:string,
  ROUTE_PREFIX:string,
  LEGACY_HOST?:string,
  DB:Database,
  EVENTS:{send(job:Job,options?:{delaySeconds:number}):Promise<void>}
}
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"
}
const reply = (status:number) => new Response(null,{status,headers:SECURITY_HEADERS})
const VALID_ROUTE_PREFIX = /^\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/
const VALID_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i
type Job = {id:string, repo:number, raw:string, proof:string}
type Message = {body:Job, ack():void, retry(options:{delaySeconds:number}):void}
const bytes = (s:string) => new TextEncoder().encode(s)
const base64 = (a:Uint8Array) => btoa(String.fromCharCode(...a))
  .replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"")
const encode = (v:unknown) => base64(bytes(JSON.stringify(v)))
const matches = (n:unknown,id:string) => Number.isSafeInteger(n) && Number(n)>0 && String(n)===id
const publicRepo = (r:any,e:Env) => r?.private===false && r.visibility==="public"
  && matches(r.owner?.id,e.ORG_ID) && r.owner.login==="TekalApp"
  && Number.isSafeInteger(r.id) && r.id>0 && /^[\w.-]+$/.test(r.name)
const maxRequestBytes=1024*1024
// Keep only public routing fields; comments, bodies and credentials never enter Queues.
const repositoryProjection=(r:any)=>({id:r.id,name:r.name,full_name:r.full_name,
  owner:{id:r.owner?.id,login:r.owner?.login},private:r.private,visibility:r.visibility,
  fork:r.fork,archived:r.archived,disabled:r.disabled,size:r.size,default_branch:r.default_branch})
const criticalPR=(p:any)=>Boolean(p.comment || p.changes?.body ||
  [p.comment?.body,p.changes?.body?.from].some(v=>typeof v==="string" &&
    (/^\/tekal (?:approve|approve-close|revoke)(?: |$)/.test(v))))

async function jwt(id:string,pem:string) {
  const der = pem.replace(/-----[\w ]+-----|\s/g,"")
  const algorithm = {name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"}
  const key = await crypto.subtle.importKey("pkcs8",Uint8Array.from(atob(der),c=>c.charCodeAt(0)),algorithm,false,["sign"])
  const now = Math.floor(Date.now()/1000)
  const data = encode({alg:"RS256",typ:"JWT"})+"."+encode({iss:id,iat:now-60,exp:now+480})
  return data+"."+base64(new Uint8Array(await crypto.subtle.sign(algorithm,key,bytes(data))))
}

const DRIFT_MARKER = "<!-- tekal-governance:drift:v1 -->"
const DRIFT_REPORT_START = "<!-- tekal-governance:drift-report -->"
const DRIFT_REPORT_END = "<!-- /tekal-governance:drift-report -->"

async function api(path:string,token:string,body?:object,allowMissing=false,method?:string):Promise<any> {
  const res = await fetch("https://api.github.com"+path,{
    method:method??(body?"POST":"GET"),redirect:"error",signal:AbortSignal.timeout(15000),
    headers:{Authorization:"Bearer "+token,"User-Agent":"TekalApp-governance",
      Accept:"application/vnd.github+json","Content-Type":"application/json"},
    body:body===undefined?undefined:JSON.stringify(body)
  })
  if (allowMissing && res.status===404) return null
  if (!res.ok) throw Object.assign(Error("GitHub "+res.status),{status:res.status})
  return res.json()
}

function driftSummary(report:any) {
  return {
    event:"tekal.drift",
    repository:typeof report.repository==="string"?report.repository:"",
    repositoryId:Number.isSafeInteger(report.repositoryId)?report.repositoryId:0,
    status:typeof report.status==="string"?report.status:"needs-review",
    drift:Array.isArray(report.drift)?report.drift.filter((d:unknown)=>typeof d==="string").slice(0,100):[],
    omittedDrift:Number.isSafeInteger(report.omittedDrift)&&report.omittedDrift>0?report.omittedDrift:0,
    pullRequest:Number.isSafeInteger(report.pullRequest?.number)?report.pullRequest.number:null
  }
}

function jobFailure(repo:number,job:string,stage:string,error:unknown) {
  const safe=error instanceof Blocked || error instanceof ReconcileError
  const value={event:'tekal.jobFailed',repository:repo,job,stage,
    error:safe&&error instanceof Error?error.message:error instanceof Error?error.name:'Error'}
  const status=(error as {status?:number}|null)?.status
  return Number.isSafeInteger(status)&&status!>0?{...value,status}:value
}

async function recordDriftIssue(e:Env,repo:string,gov:string,report:any) {
  const botId=Number(e.BOT_IDS.split(",")[0])
  const govId=Number(e.GOV_ID)
  const root="/repos/TekalApp/"+repo
  const open:any[]=[]
  for(let page=1;;page++) {
    const rows=await api(root+"/issues?state=open&per_page=100&page="+page,gov)
    if(!Array.isArray(rows) || rows.length>100) throw Error("Invalid issues response")
    open.push(...rows)
    if(rows.length<100) break
  }
  const matches=open.filter(item=>!item?.pull_request && item?.state==="open" &&
    typeof item.body==="string" && item.body.includes(DRIFT_MARKER) &&
    item.user?.type==="Bot" && item.user.id===botId &&
    (item.performed_via_github_app==null || item.performed_via_github_app.id===govId))
  if(matches.length>1) throw Error("Duplicate drift issues")
  const summary=driftSummary(report)
  const body=`${DRIFT_MARKER}\n# 治理配置漂移告警：${repo}\n\n`+
    "定期巡检检测到非受管文件类的治理配置漂移。请核查并按操作手册修复；本告警由 Tekal governance 自动维护。\n\n"+
    `${DRIFT_REPORT_START}\n\`\`\`json\n${JSON.stringify(summary,null,2)}\n\`\`\`\n${DRIFT_REPORT_END}\n`
  if(body.length>65000) throw Error("Drift report too large")
  if(!matches.length) {
    await api(root+"/issues",gov,{title:"治理配置漂移告警："+repo,body,type:"Task"})
    return
  }
  const current=matches[0]
  if(!Number.isSafeInteger(current.number) || current.number<1) throw Error("Invalid drift issue")
  if(current.body!==body) {
    await api(root+"/issues/"+current.number,gov,{body},false,"PATCH")
  }
}

async function token(e:Env,role:"GOV"|"AUTO",repo?:number,permissions?:Record<string,string>) {
  const id=e[`${role}_ID`], install=e[`${role}_INSTALL`]
  if (!/^\d+$/.test(install) || e.GOV_ID===e.AUTO_ID || e.GOV_INSTALL===e.AUTO_INSTALL) throw Error("config")
  const auth=await jwt(id,e[`${role}_KEY`])
  const path="/app/installations/"+install
  const i=await api(path,auth)
  if (!matches(i.id,install) || !matches(i.app_id,id) || !matches(i.account?.id,e.ORG_ID)
      || i.account.login!=="TekalApp" || i.suspended_at || i.repository_selection!=="all") throw Error("installation")
  if (!repo && role!=="GOV") throw Error("Repository required")
  const scope=repo ? {repository_ids:[repo],permissions:role==="AUTO"?automationAccess:permissions??governanceAccess}
                   : {permissions:{metadata:"read"}}
  const result=await api(path+"/access_tokens",auth,scope)
  if (!result.token) throw Error("token")
  return result.token as string
}

async function queueKey(e:Env) {
  if (!e.QUEUE_SECRET || e.QUEUE_SECRET===e.WEBHOOK_SECRET) throw Error("Queue secret")
  return crypto.subtle.importKey("raw",bytes(e.QUEUE_SECRET),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"])
}
const signedData=({id,repo,raw}:Omit<Job,"proof">)=>bytes(JSON.stringify([id,repo,raw]))
async function enqueue(e:Env,input:Omit<Job,"proof">,delaySeconds=0) {
  const sig=await crypto.subtle.sign("HMAC",await queueKey(e),signedData(input))
  const job={...input,proof:btoa(String.fromCharCode(...new Uint8Array(sig)))}
  if (bytes(JSON.stringify(job)).length>127*1024) return false
  await e.EVENTS.send(job,{delaySeconds})
  return true
}

async function recordRevocation(e:Env,p:any,repo:number,pr:number) {
  const c=p.comment
  if(!p.issue?.pull_request || !c ||
     (c.body!=="/tekal revoke" && p.changes?.body?.from!=="/tekal revoke")) return
  // The sender may be a moderator deleting someone else's comment.
  const u=c.user
  if(u?.type!=="User" || !Number.isSafeInteger(u.id) || u.id<1 || !/^[a-z0-9-]+$/i.test(u.login)) return
  const auth=await token(e,"GOV",repo,{metadata:"read",members:"read"})
  const m=await api("/orgs/TekalApp/memberships/"+encodeURIComponent(u.login),auth,undefined,true)
  if(!m || m.role!=="admin" || m.state!=="active" || m.user?.id!==u.id) return
  const instant=Math.floor(Date.parse(c.updated_at??c.created_at)/1000)
  if(!Number.isSafeInteger(instant) || instant<=0) throw Error("Invalid revocation time")
  await ledger(e.DB,repo,pr)(repo,pr,instant)
}

async function receive(req:Request,e:Env) {
  if (typeof e.ROUTE_PREFIX!=="string" || !VALID_ROUTE_PREFIX.test(e.ROUTE_PREFIX)) return reply(503)
  let parsedUrl:URL
  try { parsedUrl=new URL(req.url) } catch { return reply(404) }
  const rawPath=req.url.slice(parsedUrl.origin.length).split(/[?#]/,1)[0]
  if (rawPath!==parsedUrl.pathname) return reply(404)
  const expectedPath=e.ROUTE_PREFIX+"/github"
  const hasLegacyHost=e.LEGACY_HOST!==undefined
  if (hasLegacyHost && (typeof e.LEGACY_HOST!=="string" || !VALID_HOST.test(e.LEGACY_HOST))) return reply(503)
  const matchesCurrent=parsedUrl.pathname===expectedPath
  const matchesLegacy=hasLegacyHost && parsedUrl.hostname.toLowerCase()===e.LEGACY_HOST!.toLowerCase() && parsedUrl.pathname==="/github"
  if (req.method!=="POST" || (!matchesCurrent && !matchesLegacy)) return reply(404)
  const sig=req.headers.get("x-hub-signature-256")||""
  const delivery=req.headers.get("x-github-delivery")||""
  if (!e.WEBHOOK_SECRET || !/^sha256=[a-f0-9]{64}$/.test(sig) || !/^[\da-f-]{36}$/i.test(delivery)) return reply(403)
  if (Number(req.headers.get("content-length"))>maxRequestBytes) return reply(413)
  const reader=req.body?.getReader()
  if (!reader) return reply(400)
  const buffer=new Uint8Array(maxRequestBytes)
  let size=0
  for (;;) {
    const {done,value}=await reader.read()
    if (done) break
    if (size+value.length>buffer.length) {await reader.cancel(); return reply(413)}
    buffer.set(value,size)
    size+=value.length
  }
  const data=buffer.subarray(0,size)
  const key=await crypto.subtle.importKey("raw",bytes(e.WEBHOOK_SECRET),{name:"HMAC",hash:"SHA-256"},false,["verify"])
  const mac=Uint8Array.from(sig.slice(7).match(/../g)!,s=>parseInt(s,16))
  if (!await crypto.subtle.verify("HMAC",key,mac,data)) return reply(403)
  const raw=new TextDecoder().decode(data)
  let p
  try { p=JSON.parse(raw) } catch { return reply(400) }
  if (req.headers.get("x-github-event")==="ping") return reply(204)
  if (!matches(p?.installation?.id,e.GOV_INSTALL) || !matches(p.organization?.id,e.ORG_ID)
      || p.organization.login!=="TekalApp") return reply(403)
  if (!/^\d+,\d+$/.test(e.BOT_IDS)) return reply(503)
  if (!publicRepo(p.repository,e) || p.repository.fork) return reply(204)
  const repo=p.repository.id
  if (req.headers.get("x-github-event")==="pull_request" && p.action==="closed" &&
      p.pull_request?.merged===true && p.pull_request?.base?.ref==="main") {
    return reply(await enqueue(e,{id:repo+":sync:"+delivery,repo,raw:"{}"})?202:413)
  }
  const pr=p.pull_request?.number ?? (p.issue?.pull_request ? p.issue.number : undefined)
  if (pr!==undefined) {
    if (!Number.isSafeInteger(pr) || pr<1) return reply(400)
    if (p.comment && ![p.comment.body,p.changes?.body?.from].some(v=>typeof v==="string" && v.startsWith("/tekal "))
        && p.action!=="deleted" && p.action!=="edited") return reply(204)
    try {
      await recordRevocation(e,p,repo,pr)
    } catch {
      // Preserve only authenticated identifiers and timestamps for a retry.
      const {user,created_at,updated_at}=p.comment
      const retry={issue:{pull_request:{}},comment:{body:"/tekal revoke",created_at,updated_at,
        user:{id:user.id,type:user.type,login:user.login}}}
      return reply(await enqueue(e,{id:repo+":revoke:"+pr+":"+delivery,repo,raw:JSON.stringify(retry)})?202:413)
    }
    // Critical events keep their delivery identity even inside one coalescing window.
    const window=criticalPR(p)?delivery:Math.floor(Date.now()/10000)
    return reply(await enqueue(e,{id:repo+":pr:"+pr+":"+window,repo,raw:"{}"},10)?202:413)
  }
  if (req.headers.get("x-github-event")==="issue_comment" && p.action==="created" &&
      p.comment?.body?.trim()==="/tekal sync") {
    const u=p.comment.user
    if(u?.type!=="User" || !Number.isSafeInteger(u.id) || u.id<1 || !/^[a-z0-9-]+$/i.test(u.login)) return reply(204)
    const raw=JSON.stringify({comment:{user:{id:u.id,type:u.type,login:u.login}}})
    return reply(await enqueue(e,{id:repo+":sync-cmd:"+delivery,repo,raw})?202:413)
  }
  if (req.headers.get("x-github-event")==="issue_dependencies" || p.issue || p.blocked_issue || p.blocking_issue || p.dependency || p.action==="blocked_by_added" || p.action==="blocked_by_removed") {
    if (p.comment) return reply(204)
    return reply(await enqueue(e,{id:repo+":impact:"+Math.floor(Date.now()/60000),repo,raw:"{}"},60)?202:413)
  }
  // Never escalate arbitrary notifications to a repository administration job.
  if (req.headers.get("x-github-event")!=="repository" ||
      !["created","publicized","unarchived","transferred","renamed"].includes(p.action)) return reply(204)
  if (e.BOT_IDS.split(",").some(id=>matches(p.sender?.id,id.trim()))) return reply(204)
  const projection=JSON.stringify({repository:repositoryProjection(p.repository),
    organization:{id:p.organization.id,login:p.organization.login}})
  return reply(await enqueue(e,{id:repo+":"+delivery,repo,raw:projection})?202:413)
}

const sql=(e:Env,q:string,...args:unknown[])=>e.DB.prepare(q).bind(...args).run()
// Scope all inventory and check jobs separately from administrative reconciliation.
const listAccess={metadata:"read",pull_requests:"read"}
const automationAccess={metadata:"read",contents:"write",pull_requests:"write"}
const governanceAccess={...listAccess,contents:"read",issues:"write",administration:"write"}
const checkAccess={...listAccess,issues:"read",members:"read",checks:"write"}
const issueReadAccess={metadata:"read",issues:"read",pull_requests:"read"}
async function resolveReadToken(e:Env,repo:string):Promise<string> {
  const short=repo.startsWith("TekalApp/")?repo.slice("TekalApp/".length):repo
  if(!/^[\w.-]+$/.test(short) || short==="." || short==="..") throw Error("read repository")
  const auth=await token(e,"GOV")
  let found:any
  for(let page=1;!found;page++) {
    const {repositories}=await api("/installation/repositories?per_page=100&page="+page,auth)
    if(!Array.isArray(repositories) || repositories.length>100) throw Error("repository page")
    found=repositories.find(r=>r?.name===short && r?.full_name==="TekalApp/"+short)
    if(repositories.length<100) break
  }
  if(!found || !publicRepo(found,e) || found.fork || found.archived || found.disabled) throw Error("read repository")
  const read=await token(e,"GOV",found.id,issueReadAccess)
  const current=await api("/repositories/"+found.id,read)
  if(current.id!==found.id || current.full_name!=="TekalApp/"+short || !publicRepo(current,e)
      || current.fork || current.archived || current.disabled) throw Error("read repository changed")
  return read
}
async function inventory(e:Env,cycle:string,baseline=false) {
  const auth=await token(e,"GOV")
  for(let page=1;;page++) {
    const {repositories}=await api("/installation/repositories?per_page=100&page="+page,auth)
    for(const r of repositories) if(publicRepo(r,e) && !r.fork && !r.archived && !r.disabled) {
      await enqueue(e,{id:r.id+":scan:1:"+cycle,repo:r.id,raw:"{}"})
      if(baseline) await enqueue(e,{id:r.id+":cron:"+cycle,repo:r.id,raw:"{}"})
    }
    if(repositories.length<100) break
  }
}

async function refresh(e:Env,j:Job,current:any,gov:string) {
  const [,kind,value,cycle]=j.id.split(":")
  const root="/repos/TekalApp/"+current.name+"/pulls"
  if(kind==="impact") return inventory(e,"i"+value)
  if(kind==="scan"){
    const page=Number(value)
    const rows=await api(root+"?state=open&sort=created&direction=asc&per_page=25&page="+page,gov)
    if(!Array.isArray(rows) || rows.length>25) throw Error("page")
    for(const p of rows){
      if(!Number.isSafeInteger(p.number)||p.number<1) throw Error("PR")
      await enqueue(e,{id:j.repo+":pr:"+p.number+":"+cycle,repo:j.repo,raw:"{}"})
    }
    if(rows.length===25) await enqueue(e,{id:j.repo+":scan:"+(page+1)+":"+cycle,repo:j.repo,raw:"{}"})
    return
  }
  if(kind==="pr"){
    const n=Number(value)
    if(!Number.isSafeInteger(n)||n<1) throw Error("PR")
    const p=await api(root+"/"+n,gov)
    if(p.base?.repo?.id!==j.repo || p.number!==n) throw Error("target")
    if(p.state==="open") await check(current.name,gov,"",n,{},ledger(e.DB,j.repo,n),
      repo=>resolveReadToken(e,repo))
  }
}

async function acquireLease(e:Env,repo:number,owner:string) {
  const now=Math.floor(Date.now()/1000)
  const result=await sql(e,`INSERT INTO repository_leases(repository_id,owner,expires_at) VALUES(?,?,?)
    ON CONFLICT(repository_id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at
    WHERE repository_leases.expires_at<=?`,repo,owner,now+600,now)
  return result.meta.changes===1
}
async function releaseLease(e:Env,repo:number,owner:string) {
  await sql(e,"DELETE FROM repository_leases WHERE repository_id=? AND owner=?",repo,owner)
}
async function processJob(e:Env,j:Job) {
  const proof=Uint8Array.from(atob(j.proof),c=>c.charCodeAt(0))
  if (!Number.isSafeInteger(j.repo) || j.repo<1 ||
      !await crypto.subtle.verify("HMAC",await queueKey(e),proof,signedData(j))) throw Error("Invalid job")
  const lock=await sql(e,`INSERT INTO deliveries VALUES (?,'running',unixepoch())
    ON CONFLICT(id) DO UPDATE SET state='running',updated=unixepoch()
    WHERE state='failed' OR (state='running' AND updated<unixepoch()-900)`,j.id)
  // Single consumer, one message per batch. A crashed lease must be retried.
  if (!lock.meta.changes) {
    const done=await sql(e,"UPDATE deliveries SET updated=unixepoch() WHERE id=? AND state='done'",j.id)
    if (!done.meta.changes) throw Error("busy")
    return
  }
  let stage='parse'
  try {
    const kind=j.id.split(":")[1]
    const event=JSON.parse(j.raw)
    if(kind==="revoke"){
      stage='revoke'
      const pr=Number(j.id.split(":")[2])
      await recordRevocation(e,event,j.repo,pr)
      await enqueue(e,{id:j.repo+":pr:"+pr+":"+j.id.split(":")[3],repo:j.repo,raw:"{}"})
      stage='complete'
      await sql(e,"UPDATE deliveries SET state='done',updated=unixepoch() WHERE id=?",j.id)
      return
    }
    if(kind==="sync-cmd"){
      stage='auth'
      const u=event.comment?.user
      if(u?.type!=="User" || !Number.isSafeInteger(u.id) || u.id<1 || !/^[a-z0-9-]+$/i.test(u.login)) {
        stage='complete'
        await sql(e,"UPDATE deliveries SET state='done',updated=unixepoch() WHERE id=?",j.id)
        return
      }
      const auth=await token(e,"GOV",j.repo,{metadata:"read",members:"read"})
      const m=await api("/orgs/TekalApp/memberships/"+encodeURIComponent(u.login),auth,undefined,true)
      if(!m || m.role!=="admin" || m.state!=="active" || m.user?.id!==u.id) {
        stage='complete'
        await sql(e,"UPDATE deliveries SET state='done',updated=unixepoch() WHERE id=?",j.id)
        return
      }
    }
    const legacyPR=event.pull_request?.number ?? (event.issue?.pull_request ? event.issue.number : undefined)
    const mode=kind==="sync"||kind==="sync-cmd"?kind:legacyPR?"pr":event.issue?"impact":kind
    const access=mode==="pr"?checkAccess:mode==="scan"?listAccess:mode==="impact"?{metadata:"read"}:undefined
    stage='token'
    const gov=await token(e,"GOV",j.repo,access)
    stage='repository'
    const current=await api("/repositories/"+j.repo,gov)
    if (current.id!==j.repo) throw Error("repository")
    if (publicRepo(current,e) && current.fork===false && current.archived===false && !current.disabled) {
      if(access) {
        stage=mode==='pr'?'check':'scan'
        const task=mode===kind?j:{...j,id:j.repo+":"+mode+":"+(legacyPR??Math.floor(Date.now()/60000))}
        await refresh(e,task,current,gov)
      } else {
        stage='lease'
        const owner=crypto.randomUUID()
        if(!await acquireLease(e,j.repo,owner)) throw Error("repository lease busy")
        try {
          stage='reconcile'
          const auto=await token(e,"AUTO",j.repo)
          const stale=kind==="sync"||kind==="sync-cmd"||(event.repository && event.repository.full_name!==current.full_name)
          const report=await reconcile(current.name,gov,auto,stale?{}:event,{
            governanceAppId:Number(e.GOV_ID),
            governanceBotId:Number(e.BOT_IDS.split(",")[0]),
            resolveReadToken:repo=>resolveReadToken(e,repo)}) as any
          if(report && typeof report==="object" && !report.skipped &&
              ((Array.isArray(report.drift) && report.drift.length>0) || report.omittedDrift>0)) {
            console.warn(JSON.stringify(driftSummary(report)))
            const nonFileDrift=(Array.isArray(report.drift) && report.drift.some((d:unknown)=>typeof d==="string" && !d.startsWith("managed-file:"))) || report.omittedDrift>0
            if(report.issueUpdated===false && nonFileDrift) {
              await recordDriftIssue(e,current.name,gov,report)
            }
          }
        } finally {
          await releaseLease(e,j.repo,owner)
        }
      }
    }
    stage='complete'
    await sql(e,"UPDATE deliveries SET state='done',updated=unixepoch() WHERE id=?",j.id)
  } catch(error) {
    await sql(e,"UPDATE deliveries SET state='failed',updated=unixepoch() WHERE id=?",j.id)
    console.warn(JSON.stringify(jobFailure(j.repo,j.id,stage,error)))
    throw Error("processing")
  }
}

export default {
  async fetch(req:Request,e:Env) {
    try {return await receive(req,e)} catch {return reply(503)}
  },
  async queue(batch:{messages:Message[]},e:Env) {
    for (const m of batch.messages) {
      try {await processJob(e,m.body); m.ack()} catch {m.retry({delaySeconds:240})}
    }
  },
  async scheduled(controller:{scheduledTime:number},e:Env) {
    const t=new Date(controller.scheduledTime)
    await inventory(e,"c"+controller.scheduledTime,t.getUTCMinutes()===17 && t.getUTCHours()%6===0)
    await sql(e,"DELETE FROM deliveries WHERE updated<unixepoch()-2592000 AND state<>?", "running")
  }
}
