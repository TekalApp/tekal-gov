# 可信 PR 检查（`tekal-v4`）

只允许所有者手动合并。包括低风险 PR 在内，每次都需要活跃组织管理员通过未编辑的 GitHub PR 评论确认主 Issue 与当前变更。协议版本为 `tekal-v4`，不再依赖本地签发 CLI、独立 Ed25519 私钥或 `/tekal receipt`。Webhook 只触发检查，事件、PR 标签、同名工作流或已有成功状态均不能作为验收证明。

## 审批命令

每次 PR 检查都会根据当前仓库 ID、Issue、PR、base/head SHA、规则版本 `tekal-v4`、Issue 与 PR 内容及 `closesIssue` 模式计算 SHA-256 绑定摘要，并在未授权时直接把完整命令打印到 GitHub Check Run 摘要中：

- 中间 PR（`Refs #N`）：所有者发表未编辑评论 `/tekal approve <摘要>`。
- 最终交付 PR（`Closes #N`）：所有者发表未编辑评论 `/tekal approve-close <摘要>`，表示已确认无待发布/待部署/待跨仓验证事项。`Refs` 审批不能放行 `Closes`。
- 撤销授权：所有者发表 `/tekal revoke`。撤销写入 D1 `revocations` 永久账本，删除评论无法恢复旧授权；重新批准的时间必须严格晚于撤销时间。

## 校验范围

- 开放的非草稿 PR、目标 `main`、SHA-256 对象格式、所有提交经过 GitHub 签名验证。
- 正文必须恰好包含一条独立主引用行（`Refs #N` / `Closes #N` 或跨仓 `TekalApp/<repo>#N`），标题、提交和正文其余部分禁止出现 GitHub 关闭指令。
- 提交作者、提交者、trailer 与 PR 标题/正文经过统一的 Unicode NFKC/NFD 与同形字/零宽字符归一化校验，拒绝 Claude/Anthropic 署名形态。
- 主 Issue 必须开放、有正文且属于五类原生类型（`Task`、`Bug`、`Feature`、`Design`、`Spike`）；可见 `blocked_by` 依赖须全部关闭且无不可见阻塞。
- 跨仓主 Issue 取证通过第七参数 `resolveReadToken(repo)` 获取仅限目标单仓的只读令牌，严禁传递写权限令牌。
- 若 `main` 已配置 `tekal/governance` 必需检查，必须精确绑定 Governance App ID；检查前后两次回读 PR、绑定摘要、授权状态、规则绑定与撤销账本（TOCTOU 防护）。

## 撤销接口

Worker 同仓调用 `check(repo, gov, "", pr, {}, ledger(env.DB, repositoryId, pr))`，跨仓追加第七参数 `resolveReadToken`。第六参数 `RevocationStore` 未注入、库异常、时间无效或记录回退均拒绝通过。

本地测试运行 `node --test packages/checks/*.test.mjs`。
