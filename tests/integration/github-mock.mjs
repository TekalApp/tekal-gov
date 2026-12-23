import { createHash, randomBytes } from 'node:crypto'

const ORG = 'TekalApp'
const sha = value => createHash('sha256').update(value).digest('hex')
const json = (value, status = 200) => Response.json(value, { status })
const missing = () => json({ message: 'Not Found' }, 404)

export function createGitHub() {
  const account = { login: ORG, id: 3 }
  const state = {
    repository: {
      id: 5, name: 'demo', full_name: `${ORG}/demo`, owner: account,
      private: false, visibility: 'public', fork: false, archived: false,
      disabled: false, size: 0, default_branch: 'main', allow_squash_merge: false,
      allow_merge_commit: true, allow_rebase_merge: true, allow_auto_merge: true,
      delete_branch_on_merge: false,
      security_and_analysis: {
        secret_scanning: { status: 'disabled' },
        secret_scanning_push_protection: { status: 'disabled' }
      }
    },
    main: null, baseTree: null, blobs: new Map(), trees: new Map(), commits: new Map(),
    refs: new Map(), issues: [], milestones: [], rulesets: [], pulls: [], comments: [], issueComments: [],
    checkRuns: [], alerts: false, fixes: { enabled: false, paused: false },
    privateVulnerabilityReporting: false,
    nextIssue: 1, nextMilestone: 1, nextRuleset: 1, nextPull: 1, nextCheck: 1
  }
  const calls = [], writes = [], grants = [], installations = [], tokens = new Map()
  const pullOverrides = new Map()
  const memberships = new Map([
    ['owner', { role: 'admin', state: 'active', user: { id: 55, login: 'owner', type: 'User' } }]
  ])
  const writeFailures = []
  let membershipFailures = 0

  function matchesWriteFailure(rule, method, path) {
    if (rule.method !== '*' && rule.method.toUpperCase() !== method.toUpperCase()) return false
    if (rule.path instanceof RegExp) return rule.path.test(path)
    return path === rule.path || (rule.path.endsWith('/') && path.startsWith(rule.path))
  }
  function takeWriteFailure(method, path) {
    const index = writeFailures.findIndex(rule => matchesWriteFailure(rule, method, path))
    return index < 0 ? undefined : writeFailures.splice(index, 1)[0]
  }

  function record(url, init, write = false) {
    const method = init.method ?? 'GET'
    const role = tokens.get((init.headers?.Authorization ?? '').replace('Bearer ', ''))
    calls.push({ method, path: url.pathname, query: url.search, role })
    if (write) writes.push({ method, path: url.pathname, role })
  }
  function tokenFor(role) {
    const token = randomBytes(24).toString('hex')
    tokens.set(token, role)
    return token
  }
  function installation(path) {
    const role = path.includes('/22') ? 'AUTO' : 'GOV'
    return { id: role === 'AUTO' ? 22 : 11, app_id: role === 'AUTO' ? 2 : 1,
      account, repository_selection: 'all', suspended_at: null }
  }
  function issue(number) {
    return state.issues.find(item => item.number === number)
  }
  function addComment(body, at, user = { id: 55, login: 'owner', type: 'User' }) {
    const timestamp = new Date(at * 1000).toISOString()
    const comment = { id: state.comments.length + 1, body,
      user: { ...user },
      created_at: timestamp, updated_at: timestamp }
    state.comments.push(comment)
    return comment
  }
  function pull(number = 4) {
    const repository = state.repository
    const base = { number, state: 'open', draft: false, title: 'docs: 更新说明', body: 'Refs #1',
      user: { id: 55, login: 'owner', type: 'User' }, author_association: 'MEMBER',
      changed_files: 1, commits: 1, head: { sha: 'a'.repeat(64), ref: 'docs-update', repo: repository },
      base: { ref: 'main', sha: 'b'.repeat(64), repo: repository }, html_url: `https://example.test/pull/${number}` }
    const override = pullOverrides.get(number)
    if (!override) return base
    return {
      ...base,
      ...override,
      head: override.head ? { ...base.head, ...override.head } : base.head,
      base: override.base ? { ...base.base, ...override.base } : base.base
    }
  }
  function setPull(number, override) {
    pullOverrides.set(number, override)
  }
  function addOnboardingIssue() {
    const item = { id: 1, number: 1, state: 'open', title: '治理接入：demo',
      body: '<!-- tekal-governance:onboarding:v1 -->\n验收任务', type: { name: 'Task' },
      user: { id: 101, login: 'tekal-governance[bot]', type: 'Bot' },
      performed_via_github_app: { id: 1, slug: 'tekal-governance' },
      milestone: { number: 1, title: 'M0 组织治理搭建与新仓自动接入' } }
    state.issues.push(item)
    state.nextIssue = Math.max(state.nextIssue, 2)
    state.milestones.push({ number: 1, title: item.milestone.title, state: 'open' })
    return item
  }

  async function handle(url, init) {
    const path = url.pathname
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(init.body) : undefined
    const write = !['GET', 'HEAD'].includes(method)
    const root = `/repos/${ORG}/demo`
    record(url, init, write)

    if (write) {
      const injected = takeWriteFailure(method, path)
      if (injected) return json({ message: `Injected write failure (${injected.status})` }, injected.status)
    }

    // Reserved trusted App identity route for the upcoming integration.
    if (path === '/app' && method === 'GET') {
      const jwt = (init.headers?.Authorization ?? '').replace('Bearer ', '').split('.')[1]
      const id = Number(JSON.parse(Buffer.from(jwt, 'base64url').toString()).iss)
      if (![1, 2].includes(id)) return json({ message: 'Unknown App' }, 401)
      return json({ id, slug: id === 1 ? 'tekal-governance' : 'tekal-automation', owner: account })
    }
    if (path.startsWith('/app/installations/')) {
      if (path.endsWith('/access_tokens')) {
        grants.push(body?.permissions)
        return json({ token: tokenFor(path.includes('/22') ? 'AUTO' : 'GOV') })
      }
      const app = installation(path)
      installations.push(structuredClone(app))
      return json(app)
    }
    if (path === '/installation/repositories') return json({ repositories: [state.repository] })
    if (path.startsWith('/orgs/TekalApp/memberships/')) {
      if (membershipFailures > 0) {
        membershipFailures--
        return json({ message: 'Injected membership failure' }, 503)
      }
      const login = decodeURIComponent(path.slice('/orgs/TekalApp/memberships/'.length))
      const member = memberships.get(login)
      return member ? json(member) : missing()
    }
    if (path === '/repositories/5') return json(state.repository)
    // Reserved for implementations that read the repository's native object format.
    if (path === `${root}/hash-algorithm` && method === 'GET') return json({ hash_algorithm: 'sha256' })

    if (path === root && method === 'GET') return json(state.repository)
    if (path === root && method === 'PATCH') {
      Object.assign(state.repository, body)
      return json(state.repository)
    }

    if (path === `${root}/actions/permissions/workflow`) {
      if (method === 'PUT') state.workflow = body
      return json(state.workflow ?? { default_workflow_permissions: 'read', can_approve_pull_request_reviews: false })
    }
    if (path === `${root}/vulnerability-alerts`) {
      if (method === 'GET' && !state.alerts) return json({ message: 'Vulnerability alerts are disabled.' }, 404)
      if (method === 'PUT') state.alerts = true
      return new Response(null, { status: 204 })
    }
    if (path === `${root}/automated-security-fixes`) {
      if (method === 'PUT') state.fixes = { enabled: true, paused: false }
      return json(state.fixes)
    }
    if (path === `${root}/private-vulnerability-reporting`) {
      if (method === 'PUT') {
        state.privateVulnerabilityReporting = true
        return new Response(null, { status: 204 })
      }
      return json({ enabled: state.privateVulnerabilityReporting })
    }
    if (path === `${root}/milestones`) {
      if (method === 'GET') return json(state.milestones)
      if (method === 'POST') {
        const milestone = { ...body, number: state.nextMilestone++, state: 'open' }
        state.milestones.push(milestone)
        return json(milestone, 201)
      }
    }
    const milestoneMatch = path.match(new RegExp(`^${root}/milestones/(\\d+)$`))
    if (milestoneMatch) {
      const item = state.milestones.find(m => m.number === Number(milestoneMatch[1]))
      if (!item) return missing()
      if (method === 'PATCH') Object.assign(item, body)
      return json(item)
    }
    if (path === `${root}/issues` && method === 'GET') {
      const wantState = url.searchParams.get('state')
      const wantMilestone = url.searchParams.get('milestone')
      const rows = state.issues.filter(item =>
        (!wantState || wantState === 'all' || item.state === wantState) &&
        (!wantMilestone || item.milestone?.number === Number(wantMilestone))
      )
      return json(rows)
    }
    if (path === `${root}/issues` && method === 'POST') {
      const authHeader = init.headers?.Authorization ?? ''
      const role = tokens.get(authHeader.replace('Bearer ', ''))
      const appMeta = role === 'GOV' || authHeader.startsWith('Bearer ghs_gov_')
        ? { user: { id: 101, login: 'tekal-governance[bot]', type: 'Bot' }, performed_via_github_app: { id: 1, slug: 'tekal-governance' } }
        : { user: { id: 55, login: 'owner', type: 'User' }, performed_via_github_app: null }
      const created = { ...body, id: state.nextIssue, number: state.nextIssue++, state: 'open',
        ...appMeta,
        milestone: body.milestone ? { number: body.milestone } : undefined,
        type: { name: body.type }, pull_request: undefined }
      state.issues.push(created)
      return json(created, 201)
    }
    const issueMatch = path.match(new RegExp(`^${root}/issues/(\\d+)$`))
    if (issueMatch) {
      const current = issue(Number(issueMatch[1]))
      if (!current) return missing()
      if (method === 'PATCH') Object.assign(current, body)
      return json(current)
    }
    if (path === `${root}/rulesets` && method === 'GET') return json(state.rulesets)
    if (path === `${root}/rulesets` && method === 'POST') {
      const ruleset = { ...body, id: state.nextRuleset++, source: state.repository.full_name,
        source_type: 'Repository' }
      state.rulesets.push(ruleset)
      return json(ruleset, 201)
    }
    const rulesetMatch = path.match(new RegExp(`^${root}/rulesets/(\\d+)$`))
    if (rulesetMatch) {
      const ruleset = state.rulesets.find(item => item.id === Number(rulesetMatch[1]))
      return ruleset ? json(ruleset) : missing()
    }

    const refMatch = path.match(new RegExp(`^${root}/git/ref/heads/(.+)$`))
    if (refMatch && method === 'GET') {
      const value = state.refs.get(refMatch[1])
      return value ? json({ ref: `refs/heads/${refMatch[1]}`, object: { sha: value } }) : missing()
    }
    if (path === `${root}/git/refs` && method === 'POST') {
      const name = body.ref.replace('refs/heads/', '')
      state.refs.set(name, body.sha)
      return json({ ref: body.ref, object: { sha: body.sha } }, 201)
    }
    if (path === `${root}/contents/README.md` && method === 'PUT') {
      const blobSha = sha(Buffer.from(body.content, 'base64'))
      state.blobs.set(blobSha, body.content)
      const treeSha = sha(JSON.stringify([['README.md', blobSha]]))
      state.trees.set(treeSha, [{ path: 'README.md', mode: '100644', type: 'blob', sha: blobSha }])
      const commitSha = sha(JSON.stringify(['root', treeSha, state.nextIssue]))
      state.commits.set(commitSha, { sha: commitSha, tree: { sha: treeSha }, parents: [],
        message: body.message, verification: { verified: true } })
      state.main = commitSha
      state.refs.set('main', commitSha)
      state.baseTree = treeSha
      state.repository.size = 1
      return json({ commit: { sha: commitSha }, content: { path: 'README.md', sha: blobSha } }, 201)
    }
    const commitMatch = path.match(new RegExp(`^${root}/git/commits/([a-f0-9]{64})$`))
    if (commitMatch && method === 'GET') {
      const commit = state.commits.get(commitMatch[1])
      return commit ? json(commit) : missing()
    }
    if (path === `${root}/git/commits` && method === 'POST') {
      const commitSha = sha(JSON.stringify([body.message, body.tree, body.parents ?? []]))
      const commit = { sha: commitSha, message: body.message, tree: { sha: body.tree },
        parents: (body.parents ?? []).map(parent => ({ sha: parent })), verification: { verified: true } }
      state.commits.set(commitSha, commit)
      return json(commit, 201)
    }
    if (path === `${root}/git/blobs` && method === 'POST') {
      const blobSha = sha(Buffer.from(body.content, 'base64'))
      state.blobs.set(blobSha, body.content)
      return json({ sha: blobSha, content: body.content, encoding: 'base64' }, 201)
    }
    const blobMatch = path.match(new RegExp(`^${root}/git/blobs/([a-f0-9]{64})$`))
    if (blobMatch && method === 'GET') {
      const content = state.blobs.get(blobMatch[1])
      return content ? json({ sha: blobMatch[1], content, encoding: 'base64' }) : missing()
    }
    const treeMatch = path.match(new RegExp(`^${root}/git/trees/([a-f0-9]{64})$`))
    if (treeMatch && method === 'GET') {
      const tree = state.trees.get(treeMatch[1])
      return tree ? json({ sha: treeMatch[1], tree, truncated: false }) : missing()
    }
    if (path === `${root}/git/trees` && method === 'POST') {
      const entries = new Map((state.trees.get(body.base_tree) ?? []).map(item => [item.path, { ...item }]))
      for (const item of body.tree) {
        if (item.sha === null) entries.delete(item.path)
        else entries.set(item.path, item)
      }
      const tree = [...entries.values()]
      const treeSha = sha(JSON.stringify(tree))
      state.trees.set(treeSha, tree)
      return json({ sha: treeSha, tree, truncated: false }, 201)
    }

    if (path === `${root}/pulls` && method === 'GET') {
      const wantState = url.searchParams.get('state')
      const rows = wantState && wantState !== 'all' ? state.pulls.filter(item => item.state === wantState) : state.pulls
      return json(rows)
    }
    if (path === `${root}/pulls` && method === 'POST') {
      const created = { ...body, number: state.nextPull++, state: 'open', draft: body.draft ?? false,
        commits: 1, changed_files: 1, user: { id: 102, login: 'tekal-automation[bot]', type: 'Bot' },
        author_association: 'MEMBER',
        head: { ref: body.head, sha: state.refs.get(body.head), repo: state.repository },
        base: { ref: body.base, sha: state.refs.get(body.base), repo: state.repository },
        html_url: `https://example.test/pull/${state.nextPull - 1}` }
      state.pulls.push(created)
      return json(created, 201)
    }
    const pullMergeMatch = path.match(new RegExp(`^${root}/pulls/(\\d+)/merge$`))
    if (pullMergeMatch && method === 'PUT') {
      const number = Number(pullMergeMatch[1])
      const found = state.pulls.find(item => item.number === number)
      if (!found || found.state !== 'open') return json({ message: 'Pull Request is not open' }, 405)
      if (body?.merge_method !== 'squash' || body?.sha !== found.head.sha) {
        return json({ message: 'Head branch was modified or merge method invalid' }, 409)
      }
      const prCommit = state.commits.get(found.head.sha)
      if (!prCommit) return json({ message: 'Commit missing' }, 500)
      const mergedSha = sha(JSON.stringify(['squash-merge', found.number, found.head.sha, prCommit.tree.sha]))
      state.commits.set(mergedSha, {
        sha: mergedSha,
        tree: prCommit.tree,
        parents: [{ sha: found.base.sha }],
        message: body.commit_title ?? found.title,
        verification: { verified: state.mergeVerified !== false }
      })
      state.main = mergedSha
      state.refs.set('main', mergedSha)
      state.baseTree = prCommit.tree.sha
      found.state = 'closed'
      found.merged = true
      if (state.repository.delete_branch_on_merge) state.refs.delete(found.head.ref)
      return json({ sha: mergedSha, merged: true }, 200)
    }
    const pullMatch = path.match(new RegExp(`^${root}/pulls/(\\d+)$`))
    if (pullMatch && method === 'GET') {
      const number = Number(pullMatch[1])
      const found = state.pulls.find(item => item.number === number) ?? (number === 4 || pullOverrides.has(number) ? pull(number) : undefined)
      return found ? json(found) : missing()
    }
    const pullCommitsMatch = path.match(new RegExp(`^${root}/pulls/(\\d+)/commits$`))
    if (pullCommitsMatch) {
      const author = { name: 'Owner', email: 'owner@example.test' }
      const prNum = Number(pullCommitsMatch[1])
      const foundPull = state.pulls.find(item => item.number === prNum)
      if (foundPull) {
        const commitObj = state.commits.get(foundPull.head.sha)
        if (commitObj) return json([{ sha: commitObj.sha, commit: { author, committer: author,
          message: commitObj.message, verification: commitObj.verification } }])
      }
      if (prNum === 4) {
        return json([{ sha: 'a'.repeat(64), commit: { author, committer: author,
          message: 'docs: 更新说明', verification: { verified: true } } }])
      }
      return missing()
    }
    const pullFilesMatch = path.match(new RegExp(`^${root}/pulls/(\\d+)/files$`))
    if (pullFilesMatch) {
      const prNum = Number(pullFilesMatch[1])
      const foundPull = state.pulls.find(item => item.number === prNum)
      if (foundPull) {
        return json([{ filename: 'AGENTS.md', status: 'modified', patch: '+ok', changes: 1 }])
      }
      if (prNum === 4) {
        return json([{ filename: 'docs/notes/update.txt', status: 'modified',
          patch: '+hello\n-world', changes: 2 }])
      }
      return missing()
    }
    const depsMatch = path.match(new RegExp(`^${root}/issues/(\\d+)/dependencies/blocked_by$`))
    if (depsMatch) return json([])
    const prCommentsMatch = path.match(new RegExp(`^${root}/issues/(\\d+)/comments$`))
    if (prCommentsMatch && method === 'GET') return json(state.comments)
    const issueCommentMatch = path.match(new RegExp(`^${root}/issues/(\\d+)/comments$`))
    if (issueCommentMatch && method === 'POST') {
      const comment = { id: state.issueComments.length + 1, issue_number: Number(issueCommentMatch[1]), ...body }
      state.issueComments.push(comment)
      return json(comment, 201)
    }
    if (path === `${root}/rules/branches/main`) return json([])
    if (path === `${root}/check-runs` && method === 'POST') {
      const run = { ...body, id: state.nextCheck++, app: { id: 1 }, status: 'in_progress' }
      state.checkRuns.push(run)
      return json(run, 201)
    }
    const checkMatch = path.match(new RegExp(`^${root}/check-runs/(\\d+)$`))
    if (checkMatch && method === 'PATCH') {
      const run = state.checkRuns.find(item => item.id === Number(checkMatch[1]))
      if (!run) return missing()
      Object.assign(run, body)
      return json(run)
    }
    throw Error(`Offline GitHub mock has no route for ${method} ${path}`)
  }
  return { state, calls, writes, grants, installations, handle, addComment, addOnboardingIssue, pull, setPull,
    failMemberships(count = 1) { membershipFailures = count },
    failNextWrite(method, path, status = 500) { writeFailures.push({ method, path, status }) } }
}
