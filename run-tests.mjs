import { globSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const files = ['packages', 'services'].flatMap(root => {
  const tests = globSync(root + '/**/{test,*.test}.{ts,mjs}', {
    exclude: ['**/node_modules/**']
  })
  if (!tests.length) throw new Error(root + ' 未发现测试文件')
  console.log(root + ' 测试文件数 ' + tests.length)
  return tests.sort()
})
const result = spawnSync(process.execPath, [...process.argv.slice(2), '--test', ...files], { stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
