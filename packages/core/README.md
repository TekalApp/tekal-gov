# Tekal 治理核心

Node.js 24 原生 TypeScript，无新增运行时依赖。

## 文件

- `index.ts`：仓库接入、巡检、规则集与受管文件 PR 协调。
- `policy.ts`：纯函数规则集评估及 `desiredChecksRuleset` 生成，供核心复用。
- `files.ts`：受管文件内容及 `mergeManagedFile` 合并逻辑。
- `core.test.mjs`：离线行为与安全回归测试。

## 受管文件

`files.ts` 导出 `SPEC_RELEASE`（当前固定为 `v0.1.0` / `f2a034d5ed764cb80dc92aca5e4ce1d96f2b285e52124d490572f6fa8ca6204e`）与 `RETIRED_MANAGED_PATHS`（当前含 `docs/GOVERNANCE-CORE.md`），生成 6 个受管文件：

- `AGENTS.md`、`CLAUDE.md`、`GEMINI.md`：使用首行自校验标记（`tekal:managed-file`，版本 `tekal-v2`）的整文件受管 Markdown。`AGENTS.md` 整合离线核心治理规则并声明权限边界；`CLAUDE.md` 与 `GEMINI.md` 仅作为 `@` 桥接入口引入 `AGENTS.md` 与 `PROJECT.md`。纯旧版 `tekal-v1` 模板可自动无痛升级；自定义、篡改、未知标记或未知版本报冲突且不覆盖。
- `PROJECT.md`：项目自定义指南；仅缺失时创建初始模板，存在后永不覆盖、永不冲突。
- `.claude/settings.json`：使用 `attribution.commit: ""`、`attribution.pr: ""` 和 `attribution.sessionUrl: false`，关闭提交署名、PR 署名和会话链接；不使用旧版本不识别的 `attribution: false`。
- `.gitignore`：仅在缺失时追加 `/staging/*` 与 `!/staging/README.md`。
- 退役路径清理：`prepareTree` 在写入任何 blob 之前检查 `RETIRED_MANAGED_PATHS`。若目标仓中的 `docs/GOVERNANCE-CORE.md` 完全匹配旧版 `tekal-v1` 模板，则在同一次受管同步 PR 中以 `sha: null` 自动删除；否则报 `legacy-managed-file-customized` 冲突并中止。

## 规则集评估

```ts
evaluateRulesets(
  rulesets: unknown[],
  repo: string,
  governanceAppId?: number,
): {
  status: 'compliant' | 'missing' | 'drift' | 'conflict'
  drift: string[]
}
```

输入必须是已拉取详情的完整规则集。仅严格主基线可在未提供治理 App ID 时被接受；额外检查规则必须绑定精确 `integration_id`、严格状态检查、`main`、无 bypass，且主基线保持批准数 0、签名及线性历史等全部规则。未知、重复、弱化或缺失保护不会被接受。

## 接入接口

```ts
reconcile(repo, governanceToken, automationToken, event, options?)
```

```ts
type ReconcileOptions = {
  governanceAppId?: number
  resolveReadToken?: (repo: string) => Promise<string>
  revocations?: RevocationStore
}
```

`options` 追加在原有 `event` 参数之后，旧调用保持兼容。三仓共享 `TekalApp/tekal-gov#1` 的跨仓读取仅调用 `resolveReadToken('tekal-gov')`，令牌只用于限定路径的 GET；未提供时匿名读取公开数据，并核验共享仓库身份。PR 事件委派 `check` 时必须传入 `revocations`，该存储作为第六参数透传；跨仓解析器作为第七参数传入。未提供 `revocations` 时保持原有失败行为。

接入在仓库元数据核实后、任何写入前读取 `hash-algorithm`，只接受明确 `sha256`。发现已有接入 Issue 标记时，必须提供 `options.governanceAppId`，并核验 `performed_via_github_app.id` 与该 ID 一致且 `user` 为 `[bot]` 机器人（不再调用不兼容 App Installation Token 的 `GET /user`）；关闭 Issue 不自动重开。若原接入 Issue（含共享 `TekalApp/tekal-gov#1`）已关闭且存在受管文件变更需发升级 PR，核心会在目标仓幂等查找或创建可信开放升级 Task（标记 `<!-- tekal-governance:upgrade:v1 -->`，标题 `治理受管文件升级：<repo>`），PR 正文引用 `Refs #<升级单>`（避免触发 `tekal/governance` 的 `无效 Issue 或类型` 拦截），外部伪造该标记时在任何写入前中止；待升级 PR 合并且无受管文件漂移后自动关闭该升级 Task 并发表完成确认评论。巡检不重置已批准的自动合并设置。巡检与接入还会核对并自动修复 `delete_branch_on_merge: true`、`private-vulnerability-reporting` 与 Actions 工作流权限（`default_workflow_permissions: 'read'`、`can_approve_pull_request_reviews: false`），写后 `GET` 回读支持短暂有界重试以兼容 GitHub 最终一致性延迟，HTTP 读取或回读失败直接中止；受管文件同步状态仅在 PR 合并或无待处理变更后才标记完成，避免配置阶段失败时清单误勾。受管文件逐个交给 `mergeManagedFile`，保留用户扩展，冲突即停止。已有受管 PR 的 base 或内容变化时报告 `needs-rebase`，保留原 PR、分支和用户更改，不强推、不重复创建 PR。仅针对非共享仓、接入 Issue 开放、已提供 `options.governanceAppId`、基线规则集合规且必需检查未激活、`main` 仅有经核验的 0 父签名根提交且文件树为空或仅含初始 `README.md`、且无非受管文件漂移的新建空仓初始接入 PR，核心会由 `automationToken` 执行绑定 `sha` 的自动 Squash 合并并回读核验 `main` 引用、`tree.sha`、单父提交与签名有效；其余场景均禁止自动合并。当基线规则集完全合规、提供 `options.governanceAppId`、无任何漂移、受管文件全部齐备且无开放受管 PR 时，核心自动创建 `Tekal governance required checks` 并回读验证，随后将接入状态置为 `active`，自动关闭非共享仓的开放接入 Issue（并在无其他开放 Issue 时同步自动关闭 `M0` 里程碑），最后幂等发表完成确认评论与完整工作清单。
