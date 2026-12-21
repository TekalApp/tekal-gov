#!/usr/bin/env node
import {remote} from './remote.ts'
import * as fs from 'node:fs'
import {resolve,dirname} from 'node:path'
import {execFileSync} from 'node:child_process'
import {createPrivateKey,createPublicKey} from 'node:crypto'
import {sign,verify,validFinalDelivery,type Binding} from '../checks/acceptance.ts'
import {version} from '../checks/policy.ts'
import {exclusiveWrite,safeParent,probeSigning,cleanup} from './safety.ts'
function check(ok:unknown,message:string): asserts ok {if(!ok) throw new Error(message)}
function binding(x:Binding){
  check(Object.keys(x).sort().join()==='base,head,issue,issueDigest,issueRepositoryId,pr,repositoryId,risk,version' &&
    [x.issue,x.pr,x.repositoryId,x.issueRepositoryId].every(n=>Number.isSafeInteger(n)&&n>0) &&
    [x.base,x.head,x.issueDigest].every(v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v)) &&
    x.base!==x.head && x.version===version && ['low','high'].includes(x.risk),'验收上下文无效')
  return x
}

const read=(path:string)=>fs.readFileSync(path,'utf8')
const json=(path:string)=>JSON.parse(read(path))
const git=(...args:string[])=>execFileSync('git',args,{encoding:'utf8',stdio:'pipe'}).trim()
const gitAt=(cwd:string,...args:string[])=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8',stdio:'pipe'}).trim()
const quote=(s:string)=>"'"+s.replaceAll("'","'\\''")+"'"
const hook='#!/bin/sh\nexec '+quote(process.execPath)+' '+quote(import.meta.filename)+' commit-msg "$1"\n'
export function lint(message:string,...identities:string[]) {
  check(/^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^()\r\n]+\))?!?: \S/.test(message),'请使用 Conventional Commits')
  const trailers=message.split(/\r?\n/).filter(s=>/^\s*(co-?authored[- ]by|author|committer|generated|🤖|signed-off-by)/i.test(s))
  check(![...identities,...trailers].some(s=>/claude|anthropic|noreply@anthropic/i.test(s.normalize('NFKC'))),'禁止 Claude 署名')
}
export function install(path:string,dry:boolean,cwd?:string) {
  if(cwd){
    let custom=false
    try{custom=!!gitAt(cwd,'config','--get','core.hooksPath')}catch{}
    check(!custom,'已设置自定义 core.hooksPath，请移除或手动串联')
  }
  let stat
  try {stat=fs.lstatSync(path)} catch(e:any){if(e.code!=='ENOENT') throw e}
  if(stat){
    check(stat.isFile() && read(path)===hook,'已有不同 Hook，请手动串联')
    fs.accessSync(path,fs.constants.X_OK)
    return '已安装'
  }
  if(dry) return '待安装'
  fs.mkdirSync(dirname(path),{recursive:true})
  fs.writeFileSync(path,hook,{flag:'wx',mode:0o755})
  return '安装完成'
}
export function handoff(data:Record<string,string>,dest:string,dry:boolean,cwd=process.cwd()) {
  const names=['目标和验收条件','已完成','已验证','待完成及未验证','工作区及未提交文件','失败原因','技术决策','依赖与阻塞','允许修改范围','下一步']
  const content=names.map(k=>{
    check(typeof data[k]==='string' && data[k].trim(),'缺少交接字段 '+k)
    return '## '+k+'\n'+data[k]
  }).join('\n\n')
  check(!/PRIVATE KEY|gh[pousr]_|github_pat_|Bearer\s|(?:token|password|secret)\s*[:=]/i.test(content),'疑似敏感数据')
  if(dry){
    const p=safeParent(cwd,resolve(dest))
    try{check(!fs.existsSync('/proc/self/fd/'+p.dir+'/'+p.name),'目标已存在，拒绝覆盖')}finally{fs.closeSync(p.dir)}
  }
  else exclusiveWrite(cwd,resolve(dest),'请先阅读 AGENTS.md 和治理指南，核对以下记录与现场，取得写入权后按允许范围继续。\n\n'+content+'\n')
  return dry?'交接预检通过':'交接已保存'
}
export async function attest(input:any,path:string,now:number,dry=false){
  const p={...input,issuedAt:now,expiresAt:now+1800}
  const {result,evidence,managedConfigVerified,evidenceDigest,evidenceDescription,finalDelivery,...context}=input
  binding(context)
  check(result==='pass' && managedConfigVerified===true && typeof evidence==='string' &&
    /^https:\/\/\S+$/.test(evidence) && JSON.stringify(p).length<=8192,'验收结论或证据无效')
  check(evidenceDigest===undefined || (typeof evidenceDigest==='string' && /^[a-f0-9]{64}$/.test(evidenceDigest)),'证据摘要无效')
  check(evidenceDescription===undefined || (typeof evidenceDescription==='string' &&
    evidenceDescription.trim().length>0 && evidenceDescription.length<=500),'证据说明无效')
  if(finalDelivery!==undefined){
    check(validFinalDelivery(finalDelivery) && evidenceDigest===finalDelivery.evidence.digest &&
      evidenceDescription===finalDelivery.evidence.description,'最终交付凭据无效或摘要不匹配')
  }
  check(Number.isSafeInteger(now) && now>0 && Number.isSafeInteger(p.expiresAt),'签发时间无效')
  const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
  try {
    const st=fs.fstatSync(fd)
    check(st.isFile() && !(st.mode&0o077) && st.uid===process.geteuid?.(),'私钥须为仅本人可读的普通文件')
    const key=createPrivateKey(fs.readFileSync(fd))
    check(key.asymmetricKeyType==='ed25519','需要 Ed25519')
    const signingKey=key.toCryptoKey('Ed25519',false,['sign'])
    if(dry) return null
    return sign(p,signingKey)
  } finally { fs.closeSync(fd) }
}
async function run(){
  const args=process.argv.slice(2)
  if(args.includes("--repo") || args.includes("--apply") || ["provision","upgrade","activate"].includes(args[0])){
    const result=await remote(args)
    if("failed" in result && result.failed) process.exitCode=1
    return result
  }
  const dry=args.includes('--dry-run')
  const [cmd,a,b,c,...rest]=args.filter(x=>x!=='--dry-run' && x!=='--probe-signing')
  const now=Math.floor(Date.now()/1000)
  if(cmd==='attest') return await attest(json(a),b,now,dry)??'签发预检通过'
  if(cmd==='verify'){
    check(await verify(json(a),createPublicKey(read(c)).toCryptoKey('Ed25519',false,['verify']),binding(json(b))),'验收无效')
    return '验收通过'
  }
  if(cmd==='commit-msg'){
    check(git('config','--bool','commit.gpgsign')==='true','提交检查要求 commit.gpgsign=true；--no-gpg-sign 可绕过本检查')
    lint(read(a),git('var','GIT_AUTHOR_IDENT'),git('var','GIT_COMMITTER_IDENT'))
    return '提交检查通过'
  }
  if(cmd==='handoff'){
    check(b && !c,'交接参数无效')
    return handoff(json(a),resolve(b),dry)
  }
  if(cmd==='cleanup'){
    check(a && rest.length<=2,'cleanup 参数无效')
    return await cleanup(process.cwd(),resolve(a),{dry:true,receipt:b,context:c,publicKey:rest[0],repository:rest[1]})
  }
  check(['plan','init','doctor','audit'].includes(cmd),'使用 plan/init/doctor/audit/cleanup/commit-msg/handoff/attest/verify')
  const path=resolve(git('rev-parse','--git-path','hooks/commit-msg'))
  if(cmd==='init'||cmd==='plan') return install(path,dry||cmd==='plan',process.cwd())
  const format=git('rev-parse','--show-object-format')
  const status=install(path,true,process.cwd())
  let configured=false,signingFormat='openpgp'
  try{configured=git('config','--bool','commit.gpgsign')==='true'}catch{}
  try{signingFormat=git('config','--get','gpg.format')||'openpgp'}catch{}
  if(!configured || format!=='sha256'||status!=='已安装') process.exitCode=1
  const probe=args.includes('--probe-signing')?probeSigning(process.cwd(),format):null
  if(probe && !probe.verified) process.exitCode=1
  if(!probe && configured && format==='sha256' && status==='已安装') process.exitCode=2
  return {format,configured,signingFormat,hook:status,signingVerified:probe?.verified??false,probe:probe?.probe??'not-run',error:probe?.error,note:probe?'临时对象库隔离实测；未使用真实密钥或远端':'未实测签名能力；请显式追加 --probe-signing'}
}
if(import.meta.main) run().then(v=>console.log(JSON.stringify(v))).catch(e=>{
  console.error(JSON.stringify({error:e.constructor===Error && /^[\u4e00-\u9fff]/.test(e.message)?e.message:'操作失败，请检查参数、权限、文件及环境'}))
  process.exitCode=1
})
