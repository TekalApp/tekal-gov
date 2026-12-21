import {version} from './policy.ts'
export type Binding = {
  repositoryId:number, issueRepositoryId:number, issue:number, pr:number,
  base:string, head:string, version:string, issueDigest:string, risk:string
}
export type FinalDelivery = {
  result:'pass', releasePending:false, deploymentPending:false, crossRepositoryPending:false,
  evidence:{algorithm:'SHA-256', digest:string, description:string}
}
export type Receipt = Binding & {
  result:'pass', evidence:string, issuedAt:number, expiresAt:number, managedConfigVerified:true,
  // Additive fields keep the existing CLI binding/evidence contract intact.
  evidenceDigest?:string, evidenceDescription?:string, finalDelivery?:FinalDelivery
}
const sha256 = (s:unknown):s is string => typeof s==='string' && /^[a-f0-9]{64}$/.test(s)
export function validFinalDelivery(value:any):boolean {
  return value?.result==='pass' && value.releasePending===false &&
    value.deploymentPending===false && value.crossRepositoryPending===false &&
    value.evidence?.algorithm==='SHA-256' && sha256(value.evidence.digest) &&
    typeof value.evidence.description==='string' && value.evidence.description.trim().length>0 &&
    value.evidence.description.length<=500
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
      [expected.head,expected.base,expected.issueDigest].every(sha256) &&
      expected.head!==expected.base && expected.version===version && ['high','low'].includes(expected.risk) &&
      Number.isSafeInteger(now) && Object.entries(expected).every(([k,v])=>v!==undefined && r[k]===v)
      && r.result==='pass' && r.managedConfigVerified===true &&
      typeof r.evidence==='string' && /^https:\/\/\S+$/i.test(r.evidence)
      && (!r.finalDelivery || (validFinalDelivery(r.finalDelivery) &&
        r.evidenceDigest===r.finalDelivery.evidence.digest &&
        r.evidenceDescription===r.finalDelivery.evidence.description))
      && (r.evidenceDigest===undefined || sha256(r.evidenceDigest))
      && (r.evidenceDescription===undefined || (typeof r.evidenceDescription==='string' &&
        r.evidenceDescription.trim().length>0 && r.evidenceDescription.length<=500))
      && Number.isSafeInteger(r.issuedAt) && Number.isSafeInteger(r.expiresAt)
      && r.issuedAt<=now && now<r.expiresAt && r.expiresAt-r.issuedAt<=1800
  } catch { return false }
}
