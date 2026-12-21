// Trusted scheduler only. Keep stdout machine-readable.
import {context} from './index.ts'
import {digest} from './acceptance.ts'
try {
  const token=process.env.TEKAL_GOVERNANCE_TOKEN
  if(!token) throw Error()
  const binding=await context(process.argv[2],token,Number(process.argv[3]))
  console.error('/tekal approve '+await digest(binding))
  console.log(JSON.stringify(binding))
} catch {
  console.error('取证失败，请核对令牌范围、PR、Issue、依赖及签名。')
  process.exitCode=1
}
