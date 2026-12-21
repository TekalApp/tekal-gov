import test from 'node:test'
import {ledger} from '../../services/revocations.ts'
import assert from 'node:assert/strict'
import {sign,verify,digest} from './acceptance.ts'
import {check,configureVerifier,context,primaryReference} from './index.ts'
import {version,risk,validCommit,mergePolicy} from './policy.ts'
const keys=await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])
const head='a'.repeat(64),base='b'.repeat(64)
const repo={id:1,full_name:'TekalApp/demo',visibility:'public'}
const p={number:4,user:{id:10},title:'修改',state:'open',draft:false,base:{repo,sha:base,ref:'main'},head:{repo,sha:head},
 body:'Refs #2',commits:1,changed_files:1,author_association:'MEMBER'}
const issue={number:2,id:3,state:'open',title:'修改',body:'验收',type:{name:'Task'},updated_at:'today',issue_dependencies_summary:{blocked_by:0}}
const binding={repositoryId:1,issueRepositoryId:1,issue:2,pr:4,base,head,version,
 issueDigest:await digest([3,'修改','验收','Task','today',{blocked_by:0}]),risk:'high'}
const evidence='https://example.org/test'
const evidenceDigest='d'.repeat(64),evidenceDescription='reviewed attachment sha256'
const finalDelivery={result:'pass',releasePending:false,deploymentPending:false,crossRepositoryPending:false,
  evidence:{algorithm:'SHA-256',digest:evidenceDigest,description:evidenceDescription}}
const now=Math.floor(Date.now()/1000)
const receipt={...binding,result:'pass',evidence,issuedAt:now,expiresAt:now+600,managedConfigVerified:true}
const acceptance=await sign(receipt,keys.privateKey)
const author={name:'User',email:'user@example.org'}
const commit={author,committer:author,message:'fix: 修正',verification:{verified:true}}
test('签名、时效及每项绑定',async()=>{
 assert(await verify(acceptance,keys.publicKey,binding))
 for(const k in binding) assert(!await verify(acceptance,keys.publicKey,{...binding,[k]:'changed'}))
 assert(!await verify({...acceptance,payload:acceptance.payload+' '},keys.publicKey,binding))
 for(const t of [now-1,now+600]) assert(!await verify(acceptance,keys.publicKey,binding,t))
})
test('主引用解析只认可独立行，叙述可有辅助编号',()=>{
  assert.deepEqual(primaryReference('背景 #8\n关联 TekalApp/other#9\nRefs #12\n说明 /issues/10','demo'),
    {source:'demo',issue:12,closes:false})
  assert.deepEqual(primaryReference('rEfS TekalApp/demo#12','demo'),{source:'demo',issue:12,closes:false})
  assert.deepEqual(primaryReference('Closes TekalApp/demo#12','demo'),{source:'demo',issue:12,closes:true})
  for(const body of ['', '正文 Refs #12', 'Refs #0', 'Refs Other/demo#12', 'Refs demo#12',
    'Refs #12\nRefs #13', 'Refs #12\nCloses #13', 'Closes #12\nCloses #13',
    'Refs #12\n关联 Fixes #13', 'Refs #12\nCloses https://github.com/TekalApp/demo/issues/13',
    'Closes #12\nFixes TekalApp/demo#13', 'Refs #12\nFixed https://github.com/TekalApp/demo/issues/13']) {
    assert.throws(()=>primaryReference(body,'demo'),undefined,body)
  }
})
test('Closes 必须由最终交付签名声明，旧凭据拒绝',async()=>{
  const complete={...receipt,evidenceDigest,evidenceDescription,finalDelivery}
  const proof=await sign(complete,keys.privateKey)
  assert(await verify(proof,keys.publicKey,binding))
  assert(await verify(acceptance,keys.publicKey,binding)) // Refs keeps the existing receipt contract.
  for(const field of ['releasePending','deploymentPending','crossRepositoryPending']) {
    assert(!await verify(await sign({...complete,finalDelivery:{...finalDelivery,[field]:true}},keys.privateKey),keys.publicKey,binding))
  }
  for(const bad of [{algorithm:'MD5',digest:evidenceDigest,description:'x'},
    {algorithm:'SHA-256',digest:'invalid',description:'x'}, {algorithm:'SHA-256',digest:evidenceDigest,description:' '}]) {
    assert(!await verify(await sign({...complete,finalDelivery:{...finalDelivery,evidence:bad}},keys.privateKey),keys.publicKey,binding))
  }
  assert(!await verify(await sign({...complete,evidenceDigest:'e'.repeat(64)},keys.privateKey),keys.publicKey,binding))
  assert(!await verify(await sign({...receipt,version:'tekal-v2'},keys.privateKey),keys.publicKey,{...binding,version:'tekal-v2'}))
})
test('所有风险等级均要求所有者，禁止自动合并',()=>{
 for(const level of ['low','high']){
  assert.equal(mergePolicy(level,false).allowed,false)
  assert.equal(mergePolicy(level,true).autoMerge,false)
 }
})
test('风险与署名',()=>{
 const file={filename:'docs/notes/title.txt',status:'modified',changes:2,patch:'-a\n+b'}
 assert.equal(risk([file],true),'low')
 assert.equal(risk([file],false),'high')
 assert.equal(risk([file,{...file,filename:'AGENTS.md'}],true),'high')
 assert(!mergePolicy('low',true).autoMerge)
 assert(validCommit({...commit,message:'docs: 介绍 Claude'}))
 assert(!validCommit({...commit,message:'docs: 修正\nCo-authored-by: Claude'}))
 assert(!validCommit({...commit,verification:{verified:false}}))
})
test('#27 validCommit 对齐 CLI 署名与 trailer 校验规则',()=>{
 assert(validCommit({...commit,message:'docs: 说明 Anthropic 与 Claude 规范\n\n正文提及 Claude、Anthropic、noreply@anthropic.com 应放行'}))
 assert(validCommit({...commit,message:'feat(docs): 补充说明\r\n\r\nSigned-off-by: User <user@example.org>'}))
 assert(!validCommit({...commit,verification:{verified:false}}))
 assert(!validCommit({...commit,message:'invalid header'}))
 for(const field of ['author','committer']){
  for(const bad of [
   null,
   undefined,
   {name:'',email:'user@example.org'},
   {name:'   ',email:'user@example.org'},
   {name:'User',email:''},
   {name:'User',email:'   '},
   {name:123,email:'user@example.org'},
   {name:'User',email:['user@example.org']},
   {name:'Anthropic',email:'user@example.org'},
   {name:'User',email:'noreply@anthropic.com'},
   {name:'Ｃｌａｕｄｅ',email:'user@example.org'},
   {name:'User',email:'Ａｎｔｈｒｏｐｉｃ@example.org'},
  ]){
   assert(!validCommit({...commit,[field]:bad}),`${field}:${JSON.stringify(bad)}`)
  }
 }
 for(const trailer of [
  'Co-authored-by: Anthropic <noreply@anthropic.com>',
  'Co-authored-by: Ｃｌａｕｄｅ',
  'Coauthored by: Claude',
  '🤖 Generated with Claude Code',
  'Generated with Anthropic',
  'Signed-off-by: noreply@anthropic.com',
  'Author: Claude <claude@example.org>',
  'Committer: Ａｎｔｈｒｏｐｉｃ <a@example.org>',
  'Ｃｏ-ａｕｔｈｏｒｅｄ-ｂｙ: Claude',
 ]){
  assert(!validCommit({...commit,message:`docs: 修正\n${trailer}`}),trailer)
  assert(!validCommit({...commit,message:`docs: 修正\r\n${trailer}`}),`crlf:${trailer}`)
 }
})
test('拒绝不完整上下文和超期签发',async()=>{
 assert(!await verify(acceptance,keys.publicKey,{}))
 assert(!await verify(await sign({...receipt,expiresAt:now+1801},keys.privateKey),keys.publicKey,binding))
})
test('GitHub 取证',async t=>{
 let output,comments=[],app=21,deps=[],reads=0,move=0,admin=true,more=false
 let rulesOverride,ruleReads
 let cutoff=null
 const db={prepare:()=>({bind:(repoId,pr,seen)=>{
  assert.equal(repoId,1)
  assert.equal(pr,4)
  return {run:async()=>{cutoff=Math.max(cutoff??0,seen)},first:async()=>cutoff}
 }})}
 const store=ledger(db,1,4)
 const stamp=t=>new Date(t*1000).toISOString()
 const owner=(body,at=now)=>({body,user:{type:'User',id:9,login:'admin'},created_at:stamp(at),updated_at:stamp(at)})
 t.mock.method(globalThis,'fetch',async(url,opt)=>{
  const path=new URL(url).pathname
  if(opt.method==='POST'){
   const data=JSON.parse(opt.body)
   assert.equal(data.name,'tekal/governance')
   return Response.json({...data,id:7,app:{id:21}})
  }
  if(opt.method==='PATCH'){output=JSON.parse(opt.body);return Response.json({})}
  if(path.endsWith('/rules/branches/main') && rulesOverride) return Response.json(rulesOverride(++ruleReads))
  if(path.endsWith('/rules/branches/main'))return Response.json([{type:'required_status_checks',
    parameters:{required_status_checks:[{context:'tekal/governance',integration_id:app}]}}])
  if(path.endsWith('/comments'))return Response.json(comments)
  if(path.endsWith('/admin'))return Response.json({role:admin?'admin':'member',state:'active',user:{id:9}})
  if(path.endsWith('/files'))return Response.json([{filename:'index.ts'}])
  if(path.endsWith('/commits'))return Response.json([{sha:head,commit}])
  if(path.endsWith('/blocked_by'))return Response.json(deps,{headers:more?{link:'<x>; rel="next"'}:{}})
  if(path.endsWith('/2'))return Response.json(issue)
  if(path.endsWith('/4'))return Response.json(++reads===move?{...p,head:{...p.head,sha:'c'.repeat(64)}}:p)
  throw Error(path)
 })
 const ctx=await context('demo','mock',4)
 const proof=await sign({...receipt,...ctx},keys.privateKey)
 const approval=owner('/tekal approve '+await digest(ctx))
 const post=owner('/tekal receipt '+JSON.stringify(proof))
 async function run(pass,match,storage=store){
  ruleReads=0
  reads=0
  const result=await check('demo','mock','unused',4,{acceptance:proof,publicKey:keys.publicKey,revokedAt:0,owner:true},storage)
  assert.equal(result.passed,pass,result.reason)
  assert.match(result.reason,match)
  assert.equal(output.conclusion,pass?'success':'failure')
  assert.equal(result.autoMerge,false)
  assert.equal(output.output.summary,result.reason)
  return result
 }
 await run(false,/公钥/)
 configureVerifier(keys.publicKey)
 await run(false,/授权/)
 comments=[approval]
 await run(false,/凭据/)
 comments.push(post)
 await run(true,/已验收/)
 await t.test('激活前完整预检、激活后重读及来源冲突',async()=>{
  const required=(integration_id,context='tekal/governance')=>({type:'required_status_checks',
    parameters:{required_status_checks:[{context,integration_id}]}})
  rulesOverride=()=>[]
  assert.equal((await run(true,/未绑定/)).requiredCheckBound,false)
  assert.match(output.output.title,/预检 · 未绑定/)
  assert.equal(reads,3)
  assert.equal(ruleReads,2)
  comments=[approval]
  await run(false,/凭据/)
  comments=[approval,post]
  deps=[{id:99,state:'open'}]
  await run(false,/^Issue 仍受阻或依赖不可见$/)
  assert.match(output.output.title,/未绑定/)
  deps=[]
  rulesOverride=()=>[required(22,'unrelated')]
  await run(true,/未绑定/)
  rulesOverride=()=>[required(21),required(22)]
  await run(false,/App ID/)
  rulesOverride=()=>[required(undefined)]
  await run(false,/App ID/)
  rulesOverride=()=>[{type:'required_status_checks'}]
  await run(false,/不完整/)
  for(const start of [1,2]){
   rulesOverride=i=>i===start?[required(21)]:[]
   assert.notEqual((await run(false,/绑定变化/)).requiredCheckBound,true)
  }
  rulesOverride=i=>i===1?[]:[required(22)]
  await run(false,/App ID/)
  rulesOverride=undefined
  assert.equal((await run(true,/已绑定本 App/)).requiredCheckBound,true)
 })
 app=22
 await run(false,/App ID/)
 app=null
 await run(false,/App ID/)
 app=21
 admin=false
 p.user.id=9
 const self=await context('demo','mock',4)
 comments=[owner('/tekal approve '+await digest(self)),owner('/tekal receipt '+JSON.stringify(await sign({...receipt,...self},keys.privateKey)))]
 await run(false,/授权/)
 p.user.id=10
 comments=[approval,post]
 admin=true
 move=3
 await run(false,/提交变化/)
 move=0
 deps=[{id:99,state:'open'}]
 await run(false,/受阻/)
 deps=[]
 more=true
 await run(false,/单页/)
 more=false
 issue.title='替换目标'
 await run(false,/授权/)
 issue.title='修改'
 p.body='Refs #2\nFixes #8'
 await run(false,/主 Issue/)
 p.body='Refs #2'
 comments=[approval,owner('/tekal receipt '+JSON.stringify(await sign({...receipt,...ctx,issuedAt:now-61,expiresAt:now-1},keys.privateKey)))]
 await run(false,/凭据/)
 comments=[approval,post]
 await run(false,/撤销存储/,null)
 await run(false,/撤销记录/,async()=>{throw Error()})
 await run(false,/撤销时间/,async()=>-1)
 let calls=0
 await run(false,/已撤销/,async()=>++calls===3?now:0)
 const old=await sign({...receipt,...ctx,issuedAt:now-10},keys.privateKey)
 const prior=[owner(approval.body,now-10),owner('/tekal receipt '+JSON.stringify(old),now-10)]
 comments=[...prior,owner('/tekal revoke',now-5)]
 await run(false,/授权/)
 assert.equal(cutoff,now-5)
 comments=prior
 await run(false,/授权/,ledger(db,1,4))
 await run(false,/撤销记录/,ledger(db,2,4))
 await run(false,/撤销记录/,ledger(db,1,5))
 comments=[approval,prior[1]]
 await run(false,/凭据/)
 comments=[approval,owner(prior[1].body)]
 await run(false,/重新签发/)
 comments=[owner(approval.body,cutoff),post]
 await run(false,/授权/)
 comments=[approval,post]
 await run(true,/已验收/)
 comments.push(owner('/tekal revoke'))
 await run(false,/授权/)
 comments.pop()
 await run(false,/授权/)

})
test('CLI attest 与 Worker 验签互通', async()=>{
 const {attest}=await import('../cli/index.ts')
 const {generateKeyPairSync}=await import('node:crypto')
 const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs')
 const dir=mkdtempSync(import.meta.dirname+'/.test-')
 try {
  const pair=generateKeyPairSync('ed25519')
  const path=dir+'/private'
  writeFileSync(path,pair.privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600})
  const proof=await attest({...binding,result:'pass',managedConfigVerified:true,evidence:receipt.evidence},path,now)
  const key=pair.publicKey.toCryptoKey('Ed25519',false,['verify'])
  assert(await verify(proof,key,binding,now))
  assert(!await verify(proof,key,binding,now+1800))
 } finally {rmSync(dir,{recursive:true,force:true})}
})
