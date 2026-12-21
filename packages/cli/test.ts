import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync} from 'node:crypto'
import {symlinkSync,chmodSync,writeFileSync,mkdtempSync,rmSync,readFileSync,mkdirSync,existsSync} from 'node:fs'
import {spawnSync,execFileSync} from 'node:child_process'
import {attest,lint,install,handoff} from './index.ts'
import {cleanup} from './safety.ts'
import {verify} from '../checks/acceptance.ts'
import {version} from '../checks/policy.ts'

const dir=mkdtempSync('/tmp/tekal-cli-test-')
const env={HOME:dir+'/home',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null',GIT_TERMINAL_PROMPT:'0'}
mkdirSync(env.HOME)
const git=(cwd:string,...args:string[])=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8',stdio:'pipe',env}).trim()
const cli=(cwd:string,...args:string[])=>spawnSync(process.execPath,[import.meta.dirname+'/index.ts',...args],{cwd,encoding:'utf8',env})
test.after(()=>rmSync(dir,{recursive:true,force:true}))

function repo(name:string){
  const path=dir+'/'+name; mkdirSync(path)
  git(path,'init','--object-format=sha256','-b','main')
  git(path,'config','user.name','Test'); git(path,'config','user.email','test@example.org')
  writeFileSync(path+'/file','one\n'); git(path,'add','file'); git(path,'commit','-m','feat: initial')
  return path
}
const data=Object.fromEntries('目标和验收条件 已完成 已验证 待完成及未验证 工作区及未提交文件 失败原因 技术决策 依赖与阻塞 允许修改范围 下一步'.split(' ').map(k=>[k,'无']))

test('hook 幂等、拒绝覆盖及自定义 hooksPath',()=>{
  const path=dir+'/hook'
  assert.equal(install(path,true),'待安装'); install(path,false)
  assert.equal(install(path,false),'已安装')
  writeFileSync(path,'custom'); assert.throws(()=>install(path,false))
  assert.equal(readFileSync(path,'utf8'),'custom')
  const r=repo('hooks'); git(r,'config','core.hooksPath','.custom-hooks')
  assert.throws(()=>install(r+'/.git/hooks/commit-msg',false,r))
  lint('feat(ui): 示例'); assert.throws(()=>lint('bad'))
  assert.throws(()=>lint('fix: x','Claude')); assert.throws(()=>lint('fix: x\nCo-authored-by: Claude'))
})

test('交接拒绝全部工作树、Git 元数据、符号链接及覆盖',()=>{
  const main=repo('handoff-main'), linked=dir+'/handoff-linked'
  git(main,'worktree','add','-b','topic',linked)
  const dest=dir+'/handoff.md'
  assert.throws(()=>handoff(data,main+'/note.md',false,main))
  assert.throws(()=>handoff(data,linked+'/note.md',false,main))
  assert.throws(()=>handoff(data,main+'/.git/note.md',false,main))
  assert.throws(()=>handoff(data,linked+'/.git/note.md',false,main))
  handoff(data,dest,false,main); assert.throws(()=>handoff(data,dest,false,main))
  assert.throws(()=>handoff(data,dest,true,main))
  symlinkSync(main,dir+'/escape')
  assert.throws(()=>handoff(data,dir+'/escape/note.md',false,main))
  assert.equal(existsSync(main+'/note.md'),false)
})

test('doctor 区分配置与真实签名探测及退出码',()=>{
  const r=repo('doctor'); git(r,'config','commit.gpgsign','true'); git(r,'config','gpg.format','ssh')
  assert.equal(cli(r,'doctor').status,1) // 尚未安装 Hook
  install(r+'/.git/hooks/commit-msg',false)
  git(r,'config','core.hooksPath','.hooks')
  assert.equal(cli(r,'doctor').status,1)
  git(r,'config','--unset','core.hooksPath')
  const unprobed=cli(r,'doctor')
  assert.equal(unprobed.status,2)
  assert.deepEqual(JSON.parse(unprobed.stdout).probe,'not-run')
  const verified=cli(r,'doctor','--probe-signing')
  assert.equal(verified.status,0,verified.stdout+verified.stderr)
  assert.equal(JSON.parse(verified.stdout).signingVerified,true)
  git(r,'config','commit.gpgsign','false')
  assert.equal(cli(r,'doctor','--probe-signing').status,1)
})

test('commit-msg 验证 gpgsign 配置，no-gpg-sign 无法完全阻止',()=>{
  const r=repo('commit'); writeFileSync(r+'/msg','docs: 示例')
  assert.equal(cli(r,'commit-msg','msg').status,1)
  git(r,'config','commit.gpgsign','true')
  assert.equal(cli(r,'commit-msg','msg').status,0)
  const hook=r+'/.git/hooks/commit-msg'; install(hook,false)
  writeFileSync(r+'/git','#!/bin/sh\nif [ "$1" = config ]; then echo true; else echo "$IDENT"; fi\n',{mode:0o700})
  const run=(IDENT:string)=>spawnSync(hook,[r+'/msg'],{cwd:r,env:{HOME:env.HOME,PATH:r,IDENT}})
  assert.equal(run('作者 <a@example.org>').status,0)
  assert.equal(run('Claude').status,1)
})

test('cleanup 默认只读并保守拒绝危险工作树',async()=>{
  const main=repo('cleanup-main'), linked=dir+'/cleanup-linked'
  git(main,'worktree','add','-b','cleanup-topic',linked)
  await assert.rejects(cleanup(main,main,{dry:true}))
  await assert.rejects(cleanup(main,linked,{dry:true}))
  await assert.rejects(cleanup(main,main+'/.git',{dry:true}))
  writeFileSync(linked+'/extra','x')
  await assert.rejects(cleanup(main,linked,{dry:true}))
  rmSync(linked+'/extra')
  writeFileSync(linked+'/new','x')
  await assert.rejects(cleanup(main,linked,{dry:true}))
  rmSync(linked+'/new')
  writeFileSync(linked+'/file','dirty\n')
  await assert.rejects(cleanup(main,linked,{dry:true}))
  git(linked,'checkout','--','file')
  writeFileSync(main+'/.git/info/exclude','ignored\n')
  writeFileSync(linked+'/ignored','x')
  await assert.rejects(cleanup(main,linked,{dry:true}))
  rmSync(linked+'/ignored')
  const head=git(linked,'rev-parse','HEAD')
  await assert.rejects(cleanup(main,linked,{dry:true,receipt:'x',context:'x',publicKey:'x',repository:'x'}))
  assert.equal(existsSync(linked),true)
  assert.equal(head,git(linked,'rev-parse','HEAD'))
  const extraMain=repo('extra-main'), extra=dir+'/extra-linked'
  git(extraMain,'worktree','add','-b','extra-topic',extra)
  writeFileSync(extra+'/file','extra\n'); git(extra,'commit','-am','feat: extra')
  await assert.rejects(cleanup(extraMain,extra,{dry:true}))
})

test('Squash cleanup 需要有效真实 PR 验收绑定，且仍不删除',async()=>{
  const main=repo('squash-main'), linked=dir+'/squash-linked'
  git(main,'worktree','add','-b','squash-topic',linked)
  git(main,'remote','add','origin','https://example.org/repo.git')
  writeFileSync(linked+'/file','squash change\n'); git(linked,'commit','-am','feat: topic change')
  const originalBase=git(main,'rev-parse','HEAD')
  git(main,'merge','--squash','squash-topic'); git(main,'commit','-m','feat: squash topic')
  const squash=git(main,'rev-parse','HEAD'), head=git(linked,'rev-parse','HEAD'), pair=generateKeyPairSync('ed25519')
  assert.notEqual(head,squash)
  const ctx={repositoryId:1,issueRepositoryId:2,issue:3,pr:4,base:originalBase,head:squash,issueDigest:'c'.repeat(64),version,risk:'high'}
  const input={...ctx,result:'pass',managedConfigVerified:true,evidence:'https://example.org/pr/4'}
  const key=pair.privateKey.toCryptoKey('Ed25519',false,['sign'])
  const now=Math.floor(Date.now()/1000)
  writeFileSync(dir+'/pub',pair.publicKey.export({format:'pem',type:'spki'}))
  writeFileSync(dir+'/squash-key',pair.privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600})
  const receipt=await attest(input,dir+'/squash-key',now)
  writeFileSync(dir+'/receipt',JSON.stringify(receipt)); writeFileSync(dir+'/ctx',JSON.stringify(ctx))
  const result=await cleanup(main,linked,{dry:true,receipt:dir+'/receipt',context:dir+'/ctx',publicKey:dir+'/pub',repository:'https://example.org/repo.git'})
  assert.equal(result.squashBindingVerified,true); assert.equal(result.delete,false)
  assert.ok(existsSync(linked))
  git(main,'worktree','lock','--reason','handoff active',linked)
  await assert.rejects(cleanup(main,linked,{dry:true,receipt:dir+'/receipt',context:dir+'/ctx',publicKey:dir+'/pub',repository:'https://example.org/repo.git'}),/活动交接/)
  git(main,'worktree','unlock',linked)
  writeFileSync(dir+'/receipt','{}')
  await assert.rejects(cleanup(main,linked,{dry:true,receipt:dir+'/receipt',context:dir+'/ctx',publicKey:dir+'/pub',repository:'https://example.org/repo.git'}))
})

test('checks 互通',async()=>{
  const pair=generateKeyPairSync('ed25519'), key=pair.publicKey.toCryptoKey('Ed25519',false,['verify'])
  const path=dir+'/key'; writeFileSync(path,pair.privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600})
  const ctx={repositoryId:1,issueRepositoryId:2,issue:3,pr:4,base:'a'.repeat(64),head:'b'.repeat(64),issueDigest:'c'.repeat(64),version,risk:'high'}
  const input={...ctx,result:'pass',managedConfigVerified:true,evidence:'https://example.org/test'}
  symlinkSync(path,dir+'/link'); await assert.rejects(attest(input,dir+'/link',100))
  chmodSync(path,0o644); await assert.rejects(attest(input,path,100)); chmodSync(path,0o600)
  assert.equal(await attest(input,path,100,true),null)
  const e=await attest(input,path,100)
  assert.ok(await verify(e,key,ctx,100)); assert.ok(!await verify(e,key,ctx,1900))
  assert.ok(!await verify(e,key,{...ctx,issue:5},101))
  await assert.rejects(attest({...input,result:'fail'},path,100))
  writeFileSync(dir+'/public',pair.publicKey.export({format:'pem',type:'spki'}))
  writeFileSync(dir+'/input',JSON.stringify(input)); writeFileSync(dir+'/context',JSON.stringify(ctx))
  const res=cli(dir,'attest','input','key'); assert.equal(res.status,0)
  writeFileSync(dir+'/signed',res.stdout)
  assert.equal(cli(dir,'verify','signed','context','public').status,0)
  writeFileSync(dir+'/context','{}'); assert.equal(cli(dir,'verify','signed','context','public').status,1)
})

test('attest 支持 Closes 最终交付字段并拒绝非法或未知字段',async()=>{
  const pair=generateKeyPairSync('ed25519'), key=pair.publicKey.toCryptoKey('Ed25519',false,['verify'])
  const path=dir+'/closes-key'; writeFileSync(path,pair.privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600})
  const ctx={repositoryId:1,issueRepositoryId:2,issue:3,pr:4,base:'a'.repeat(64),head:'b'.repeat(64),issueDigest:'c'.repeat(64),version,risk:'high'}
  const evidenceDigest='d'.repeat(64)
  const evidenceDescription='交付物校验摘要'
  const finalDelivery={
    result:'pass' as const, releasePending:false as const, deploymentPending:false as const, crossRepositoryPending:false as const,
    evidence:{algorithm:'SHA-256' as const,digest:evidenceDigest,description:evidenceDescription}
  }
  const input={...ctx,result:'pass',managedConfigVerified:true,evidence:'https://example.org/closes',
    evidenceDigest,evidenceDescription,finalDelivery}
  assert.equal(await attest(input,path,100,true),null)
  const envelope=await attest(input,path,100)
  assert.ok(envelope && await verify(envelope,key,ctx,100))
  await assert.rejects(attest({...input,finalDelivery:{...finalDelivery,releasePending:true}},path,100))
  await assert.rejects(attest({...input,evidenceDigest:'e'.repeat(64)},path,100))
  await assert.rejects(attest({...input,evidenceDescription:'mismatch'},path,100))
  await assert.rejects(attest({...input,unknownField:true},path,100))
})
