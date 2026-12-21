export const version = 'tekal-v2'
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
export function validCommit(c:any) {
  const m = c.message
  return c.verification?.verified === true && typeof m === 'string' &&
    /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^()\r\n]+\))?!?: \S/.test(m)
    && [c.author,c.committer].every(a=>a?.name && a.email && !/claude/i.test(a.name+' '+a.email))
    && !/^\s*(?:co-authored-by|signed-off-by|author|committer):[^\n]*claude/im.test(m)
}
