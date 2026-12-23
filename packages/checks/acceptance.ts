export type Binding = {
  repositoryId:number, issueRepositoryId:number, issue:number, pr:number,
  base:string, head:string, version:string, issueDigest:string, risk:string,
  closesIssue:boolean
}
const encode = (s:string)=>new TextEncoder().encode(s)
export async function digest(value:unknown) {
  const bytes = await crypto.subtle.digest('SHA-256',encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
}
