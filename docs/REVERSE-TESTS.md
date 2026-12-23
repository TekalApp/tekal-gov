# 必须覆盖的反向测试

本文只收录当前测试矩阵中实际存在的反向场景。编号沿用测试名中的 `#12`、`#18`、`#19`、`#23` 分组；组内序号仅用于本文件索引，不声称还原原工作区文档中已经丢失的清单编号。

| 编号 | 场景 | 测试文件 | 用例名 |
|---|---|---|---|
| 12.1 | 外部贡献者命令（含 `approve`、`approve-close`、`revoke` 与 `/tekal sync`）不能写撤销、提升权限或通过检查 | `tests/integration/reverse-matrix.test.mjs` | `#12 external contributor commands cannot write revocations, escalate grants, or pass checks` |
| 12.2 | 外部普通评论、fork 仓事件和非管理员仓库操作零写入 | `tests/integration/reverse-matrix.test.mjs` | `#12 external non-command comment, fork repo event, and non-admin repo action return 204 with zero writes` |
| 12.3 | 合法管理员审批可以通过 `tekal/governance` | `tests/integration/reverse-matrix.test.mjs` | `#12 positive control: legitimate admin approval passes tekal/governance` |
| 12.4 | Webhook 路由拒绝裸 `/github`、路径穿越、编码斜杠、非法配置与错误旧主机且零写入并带安全响应头 | `tests/integration/reverse-matrix.test.mjs` | `#12 webhook route prefix rejects bare /github, path traversal, encoded slashes, invalid config, and wrong legacy host with zero writes` |
| 18.1 | `private-vulnerability-reporting` 或必需检查规则集写入失败时安全中止且不弱化基线 | `packages/core/reverse-matrix.test.ts` | `#18 reconcile aborts safely when private-vulnerability-reporting or checks ruleset write fails` |
| 18.2 | reconcile 创建 PR 返回 500 时写脱敏失败报告、保留规则并可恢复 | `tests/integration/reverse-matrix.test.mjs` | `#18 reconcile POST /pulls 500 writes sanitized failed report, keeps baseline ruleset, and recovers without duplicates` |
| 18.3 | reconcile 创建 PR 返回 403 时不覆盖报告、不弱化规则 | `tests/integration/reverse-matrix.test.mjs` | `#18 reconcile 403 permission error aborts without overwriting issue report or weakening ruleset` |
| 18.4 | 受管文件冲突在任何 blob、tree、commit、PR 或规则集写入前停止 | `tests/integration/reverse-matrix.test.mjs` | `#18 reconcile managed file conflict aborts before any blob, tree, commit, PR, or ruleset write` |
| 18.5 | 主提交未签名或规则集漂移时禁止自动激活必需检查 | `tests/integration/reverse-matrix.test.mjs` | `#18 reconcile never auto-activates required checks when main commit is unverified or ruleset drifted` |
| 19.1 | `tekal-v4` 绑定摘要拒绝旧版、降级、未知未来版本及混淆 `Refs`/`Closes` | `packages/core/reverse-matrix.test.ts` | `#19 tekal-v4 binding digest rejects old, downgraded, and unknown future governance versions` |
| 19.2 | `Refs` 接受 `approve`，`Closes` 拒绝 `approve` 且仅接受 `approve-close` | `packages/core/reverse-matrix.test.ts` | `#19 tekal-v4 check allows Refs with approve, rejects Closes with approve, and allows Closes with approve-close` |
| 19.3 | 受管文件保留 `PROJECT.md`、拒绝篡改与未知版本、迁移跨仓模板名并安全清理旧核心规则文件 | `packages/core/reverse-matrix.test.ts` | `#19 mergeManagedFile preserves PROJECT.md, rejects tampered or unknown versions, migrates template names, and safely retires legacy core file` |
| 18.6 | 存量 `tekal-v1` 仓含自定义扩展 `docs/GOVERNANCE-CORE.md` 时在任何写入前冲突中止 | `tests/integration/reverse-matrix.test.mjs` | `#18 reconcile aborts before writes when retired docs/GOVERNANCE-CORE.md is customized` |
| 18.7 | 接入单已关闭仓内存在外部伪造的升级 Task 标记时在任何写入前中止 | `tests/integration/reverse-matrix.test.mjs` | `#18 reconcile rejects forged upgrade issue marker before any writes when onboarding issue is closed` |
| 18.8 | 非空仓、共享仓、已关闭接入单升级 PR 或自动合并提交未通过签名回读时禁止自动合并或激活必需检查 | `tests/integration/reverse-matrix.test.mjs` | `#18 reconcile never auto-merges onboarding PR for non-empty repo, shared repo, closed-issue upgrade PR, or unverified merge readback` |
| 23.1 | 生成器不包含 Issue/PR 模板，reconcile 原样保留消费仓覆盖 | `packages/core/reverse-matrix.test.ts` | `#23 files(repo) excludes issue and PR templates, and reconcile preserves consumer overrides verbatim` |
| 23.2 | 消费仓模板不能放宽主引用或 Issue 类型强制 | `packages/core/reverse-matrix.test.ts` | `#23 consumer template overrides cannot relax primary reference or issue type enforcement` |
