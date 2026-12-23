import test from 'node:test'
import assert from 'node:assert/strict'
import {files,mergeManagedFile} from './files.ts'

const repos=['.github','tekal-app','tekal-gov']
const paths=['.gitignore','.claude/settings.json','AGENTS.md','CLAUDE.md','GEMINI.md','docs/GOVERNANCE-CORE.md']

test('三仓现有受管模板可创建并二次执行零写',()=>{
  for(const repo of repos) {
    for(const path of paths) {
      const desired=files(repo)[path]
      const created=mergeManagedFile(repo,path,null)
      assert.deepEqual(created,{status:'create',content:desired})
      assert.deepEqual(mergeManagedFile(repo,path,desired),{status:'unchanged'})
      assert.deepEqual(mergeManagedFile(repo,path,created.content!),{status:'unchanged'})
    }
  }
})

test('gitignore 保留真实环境扩展及已有 staging 否定规则',()=>{
  const current='node_modules/\n\n# 临时材料默认不提交；staging/README.md 等显式文档仍可被跟踪。\nstaging/**\n!staging/README.md\n\n# 本机环境与工具输出\n.env\n.env.*\n!.env.example\n*.log\ncoverage/\n.DS_Store\n.wrangler/\n.dev.vars\n'
  assert.deepEqual(mergeManagedFile('tekal-gov','.gitignore',current),{status:'unchanged'})
})

test('gitignore 仅追加缺失受管项且二次执行零写',()=>{
  const current='node_modules/\n.env\n.env.*\n!.env.example\n'
  const result=mergeManagedFile('tekal-app','.gitignore',current)
  assert.equal(result.status,'update')
  assert.equal(result.content,current+'/staging/*\n!/staging/README.md\n')
  assert.deepEqual(mergeManagedFile('tekal-app','.gitignore',result.content!),{status:'unchanged'})
})

test('gitignore 不把普通否定模式当作受管例外',()=>{
  const current='!.env.example\n!*.local\n'
  const result=mergeManagedFile('.github','.gitignore',current)
  assert.equal(result.status,'update')
  assert(result.content!.startsWith(current))
  assert(result.content!.endsWith('/staging/*\n!/staging/README.md\n'))
  assert.deepEqual(mergeManagedFile('.github','.gitignore',result.content!),{status:'unchanged'})
})

test('gitignore 修复先于受管忽略规则的例外并保留原行',()=>{
  const current='!/staging/README.md\n.env\n'
  const result=mergeManagedFile('tekal-gov','.gitignore',current)
  assert.equal(result.status,'update')
  assert(result.content!.startsWith(current))
  assert.equal(result.content,current+'/staging/*\n!/staging/README.md\n')
  assert.deepEqual(mergeManagedFile('tekal-gov','.gitignore',result.content!),{status:'unchanged'})
})

test('settings 结构化合并不丢失用户及 attribution 扩展',()=>{
  const current=JSON.stringify({permissions:{allow:['Read']},attribution:{commit:'old',pr:'old',custom:'keep'},theme:'dark'},null,4)+'\n'
  const result=mergeManagedFile('tekal-app','.claude/settings.json',current)
  assert.equal(result.status,'update')
  assert.deepEqual(JSON.parse(result.content!),{
    permissions:{allow:['Read']},attribution:{commit:'',pr:'',sessionUrl:false,custom:'keep'},theme:'dark'
  })
  assert.deepEqual(mergeManagedFile('tekal-app','.claude/settings.json',result.content!),{status:'unchanged'})
})

test('settings 语义相同不重排格式',()=>{
  const current='{"attribution":{"pr":"","commit":"","sessionUrl":false},"custom":true}'
  assert.deepEqual(mergeManagedFile('tekal-gov','.claude/settings.json',current),{status:'unchanged'})
})

test('settings 无法安全解析时显式冲突且不覆盖',()=>{
  for(const [current,reason] of [
    ['{','invalid-json'],
    ['[]','invalid-settings'],
    ['{"attribution":[]}','invalid-attribution'],
    ['{"attribution":{"commit":{"custom":"keep"}}}','invalid-attribution-value']
  ]) {
    assert.deepEqual(mergeManagedFile('tekal-gov','.claude/settings.json',current),{status:'conflict',reason})
  }
})

test('Markdown 仅更新受管段落并保留前中后自定义段',()=>{
  for(const repo of repos) {
    for(const path of paths.slice(2)) {
      const previous=files('tekal-gov')[path]
      const boundary=previous.indexOf('\n\n')
      const current='# 用户前言\n\n自定义说明。\n\n'+previous.slice(0,boundary)+
        '\n\n## 用户扩展\n\n保留此段。\n\n'+previous.slice(boundary+2)+'\n\n# 用户尾注\n\n自定义内容。\n'
      const result=mergeManagedFile(repo,path,current)
      if(repo==='tekal-gov') {
        assert.deepEqual(result,{status:'unchanged'})
        continue
      }
      assert.equal(result.status,'update')
      assert(result.content!.includes('# 用户前言\n\n自定义说明。\n\n'))
      assert(result.content!.includes('## 用户扩展\n\n保留此段。'))
      assert(result.content!.includes('# 用户尾注\n\n自定义内容。\n'))
      assert(result.content!.includes(`TekalApp/${repo}`))
      if(repo!=='tekal-gov') assert(!result.content!.includes('TekalApp/tekal-gov；'))
      assert.deepEqual(mergeManagedFile(repo,path,result.content!),{status:'unchanged'})
    }
  }
})

test('Markdown 自定义段不改变时零写',()=>{
  const desired=files('tekal-app')['AGENTS.md']
  const current='# 自定义\n\n'+desired+'\n# 自定义尾部\n'
  assert.deepEqual(mergeManagedFile('tekal-app','AGENTS.md',current),{status:'unchanged'})
})

test('Markdown 受管内容缺失、修改、重排或重复时冲突不覆盖',()=>{
  const desired=files('tekal-app')['AGENTS.md']
  const blocks=desired.split('\n\n')
  const variants=[
    blocks.slice(1).join('\n\n'),
    desired.replace('主会话只调度和汇总','主会话由用户自行调度'),
    [blocks[1],blocks[0],...blocks.slice(2)].join('\n\n'),
    blocks[0]+'\n\n'+desired,
    desired+'用户直接追加而不分段'
  ]
  for(const current of variants) {
    const result=mergeManagedFile('tekal-app','AGENTS.md',current)
    assert.deepEqual(result,{status:'conflict',reason:'unrecognized-managed-block'})
    assert.equal(result.content,undefined)
  }
})

test('未知路径和非法内容显式冲突，仓库名仍严格校验',()=>{
  assert.deepEqual(mergeManagedFile('tekal-app','README.md',null),{status:'conflict',reason:'unknown-managed-path'})
  assert.deepEqual(mergeManagedFile('tekal-app','../AGENTS.md',null),{status:'conflict',reason:'unknown-managed-path'})
  assert.deepEqual(mergeManagedFile('tekal-app','toString',null),{status:'conflict',reason:'unknown-managed-path'})
  assert.deepEqual(mergeManagedFile('tekal-app','AGENTS.md',123 as any),{status:'conflict',reason:'invalid-current-content'})
  assert.throws(()=>mergeManagedFile('../tekal-app','AGENTS.md',null),TypeError)
})
