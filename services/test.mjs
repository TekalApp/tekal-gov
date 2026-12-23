import {registerHooks} from 'node:module'
import {createD1} from '../tests/integration/d1.mjs'
import {resolve} from 'node:path'
import {generateKeyPairSync,createHmac,randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
const real=process.argv.includes("--real")
if(!real) registerHooks({resolve(spec,ctx,next){
  if(spec==='../packages/core/index.ts') return {shortCircuit:true,url:'data:text/javascript,export class ReconcileError extends Error{};export const reconcile=async(...args)=>{globalThis.calls.push(args);if(globalThis.reconcileGate)await globalThis.reconcileGate}'}
  return next(spec,ctx)
}})
globalThis.calls=[]
const {ledger}=await import('./revocations.ts')
const worker=(await import('./index.ts')).default
const pem=()=>generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs8'})
const jobs=[], delays=[], grants=[], outcomes=[]
const env={GOV_KEY:pem(),AUTO_KEY:pem(),GOV_ID:'1',AUTO_ID:'2',GOV_INSTALL:'11',AUTO_INSTALL:'22',
 QUEUE_SECRET:randomUUID(),
 ROUTE_PREFIX:'/tekal-gov/governance',
 ORG_ID:'3',BOT_IDS:'9,10',WEBHOOK_SECRET:randomUUID(),EVENTS:{send:(j,o)=>{delays.push(o.delaySeconds);jobs.push(JSON.parse(JSON.stringify(j)))}},
 DB:createD1(resolve(import.meta.dirname,'..'))}
const account={login:'TekalApp',id:3}
const repository={fork:false,archived:false,size:0,default_branch:'main',full_name:'TekalApp/demo',owner:account,visibility:'public',private:false,id:5,name:'demo'}
const payload={organization:account,repository,installation:{id:11},action:'created'}
const webhookUrl='https://cfworker-tekalapp.ipzz.net/tekal-gov/governance/github'
async function postTo(url,p,valid=true,type='repository',targetEnv=env){
 const body=JSON.stringify(p)
 const headers={'x-github-event':type,'content-type':'application/json','x-github-delivery':randomUUID(),'x-hub-signature-256':'sha256='+createHmac('sha256',targetEnv.WEBHOOK_SECRET).update(body+(valid?'':'x')).digest('hex')}
 const req=new Request(url,{method:'POST',body,headers})
 if(req.url!==url) Object.defineProperty(req,'url',{value:url})
 const res=await worker.fetch(req,targetEnv)
 assert.equal(res.headers.get('x-content-type-options'),'nosniff')
 assert.equal(res.headers.get('cache-control'),'no-store')
 assert.equal(res.headers.get('x-frame-options'),'DENY')
 assert.equal(res.headers.get('content-security-policy'),"default-src 'none'; frame-ancestors 'none'")
 return res.status
}
async function post(p,valid=true,type='repository'){
 return postTo(webhookUrl,p,valid,type)
}
assert.equal(await post(payload,false),403)
assert.equal(await post(payload,true,'check_run'),204)
assert.equal(await post({...payload,installation:{id:22}}),403)
assert.equal(await post({...payload,sender:{id:9}}),204)
assert.equal(await post({...payload,repository:{...repository,private:true}}),204)
assert.equal(jobs.length,0)
assert.equal(await post({...payload,extra:'x'.repeat(1024*1024)}),413)
assert.equal(await post({...payload,extra:'x'.repeat(200*1024),secret:'must-not-enter-queue'}),202)
assert.equal(JSON.parse(jobs[0].raw).secret,undefined)
assert.deepEqual(Object.keys(JSON.parse(jobs[0].raw)).sort(),['organization','repository'])
jobs.length=0
assert.equal(await post(payload),202)
const original=env.EVENTS.send
env.EVENTS.send=async()=>{throw Error()}
assert.equal(await post(payload),503)
env.EVENTS.send=original
const getRes=await worker.fetch(new Request(webhookUrl),env)
assert.equal(getRes.status,404)
assert.equal(getRes.headers.get('x-content-type-options'),'nosniff')
assert.equal(getRes.headers.get('cache-control'),'no-store')
for(const badUrl of [
 'https://cfworker-tekalapp.ipzz.net/github',
 'https://cfworker-tekalapp.ipzz.net/tekal-gov/governance/../governance/github',
 'https://cfworker-tekalapp.ipzz.net//tekal-gov/governance/github',
 'https://cfworker-tekalapp.ipzz.net/tekal-gov/governance%2fgithub',
 'https://cfworker-tekalapp.ipzz.net/tekal-gov/governance/github/'
]) {
 assert.equal(await postTo(badUrl,payload,true,'ping'),404,badUrl)
}
for(const badPrefix of [undefined,'','tekal-gov','/Tekal-Gov/governance','/tekal-gov/../x']) {
 assert.equal(await postTo(webhookUrl,payload,true,'ping',{...env,ROUTE_PREFIX:badPrefix}),503,String(badPrefix))
}
assert.equal(await postTo(webhookUrl,payload,true,'ping',{...env,LEGACY_HOST:'invalid host/path'}),503)
const legacyEnv={...env,LEGACY_HOST:'gov.tekal.app'}
assert.equal(await postTo('https://gov.tekal.app/github',payload,true,'ping',legacyEnv),204)
assert.equal(await postTo('https://evil.example/github',payload,true,'ping',legacyEnv),404)
assert.equal(await postTo('https://cfworker-tekalapp.ipzz.net/github',payload,true,'ping',legacyEnv),404)
let fail=true,privateNow=false,autoTokens=0,githubFailure=0
let created, tree=false
globalThis.fetch=async(url,opts)=>{
 if(real && url.includes('/repos/TekalApp/demo')){
   const path=new URL(url).pathname.slice('/repos/TekalApp/demo'.length)
   if(!path)return Response.json(repository)
   if(path==='/hash-algorithm' && opts.method==='GET')return Response.json({hash_algorithm:'sha256'})
   if(path==='/issues' && opts.method==='GET')return Response.json([])
   if(path==='/milestones' && opts.method==='GET')return Response.json([])
    if(path==='/milestones')return Response.json({...JSON.parse(opts.body),number:1,state:'open'})
    if(path==='/issues'){created=JSON.parse(opts.body);return Response.json({...created,number:1,milestone:{number:1}})}
   if(path==='/git/ref/heads/main')return new Response(null,{status:404})
   if(path==='/contents/README.md' && opts.method==='PUT' && opts.headers.Authorization==='Bearer 22')tree=true
   return new Response(null,{status:503})
 }
 if(githubFailure) return new Response(null,{status:githubFailure})
 if(fail) throw Error()
 if(url.includes('/memberships/'))return Response.json({role:'admin',state:'active',user:{id:55}})
 if(url.includes('/pulls?'))return Response.json(url.endsWith('page=1')?Array.from({length:25},(_,i)=>({number:i+1})):[])
 if(url.endsWith('/pulls/1'))return Response.json({number:1,state:'open',base:{repo:{...repository,full_name:'TekalApp/renamed'}},head:{sha:'a'.repeat(64)}})
 if(url.endsWith('/check-runs'))return Response.json({id:8,name:'tekal/governance',app:{id:1},head_sha:'a'.repeat(64)})
 if(url.includes('/rules/branches/'))return Response.json([])
 if(url.endsWith('/check-runs/8')){outcomes.push(JSON.parse(opts.body).conclusion);return Response.json({})}
 const id=url.includes('/22')?22:11
 if(opts.method==='POST'){
   if(id===22) autoTokens++
   const data=JSON.parse(opts.body)
   if(data.repository_ids){assert.deepEqual(data.repository_ids,[5]);assert.ok(data.permissions)
     if(id===22) assert.deepEqual(data.permissions,{metadata:'read',contents:'write',pull_requests:'write'})
     else {
       assert.notEqual(data.permissions.contents,'write')
       assert.notEqual(data.permissions.pull_requests,'write')
     }
     grants.push(data.permissions)}
   else assert.deepEqual(data.permissions,{metadata:'read'})
   return Response.json({token:String(id)})
 }
 if(url.includes('/installation/repositories'))return Response.json({repositories:[repository]})
 if(url.endsWith('/repositories/5'))return Response.json({...repository,name:real||globalThis.readRepoCurrent?'demo':'renamed',full_name:real||globalThis.readRepoCurrent?'TekalApp/demo':'TekalApp/renamed',private:privateNow})
 return Response.json({id,account,app_id:id/11,repository_selection:'all'})
}
async function run(body){
 let result
 await worker.queue({messages:[{body,ack:()=>result='ack',retry:()=>result='retry'}]},env)
 return result
}
assert.equal(await run(jobs[0]),'retry')
fail=false
const savedJobs=jobs.length,savedDelays=delays.length,savedGrants=grants.length,savedCalls=calls.length,savedAutoTokens=autoTokens
const crashLogs=[],originalWarn=console.warn
console.warn=line=>crashLogs.push(JSON.parse(line))
env.DB.failNextDoneUpdate()
const crashPayload={...payload,action:'created',issue:{number:99,pull_request:{}},
 comment:{body:'/tekal revoke',user:{type:'User',login:'owner',id:55},created_at:new Date(1000000).toISOString()}}
const crashRaw=JSON.stringify(crashPayload),crashId='5:revoke:99:'+randomUUID()
const crashJob={id:crashId,repo:5,raw:crashRaw,
 proof:createHmac('sha256',env.QUEUE_SECRET).update(JSON.stringify([crashId,5,crashRaw])).digest('base64')}
assert.equal(await run(crashJob),'retry')
console.warn=originalWarn
assert.equal(crashLogs.length,1)
assert.deepEqual(crashLogs[0],{event:'tekal.jobFailed',repository:5,job:crashJob.id,stage:'complete',error:'Error'})
assert.deepEqual(Object.keys(crashLogs[0]).sort(),['error','event','job','repository','stage'])
const crashText=JSON.stringify(crashLogs)
for(const secret of [env.GOV_KEY,env.AUTO_KEY,env.QUEUE_SECRET,env.WEBHOOK_SECRET]) assert(!crashText.includes(secret))
assert(!crashText.includes('Bearer '))
const githubLogs=[]
console.warn=line=>githubLogs.push(JSON.parse(line))
githubFailure=503
assert.equal(await post(payload),202)
const githubJob=jobs.at(-1)
assert.equal(await run(githubJob),'retry')
githubFailure=0
console.warn=originalWarn
assert.equal(githubLogs.length,1)
assert.deepEqual(githubLogs[0],{event:'tekal.jobFailed',repository:5,job:githubJob.id,stage:'token',error:'Error',status:503})
const githubText=JSON.stringify(githubLogs)
for(const secret of [env.GOV_KEY,env.AUTO_KEY,env.QUEUE_SECRET,env.WEBHOOK_SECRET]) assert(!githubText.includes(secret))
assert(!githubText.includes('Bearer '))
jobs.length=savedJobs;delays.length=savedDelays;grants.length=savedGrants;calls.length=savedCalls;autoTokens=savedAutoTokens
assert.equal(await run({...jobs[0],raw:"{}"}),"retry")
assert.equal(await run({...jobs[0],repo:6}),"retry")
assert.equal(await run({...jobs[0],proof:undefined}),"retry")
if(real){
 assert.equal(await run(jobs[0]),'retry')
 assert.equal(created?.type,'Task')
 assert.equal(tree,true)
 console.log('PASS real core: onboarding Task, Automation root write failure retried')
 process.exit(0)
}
assert.equal(await run(jobs[0]),'ack')
assert.equal(await run(jobs[0]),'ack')
await worker.scheduled({scheduledTime:17*60000},env)
assert.equal(await run(jobs[2]),'ack')
assert.deepEqual(grants.slice(0,4),Array(2).fill([
 {metadata:'read',pull_requests:'read',contents:'read',issues:'write',administration:'write'},
 {metadata:'read',contents:'write',pull_requests:'write'}
]).flat())
assert.equal(calls.length,2)
assert.deepEqual(calls.map(c=>c.slice(0,4)),[['renamed','11','22',{}],['renamed','11','22',{}]])
for(const call of calls){assert.equal(call[4].governanceAppId,1);assert.equal(call[4].governanceBotId,Number(env.BOT_IDS.split(',')[0]));assert.equal(typeof call[4].resolveReadToken,'function')}
// Cross-repository reads use a separately scoped, read-only installation token.
const resolveRead=calls[0][4].resolveReadToken
globalThis.readRepoCurrent=true
assert.equal(await resolveRead('demo'),'11')
assert.equal(await resolveRead('TekalApp/demo'),'11')
assert.deepEqual(grants.at(-1),{metadata:'read',issues:'read',pull_requests:'read'})
await assert.rejects(resolveRead('../demo'))
await assert.rejects(resolveRead('OtherOrg/demo'))
await assert.rejects(resolveRead('TekalApp/../demo'))
await assert.rejects(resolveRead('missing'))
privateNow=true
await assert.rejects(resolveRead('demo'))
privateNow=false
repository.archived=true
await assert.rejects(resolveRead('demo'))
repository.archived=false
globalThis.readRepoCurrent=false

// A second instance cannot enter reconciliation while the lease is held.
let release
globalThis.reconcileGate=new Promise(r=>{release=r})
assert.equal(await post(payload),202)
assert.equal(await post(payload),202)
const leased=jobs.at(-2), contended=jobs.at(-1)
const beforeLease=calls.length
const leaseFirst=run(leased)
while(calls.length===beforeLease) await new Promise(r=>setImmediate(r))
assert.equal(await run(contended),'retry')
await env.DB.prepare("UPDATE repository_leases SET owner='newer' WHERE repository_id=5").bind().run()
release()
assert.equal(await leaseFirst,'ack')
globalThis.reconcileGate=undefined
assert.equal(await env.DB.prepare('SELECT owner FROM repository_leases WHERE repository_id=5').bind().first('owner'),'newer')
await env.DB.prepare('DELETE FROM repository_leases WHERE repository_id=5').bind().run()
// Expired ownership is recoverable, and release cannot delete a newer owner.
await env.DB.prepare('INSERT INTO repository_leases VALUES(5,?,?)').bind('expired',1).run()
assert.equal(await run(contended),'ack')
assert.equal(await env.DB.prepare('SELECT owner FROM repository_leases WHERE repository_id=5').bind().first('owner'),null)

privateNow=true
assert.equal(await post(payload),202)
assert.equal(await run(jobs.at(-1)),'ack')
assert.equal(autoTokens,4)
assert.equal(calls.length,4)
privateNow=false
const stored=ledger(env.DB,5,1)
const revoke=(action,at,id=55)=>({...payload,action,issue:{number:1,pull_request:{}},
 sender:{id:13},comment:{body:'/tekal revoke',user:{type:'User',login:'owner',id},
 author_association:'OWNER',created_at:new Date(at*1000).toISOString()}})
assert.equal(await post(revoke('created',10,56)),202)
assert.equal(await stored(5,1,0),0)
assert.equal(await post(revoke('deleted',20)),202)
assert.equal(await stored(5,1,0),20)
assert.equal(await post(revoke('created',10)),202)
assert.equal(await stored(5,1,0),20)
const edited=revoke('edited',30)
edited.changes={body:{from:'/tekal revoke'}}
edited.comment.body='edited away'
assert.equal(await post(edited),202)
assert.equal(await stored(5,1,0),30)
assert.deepEqual(grants.at(-1),{metadata:'read',members:'read'})
assert.equal(await ledger(env.DB,5,2)(5,2,0),0)
await assert.rejects(stored(6,1,100))
fail=true
assert.equal(await post(revoke('deleted',40)),202)
const retry=jobs.at(-1)
assert.match(retry.id,/:revoke:/)
assert.equal(await run(retry),'retry')
fail=false
assert.equal(await run(retry),'ack')
assert.equal(await stored(5,1,0),40)
assert.match(jobs.at(-1).id,/:pr:1:/)
assert.equal(await run(jobs[1]),'ack')
assert.deepEqual(grants.at(-1),{metadata:'read',pull_requests:'read'})
assert.equal(jobs.filter(j=>j.id.includes(':pr:')&&j.id.endsWith(':c1020000')).length,25)
assert.match(jobs.at(-1).id,/:scan:2:/)
assert.equal(await run(jobs.at(-1)),'ack')
const first=jobs.find(j=>j.id.endsWith(':pr:1:c1020000'))
assert.equal(await run(first),'ack')
assert.equal(await run(first),'ack')
assert.deepEqual(grants.at(-1),{metadata:'read',pull_requests:'read',issues:'read',members:'read',checks:'write'})
const comment={...payload,issue:{number:1,pull_request:{}},comment:{body:'/tekal revoke'}}
assert.equal(await post({...comment,comment:{body:'hello'}}),204)
const now=Date.now
let clock=100000
Date.now=()=>clock
for(const action of ['created','edited','deleted']){
 clock+=11000
 assert.equal(await post({...comment,action}),202)
 assert.equal(delays.at(-1),10)
 assert.equal(await run(jobs.at(-1)),'ack')
}
// Distinct critical deliveries in the same 10-second window must both run.
const sameWindow=[]
for(let i=0;i<2;i++){
  assert.equal(await post({...comment,action:'created'},true,'issue_comment'),202)
  sameWindow.push(jobs.at(-1))
}
assert.notEqual(sameWindow[0].id,sameWindow[1].id)
assert.equal(await run(sameWindow[0]),'ack')
assert.equal(await run(sameWindow[1]),'ack')
assert.equal(await run(sameWindow[1]),'ack')
assert.deepEqual(outcomes,Array(6).fill('failure'))
const issue={...payload,action:'reopened',issue:{number:42}}
assert.equal(await post({...payload,action:'blocking_added'},true,'issue_dependencies'),202)
assert.match(jobs.at(-1).id,/:impact:/)
assert.equal(await post(issue),202)
assert.equal(delays.at(-1),60)
const impact=jobs.at(-1)
assert.equal(await post({...issue,action:'blocked_by_removed'}),202)
assert.equal(jobs.at(-1).id,impact.id)
assert.equal(await run(impact),'ack')
assert.match(jobs.at(-1).id,/:scan:1:i/)
assert.equal(await run(jobs.at(-1)),'ack')
assert.equal(await run(jobs.find(j=>j.id.includes(':pr:1:i'))),'ack')
assert.equal(outcomes.length,7)
assert.equal(autoTokens,4)
assert.equal(calls.length,4)
// Merged PR into main enqueues :sync: immediately; non-merged close does not enqueue :sync:.
assert.equal(await post({...payload,action:'closed',pull_request:{number:12,merged:false,base:{ref:'main'}}},true,'pull_request'),202)
assert.match(jobs.at(-1).id,/:pr:12:/)
assert.equal(await post({...payload,action:'closed',pull_request:{number:12,merged:true,base:{ref:'main'}}},true,'pull_request'),202)
assert.match(jobs.at(-1).id,/:sync:/)
assert.equal(delays.at(-1),0)
// /tekal sync enforces admin membership before acquiring lease or write tokens.
const syncNonAdmin={...payload,action:'created',issue:{number:1},comment:{body:'/tekal sync',user:{type:'User',login:'owner',id:99}}}
assert.equal(await post(syncNonAdmin,true,'issue_comment'),202)
assert.equal(await run(jobs.at(-1)),'ack')
assert.equal(autoTokens,4)
assert.equal(calls.length,4)
const syncAdmin={...payload,action:'created',issue:{number:1},comment:{body:'/tekal sync',user:{type:'User',login:'owner',id:55}}}
assert.equal(await post(syncAdmin,true,'issue_comment'),202)
assert.match(jobs.at(-1).id,/:sync-cmd:/)
assert.equal(await run(jobs.at(-1)),'ack')
assert.equal(autoTokens,5)
assert.equal(calls.length,5)
Date.now=now
console.log('PASS')
