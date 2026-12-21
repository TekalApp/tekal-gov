import test from 'node:test'
import assert from 'node:assert/strict'
import {check,configureVerifier,context} from './index.ts'
import {digest,sign} from './acceptance.ts'

const keys=await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])
configureVerifier(keys.publicKey)
const head='a'.repeat(64),base='b'.repeat(64),now=Math.floor(Date.now()/1000)
const repo={id:1,full_name:'TekalApp/demo',visibility:'public'}
const other={id:2,full_name:'TekalApp/other',visibility:'public'}
const author={name:'User',email:'user@example.org'}
const commit={author,committer:author,message:'fix: 修正',verification:{verified:true}}
const evidence='https://example.org/review'
const finalDelivery={result:'pass',releasePending:false,deploymentPending:false,crossRepositoryPending:false,
  evidence:{algorithm:'SHA-256',digest:'d'.repeat(64),description:'受信验收者核验的附件 SHA-256'}}
const evidenceDigest=finalDelivery.evidence.digest,evidenceDescription=finalDelivery.evidence.description

function fixture() {
  const state={body:'Refs #2\n背景 #8，关联 TekalApp/other#9。',title:'修改',message:'fix: 修正',head,
    issue:{id:3,number:2,state:'open',title:'修改',body:'验收',type:{name:'Task'},
      issue_dependencies_summary:{blocked_by:0}},deps:[],membership:'admin',cross:false}
  const calls=[]
  const owner=(body,at=now)=>({body,user:{type:'User',id:9,login:'owner'},created_at:new Date(at*1000).toISOString(),updated_at:new Date(at*1000).toISOString()})
  const stamp=()=>new Date(now*1000).toISOString()
  const resolver=async name=>{calls.push(['resolve',name]);return 'read-other'}
  globalThis.fetch=async(url,opt={})=>{
    const path=new URL(url).pathname
    calls.push([path,opt.headers?.Authorization])
    const cross=path.startsWith('/repos/TekalApp/other')
    if(cross) assert.equal(opt.headers.Authorization,'Bearer read-other')
    else assert.equal(opt.headers.Authorization,'Bearer governance')
    if(opt.method==='POST') return Response.json({id:7,name:'tekal/governance',app:{id:21},head_sha:state.head})
    if(opt.method==='PATCH') {state.output=JSON.parse(opt.body);return Response.json({})}
    if(path.endsWith('/rules/branches/main')) return Response.json([{type:'required_status_checks',
      parameters:{required_status_checks:[{context:'tekal/governance',integration_id:21}]}}])
    if(path.endsWith('/memberships/outsider')) return new Response('',{status:404})
    if(path.endsWith('/memberships/owner')) {
      if(state.membership==='404') return new Response('',{status:404})
      if(state.membership==='500') return new Response('',{status:500})
      return Response.json({role:'admin',state:'active',user:{id:9}})
    }
    if(path.endsWith('/comments')) return Response.json(state.comments||[])
    if(path.endsWith('/files')) return Response.json([{filename:'index.ts'}])
    if(path.endsWith('/commits')) return Response.json([{sha:state.head,commit:{...commit,message:state.message}}])
    if(path.endsWith('/blocked_by')) return Response.json(state.deps)
    if(path.endsWith('/issues/'+state.issue.number)) return Response.json(state.issue)
    if(cross && path==='/repos/TekalApp/other') return Response.json(state.crossRepo||other)
    if(path.endsWith('/pulls/4')) return Response.json({number:4,user:{id:10},title:state.title,state:'open',draft:false,
      base:{repo,sha:base,ref:'main'},head:{repo,sha:state.head},body:state.body,commits:1,changed_files:1,author_association:'MEMBER'})
    throw Error('unexpected '+path)
  }
  async function approve(resolve) {
    const ctx=await context('demo','governance',4,resolve)
    const proof=await sign({...ctx,result:'pass',evidence,issuedAt:now,expiresAt:now+600,
      managedConfigVerified:true,...(state.final?{finalDelivery,evidenceDigest,evidenceDescription}:{})},keys.privateKey)
    state.comments=[owner('/tekal approve '+await digest(ctx)),owner('/tekal receipt '+JSON.stringify(proof))]
    return {ctx,proof}
  }
  async function run(resolve) {
    const result=await check('demo','governance','unused',4,{},async()=>0,resolve)
    assert.equal(result.autoMerge,false)
    assert.equal(state.output.output.summary,result.reason)
    return result
  }
  return {state,calls,approve,run,resolver,stamp}
}

test('Closes 仅在最终交付签名齐全时允许，不访问证据 URL',async()=>{
  const f=fixture()
  f.state.body='Closes #12\n背景 #8，关联 TekalApp/other#9。'
  f.state.issue.number=12
  const original=globalThis.fetch
  globalThis.fetch=async(url,opt)=>{
    assert.equal(new URL(url).hostname,'api.github.com')
    return original(url,opt)
  }
  await f.approve(f.resolver)
  assert.match((await f.run(f.resolver)).reason,/最终交付/)
  f.state.final=true
  const {proof}=await f.approve(f.resolver)
  assert.equal((await f.run(f.resolver)).passed,true)
  for(const field of ['releasePending','deploymentPending','crossRepositoryPending']) {
    const bad={...JSON.parse(proof.payload),finalDelivery:{...finalDelivery,[field]:true}}
    f.state.comments[1].body='/tekal receipt '+JSON.stringify(await sign(bad,keys.privateKey))
    assert.equal((await f.run(f.resolver)).passed,false)
  }
})

test('标题、引入提交和正文混合关闭指令均拒绝，叙述编号不拒绝',async()=>{
  const f=fixture()
  await f.approve(f.resolver)
  assert.equal((await f.run(f.resolver)).passed,true)
  for(const mutate of [
    s=>s.message='fix(ci): 使用支持 SHA-256 的检出步骤 (#1)',
    s=>s.message='fix: 修复登录问题 (#2)',
    s=>s.title='fix(checks): 修复误判 (#2)',
    s=>s.body='Refs #2\n本次 fix 涉及背景 #8，但不自动关闭。'
  ]) {
    const g=fixture();mutate(g.state);await g.approve(g.resolver)
    assert.equal((await g.run(g.resolver)).passed,true)
  }
  for(const mutate of [
    s=>s.title='Fixes #2',
    s=>s.title='Closes: #3',
    s=>s.title='fix: #2',
    s=>s.message='fix: 修正\nCloses TekalApp/demo#2',
    s=>s.body='Refs #2\nResolves #8',
    s=>s.body='Refs #2\nCloses #3',
    s=>s.body='Refs #2\nfixed https://github.com/TekalApp/demo/issues/2'
  ]) {
    const g=fixture();await g.approve(g.resolver);mutate(g.state)
    assert.equal((await g.run(g.resolver)).passed,false)
  }
})

test('缺失、无效、PR、关闭 Issue 及开放阻塞依赖拒绝',async()=>{
  for(const mutate of [s=>delete s.issue,s=>s.issue={...s.issue,pull_request:{}},
    s=>s.issue.state='closed',s=>s.issue.body=' ',s=>s.issue.type={name:'Unknown'},
    s=>s.deps=[{id:8,state:'open'}],s=>s.issue.issue_dependencies_summary.blocked_by=1]) {
    const f=fixture();mutate(f.state)
    await assert.rejects(()=>context('demo','governance',4))
  }
})

test('外部用户与成员 404 忽略，其他成员故障拒绝',async()=>{
  const f=fixture()
  const {ctx,proof}=await f.approve(f.resolver)
  f.state.comments.unshift({body:'/tekal approve '+await digest(ctx),user:{type:'User',id:88,login:'outsider'},
    created_at:f.stamp(),updated_at:f.stamp()})
  assert.equal((await f.run(f.resolver)).passed,true)
  f.state.comments=f.state.comments.slice(1)
  f.state.membership='404'
  assert.match((await f.run(f.resolver)).reason,/授权/)
  f.state.comments[0].user.id=88
  f.state.membership='500'
  assert.equal((await f.run(f.resolver)).passed,false)
})

test('跨仓必须使用解析器提供的单仓令牌并回读公开身份',async()=>{
  const f=fixture()
  f.state.body='Refs TekalApp/other#12'
  f.state.issue.number=12
  f.state.cross=true
  const {ctx}=await f.approve(f.resolver)
  assert.equal(ctx.issueRepositoryId,2)
  assert.equal((await f.run(f.resolver)).passed,true)
  assert(f.calls.filter(c=>c[0]==='resolve').length>=2)
  assert(f.calls.some(c=>c[0]==='/repos/TekalApp/other'))
  await assert.rejects(()=>context('demo','governance',4))
  assert.equal((await f.run()).passed,false)
  for(const crossRepo of [{...other,full_name:'TekalApp/elsewhere'},{...other,visibility:'private'}, {...other,id:undefined}]) {
    f.state.crossRepo=crossRepo
    assert.equal((await f.run(f.resolver)).passed,false)
  }
  f.state.crossRepo=other
  f.state.body='Refs Other/demo#12'
  await assert.rejects(()=>context('demo','governance',4,f.resolver))
})

test('旧凭据不能重放到新 head 或更换主引用',async()=>{
  const f=fixture()
  const {proof}=await f.approve(f.resolver)
  f.state.body='Refs #2\n关联 #99'
  assert.equal((await f.run(f.resolver)).passed,false)
  f.state.body='Refs #2\n背景 #8，关联 TekalApp/other#9。'
  assert.equal((await f.run(f.resolver)).passed,true)
  f.state.head='c'.repeat(64)
  assert.match((await f.run(f.resolver)).reason,/授权/)
  assert.equal(JSON.parse(proof.payload).head,head)
})
