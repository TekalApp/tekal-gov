import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {Worker} from 'node:worker_threads'
import {files,RETIRED_MANAGED_PATHS,SPEC_RELEASE} from './files.ts'

const names = ['.gitignore','.claude/settings.json','AGENTS.md','PROJECT.md','CLAUDE.md','GEMINI.md']

test('生成完整通用文件且不依赖仓库内容',()=>{
  assert.deepEqual([...RETIRED_MANAGED_PATHS],['docs/GOVERNANCE-CORE.md'])
  for(const repo of ['.github','tekal-gov','tekal-app']) {
    const result=files(repo)
    assert.deepEqual(Object.keys(result).sort(),[...names].sort())
    assert(!Object.keys(result).some(name=>/^README\.md$/i.test(name)))
    assert(!Object.hasOwn(result,'docs/GOVERNANCE-CORE.md'))
    assert.match(result['AGENTS.md'],/^<!-- tekal:managed-file id="agents-entry" version="tekal-v2" checksum="[0-9a-f]{16}" DO NOT EDIT: /)
    assert.match(result['AGENTS.md'],new RegExp(`TekalApp/${repo.replace('.','\\.')}`))
    assert.match(result['AGENTS.md'],/PROJECT\.md/)
    assert.match(result['AGENTS.md'],/离线核心治理规则/)
    assert.match(result['AGENTS.md'],/禁止 Claude/)
    assert.match(result['AGENTS.md'],/一次性明确授权/)
    assert.match(result['AGENTS.md'],/--admin/)
    assert.match(result['AGENTS.md'],/--auto/)
    assert.ok(result['AGENTS.md'].includes(`固定版本为 ${SPEC_RELEASE.tag}`))
    assert.ok(result['AGENTS.md'].includes(SPEC_RELEASE.commit))
    assert.match(SPEC_RELEASE.commit,/^[0-9a-f]{64}$/)
    assert.match(result['PROJECT.md'],new RegExp(`TekalApp/${repo.replace('.','\\.')}`))
    assert.match(result['PROJECT.md'],/\[AGENTS\.md\]\(AGENTS\.md\)/)
    assert(!result['PROJECT.md'].includes('tekal:managed-file'))
    assert.match(result['CLAUDE.md'],/^<!-- tekal:managed-file id="claude-entry" version="tekal-v2" checksum="[0-9a-f]{16}" DO NOT EDIT: /)
    assert.match(result['CLAUDE.md'],/^@AGENTS\.md$/m)
    assert.match(result['CLAUDE.md'],/^@PROJECT\.md$/m)
    assert.match(result['GEMINI.md'],/^<!-- tekal:managed-file id="gemini-entry" version="tekal-v2" checksum="[0-9a-f]{16}" DO NOT EDIT: /)
    assert.match(result['GEMINI.md'],/^@\.\/AGENTS\.md$/m)
    assert.match(result['GEMINI.md'],/^@\.\/PROJECT\.md$/m)
    assert.deepEqual(JSON.parse(result['.claude/settings.json']),{attribution:{commit:'',pr:'',sessionUrl:false}})
    assert.equal(result['.gitignore'],'/staging/*\n!/staging/README.md\n')
  }
  assert.deepEqual(files('tekal-app'),files('tekal-app'))
  for(const repo of ['', '.', '..', '../tekal-app', 'a/b', 'a b', 'a\nb']) {
    assert.throws(()=>files(repo),TypeError)
  }
})

test('仅创建缺失文件，已有文件保持逐字节不变',()=>{
  const root=mkdtempSync(import.meta.dirname+'/.test-')
  try {
    const existing=join(root,'PROJECT.md')
    writeFileSync(existing,'用户已有内容\n')
    for(let round=0;round<2;round++) {
      for(const [name,content] of Object.entries(files('tekal-app'))) {
        const path=join(root,name)
        mkdirSync(dirname(path),{recursive:true})
        try { writeFileSync(path,content,{flag:'wx'}) } catch(error:any) {
          if(error.code!=='EEXIST') throw error
        }
      }
    }
    assert.equal(readFileSync(existing,'utf8'),'用户已有内容\n')
    for(const name of names.filter(name=>name!=='PROJECT.md')) {
      assert.equal(readFileSync(join(root,name),'utf8'),files('tekal-app')[name])
    }
  } finally { rmSync(root,{recursive:true,force:true}) }
})

test('Worker 可原生导入并调用',async()=>{
  const url=new URL('./files.ts',import.meta.url)
  const worker=new Worker(`import {parentPort} from 'node:worker_threads'; import {files,RETIRED_MANAGED_PATHS} from ${JSON.stringify(url.href)}; parentPort.postMessage({settings:files('tekal-gov')['.claude/settings.json'],retired:RETIRED_MANAGED_PATHS})`,{eval:true})
  try {
    const result=await new Promise<{settings:string,retired:readonly string[]}>((resolve,reject)=>{
      worker.once('message',resolve)
      worker.once('error',reject)
    })
    assert.deepEqual(JSON.parse(result.settings),{attribution:{commit:'',pr:'',sessionUrl:false}})
    assert.deepEqual([...result.retired],['docs/GOVERNANCE-CORE.md'])
  } finally { await worker.terminate() }
})
