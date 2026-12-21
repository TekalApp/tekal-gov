import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync} from 'node:crypto'
import {symlinkSync,chmodSync,writeFileSync,mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {attest,lint,install,handoff} from './index.ts'
import {verify} from '../checks/acceptance.ts'
import {version} from '../checks/policy.ts'
const dir=mkdtempSync(import.meta.dirname+'/.test-')
test.after(()=>rmSync(dir,{recursive:true,force:true}))
test('hook',()=>{
  const path=dir+'/hook'
  assert.equal(install(path,true),'待安装')
  install(path,false)
  assert.equal(install(path,false),'已安装')
  writeFileSync(path,'custom')
  assert.throws(()=>install(path,false))
  assert.equal(readFileSync(path,'utf8'),'custom')
  lint('feat(ui): 示例')
  assert.throws(()=>lint('bad'))
  assert.throws(()=>lint('fix: x','Claude'))
  assert.throws(()=>lint('fix: x\nCo-authored-by: Claude'))
})
test('交接',()=>{
  const data=Object.fromEntries('目标和验收条件 已完成 已验证 待完成及未验证 工作区及未提交文件 失败原因 技术决策 依赖与阻塞 允许修改范围 下一步'.split(' ').map(k=>[k,'无']))
  const path=dir+'/note'
  assert.throws(()=>handoff({},path,false))
  handoff(data,path,false)
  assert.throws(()=>handoff(data,path,false))
})
test('checks 互通',async()=>{
  const pair=generateKeyPairSync('ed25519')
  const key=pair.publicKey.toCryptoKey('Ed25519',false,['verify'])
  const path=dir+'/key'
  writeFileSync(path,pair.privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600})
  const ctx={repositoryId:1,issueRepositoryId:2,issue:3,pr:4,base:'a'.repeat(64),head:'b'.repeat(64),issueDigest:'c'.repeat(64),version,risk:'high'}
  const input={...ctx,result:'pass',managedConfigVerified:true,evidence:'https://example.org/test'}
  symlinkSync(path,dir+"/link")
  await assert.rejects(attest(input,dir+"/link",100))
  chmodSync(path,0o644)
  await assert.rejects(attest(input,path,100))
  chmodSync(path,0o600)
  assert.equal(await attest(input,path,100,true),null)
  const e=await attest(input,path,100)
  assert.ok(await verify(e,key,ctx,100))
  assert.ok(!await verify(e,key,ctx,1900))
  assert.ok(!await verify(e,key,{...ctx,issue:5},101))
  await assert.rejects(attest({...input,result:'fail'},path,100))
  writeFileSync(dir+'/public',pair.publicKey.export({format:'pem',type:'spki'}))
  const run=(...args:string[])=>spawnSync(process.execPath,[import.meta.dirname+'/index.ts',...args],{cwd:dir,encoding:'utf8'})
  writeFileSync(dir+'/input',JSON.stringify(input))
  writeFileSync(dir+'/ctx',JSON.stringify(ctx))
  const res=run('attest','input','key')
  assert.equal(res.status,0)
  writeFileSync(dir+'/signed',res.stdout)
  assert.equal(run('verify','signed','ctx','public').status,0)
  writeFileSync(dir+'/ctx','{}')
  assert.equal(run('verify','signed','ctx','public').status,1)
})
test('模拟身份和提交入口',()=>{
  writeFileSync(dir+'/git','#!/bin/sh\necho "$IDENT"\n',{mode:0o700})
  install(dir+'/commit-msg',false)
  writeFileSync(dir+'/msg','docs: 示例')
  const run=(IDENT:string)=>spawnSync(dir+'/commit-msg',[dir+'/msg'],{env:{PATH:dir,IDENT}})
  assert.equal(run('作者 <a@example.org>').status,0)
  assert.equal(run('Claude').status,1)
})
