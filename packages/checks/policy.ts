export const version = 'tekal-v3'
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
export function validCommit(c:any) {
  const m = c.message
  if (c.verification?.verified !== true || typeof m !== 'string' ||
    !/^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^()\r\n]+\))?!?: \S/.test(m)) {
    return false
  }
  const identitiesValid = [c.author, c.committer].every(a =>
    typeof a?.name === 'string' && a.name.trim().length > 0 &&
    typeof a?.email === 'string' && a.email.trim().length > 0 &&
    !forbiddenAttribution.test((a.name + ' ' + a.email).normalize('NFKC'))
  )
  if (!identitiesValid) return false
  const trailers = m.split(/\r?\n/)
    .map(line => line.normalize('NFKC'))
    .filter(line => trailerLine.test(line))
  return trailers.every(line => !forbiddenAttribution.test(line))
}
