import * as fs from 'node:fs'
import {dirname,isAbsolute,parse,resolve,sep} from 'node:path'
import {execFileSync} from 'node:child_process'
import {createPublicKey} from 'node:crypto'
import {verify} from '../checks/acceptance.ts'

export function check(ok:unknown,message:string): asserts ok {if(!ok) throw new Error(message)}
const within=(parent:string,child:string)=>child===parent || child.startsWith(parent+sep)
const run=(cwd:string,...args:string[])=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()

export type Worktree={path:string,head:string,branch:string,gitdir:string,bare:boolean,current:boolean,main:boolean,locked:boolean}
export function worktrees(cwd:string):Worktree[]{
  const top=fs.realpathSync(run(cwd,'rev-parse','--show-toplevel'))
  const common=resolve(cwd,run(cwd,'rev-parse','--git-common-dir'))
  const entries=run(cwd,'worktree','list','--porcelain','-z').split('\0')
  const out:Worktree[]=[]; let w:Partial<Worktree>={}
  for(const line of entries){
    if(line.startsWith('worktree ')) w={path:fs.realpathSync(line.slice(9))}
    else if(line.startsWith('HEAD ')) w.head=line.slice(5)
    else if(line.startsWith('branch ')) w.branch=line.slice(7)
    else if(line.startsWith('gitdir ')) w.gitdir=resolve(w.path!,line.slice(7))
    else if(line==='bare') w.bare=true
    else if(line==='detached') w.branch='(detached)'
    else if(line.startsWith('locked')) w.locked=true
    else if(line===''){
      if(w.path){
        const gitdir=w.gitdir??resolve(w.path,'.git')
        out.push({...w,gitdir,bare:!!w.bare,current:w.path===top,main:false,locked:!!w.locked} as Worktree)
      }
      w={}
    }
  }
  check(out.length>0 && out.some(x=>x.current),'无法确认当前工作树')
  check(out.every(x=>fs.existsSync(x.gitdir)),'工作树元数据异常')
  const main=out.find(x=>fs.realpathSync(x.gitdir)===fs.realpathSync(common))
  check(main,'无法确认主工作树')
  main.main=true
  return out
}
function protectedPaths(cwd:string){
  const ws=worktrees(cwd)
  const paths=ws.flatMap(w=>[w.path,w.gitdir])
  paths.push(resolve(cwd,run(cwd,'rev-parse','--git-common-dir')))
  return {ws,paths:[...new Set(paths.map(p=>fs.realpathSync(p)))]}
}
function openDir(path:string):number{
  check(isAbsolute(path),'目标须为绝对路径')
  const parts=path.split(sep).filter(Boolean); let fd=fs.openSync(sep,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW)
  try{
    for(const part of parts){
      if(part==='.') continue
      const next=fs.openSync('/proc/self/fd/'+fd+'/'+part,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW)
      fs.closeSync(fd); fd=next
    }
    return fd
  }catch(e){fs.closeSync(fd);throw e}
}
export function safeParent(cwd:string,dest:string):{dir:number,name:string}{
  const parent=dirname(dest), name=parse(dest).base
  check(name && name!=='.' && name!=='..','目标文件名无效')
  const dir=openDir(parent)
  try{
    const actual=fs.realpathSync('/proc/self/fd/'+dir)
    const {paths}=protectedPaths(cwd)
    check(!paths.some(p=>within(p,actual)),'禁止写入工作树或 Git 元数据目录')
    return {dir,name}
  }catch(e){fs.closeSync(dir);throw e}
}
export function exclusiveWrite(cwd:string,dest:string,content:string){
  check(isAbsolute(dest),'目标须为绝对路径')
  const {dir,name}=safeParent(cwd,dest)
  let fd:number|undefined
  try{
    fd=fs.openSync('/proc/self/fd/'+dir+'/'+name,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600)
    fs.writeFileSync(fd,content)
    fs.fsyncSync(fd)
  }finally{if(fd!==undefined)fs.closeSync(fd);fs.closeSync(dir)}
}

export type ProbeResult={configured:boolean,format:string,signingFormat:string,probe:'verified'|'failed',verified:boolean,error?:string}
export function probeSigning(cwd:string,objectFormat:string):ProbeResult{
  let configured=false, signingFormat='openpgp'
  try{configured=run(cwd,'config','--bool','commit.gpgsign')==='true'}catch{}
  try{signingFormat=run(cwd,'config','--get','gpg.format')||'openpgp'}catch{}
  const base={configured,format:objectFormat,signingFormat,probe:'failed' as const,verified:false}
  check(configured,'未启用 commit.gpgsign')
  check(['sha1','sha256'].includes(objectFormat),'未知对象格式')
  check(signingFormat==='ssh','实测仅支持 gpg.format=ssh；其他格式保守拒绝')
  const tmp=fs.mkdtempSync('/tmp/tekal-sign-probe-')
  try{
    const isolated={HOME:tmp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null',GIT_TERMINAL_PROMPT:'0'}
    execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',tmp+'/key'],{stdio:'pipe',env:isolated})
    const pub=fs.readFileSync(tmp+'/key.pub','utf8').trim()
    fs.writeFileSync(tmp+'/allowed','probe '+pub+'\n',{mode:0o600})
    const opts={encoding:'utf8' as const,stdio:['pipe','pipe','pipe'] as ('pipe')[],env:isolated}
    const g=(...args:string[])=>execFileSync('git',args,opts).trim()
    g('init','--bare','--object-format='+objectFormat,tmp+'/objects')
    const tree=g('mktree')
    const signed=g('-c','user.name=Tekal Probe','-c','user.email=probe@invalid','-c','commit.gpgsign=true','-c','gpg.format=ssh','-c','user.signingkey='+tmp+'/key','-c','gpg.ssh.allowedSignersFile='+tmp+'/allowed','commit-tree','-S',tree,'-m','probe')
    check(/^[a-f0-9]+$/.test(signed),'签名探测返回无效对象')
    const commit=g('cat-file','commit',signed)
    check(/\ngpgsig(?:-sha256)? -----BEGIN SSH SIGNATURE-----/.test(commit),'提交缺少 SSH 签名')
    g('-c','gpg.format=ssh','-c','gpg.ssh.allowedSignersFile='+tmp+'/allowed','verify-commit',signed)
    return {...base,probe:'verified',verified:true}
  }catch(e){return {...base,probe:'failed',verified:false,error:e instanceof Error?e.message:'签名探测失败'}}
  finally{fs.rmSync(tmp,{recursive:true,force:true})}
}

export type CleanupOptions={dry:boolean;receipt?:string;context?:string;publicKey?:string;repository?:string}
export async function cleanup(cwd:string,target:string,options:CleanupOptions){
  const {ws,paths}=protectedPaths(cwd)
  const root=resolve(target)
  check(!paths.some(p=>within(p,root)&&!ws.some(w=>w.path===p)),'目标是 Git 元数据')
  const found=ws.find(w=>w.path===root || w.gitdir===root)
  check(found,'目标不是关联工作树')
  check(!found.current,'禁止清理当前工作树')
  check(!found.main,'禁止清理主工作树')
  check(!found.locked,'工作树已锁定，可能仍在活动交接')
  const status=run(root,'status','--porcelain=v1','--untracked-files=all','--ignored')
  check(!status,'工作树含未跟踪、忽略或未提交文件')
  const base=run(root,'rev-parse','--verify','HEAD')
  check(base===found.head,'工作树 HEAD 与注册信息不一致')
  check(found.branch!=='(detached)','分离 HEAD 无法证明分支合并')
  check(options.receipt && options.context && options.publicKey && options.repository,'Squash 清理须可信验收凭据及仓库身份')
  check(options.repository===run(root,'remote','get-url','origin'),'凭据仓库与本地远端不一致')
  const receipt=JSON.parse(fs.readFileSync(options.receipt,'utf8'))
  const context=JSON.parse(fs.readFileSync(options.context,'utf8'))
  check(Number.isSafeInteger(context.pr)&&context.pr>0,'验收缺少真实 PR 绑定')
  const key=createPublicKey(fs.readFileSync(options.publicKey)).toCryptoKey('Ed25519',false,['verify'])
  check(await verify(receipt,key,context),'Squash PR 验收凭据无效或过期')
  check(run(cwd,'rev-list','--count',context.head,'--not','main')==='0','验收提交尚未合入 main')
  if(context.head!==base){
    check(run(root,'rev-parse',base+'^')===context.base && run(root,'rev-list','--count',context.base+'..'+base)==='1','工作树含额外提交或基线不一致')
    const patch=(head:string)=>run(root,'diff','--binary',head+'^',head)
    check(patch(context.head)===patch(base),'Squash 内容与工作树提交不一致')
  }
  return {worktree:root,head:base,pr:context.pr,squashBindingVerified:true,delete:false}
}
