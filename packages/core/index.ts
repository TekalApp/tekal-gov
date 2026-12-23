import {files, mergeManagedFile, RETIRED_MANAGED_PATHS} from './files.ts'
import {check,type RevocationStore} from '../checks/index.ts'
import {appliesToMain, CHECKS_NAME, desiredChecksRuleset, desiredRuleset, evaluateRulesets, REPO_CHECKS_NAME, RULESET_NAME} from './policy.ts'

export {evaluateRulesets} from './policy.ts'

const ORG = 'TekalApp'
const API = 'https://api.github.com'
const ISSUE_MARKER = '<!-- tekal-governance:onboarding:v1 -->'
const UPGRADE_ISSUE_MARKER = '<!-- tekal-governance:upgrade:v1 -->'
const UPGRADE_COMPLETED_MARKER = '<!-- tekal-governance:upgrade-completed:v1 -->'
const PR_MARKER = '<!-- tekal-governance:pull-request:v1 -->'
const CHECKLIST_START = '<!-- tekal-governance:checklist -->'
const CHECKLIST_END = '<!-- /tekal-governance:checklist -->'
const COMPLETED_MARKER = '<!-- tekal-governance:completed:v1 -->'
const REPORT_START = '<!-- tekal-governance:report -->'
const REPORT_END = '<!-- /tekal-governance:report -->'
const sha256 = (value:unknown):value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const slug = /^[a-z0-9_.-]+$/i
const encode = (value:unknown) => new TextEncoder().encode(JSON.stringify(value))

export class ReconcileError extends Error {}
function requireValue(condition:unknown, message = '治理目标或响应无效'):asserts condition {
  if (!condition) throw new ReconcileError(message)
}
function validRepo(value:string) {
  return typeof value === 'string' && value.length <= 100 && slug.test(value) && value !== '.' && value !== '..'
}
function safePath(value:string) {
  if (!value || value.length > 1024 || /[\\\u0000-\u001f\u007f]/.test(value) || value.startsWith('/')) return false
  return value.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')
}
function base64(value:string) {
  const bytes = new TextEncoder().encode(value)
  let result = ''
  for (let i = 0; i < bytes.length; i += 0x8000) result += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(result)
}
class GitHubError extends Error {
  status:number
  constructor(status:number) { super('GitHub 请求失败'); this.status = status }
}
const M0 = 'M0 组织治理搭建与新仓自动接入'
type Issue = {milestone?:{number:number,title:string}|null, number:number, state:string, body:string, pull_request?:unknown, user?:{id:number,login:string,type:string}, performed_via_github_app?:{id?:number,slug?:string}|null}
type Pull = {number:number, state:string, body:string, html_url:string, head:{ref:string, sha:string, repo:{id:number}}, base:{ref:string, sha?:string}}
export type ReconcileOptions = {
  governanceAppId?: number
  governanceBotId?: number
  resolveReadToken?: (repo: string) => Promise<string>
  revocations?: RevocationStore
}
type Report = {
  repository:string, repositoryId:number, status:string, issue:number, issueCreated:boolean,
  issueUpdated:boolean,
  rootCommit:string|null, ruleset:Record<string, unknown>|null, pullRequest:Record<string, unknown>|null,
  requiredChecksActivated:boolean, autoMerge:boolean, drift:string[], omittedDrift:number,
  managedFiles:string[], error?:string
}

const running = new Set<string>()
export async function reconcile(repo:string, governanceToken:string, automationToken:string, event:any, options:ReconcileOptions = {}) {
  if (event?.pull_request !== undefined) return run(repo, governanceToken, automationToken, event, options)
  requireValue(!running.has(repo), '仓库正在接入')
  running.add(repo)
  try { return await run(repo, governanceToken, automationToken, event, options) }
  finally { running.delete(repo) }
}

async function run(repo:string, governanceToken:string, automationToken:string, event:any, options:ReconcileOptions) {
  requireValue(validRepo(repo), '仓库短名无效')
  requireValue(typeof governanceToken === 'string' && governanceToken.length > 0, '治理凭据无效')
  requireValue(typeof automationToken === 'string' && automationToken.trim().length > 0 && automationToken !== governanceToken, '自动化凭据无效')
  requireValue(event && typeof event === 'object' && !Array.isArray(event), '事件载荷无效')
  requireValue(options && typeof options === 'object' && !Array.isArray(options), '选项无效')
  requireValue(options.governanceAppId === undefined || (typeof options.governanceAppId === 'number' &&
    Number.isSafeInteger(options.governanceAppId) && options.governanceAppId > 0), '治理 App ID 无效')
  requireValue(options.governanceBotId === undefined || (typeof options.governanceBotId === 'number' &&
    Number.isSafeInteger(options.governanceBotId) && options.governanceBotId > 0), '治理 Bot ID 无效')
  requireValue(options.resolveReadToken === undefined || typeof options.resolveReadToken === 'function', '只读凭据解析器无效')
  if (event.pull_request !== undefined) {
    requireValue(event.pull_request && typeof event.pull_request === 'object' && !Array.isArray(event.pull_request), 'PR 事件无效')
    const number = event.number ?? event.pull_request.number
    requireValue(Number.isSafeInteger(number) && number > 0, 'PR 编号无效')
    return options.resolveReadToken
      ? Reflect.apply(check, undefined, [repo, governanceToken, automationToken, number, event, options.revocations, options.resolveReadToken])
      : check(repo, governanceToken, automationToken, number, event, options.revocations)
  }

  async function api(path:string, token:string|null = governanceToken, method = 'GET', body?:unknown, allow404 = false):Promise<any> {
    requireValue(method === 'GET' || token !== null, '匿名请求仅限只读')
    const response = await fetch(API + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: {
        ...(token === null ? {} : {Authorization: 'Bearer ' + token}), Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Tekal-Governance',
        'Content-Type': 'application/json'
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    if (allow404 && response.status === 409 && path.endsWith('/git/ref/heads/main')) {
      const error = await response.json() as {message?:string}
      if (/^Git Repository is empty\.?$/i.test(error.message ?? '')) return null
    }
    if (allow404 && response.status === 404) {
      if (path.endsWith('/vulnerability-alerts')) {
        const error = await response.json() as {message?:string}
        requireValue(error.message === 'Vulnerability alerts are disabled.', '无法确认 Dependabot 告警权限')
        return false
      }
      return null
    }
    if (!response.ok) throw new GitHubError(response.status)
    if (response.status === 204) return true
    const text = await response.text()
    return text ? JSON.parse(text) : null
  }
  async function all(path:string, token = governanceToken) {
    const result:any[] = []
    for (let page = 1; ; page++) {
      const join = path.includes('?') ? '&' : '?'
      const rows = await api(`${path}${join}per_page=100&page=${page}`, token)
      requireValue(Array.isArray(rows), 'GitHub 列表响应无效')
      result.push(...rows)
      if (rows.length < 100) return result
    }
  }
  function addDrift(report:Report, value:string) {
    if (report.drift.length < 100) report.drift.push(value)
    else report.omittedDrift++
  }
  let mainVerified = false
  let managedSynced = false
  let settingsVerified = false
  function renderChecklist(report:Report) {
    const hasDrift = (value:string) => report.drift.includes(value)
    const mainOk = mainVerified && !hasDrift('existing-main-commit-unverified')
    const mainNote = report.rootCommit
      ? `（已创建签名根提交 \`${report.rootCommit.slice(0, 12)}\`）`
      : (mainOk ? '' : '（待处理）')
    const baselineOk = Boolean(report.ruleset) &&
      !hasDrift('existing-main-protection-not-managed') && !hasDrift('ruleset-readback-mismatch')
    const baselineNote = report.ruleset?.id ? `（Ruleset ID：${report.ruleset.id}）` : ''
    const hasManagedDrift = report.drift.some(item => item.startsWith('managed-file:'))
    const managedOk = managedSynced && !hasManagedDrift && report.pullRequest === null
    const prNote = report.pullRequest?.number
      ? `（PR #${report.pullRequest.number}${typeof report.pullRequest.url === 'string' ? ` ${report.pullRequest.url}` : ''}）`
      : (managedOk && report.autoMerge ? '（已自动 Squash 合并）' : '')
    const checksOk = report.requiredChecksActivated === true
    const checksNote = report.ruleset?.checksId
      ? `（Ruleset ID：${report.ruleset.checksId}）`
      : (checksOk ? '' : '（等待受管文件 PR 合并且无漂移后自动激活）')
    return [
      `- [x] 核对仓库身份、公开性、非 fork、非归档与 SHA-256 对象格式（仓库 ID：\`${report.repositoryId}\`）`,
      `- [${mainOk ? 'x' : ' '}] 主分支 \`main\` 签名提交核验${mainNote}`,
      `- [${settingsVerified ? 'x' : ' '}] 仓库配置与安全基线（仅 Squash 合并、\`delete_branch_on_merge\`、Secret Scanning 与推送保护、\`private-vulnerability-reporting\`、Actions 默认只读与禁审 PR、Dependabot 告警与自动安全更新）`,
      `- [${baselineOk ? 'x' : ' '}] 基线分支规则集 \`${RULESET_NAME}\`${baselineNote}`,
      `- [${managedOk ? 'x' : ' '}] 受管文件同步（6 个受管文件）${prNote}`,
      `- [${checksOk ? 'x' : ' '}] 必需检查规则集 \`${CHECKS_NAME}\`${checksNote}`
    ].join('\n')
  }
  function issueBody(original:string, report:Report) {
    const marker = original.indexOf(REPORT_START)
    const end = original.indexOf(REPORT_END, marker)
    requireValue(marker < 0 || end >= 0, '漂移报告标记不完整')
    const suffix = marker < 0 ? '\n' : original.slice(end + REPORT_END.length)
    let prefix = (marker < 0 ? original : original.slice(0, marker)).trimEnd()
    const listStart = prefix.indexOf(CHECKLIST_START)
    const listEnd = listStart < 0 ? prefix.indexOf(CHECKLIST_END) : prefix.indexOf(CHECKLIST_END, listStart)
    requireValue((listStart < 0 && listEnd < 0) || (listStart >= 0 && listEnd >= 0), '工作清单标记不完整')
    if (listStart >= 0 && listEnd >= 0) {
      prefix = prefix.slice(0, listStart) +
        `${CHECKLIST_START}\n${renderChecklist(report)}\n${CHECKLIST_END}` +
        prefix.slice(listEnd + CHECKLIST_END.length)
    }
    const {issueUpdated: _internal, ...publicReport} = report
    void _internal
    return `${prefix}\n\n${REPORT_START}\n\`\`\`json\n${JSON.stringify(publicReport, null, 2)}\n\`\`\`\n${REPORT_END}${suffix}`
  }
  async function updateIssue(issue:Issue, report:Report) {
    if (shared || issue.state !== 'open') return
    const body = issueBody(issue.body || '', report)
    requireValue(body.length <= 65000, '漂移报告过长')
    const shouldClose = report.status === 'active' && report.pullRequest === null
    if (body !== issue.body || shouldClose) {
      const patch:Record<string, unknown> = shouldClose
        ? {body, state: 'closed', state_reason: 'completed'}
        : {body}
      const updated = await api(`/repos/${ORG}/${repo}/issues/${issue.number}`, governanceToken, 'PATCH', patch)
      requireValue(updated?.number === issue.number && typeof updated.body === 'string', '接入 Issue 更新失败')
      issue.body = updated.body
      if (shouldClose) {
        if (typeof updated.state === 'string') issue.state = updated.state
        let milestoneNote = ''
        const msNumber = issue.milestone?.number
        if (typeof msNumber === 'number' && Number.isSafeInteger(msNumber) && msNumber > 0) {
          const ms = await api(`${root}/milestones/${msNumber}`, governanceToken)
          if (typeof ms?.title === 'string' && /^M0(?:$|[\s:：-])/.test(ms.title) && ms.state === 'open') {
            const openInMs = (await all(`${root}/issues?milestone=${msNumber}&state=open`))
              .filter((item:any) => !item.pull_request && item.state === 'open' && item.number !== issue.number)
            if (openInMs.length === 0) {
              const closedMs = await api(`${root}/milestones/${msNumber}`, governanceToken, 'PATCH', {state: 'closed'})
              requireValue(closedMs?.state === 'closed', 'M0 里程碑关闭未生效')
              milestoneNote = `\n里程碑 \`${ms.title}\`（#${msNumber}）已同步自动关闭。`
            } else {
              milestoneNote = `\n里程碑 \`${ms.title}\`（#${msNumber}）仍有 ${openInMs.length} 个未关闭 Issue，保持开放。`
            }
          }
        }
        const confirmBody = `${COMPLETED_MARKER}\n` +
          `✅ 仓库治理同步与必需检查激活已全部完成（${ORG}/${repo}，仓库 ID \`${report.repositoryId}\`）。\n\n` +
          `### 已完成工作清单\n\n${renderChecklist(report)}\n\n` +
          `本接入 Issue 已自动关闭为 \`completed\`。${milestoneNote}`
        await api(`/repos/${ORG}/${repo}/issues/${issue.number}/comments`, governanceToken, 'POST', {body: confirmBody})
      }
    }
    report.issueUpdated = true
  }

  const repository = await api(`/repos/${ORG}/${repo}`)
  const target = repository?.full_name === `${ORG}/${repo}` && repository?.owner?.login === ORG
    && repository?.private === false && repository?.visibility === 'public' && repository?.fork === false
    && repository?.archived === false && repository?.disabled !== true && Number.isSafeInteger(repository?.id) && repository.id > 0
  if (!target) return {skipped: true, reason: '非目标仓库', autoMerge: false}
  if (event.repository !== undefined) {
    requireValue(event.repository?.full_name === repository.full_name && event.repository?.id === repository.id, '事件仓库不匹配')
  }
  if (event.organization !== undefined) {
    requireValue(event.organization?.login === ORG, '事件组织不匹配')
  }

  const algorithm = await api(`/repos/${ORG}/${repo}/hash-algorithm`)
  requireValue(algorithm && typeof algorithm === 'object' && algorithm.hash_algorithm === 'sha256', '无法确认 hash_algorithm=sha256')

  let sharedReadToken:Promise<string | undefined> | undefined
  async function readShared(path:string) {
    requireValue(path === '/repos/TekalApp/tekal-gov' || path === '/repos/TekalApp/tekal-gov/issues/1', '跨仓只读路径无效')
    sharedReadToken ??= options.resolveReadToken?.('tekal-gov')
    const token = await sharedReadToken
    requireValue(token === undefined || (typeof token === 'string' && token.trim().length > 0), '限定只读凭据无效')
    return api(path, token ?? null)
  }

  const managed = files(repo)
  requireValue(managed && typeof managed === 'object' && !Array.isArray(managed), '受管文件无效')
  const managedEntries = Object.entries(managed)
  requireValue(managedEntries.length > 0, '受管文件不能为空')
  for (const [path, content] of managedEntries) {
    requireValue(safePath(path) && typeof content === 'string', '受管文件路径或内容无效')
  }

  const root = `/repos/${ORG}/${repo}`
  const preflightRef = await api(`${root}/git/ref/heads/main`, automationToken, 'GET', undefined, true)
  if (preflightRef) requireValue(sha256(preflightRef?.object?.sha), '仓库不是 SHA-256')
  else requireValue(repository.size === 0 && repository.default_branch === 'main', 'main 缺失且不能确认是空仓')
  const initialIssueBody = `${ISSUE_MARKER}\n# 治理接入：${repo}\n\n` +
    '本 Issue 由 Tekal governance 自动维护。新建空仓初始接入 PR 在核验无漂移后将自动 Squash 合并、激活必需检查并关单；非空仓或存在漂移时仍须人工审核。\n\n' +
    `${CHECKLIST_START}\n` +
    '- [ ] 核对仓库身份、公开性、非 fork、非归档与 SHA-256 对象格式\n' +
    '- [ ] 主分支 `main` 签名提交核验\n' +
    '- [ ] 仓库配置与安全基线\n' +
    `- [ ] 基线分支规则集 \`${RULESET_NAME}\`\n` +
    '- [ ] 受管文件同步（6 个受管文件）\n' +
    `- [ ] 必需检查规则集 \`${CHECKS_NAME}\`\n` +
    `${CHECKLIST_END}\n`
  const shared = ['tekal-app', '.github', 'tekal-gov'].includes(repo)
  if (shared) {
    const identity = await readShared('/repos/TekalApp/tekal-gov')
    requireValue(identity?.full_name === 'TekalApp/tekal-gov' && identity?.owner?.login === ORG &&
      identity?.private === false && identity?.visibility === 'public' && identity?.fork === false &&
      Number.isSafeInteger(identity?.id) && identity.id > 0, '无法核实共享 Issue 仓库身份')
  }
  const issues = shared ? [] : (await all(`${root}/issues?state=all`)).filter((item:any) =>
    !item.pull_request && (item.state === 'open' || item.state === 'closed')) as Issue[]
  function verifyTrustedIssue(match:Issue, label:string) {
    requireValue(match.user?.type === 'Bot' && Number.isSafeInteger(match.user?.id) && match.user.id > 0 &&
      typeof match.user?.login === 'string' && match.user.login.endsWith('[bot]'), `${label} 标记来源不可信`)
    if (match.performed_via_github_app != null) {
      requireValue(options.governanceAppId !== undefined, `缺少可信治理 App ID，无法核实${label}来源`)
      requireValue(match.performed_via_github_app.id === options.governanceAppId &&
        (options.governanceBotId === undefined || match.user.id === options.governanceBotId), `${label} 标记来源不可信`)
    } else {
      requireValue(options.governanceBotId !== undefined, `缺少可信治理 Bot ID，无法核实${label}来源`)
      requireValue(match.user.id === options.governanceBotId, `${label} 标记来源不可信`)
    }
  }
  const matches = issues.filter(item => typeof item.body === 'string' && item.body.includes(ISSUE_MARKER))
  requireValue(matches.length <= 1, '存在重复接入 Issue')
  if (!shared && matches.length > 0) {
    for (const match of matches) verifyTrustedIssue(match, '接入 Issue')
  }
  let cachedUpgradeIssue:Issue | null | undefined
  async function findOpenUpgradeIssue():Promise<Issue | null> {
    if (cachedUpgradeIssue !== undefined) return cachedUpgradeIssue
    const candidates = (shared
      ? (await all(`${root}/issues?state=open`)).filter((item:any) => !item.pull_request && item.state === 'open') as Issue[]
      : issues.filter(item => item.state === 'open'))
      .filter(item => typeof item.body === 'string' && item.body.includes(UPGRADE_ISSUE_MARKER))
    requireValue(candidates.length <= 1, '存在重复治理升级 Issue')
    if (candidates.length > 0) verifyTrustedIssue(candidates[0], '治理升级 Issue')
    cachedUpgradeIssue = candidates[0] ?? null
    return cachedUpgradeIssue
  }
  async function ensureOpenUpgradeIssue():Promise<Issue> {
    const existingUpgrade = await findOpenUpgradeIssue()
    if (existingUpgrade) return existingUpgrade
    const body = `${UPGRADE_ISSUE_MARKER}\n# 治理受管文件升级：${repo}\n\n` +
      '本 Issue 由 Tekal governance 自动维护，用于追踪已接入仓库的受管文件升级 PR。合并且无受管文件漂移后自动关闭。\n'
    const created = await api(`${root}/issues`, governanceToken, 'POST', {
      title: '治理受管文件升级：' + repo, body, type: 'Task'
    }) as Issue
    requireValue(Number.isSafeInteger(created?.number) && created.number > 0 && created.state === 'open', '治理升级 Issue 无效')
    cachedUpgradeIssue = created
    report.issue = created.number
    report.issueCreated = true
    return created
  }
  let issue:Issue = shared ? await readShared('/repos/TekalApp/tekal-gov/issues/1') : matches[0]
  if (shared) requireValue(issue?.number === 1 && !issue.pull_request, '无法确认组织初始化 Issue')
  let issueCreated = false
  if (!shared && (!issue || (issue.state === 'open' && !issue.milestone))) {
    const candidates = (await all(root + '/milestones?state=all')).filter(
      m => typeof m.title === 'string' && /^M0(?:$|[\s:：-])/.test(m.title))
    requireValue(candidates.length <= 1, '存在多个 M0 里程碑')
    const m = candidates[0] ?? await api(root + '/milestones', governanceToken, 'POST', {
      title:M0, description:'完成仓库治理接入，验证签名、分支保护、治理检查与巡检恢复。'
    })
    requireValue((m.title === M0 || m.title === 'M0') && m.state === 'open' &&
      Number.isSafeInteger(m.number) && m.number > 0, 'M0 已关闭或名称冲突，请人工确认')
    if (!issue) {
      issue = await api(root + '/issues', governanceToken, 'POST', {
        title: '治理接入：' + repo, body: initialIssueBody, type: 'Task', milestone:m.number
      })
      issueCreated = true
    } else {
      issue = await api(root + '/issues/' + issue.number, governanceToken, 'PATCH', {milestone:m.number})
    }
    requireValue(issue?.milestone?.number === m.number, '接入 Issue 未关联 M0')
  }
  requireValue(Number.isSafeInteger(issue?.number) && issue.number > 0 && typeof issue.body === 'string', '接入 Issue 无效')
  const report:Report = {
    repository: `${ORG}/${repo}`, repositoryId: repository.id, status: 'in_progress', issue: issue.number,
    issueCreated, issueUpdated: false, rootCommit: null, ruleset: null, pullRequest: null, requiredChecksActivated: false,
    autoMerge: false, drift: [], omittedDrift: 0, managedFiles: managedEntries.map(([path]) => path)
  }
  const reference = shared ? 'TekalApp/tekal-gov#1' : '#' + issue.number
  try {
    await continueReconcile()
  } catch (error) {
    report.status = 'failed'
    if (error instanceof GitHubError && [401,403,404].includes(error.status)) throw error
    report.error = '治理接入失败；请检查权限、API 可用性及脱敏日志后重试'
    try { await updateIssue(issue, report) } catch { /* Preserve the original failure. */ }
    throw error
  }
  await updateIssue(issue, report)
  return report

  async function continueReconcile() {
    if (issue.state !== 'open') await findOpenUpgradeIssue()
    const base = await reconcileRepository()
    mainVerified = true
    const tree = await prepareTree(base.treeSha, !shared && issue.state === 'open' && base.initialRoot)
    await reconcileSettings()
    settingsVerified = true
    const rulesetState = await reconcileRuleset()
    report.managedFiles = tree.changed.length ? tree.changed.map(entry => entry.path) : []
    for (const path of tree.changed.map(entry => entry.path)) addDrift(report, `managed-file:${path}`)
    const hasNonFileDrift = report.omittedDrift > 0 || report.drift.some(item => !item.startsWith('managed-file:'))
    const allowAutoMerge = !shared &&
      issue.state === 'open' &&
      options.governanceAppId !== undefined &&
      base.initialRoot === true &&
      tree.initialTreeOnly === true &&
      rulesetState.compliant === true &&
      !rulesetState.hasChecks &&
      !hasNonFileDrift &&
      tree.changed.length > 0
    await reconcilePull(base.sha, tree.treeSha, tree.changed.length > 0, allowAutoMerge)
    managedSynced = report.managedFiles.length === 0 && report.pullRequest === null &&
      !report.drift.some(item => item.startsWith('managed-file:'))
    if (issue.state !== 'open' && tree.changed.length === 0 && report.pullRequest === null &&
      !report.drift.some(item => item.startsWith('managed-file:'))) {
      const openUpgrade = await findOpenUpgradeIssue()
      if (openUpgrade) {
        const closed = await api(`${root}/issues/${openUpgrade.number}`, governanceToken, 'PATCH', {
          state: 'closed', state_reason: 'completed'
        })
        requireValue(closed?.number === openUpgrade.number && closed?.state === 'closed', '治理升级 Issue 关闭未生效')
        await api(`${root}/issues/${openUpgrade.number}/comments`, governanceToken, 'POST', {
          body: `${UPGRADE_COMPLETED_MARKER}\n✅ 仓库受管文件同步已完成，本升级任务已自动关闭。`
        })
        cachedUpgradeIssue = null
      }
    }
    if (rulesetState.compliant && rulesetState.hasChecks) {
      report.requiredChecksActivated = true
    } else if (rulesetState.compliant && !rulesetState.hasChecks &&
      options.governanceAppId !== undefined &&
      report.drift.length === 0 && report.omittedDrift === 0 &&
      report.managedFiles.length === 0 && report.pullRequest === null) {
      const createdChecks = await api(`${root}/rulesets`, governanceToken, 'POST', desiredChecksRuleset(options.governanceAppId))
      requireValue(Number.isSafeInteger(createdChecks?.id) && createdChecks.id > 0, '必需检查规则集创建响应无效')
      const actualChecks = await api(`${root}/rulesets/${createdChecks.id}`)
      const checksVerified = evaluateRulesets([...rulesetState.rulesets, actualChecks], repo, options.governanceAppId).status === 'compliant'
      if (checksVerified) {
        report.requiredChecksActivated = true
        report.ruleset = {
          ...(report.ruleset ?? {}),
          status: 'baseline-and-checks-active',
          checksId: createdChecks.id
        }
      } else {
        addDrift(report, 'checks-ruleset-readback-mismatch')
      }
    }
    report.status = report.drift.length || report.omittedDrift
      ? 'needs-review'
      : (report.requiredChecksActivated ? 'active' : 'pending-activation')
  }

  async function verifiedCommit(message:string, tree:string, parents?:string[]) {
    const body:Record<string, unknown> = {message, tree}
    if (parents) body.parents = parents
    const created = await api(`${root}/git/commits`, automationToken, 'POST', body)
    requireValue(sha256(created?.sha), '提交算法不是 SHA-256')
    const commit = await api(`${root}/git/commits/${created.sha}`, automationToken)
    requireValue(commit?.sha === created.sha && sha256(commit.sha) && commit.tree?.sha === tree &&
      Array.isArray(commit.parents) && commit.parents.length === (parents?.length || 0) &&
      commit.parents.every((parent:any, index:number) => parent.sha === parents?.[index]) &&
      commit.message === message && commit.verification?.verified === true, '提交签名或内容未通过回读核验')
    return commit
  }

  async function reconcileRepository() {
    let ref = await api(`${root}/git/ref/heads/main`, automationToken, 'GET', undefined, true)
    if (!ref) {
      requireValue(repository.size === 0 && repository.default_branch === 'main', 'main 缺失且不能确认是空仓')
      const created = await api(root + '/contents/README.md', automationToken, 'PUT', {
        message:'chore(governance): 初始化仓库', content:base64('# ' + repo + '\n'), branch:'main'
      })
      requireValue(sha256(created?.commit?.sha), '根提交不是 SHA-256')
      ref = await api(root + '/git/ref/heads/main', automationToken)
      requireValue(ref?.object?.sha === created.commit.sha, '根提交引用不匹配')
      report.rootCommit = created.commit.sha
    }
    requireValue(sha256(ref?.object?.sha), 'main 不是 SHA-256 引用')
    const commit = await api(`${root}/git/commits/${ref.object.sha}`, automationToken)
    requireValue(commit?.sha === ref.object.sha && sha256(commit.tree?.sha), 'main 提交或树无效')
    const initializedHere = commit.message === 'chore(governance): 初始化仓库' && commit.parents?.length === 0
    if (report.rootCommit || initializedHere) requireValue(commit.verification?.verified === true && commit.parents?.length === 0,
      '根提交签名或父提交验证失败')
    if (!report.rootCommit && commit.verification?.verified !== true) addDrift(report, 'existing-main-commit-unverified')
    return {sha: ref.object.sha as string, treeSha: commit.tree.sha as string,
      initialRoot: initializedHere && commit.verification?.verified === true}
  }

  async function retryReadback<T>(read:() => Promise<T>, ok:(value:T) => boolean, attempts = 3, delayMs = 200):Promise<T> {
    let value = await read()
    for (let i = 1; i < attempts && !ok(value); i++) {
      await new Promise(resolve => setTimeout(resolve, delayMs))
      value = await read()
    }
    return value
  }

  async function reconcileSettings() {
    const desired = {allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false, delete_branch_on_merge: true}
    const matches = (data:any) => Object.entries(desired).every(([k,v]) => data?.[k] === v)
    const security = {secret_scanning:{status:'enabled'}, secret_scanning_push_protection:{status:'enabled'}}
    const secure = (data:any) => Object.keys(security).every(k => data?.security_and_analysis?.[k]?.status === 'enabled')
    requireValue(repository.security_and_analysis, '无法读取安全配置')
    if (!matches(repository) || !secure(repository)) {
      await api(root, governanceToken, 'PATCH', {...desired, security_and_analysis:security})
      const updated = await retryReadback(() => api(root), data => matches(data) && secure(data))
      requireValue(matches(updated) && secure(updated), '仓库配置未生效')
    }
    const pvr = root + '/private-vulnerability-reporting'
    let pvrStatus = await api(pvr, governanceToken)
    requireValue(typeof pvrStatus?.enabled === 'boolean', '无法读取私密漏洞报告配置')
    if (!pvrStatus.enabled) {
      await api(pvr, governanceToken, 'PUT')
      pvrStatus = await retryReadback(() => api(pvr, governanceToken), data => data?.enabled === true)
    }
    requireValue(pvrStatus?.enabled === true, '私密漏洞报告未生效')
    const actions = root + '/actions/permissions/workflow'
    const workflowDesired = {default_workflow_permissions:'read',can_approve_pull_request_reviews:false}
    let workflow = await api(actions, governanceToken)
    requireValue(workflow && typeof workflow.default_workflow_permissions==='string' &&
      typeof workflow.can_approve_pull_request_reviews==='boolean','无法读取 Actions 工作流权限')
    if (workflow.default_workflow_permissions!==workflowDesired.default_workflow_permissions ||
        workflow.can_approve_pull_request_reviews!==workflowDesired.can_approve_pull_request_reviews) {
      await api(actions, governanceToken, 'PUT', workflowDesired)
      workflow = await retryReadback(() => api(actions, governanceToken), data =>
        data?.default_workflow_permissions===workflowDesired.default_workflow_permissions &&
        data?.can_approve_pull_request_reviews===workflowDesired.can_approve_pull_request_reviews)
    }
    requireValue(workflow?.default_workflow_permissions===workflowDesired.default_workflow_permissions &&
      workflow?.can_approve_pull_request_reviews===workflowDesired.can_approve_pull_request_reviews,
      'Actions 工作流权限未生效')
    const alerts = root + '/vulnerability-alerts'
    if (await api(alerts, governanceToken, 'GET', undefined, true) === false) {
      await api(alerts, governanceToken, 'PUT')
      const alertsEnabled = await retryReadback(() => api(alerts, governanceToken, 'GET', undefined, true), data => data === true)
      requireValue(alertsEnabled === true, 'Dependabot 告警未生效')
    }
    const fixes = root + '/automated-security-fixes'
    let status = await api(fixes)
    requireValue(typeof status?.enabled === 'boolean', '无法读取安全更新配置')
    if (!status.enabled || status.paused) {
      await api(fixes, governanceToken, 'PUT')
      status = await retryReadback(() => api(fixes), data => data?.enabled === true && data?.paused === false)
    }
    requireValue(status?.enabled === true && status.paused === false, 'Dependabot 安全更新未生效')
  }

  async function reconcileRuleset(): Promise<{rulesets:any[], compliant:boolean, hasChecks:boolean, checksId?:number}> {
    const rulesets = []
    for (const summary of await all(root + '/rulesets')) {
      if (summary.target !== 'branch') continue
      requireValue(Number.isSafeInteger(summary.id), '规则集编号无效')
      const detail = await api(root + '/rulesets/' + summary.id)
      requireValue(detail?.id === summary.id && Array.isArray(detail.conditions?.ref_name?.include), '规则集详情缺失')
      rulesets.push({...detail, source:detail.source ?? summary.source, source_type:detail.source_type ?? summary.source_type})
    }
    const evaluation = evaluateRulesets(rulesets, repo, options.governanceAppId)
    const existing = rulesets.filter(rule => appliesToMain(rule) || rule.name === RULESET_NAME || rule.name === CHECKS_NAME || rule.name === REPO_CHECKS_NAME)
    const named = rulesets.find((item:any) => item.name === RULESET_NAME)
    const checks = rulesets.find((item:any) => item.name === CHECKS_NAME)
    if (existing.length) {
      const actual = named ?? existing[0]
      const verified = evaluation.status === 'compliant'
      report.ruleset = {
        status: verified ? (checks ? 'baseline-and-checks-active' : 'existing-and-verified') : 'existing-protection-preserved',
        id: actual.id,
        ...(checks && Number.isSafeInteger(checks.id) ? {checksId: checks.id} : {}),
        rules: Array.isArray(actual.rules) ? actual.rules.map((rule:any) => rule.type) : []
      }
      if (evaluation.status !== 'compliant' && !evaluation.drift.includes('existing-main-protection-not-managed')) {
        addDrift(report, 'existing-main-protection-not-managed')
      }
      for (const value of evaluation.drift) addDrift(report, value)
      return {rulesets, compliant: verified, hasChecks: Boolean(checks), checksId: checks?.id}
    }
    const created = await api(`${root}/rulesets`, governanceToken, 'POST', desiredRuleset())
    requireValue(Number.isSafeInteger(created?.id) && created.id > 0, '规则集创建响应无效')
    const actual = await api(`${root}/rulesets/${created.id}`)
    const verified = evaluateRulesets([actual], repo, options.governanceAppId).status === 'compliant'
    report.ruleset = {status: verified ? 'created-and-verified' : 'created-needs-review', id: created.id,
      rules: Array.isArray(actual?.rules) ? actual.rules.map((rule:any) => rule.type) : []}
    if (!verified) addDrift(report, 'ruleset-readback-mismatch')
    return {rulesets: [actual], compliant: verified, hasChecks: false}
  }

  async function prepareTree(baseTree:string, checkInitialTree:boolean) {
    const base = await api(`${root}/git/trees/${baseTree}?recursive=1`, automationToken)
    requireValue(base?.sha === baseTree && !base.truncated && Array.isArray(base.tree), '基础文件树不完整')
    const existing = new Map<string, any>()
    for (const entry of base.tree) {
      requireValue(typeof entry.path === 'string' && !existing.has(entry.path), '基础文件树无效')
      existing.set(entry.path, entry)
    }
    let initialTreeOnly = false
    if (checkInitialTree) {
      if (base.tree.length === 0) {
        initialTreeOnly = true
      } else if (base.tree.length === 1 && base.tree[0].path === 'README.md' &&
        base.tree[0].type === 'blob' && ['100644', '100755'].includes(base.tree[0].mode) && sha256(base.tree[0].sha)) {
        const blob = await api(`${root}/git/blobs/${base.tree[0].sha}`, automationToken)
        requireValue(blob?.sha === base.tree[0].sha && typeof blob.content === 'string', '基础 Blob 读取失败')
        let decoded:string
        try { decoded = new TextDecoder('utf-8', {fatal: true, ignoreBOM: false}).decode(Uint8Array.from(atob(blob.content.replace(/\s/g, '')), c => c.charCodeAt(0))) }
        catch { throw Error('基础 Blob 不是有效 UTF-8') }
        initialTreeOnly = decoded === '# ' + repo + '\n'
      }
    }
    const pending:{path:string, mode:string, content:string}[] = []
    const deletions:{path:string, mode:string}[] = []
    for (const [path, desiredContent] of managedEntries) {
      let content = desiredContent
      const previous = existing.get(path)
      let mode = '100644'
      if (previous) {
        requireValue(previous.type === 'blob' && ['100644', '100755'].includes(previous.mode), '受管路径不是普通文件')
        mode = previous.mode
        requireValue(sha256(previous.sha), '基础 Blob 不是 SHA-256')
        const blob = await api(`${root}/git/blobs/${previous.sha}`, automationToken)
        requireValue(blob?.sha === previous.sha && typeof blob.content === 'string', '基础 Blob 读取失败')
        let current:string
        try { current = new TextDecoder('utf-8', {fatal: true, ignoreBOM: false}).decode(Uint8Array.from(atob(blob.content.replace(/\s/g, '')), c => c.charCodeAt(0))) }
        catch { throw Error('基础 Blob 不是有效 UTF-8') }
        const merged = mergeManagedFile(repo, path, current)
        requireValue(merged && ['unchanged', 'create', 'update', 'conflict'].includes(merged.status), '受管文件合并结果无效')
        if (merged.status === 'conflict') throw Error(`受管文件冲突：${path}${merged.reason ? '（' + merged.reason + '）' : ''}`)
        if (merged.status === 'unchanged') continue
        requireValue(typeof merged.content === 'string', '受管文件合并内容无效')
        content = merged.content
      }
      pending.push({path, mode, content})
    }
    for (const path of RETIRED_MANAGED_PATHS) {
      requireValue(safePath(path), '退役受管路径无效')
      if (Object.hasOwn(managed, path)) continue
      const previous = existing.get(path)
      if (!previous) continue
      requireValue(previous.type === 'blob' && ['100644', '100755'].includes(previous.mode), '受管路径不是普通文件')
      requireValue(sha256(previous.sha), '基础 Blob 不是 SHA-256')
      const blob = await api(`${root}/git/blobs/${previous.sha}`, automationToken)
      requireValue(blob?.sha === previous.sha && typeof blob.content === 'string', '基础 Blob 读取失败')
      let current:string
      try { current = new TextDecoder('utf-8', {fatal: true, ignoreBOM: false}).decode(Uint8Array.from(atob(blob.content.replace(/\s/g, '')), c => c.charCodeAt(0))) }
      catch { throw Error('基础 Blob 不是有效 UTF-8') }
      const merged = mergeManagedFile(repo, path, current)
      requireValue(merged && ['unchanged', 'delete', 'conflict'].includes(merged.status), '退役受管文件处理结果无效')
      if (merged.status === 'conflict') throw Error(`受管文件冲突：${path}${merged.reason ? '（' + merged.reason + '）' : ''}`)
      if (merged.status === 'delete') deletions.push({path, mode: previous.mode})
    }
    const changed:any[] = []
    for (const item of pending) {
      const blob = await api(`${root}/git/blobs`, automationToken, 'POST', {content: base64(item.content), encoding: 'base64'})
      requireValue(sha256(blob?.sha), 'Blob 算法不是 SHA-256')
      changed.push({path: item.path, mode: item.mode, type: 'blob', sha: blob.sha})
    }
    for (const item of deletions) {
      changed.push({path: item.path, mode: item.mode, type: 'blob', sha: null})
    }
    if (!changed.length) return {treeSha: baseTree, changed, initialTreeOnly}
    const tree = await api(`${root}/git/trees`, automationToken, 'POST', {base_tree: baseTree, tree: changed})
    requireValue(sha256(tree?.sha) && !tree.truncated && Array.isArray(tree.tree), '受管文件树无效')
    return {treeSha: tree.sha as string, changed, initialTreeOnly}
  }

  async function autoMergeOnboardingPull(number:number, head:string, baseSha:string, treeSha:string) {
    const merged = await api(`${root}/pulls/${number}/merge`, automationToken, 'PUT', {
      merge_method: 'squash',
      sha: head,
      commit_title: `chore(governance): 接入 ${repo} (#${number})`,
      commit_message: `Refs ${reference}`
    })
    requireValue(merged?.merged === true && sha256(merged?.sha), '新仓接入 PR 自动合并未生效')
    const afterRef = await api(`${root}/git/ref/heads/main`, automationToken)
    requireValue(afterRef?.object?.sha === merged.sha, '自动合并后 main 引用不匹配')
    const mergedCommit = await api(`${root}/git/commits/${merged.sha}`, automationToken)
    requireValue(mergedCommit?.sha === merged.sha && sha256(mergedCommit.sha) && mergedCommit.tree?.sha === treeSha &&
      Array.isArray(mergedCommit.parents) && mergedCommit.parents.length === 1 &&
      mergedCommit.parents[0]?.sha === baseSha && mergedCommit.verification?.verified === true,
      '自动合并提交签名或内容未通过回读核验')
    report.drift = report.drift.filter(item => !item.startsWith('managed-file:'))
    report.managedFiles = []
    report.pullRequest = null
    report.autoMerge = true
  }

  async function reconcilePull(baseSha:string, treeSha:string, changed:boolean, allowAutoMerge:boolean) {
    const branchHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encode([baseSha, treeSha]))),
      byte => byte.toString(16).padStart(2, '0')).join('')
    const branch = `tekal/governance-${branchHash.slice(0, 16)}`
    const open = (await all(`${root}/pulls?state=open&base=main`, automationToken)) as Pull[]
    const managedPulls = open.filter(pull => typeof pull.body === 'string' && pull.body.includes(PR_MARKER))
    if (managedPulls.length) {
      requireValue(managedPulls.length === 1, '存在重复受管 PR')
      const activePull = await reusePull(managedPulls[0], baseSha, treeSha, changed)
      if (allowAutoMerge && activePull) await autoMergeOnboardingPull(activePull.number, activePull.head, baseSha, treeSha)
      return
    }
    if (!changed) return
    const isUpgrade = issue.state !== 'open'
    const prRef = isUpgrade ? `#${(await ensureOpenUpgradeIssue()).number}` : reference
    const prTitle = isUpgrade ? `chore(governance): 同步 ${repo} 受管文件` : `chore(governance): 接入 ${repo}`
    const body = isUpgrade
      ? `${PR_MARKER}\nRefs ${prRef}\n\n由 Tekal governance 管理的受管文件同步变更。必须人工审核，禁止自动合并。\n`
      : `${PR_MARKER}\nRefs ${prRef}\n\n由 Tekal governance 管理的新仓初始接入变更；新建空仓核验无漂移后将自动 Squash 合并并激活必需检查，否则须人工审核。\n`

    let ref = await api(`${root}/git/ref/heads/${branch}`, automationToken, 'GET', undefined, true)
    let head:string
    if (ref) {
      requireValue(sha256(ref?.object?.sha), '受管分支无效')
      const commit = await api(`${root}/git/commits/${ref.object.sha}`, automationToken)
      requireValue(commit?.sha === ref.object.sha && commit.tree?.sha === treeSha &&
        commit.parents?.length === 1 && commit.parents[0]?.sha === baseSha &&
        commit.verification?.verified === true, '已有受管分支与目标不一致')
      head = ref.object.sha
    } else {
      const commit = await verifiedCommit('chore(governance): 同步受管文件', treeSha, [baseSha])
      try {
        await api(`${root}/git/refs`, automationToken, 'POST', {ref: `refs/heads/${branch}`, sha: commit.sha})
      } catch (error) {
        if (!(error instanceof GitHubError) || error.status !== 422) throw error
        ref = await api(`${root}/git/ref/heads/${branch}`, automationToken)
        requireValue(ref?.object?.sha === commit.sha, '受管分支被并发修改')
      }
      head = commit.sha
    }

    const raced = (await all(`${root}/pulls?state=open&base=main`, automationToken)) as Pull[]
    const racedManaged = raced.filter(pull => typeof pull.body === 'string' && pull.body.includes(PR_MARKER))
    if (racedManaged.length) {
      requireValue(racedManaged.length === 1, '存在重复受管 PR')
      const activePull = await reusePull(racedManaged[0], baseSha, treeSha, true)
      if (allowAutoMerge && activePull) await autoMergeOnboardingPull(activePull.number, activePull.head, baseSha, treeSha)
      return
    }
    let pull:Pull
    try {
      pull = await api(`${root}/pulls`, automationToken, 'POST', {
        title: prTitle, head: branch, base: 'main', body, draft: false
      })
    } catch (error) {
      if (!(error instanceof GitHubError) || error.status !== 422) throw error
      const retry = (await all(`${root}/pulls?state=open&base=main`, automationToken)) as Pull[]
      const found = retry.find(item => typeof item.body === 'string' && item.body.includes(PR_MARKER))
      requireValue(found, 'PR 创建冲突且无法复用')
      const activePull = await reusePull(found, baseSha, treeSha)
      if (allowAutoMerge && activePull) await autoMergeOnboardingPull(activePull.number, activePull.head, baseSha, treeSha)
      return
    }
    const createdPull = await recordPull(pull, branch, head)
    if (allowAutoMerge) await autoMergeOnboardingPull(createdPull.number, createdPull.head, baseSha, treeSha)
  }

  async function reusePull(pull:Pull, baseSha:string, treeSha:string, changed = true):Promise<{number:number, head:string} | null> {
    requireValue(pull.state === 'open' && pull.base?.ref === 'main' &&
      typeof pull.head?.ref === 'string' && /^tekal\/governance-[a-f0-9]{16}$/.test(pull.head.ref) &&
      pull.head?.repo?.id === repository.id && sha256(pull.head?.sha), '已有受管 PR 与目标不一致')
    const commit = await api(`${root}/git/commits/${pull.head.sha}`, automationToken)
    requireValue(commit?.sha === pull.head.sha && sha256(commit.tree?.sha) &&
      Array.isArray(commit.parents) && commit.parents.length === 1 && sha256(commit.parents[0]?.sha) &&
      commit.verification?.verified === true, '已有受管 PR 提交签名或内容无效')
    if ((changed && commit.tree.sha !== treeSha) || commit.parents[0].sha !== baseSha || pull.base.sha !== baseSha) {
      report.pullRequest = {number: pull.number, url: pull.html_url, state: 'needs-rebase', head: pull.head.sha,
        base: commit.parents[0].sha, recovery: '保留已有 PR 和分支；人工审查并快进更新分支后再重试，禁止强推'}
      addDrift(report, `existing-pull-base-or-tree-changed:${pull.number}`)
      return null
    }
    report.pullRequest = {number: pull.number, url: pull.html_url, state: 'existing', head: pull.head.sha}
    return {number: pull.number, head: pull.head.sha}
  }
  async function recordPull(pull:Pull, branch:string, head:string):Promise<{number:number, head:string}> {
    requireValue(Number.isSafeInteger(pull?.number) && pull.number > 0 && pull.state === 'open' &&
      pull.base?.ref === 'main' && pull.head?.ref === branch && pull.head?.repo?.id === repository.id &&
      pull.head?.sha === head && sha256(head), '治理 PR 响应无效')
    report.pullRequest = {number: pull.number, url: pull.html_url, state: 'created', head}
    return {number: pull.number, head}
  }
}
