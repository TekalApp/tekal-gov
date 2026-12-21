import assert from 'node:assert/strict'
import {database} from './fixture.mjs'
import {ledger} from './revocations.ts'
import {ensureVerifier} from './trust.ts'
import {context,check} from '../packages/checks/index.ts'
import {digest,sign} from '../packages/checks/acceptance.ts'
const pair=await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])
const der=await crypto.subtle.exportKey('spki',pair.publicKey)
await ensureVerifier('-----BEGIN PUBLIC KEY-----\n'+Buffer.from(der).toString('base64')+'\n-----END PUBLIC KEY-----')
const repo={id:7,visibility:'public',full_name:'TekalApp/demo'}
const head='a'.repeat(64)
const user={id:11,login:'owner',type:'User'}
const author={name:'User',email:'user@example.org'}
const comments=[]
const responses={
 'pulls/4':{number:4,state:'open',draft:false,title:'修改',body:'Refs #2',user,changed_files:1,commits:1,
   head:{sha:head,repo},base:{ref:'main',repo,sha:'b'.repeat(64)}},
 'issues/2':{id:8,number:2,title:'任务',state:'open',body:'验收',type:{name:'Task'}},
 'issues/2/dependencies/blocked_by':[],
 'pulls/4/commits':[{sha:head,commit:{author,committer:author,message:'fix: 修正',verification:{verified:true}}}],
 'pulls/4/files':[{filename:'src/main.ts'}],
 'check-runs':{id:10,name:'tekal/governance',head_sha:head,app:{id:1}},
 'rules/branches/main':[{type:'required_status_checks',parameters:{required_status_checks:[{context:'tekal/governance',integration_id:1}]}}],
 'issues/4/comments':comments,
 '/orgs/TekalApp/memberships/owner':{user,state:'active',role:'admin'},
 'check-runs/10':{}
}
globalThis.fetch=async url=>Response.json(responses[new URL(url).pathname.replace('/repos/TekalApp/demo/','')])
const binding=await context('demo','mock',4)
const now=Math.floor(Date.now()/1000)
const envelope=await sign({...binding,result:'pass',managedConfigVerified:true,evidence:'https://example.org/proof',issuedAt:now-20,expiresAt:now+600},pair.privateKey)
const db=database()
const comment=(body,t=now-15)=>{
 const timestamp=new Date(t*1000).toISOString()
 comments.push({body,user,created_at:timestamp,updated_at:timestamp})
}
comment('/tekal approve '+await digest(binding))
const run=()=>check('demo','mock','mock',4,{acceptance:envelope},ledger(db,7,4))
assert.equal((await run()).passed,false)
comment('/tekal receipt '+JSON.stringify(envelope))
const result=await run()
assert.equal(result.passed,true,result.reason)
comment('/tekal revoke',now-10)
assert.equal((await run()).passed,false)

comments.pop()
assert.equal((await run()).passed,false)
comment('/tekal approve '+await digest(binding),now-5)
comment('/tekal receipt '+JSON.stringify(envelope),now-5)
assert.equal((await run()).passed,false)
const fresh=await sign({...JSON.parse(envelope.payload),issuedAt:now-4},pair.privateKey)
comment('/tekal receipt '+JSON.stringify(fresh),now-3)
assert.equal((await run()).passed,true)
assert.equal((await check('demo','mock','',4,{},ledger(databaseFailure(),7,4))).passed,false)
function databaseFailure(){return {prepare(){throw Error('D1 offline')}}}
