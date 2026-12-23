# 接入、巡检与恢复手册

## 当前架构

治理已重构为纯 GitHub 端 + Cloudflare Worker 端架构（PR 审批协议 `tekal-v4`），**无需在本地安装或运行任何 `tekal` CLI、签发脚本或验收私钥**。

- 双 GitHub App 均以 `All repositories` 安装至 `TekalApp`：`tekalapp-governance`（App ID `6322664`）负责配置管理、Issue/里程碑、规则集与 `tekal/governance` 检查；`tekal-automation`（App ID `6281930`）仅负责空仓签名根提交、受管分支与接入 PR。
- Cloudflare Worker `tekalapp--tekal-gov--governance`（`https://cfworker-tekalapp.ipzz.net/tekal-gov/governance/github`，`ROUTE_PREFIX=/tekal-gov/governance`）接收 Webhook、执行幂等 `reconcile`、维护 D1 撤销账本与 15 分钟 PR 巡检 / 6 小时配置巡检；`ipzz.net` 已配置 `AAAA 100::` 占位记录、WAF 未命中路径拦截与 Dashboard 托管 Workers Route，旧 `tekal-governance` 与 `gov.tekal.app` 已下线。
- 新仓默认自动补齐：`allow_squash_merge: true`、`allow_merge_commit: false`、`allow_rebase_merge: false`、`delete_branch_on_merge: true`、Secret Scanning 与推送保护、`private-vulnerability-reporting`、Actions 默认只读与禁止工作流审批 PR、Dependabot 告警与自动安全更新、`Tekal main baseline` 规则集与受管文件接入 PR。
- **线上部署提示**：本次重构移除 `VERIFIER_PUBLIC_KEY` 依赖，并新增 `pull_request` 合并触发 `:sync:`、Issue 评论 `/tekal sync`、`delete_branch_on_merge` / `private-vulnerability-reporting` 自动修复以及受管文件齐备后自动激活 `Tekal governance required checks`。部署新 Worker 后再按下方流程使用。

仓库如需在 `main` 上额外增加 CI 必需检查（不得重复或替代 `tekal/governance`），可新建独立加严型 Ruleset `Tekal repository required checks`（`target: branch`、`enforcement: active`、`bypass_actors: []`、`strict_required_status_checks_policy: true`，每项检查须显式绑定正整数 `integration_id`）。仓内 Actions 工作流产生的必需检查，对持有 `contents` 或 `workflows` 写权限的主体可以在 PR 分支修改工作流后自证通过；这类扩展的加严价值限于没有写权限的外部贡献者。需要对这类主体也生效时，应使用组织级必需工作流或外部 App 产出的检查。`tekal/governance` 绑定外部 App，不受此限制。

## 流程一：GitHub 网页端 / API 建仓（全自动）

1. 在 `TekalApp` 组织下创建 **Public、非 fork、SHA-256 对象格式、默认分支 `main` 的空仓**（不要勾选自动生成 README / `.gitignore` / License，也不要自建 `.github/ISSUE_TEMPLATE/`，以继承 `TekalApp/.github` 的五类原生表单）。
2. Worker 收到 `repository.created` 后自动完成全部接入流程（新建空仓初始接入 PR 属于 `TekalApp/tekal-gov#52` 记录的已批准受限例外，无需所有者手动点击）：
   - 创建或复用里程碑 `M0 组织治理搭建与新仓自动接入` 与接入 Task 单 `治理接入：<repo>`（含脱敏 JSON 报告）。
   - 由 `tekal-automation` 创建经过 GitHub 验证的签名根提交（`README.md`）。
   - 自动对齐全部仓库设置、安全开关与 Actions 权限（含 `delete_branch_on_merge` 与 `private-vulnerability-reporting`；写后 `GET` 回读支持短暂有界重试以兼容 GitHub 最终一致性延迟）。
   - 创建基线规则集 `Tekal main baseline`（禁删、禁强推、线性历史、需 PR、需解决讨论、仅 Squash、需签名）。
   - 创建受管文件接入 PR `chore(governance): 接入 <repo>`（6 个受管文件，引用 `Refs #<接入Issue>`），在确认仅含初始 `README.md` 且无非受管漂移后由 `tekal-automation` 执行绑定 `sha` 的自动 Squash 合并，并回读核验 `main` 引用、`tree.sha`、单父提交与 `verification.verified === true`。
   - 核验通过后立即自动创建 `Tekal governance required checks`（绑定 `tekal/governance` 与 Governance App ID `6322664`），并将接入 Issue 标记为 `completed` 关闭（若 `M0` 里程碑下已无其他开放 Issue 则同步自动关闭 `M0`）及发表完成确认评论与完整工作清单。
3. 若为**存量非空仓、共享三仓（`tekal-app`/`.github`/`tekal-gov`）、已关闭接入单后的升级 PR**，或任一环节存在漂移（例如非受管规则集、未签名主提交、受管文件冲突或合并提交签名未通过回读），Worker **不会**自动合并、**不会**自动激活必需检查，也不会自动关闭接入 Issue，须按常规流程审核并评论 `/tekal approve <摘要>` 后手动 Squash 合并。

## 流程二：本地 `gh` 命令直接操作（零新增命令）

### 日常建仓与接入（驱动 Worker）

```sh
# 1. 创建公开 SHA-256 空仓（自动触发 Worker 单步完成全部接入、自动 Squash 合并与必需检查激活）
gh api -X POST /orgs/TekalApp/repos \
  -f name=<repo> -f visibility=public -f hash_algorithm=sha256 -F auto_init=false

# 2. 可选：核验接入单与规则集终态，或在任意开放 Issue 评论 /tekal sync 手动触发管理员核验同步
gh issue list -R TekalApp/<repo> --state all
gh api /repos/TekalApp/<repo>/rulesets
gh issue comment <issue号> -R TekalApp/<repo> --body "/tekal sync"
```

### 纯 `gh api` 核验与应急命令

```sh
# 核对对象格式（必须为 sha256）
gh api /repos/TekalApp/<repo>/hash-algorithm

# 核对仓库合并选项与自动删分支
gh api /repos/TekalApp/<repo> \
  --jq '{visibility,default_branch,allow_squash_merge,allow_merge_commit,allow_rebase_merge,delete_branch_on_merge}'

# 核对私密漏洞报告与 Actions 工作流权限
gh api /repos/TekalApp/<repo>/private-vulnerability-reporting
gh api /repos/TekalApp/<repo>/actions/permissions/workflow

# 核对生效分支规则集
gh api /repos/TekalApp/<repo>/rulesets
gh api /repos/TekalApp/<repo>/rules/branches/main

# 应急手动补齐设置（仅在 Worker 不可用时使用）
gh api -X PATCH /repos/TekalApp/<repo> \
  -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false -F delete_branch_on_merge=true
gh api -X PUT /repos/TekalApp/<repo>/private-vulnerability-reporting
gh api -X PUT /repos/TekalApp/<repo>/actions/permissions/workflow \
  -f default_workflow_permissions=read -F can_approve_pull_request_reviews=false
```

## 日常 PR 审批（纯 GitHub / `gh` 评论）

每个开放非草稿 PR 的 `tekal/governance` 检查在未获授权时，会直接在 Check Run 摘要中打印精确的审批命令（已绑定仓库 ID、Issue、PR、base/head SHA、规则版本 `tekal-v4`、Issue 与 PR 正文摘要、`Refs/Closes` 模式）：

- 中间 PR（`Refs #N`）：由组织所有者发表**未编辑** PR 评论：
  ```sh
  gh pr comment <pr号> -R TekalApp/<repo> --body "/tekal approve <摘要>"
  ```
- 最终交付 PR（`Closes #N`，须确认无待发布/待部署/待跨仓验证）：
  ```sh
  gh pr comment <pr号> -R TekalApp/<repo> --body "/tekal approve-close <摘要>"
  ```
- 撤销授权（写入 D1 永久账本并触发失败重检；删除评论无法恢复旧授权）：
  ```sh
  gh pr comment <pr号> -R TekalApp/<repo> --body "/tekal revoke"
  ```

检查通过后由所有者手动 **Squash merge**；所有风险等级保持 `autoMerge: false`。所有者在当前对话中针对具体仓库与 PR 编号直接发出一次性明确授权后，可由 AI 代理代执行上述标准 `gh pr comment` 审批评论与 `gh pr merge --squash --delete-branch`（合并前须确认全部必需检查通过，严禁 `--admin`、`--auto` 及任何间接或常驻授权）。

## 一次性全局 Git 签名配置（换机一次）

无需按仓安装任何工具或 Hook。新设备一次性执行标准 Git 配置即可对所有克隆仓生效：

```sh
git config --global gpg.format ssh
git config --global commit.gpgsign true
git config --global user.signingkey ~/.ssh/<你的签名公钥>.pub
```

## 受管文件变更说明

- 当前受管基线版本为 `tekal-v2`，共 6 个受管文件：`AGENTS.md`、`PROJECT.md`、`CLAUDE.md`、`GEMINI.md`、`.claude/settings.json` 与 `.gitignore`。
- `AGENTS.md`、`CLAUDE.md`、`GEMINI.md` 采用首行自校验标记（`id`、`version`、`checksum`）实现整文件受管：版本兼容且校验和匹配时自动更新；正文被篡改、标记不匹配或出现未知版本时，`mergeManagedFile` 以「受管文件冲突」中止，不会覆盖文件。
- `PROJECT.md` 仅在缺失时创建初始模板，存在后永不覆盖、永不冲突，供各仓自由维护项目说明与加严规则。
- 退役受管路径 `docs/GOVERNANCE-CORE.md` 会被自动识别：内容完全匹配旧版 `tekal-v1` 模板时随同步 PR 自动删除；若包含人工自定义扩展或无法识别的内容，则报 `legacy-managed-file-customized` 冲突并中止，提醒人工迁移后再清理。

## 故障恢复

- 事件遗漏或限流时检查投递记录、安装范围及限流重试时间。可在 GitHub App 重投，或在任意 Issue 评论 `/tekal sync` 触发管理员验证同步，或等待下一次 6 小时配置巡检。
- 检查失联时暂停合并，核对 App 来源、权限和服务版本。恢复可信服务后重新检查，禁止移除必需检查放行。
- 配置漂移时比对最近验证快照，保留无关设置。经所有者批准通过 `/tekal sync` 或应急 `gh api` 恢复受影响配置，文件通过回退 PR 恢复。定时巡检遇到既有三仓（`shared`）或已关单仓库的非受管文件类漂移时，除输出脱敏结构化日志 `tekal.drift` 外，会在目标仓幂等维护唯一开放告警单 `治理配置漂移告警：<repo>`（标记 `<!-- tekal-governance:drift:v1 -->`）。
- 凭据泄露时停用相关自动化，撤销并轮换受影响凭据，作废旧授权并审计影响范围后重新验收。
- 每次演练或恢复在原 Issue 记录时间、仓库 ID、规则版本、提交、步骤、预期、实测、脱敏证据链接和遗留风险。未验证项保持待验。
