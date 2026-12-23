export const RULESET_NAME = 'Tekal main baseline'
export const CHECKS_NAME = 'Tekal governance required checks'
export const REPO_CHECKS_NAME = 'Tekal repository required checks'

export type RulesetEvaluation = {
  status: 'compliant' | 'missing' | 'drift' | 'conflict'
  drift: string[]
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function desiredRuleset(): Record<string, unknown> {
  return {
    name: RULESET_NAME, target: 'branch', enforcement: 'active', bypass_actors: [],
    conditions: {ref_name: {include: ['refs/heads/main'], exclude: []}},
    rules: [
      {type: 'deletion'}, {type: 'non_fast_forward'}, {type: 'required_linear_history'},
      {type: 'pull_request', parameters: {
        required_approving_review_count: 0, dismiss_stale_reviews_on_push: true,
        require_code_owner_review: false, require_last_push_approval: false,
        required_review_thread_resolution: true, allowed_merge_methods: ['squash']
      }},
      {type: 'required_signatures'}
    ]
  }
}

export function desiredChecksRuleset(appId: number): Record<string, unknown> {
  if (typeof appId !== 'number' || !Number.isSafeInteger(appId) || appId <= 0) {
    throw new RangeError('Invalid governance App ID')
  }
  return {
    name: CHECKS_NAME, target: 'branch', enforcement: 'active', bypass_actors: [],
    conditions: {ref_name: {include: ['refs/heads/main'], exclude: []}},
    rules: [
      {type: 'required_status_checks', parameters: {
        strict_required_status_checks_policy: true,
        required_status_checks: [{context: 'tekal/governance', integration_id: appId}]
      }}
    ]
  }
}

function equal(actual: unknown, expected: unknown): boolean {
  if (Object.is(actual, expected)) return true
  if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length &&
    expected.every((value, index) => equal(actual[index], value))
  if (!record(expected) || !record(actual)) return false
  const keys = Object.keys(expected)
  return keys.length === Object.keys(actual).length &&
    keys.every(key => Object.hasOwn(actual, key) && equal(actual[key], expected[key]))
}

const includesMain = (value: unknown) => Array.isArray(value) && value.some(ref =>
  typeof ref === 'string' && ['main', 'refs/heads/main', '~DEFAULT_BRANCH', '*'].includes(ref))

export function appliesToMain(value: unknown): boolean {
  if (!record(value) || value.target !== 'branch' || !record(value.conditions)) return false
  const refName = value.conditions.ref_name
  return record(refName) && includesMain(refName.include)
}

function pullRequestParamsMatch(actual: unknown, expected: Record<string, unknown>): boolean {
  if (!record(actual)) return false
  for (const [key, value] of Object.entries(expected)) {
    if (!Object.hasOwn(actual, key) || !equal(actual[key], value)) return false
  }
  for (const key of Object.keys(actual)) {
    if (Object.hasOwn(expected, key)) continue
    // Allow GitHub's read-back defaults without accepting tightened/unknown settings.
    if (key === 'required_reviewers' && equal(actual[key], [])) continue
    if (key === 'dismissal_restriction' && equal(actual[key], {enabled: false, allowed_actors: []})) continue
    if (key === 'require_extra_approval_for_unattributed_changes' && typeof actual[key] === 'boolean') continue
    return false
  }
  return true
}

function baselineMatches(value: unknown): boolean {
  const wanted = desiredRuleset()
  if (!record(value) || value.name !== wanted.name || value.target !== wanted.target ||
      value.enforcement !== wanted.enforcement || !equal(value.conditions, wanted.conditions) ||
      !equal(value.bypass_actors, [])) return false
  const actualRules = value.rules
  if (!Array.isArray(actualRules) || actualRules.length !== 5) return false
  const wantedRules = wanted.rules as Record<string, unknown>[]
  return wantedRules.every(wantedRule => {
    const matches = actualRules.filter(rule => record(rule) && rule.type === wantedRule.type)
    if (matches.length !== 1) return false
    if (wantedRule.type === 'pull_request') {
      const actual = matches[0]
      return record(actual) && Object.keys(actual).every(key => ['type', 'parameters'].includes(key)) &&
        pullRequestParamsMatch(actual.parameters, wantedRule.parameters as Record<string, unknown>)
    }
    return equal(matches[0], wantedRule)
  })
}

function checksMatches(value: unknown, repo: string, appId: number): boolean {
  if (!record(value) || value.name !== CHECKS_NAME || value.target !== 'branch' ||
      value.enforcement !== 'active' || value.source_type !== 'Repository' ||
      value.source !== `TekalApp/${repo}` || !equal(value.bypass_actors, []) ||
      !equal(value.conditions, {ref_name: {include: ['refs/heads/main'], exclude: []}}) ||
      !Array.isArray(value.rules) || value.rules.length !== 1) return false
  const rule = value.rules[0]
  if (!record(rule) || rule.type !== 'required_status_checks' || !record(rule.parameters) ||
      Object.keys(rule).some(key => !['type', 'parameters'].includes(key))) return false
  const params = rule.parameters
  const keys = Object.keys(params)
  return keys.every(key => ['strict_required_status_checks_policy', 'do_not_enforce_on_create', 'required_status_checks'].includes(key)) &&
    params.strict_required_status_checks_policy === true &&
    (params.do_not_enforce_on_create === undefined || params.do_not_enforce_on_create === false) &&
    Array.isArray(params.required_status_checks) && params.required_status_checks.length === 1 &&
    equal(params.required_status_checks[0], {context: 'tekal/governance', integration_id: appId})
}

function repoChecksMatches(value: unknown, repo: string): boolean {
  if (!record(value) || value.name !== REPO_CHECKS_NAME || value.target !== 'branch' ||
      value.enforcement !== 'active' || value.source_type !== 'Repository' ||
      value.source !== `TekalApp/${repo}` || !equal(value.bypass_actors, []) ||
      !equal(value.conditions, {ref_name: {include: ['refs/heads/main'], exclude: []}}) ||
      !Array.isArray(value.rules) || value.rules.length !== 1) return false
  const rule = value.rules[0]
  if (!record(rule) || rule.type !== 'required_status_checks' || !record(rule.parameters) ||
      Object.keys(rule).some(key => !['type', 'parameters'].includes(key))) return false
  const params = rule.parameters
  const keys = Object.keys(params)
  if (!keys.every(key => ['strict_required_status_checks_policy', 'do_not_enforce_on_create', 'required_status_checks'].includes(key)) ||
      params.strict_required_status_checks_policy !== true ||
      !(params.do_not_enforce_on_create === undefined || params.do_not_enforce_on_create === false) ||
      !Array.isArray(params.required_status_checks) || params.required_status_checks.length === 0) return false
  const seen = new Set<string>()
  return params.required_status_checks.every(entry => {
    if (!record(entry)) return false
    const entryKeys = Object.keys(entry)
    if (entryKeys.length !== 2 || !Object.hasOwn(entry, 'context') || !Object.hasOwn(entry, 'integration_id')) return false
    const context = entry.context
    const integrationId = entry.integration_id
    if (typeof context !== 'string' || !context.trim() || context !== context.trim() ||
        typeof integrationId !== 'number' || !Number.isSafeInteger(integrationId) || integrationId <= 0) return false
    const key = context.toLowerCase()
    if (key === 'tekal/governance' || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Evaluate fully fetched rulesets. Unknown or weakened protection is never accepted. */
export function evaluateRulesets(rulesets: unknown[], repo: string, governanceAppId?: number): RulesetEvaluation {
  const drift: string[] = []
  const addDrift = (value: string) => { if (!drift.includes(value)) drift.push(value) }
  if (!Array.isArray(rulesets) || typeof repo !== 'string' || repo.length > 100 ||
      !/^[a-z0-9_.-]+$/i.test(repo) || repo === '.' || repo === '..' ||
      (governanceAppId !== undefined && (typeof governanceAppId !== 'number' ||
        !Number.isSafeInteger(governanceAppId) || governanceAppId <= 0))) {
    return {status: 'conflict', drift: ['invalid-ruleset-input']}
  }
  const rules = rulesets.filter(record)
  if (rules.length !== rulesets.length) return {status: 'conflict', drift: ['invalid-ruleset-entry']}
  const named = rules.filter(rule => rule.name === RULESET_NAME)
  const checks = rules.filter(rule => rule.name === CHECKS_NAME)
  const repoChecks = rules.filter(rule => rule.name === REPO_CHECKS_NAME)
  if (named.length > 1 || checks.length > 1 || repoChecks.length > 1) return {status: 'conflict', drift: ['duplicate-managed-ruleset']}
  const existing = rules.filter(rule => appliesToMain(rule) ||
    [RULESET_NAME, CHECKS_NAME, REPO_CHECKS_NAME].includes(rule.name as string))
  if (!existing.length) return {status: 'missing', drift: []}
  const baseline = named[0]
  if (!baseline || !appliesToMain(baseline) || !baselineMatches(baseline)) {
    addDrift('existing-main-protection-not-managed')
  }
  const extra = existing.filter(rule => rule !== baseline)
  if (extra.some(rule => rule.name !== CHECKS_NAME && rule.name !== REPO_CHECKS_NAME) ||
      (checks.length && (!governanceAppId || !checksMatches(checks[0], repo, governanceAppId))) ||
      (repoChecks.length && !repoChecksMatches(repoChecks[0], repo))) {
    addDrift('existing-main-protection-not-managed')
  }
  if (!governanceAppId && checks.length) addDrift('governance-app-id-missing')
  return {status: drift.length ? 'drift' : 'compliant', drift}
}
