export const version = 'tekal-v4'
export function risk(files:any[], internal:boolean) {
  // Only plain text edits qualify. Markdown can contain executable directives.
  return internal && files.length && files.every(f => {
    if (f.status !== 'modified' || !/^docs\/notes\/[a-z0-9-]+\.txt$/.test(f.filename)
      || /security|policy|governance|deploy|release|agent/i.test(f.filename)
      || typeof f.patch !== 'string') return false
    const lines = f.patch.split('\n').filter((s:string)=>/^[+-]/.test(s))
    return lines.length === f.changes && lines.length > 0 &&
      lines.every((s:string)=>/^[+-][\p{L}\p{N} .,，。！？!?、]+$/u.test(s))
  }) ? 'low' : 'high'
}
export function mergePolicy(level:string, ownerApproved:boolean) {
  return {allowed: ownerApproved === true && (level === 'low' || level === 'high'), autoMerge:false, merger:'owner'}
}
const forbiddenAttribution = /claude|anthropic|noreply@anthropic/i
const trailerLine = /^\s*(?:co-?authored[- ]by|author|committer|generated|🤖|signed-off-by)/i
const attributionHeader = /^(?:co-authored-by|co-authoredby|author|committer|generated|signed-off-by)\s*:/i
const generatedWith = /^generated\s+(?:with|by|using)\s+/i
const homoglyphs:Record<string,string>={
  'А':'A','а':'a','В':'B','в':'b','Е':'E','е':'e','К':'K','к':'k','М':'M','м':'m','Н':'H','н':'h',
  'О':'O','о':'o','Р':'P','р':'p','С':'C','с':'c','Т':'T','т':'t','Х':'X','х':'x','І':'I','і':'i',
  'Ӏ':'L','ӏ':'l','Ԁ':'D','ԁ':'d','П':'P','п':'n','Һ':'H','һ':'h','ո':'n','Ո':'N',
  'Α':'A','α':'a','Β':'B','β':'b','Ε':'E','ε':'e','Η':'H','η':'h','Ι':'I','ι':'i','Κ':'K','κ':'k',
  'Μ':'M','μ':'m','Ν':'N','ν':'n','Ο':'O','ο':'o','Ρ':'P','ρ':'p','Τ':'T','τ':'t','Υ':'Y','υ':'u',
  'Χ':'X','χ':'x','Ϲ':'C','ϲ':'c','Σ':'C','σ':'c','ς':'c','ͻ':'c',
  'ᴀ':'a','ᴄ':'c','ᴅ':'d','ᴇ':'e','ʜ':'h','ɪ':'i','ʟ':'l','ɴ':'n','ᴏ':'o','ᴘ':'p','ʀ':'r','ᴛ':'t','ᴜ':'u',
  'ս':'u','Ս':'U','ɗ':'d','Ɗ':'D','ƭ':'t','Ƭ':'T','հ':'h','Հ':'H','ı':'i'
}
export function normalizeAttribution(value:string) {
  return value.normalize('NFKC').normalize('NFD')
    .replace(/[\p{Cf}\p{Mn}\p{Me}\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u115F\u1160\u3164\uFFA0\u2800]/gu,'')
    .replace(/[\s\S]/gu,ch=>homoglyphs[ch]??ch)
}
export function validAttributionLine(line:string) {
  const normalized=normalizeAttribution(line)
  return !trailerLine.test(normalized) || !forbiddenAttribution.test(normalized)
}
function stripAttributionDecoration(line:string) {
  return line.replace(/^\s*(?:(?:>|[-+*]|\d+\.|#{1,6}|\|)\s*)*/,'')
    .replace(/<!--|-->/g,'').replace(/[*_`]/g,'')
}
function validPrAttributionLine(line:string) {
  const normalized=normalizeAttribution(line).trimStart()
  const shape=normalized.startsWith('🤖')||attributionHeader.test(normalized)||generatedWith.test(normalized)
  return !shape||!forbiddenAttribution.test(normalized)
}
export function validAttributionText(lines:string[]) {
  const clean=lines.map(stripAttributionDecoration)
  for(let i=0;i<clean.length;i++) {
    const line=clean[i]
    if(!validPrAttributionLine(line)) return false
    const normalized=normalizeAttribution(line).trimStart()
    if(attributionHeader.test(normalized)&&/:\s*$/.test(normalized)&&i+1<clean.length) {
      i++
      if(!validPrAttributionLine(line+' '+clean[i])) return false
    }
  }
  return true
}
export function validCommit(c:any) {
  const m = c.message
  if (c.verification?.verified !== true || typeof m !== 'string' ||
    !/^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^()\r\n]+\))?!?: \S/.test(m)) {
    return false
  }
  const identitiesValid = [c.author, c.committer].every(a =>
    typeof a?.name === 'string' && a.name.trim().length > 0 &&
    typeof a?.email === 'string' && a.email.trim().length > 0 &&
    !forbiddenAttribution.test(normalizeAttribution(a.name + ' ' + a.email))
  )
  if (!identitiesValid) return false
  const trailers = m.split(/\r?\n/)
    .filter(line => trailerLine.test(normalizeAttribution(line)))
  return trailers.every(validAttributionLine)
}
