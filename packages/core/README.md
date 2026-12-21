# Tekal 治理核心

Node.js 24 原生 TypeScript，无新增运行时依赖。

## 文件

- `index.ts`：仓库接入、巡检、规则集与受管文件 PR 协调。
- `policy.ts`：纯函数规则集评估，供核心与 CLI 复用。
- `files.ts`：受管文件内容及 `mergeManagedFile` 合并逻辑。
- `core.test.mjs`：离线行为与安全回归测试。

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
}
```

`options` 追加在原有 `event` 参数之后，旧调用保持兼容。三仓共享 `TekalApp/tekal-gov#1` 的跨仓读取仅调用 `resolveReadToken('tekal-gov')`，令牌只用于限定路径的 GET；未提供时匿名读取公开数据，并核验共享仓库身份。PR 事件委派 `check` 时，该解析器作为第七参数传入。

接入在仓库元数据核实后、任何写入前读取 `hash-algorithm`，只接受明确 `sha256`。发现已有接入 Issue 标记时，必须提供 `options.governanceAppId`，并核验 `performed_via_github_app.id` 与该 ID 一致且 `user` 为 `[bot]` 机器人（不再调用不兼容 App Installation Token 的 `GET /user`）；关闭 Issue 不自动重开。巡检不重置已批准的自动合并设置。受管文件逐个交给 `mergeManagedFile`，保留用户扩展，冲突即停止。已有受管 PR 的 base 或内容变化时报告 `needs-rebase`，保留原 PR、分支和用户更改，不强推、不重复创建 PR。
