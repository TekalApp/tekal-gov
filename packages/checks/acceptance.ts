import {version} from './policy.ts'
export type Binding = {
  repositoryId:number, issueRepositoryId:number, issue:number, pr:number,
  base:string, head:string, version:string, issueDigest:string, risk:string
}
export type Receipt = Binding & {
  result:'pass', evidence:string, issuedAt:number, expiresAt:number, managedConfigVerified:true
}
const encode = (s:string)=>new TextEncoder().encode(s)
export async function digest(value:unknown) {
  const bytes = await crypto.subtle.digest('SHA-256',encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
}
// Local scheduler only. Times are Unix seconds. Never send private keys to Worker.
export async function sign(receipt:Receipt,key:CryptoKey) {
  const payload = JSON.stringify(receipt)
  const bytes = await crypto.subtle.sign('Ed25519',key,encode(payload))
  return {payload,signature:btoa(String.fromCharCode(...new Uint8Array(bytes)))}
}
export async function verify(envelope:any,key:CryptoKey,expected:Binding,now=Math.floor(Date.now()/1000)) {
  try {
    const {payload,signature} = envelope
    if(typeof payload !== 'string' || payload.length > 8192 || typeof signature !== 'string'
      || signature.length !== 88 || key.type !== 'public' ||
      !await crypto.subtle.verify('Ed25519',key,Uint8Array.from(atob(signature),c=>c.charCodeAt(0)),encode(payload))) return false
    const r = JSON.parse(payload)
    return Object.keys(expected).sort().join() === 'base,head,issue,issueDigest,issueRepositoryId,pr,repositoryId,risk,version' &&
      [expected.repositoryId,expected.issueRepositoryId,expected.issue,expected.pr].every(n=>Number.isSafeInteger(n)&&n>0) &&
      [expected.head,expected.base,expected.issueDigest].every(s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s)) &&
      expected.head!==expected.base && expected.version===version && ['high','low'].includes(expected.risk) &&
      Number.isSafeInteger(now) && Object.entries(expected).every(([k,v])=>v!==undefined && r[k]===v)
      && r.result==='pass' && r.managedConfigVerified===true &&
      typeof r.evidence==='string' && /^https:\/\/\S+$/i.test(r.evidence)
      && Number.isSafeInteger(r.issuedAt) && Number.isSafeInteger(r.expiresAt)
      && r.issuedAt<=now && now<r.expiresAt && r.expiresAt-r.issuedAt<=1800
  } catch { return false }
}
