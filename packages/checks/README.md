# 可信 PR 检查

只允许所有者手动合并。包括低风险 PR 在内，每次都需要所有者确认主 Issue 和当前变更。签名版本为 tekal-v2，旧凭据需重新签发。Webhook 只触发检查，事件、PR 标签、同名工作流或已有成功状态均不能作为验收证明。

## 部署前

- Worker 使用受信配置 VERIFIER_PUBLIC_KEY（Ed25519 SPKI PEM）调用 ensureVerifier。只向 check 传入经服务端核对 App、安装和组织 ID 后签发的 Governance 安装令牌。需 Checks 写、Contents、Issues、Pull requests、Metadata 和组织 Members 读权限。独立调度者保管工作树外 0600 PKCS#8 私钥。
- 检查依赖服务端已验证的 Governance 安装令牌。调用方须核对预期 App ID，预检阶段没有可用于反查身份的规则绑定。
- 当前服务按单仓签发令牌。优先使用同仓 Issue。跨仓需读到两个公开仓的 Issue 和依赖，否则失败。单次列表超过 100 条或 API 返回下一页时阻断，需另行实现分页。SHA-1、未验证提交和草稿均不通过。

## 首次激活

1. 先在同仓准备两个指向 main、head 不同的真实 PR。按下方步骤完成正例验收，反例可使用被开放依赖阻塞的 Issue。未设置同名必需检查时，仍执行全部取证、签名、所有者批准及撤销校验。正例可成功，反例应以明确治理原因失败。检查标题显示「预检 · 未绑定」，失败摘要保留原始原因供 CLI 核验。
2. 将同一基线下各自最新的 Check Run ID 交给 CLI 激活流程（TEKAL_SUCCESS_RUN_ID、TEKAL_FAILURE_RUN_ID）。main 的生效规则应要求 PR、严格最新分支及 tekal/governance，integration_id 指向 Governance App 数字 ID。未指定来源、任意来源、错误来源或冲突绑定均阻断。规则读取失败、结构异常或前后绑定不一致时不得作为成功样例。
3. 激活后重跑，核对最新结果和生效规则。检查本身不写规则。返回值 passed 只表示本次校验结论。requiredCheckBound 为 true 表示前后两次读到同名检查绑定本 App，false 表示初读未绑定，null 表示未确认。只有通过且绑定得到确认后才考虑手动合并。历史成功记录不证明当前已激活，也不证明其他分支保护均生效。自动合并始终关闭。

## 真实操作

1. 在开放 PR 正文单独写一行 `Refs #12`，仅最终交付可改为 `Closes #12`。跨仓写 `Refs TekalApp/tekal-gov#12`。正文不能另带其他编号。主 Issue 须开放、有正文、属于五种正式类型之一。通过 GitHub blocked_by 接口检查阻塞项，开放依赖或数量不一致均拒绝。
2. 独立调度者使用可信治理仓版本和 Node 24，在工作树外的私有目录执行以下命令。GOV 指向可信治理仓绝对路径，通过安全环境注入 TEKAL_GOVERNANCE_TOKEN。示例目标为 tekal-app 的 PR 42。

```sh
umask 077
node "$GOV/packages/checks/context.mjs" tekal-app 42 > context.json
```

3. 对照 GitHub 确认主 Issue 确实授权该 PR，复核分支、实际行为、依赖及受管配置。通过后组织所有者在该 PR 新发独立评论，内容为上一步标准错误输出的完整 `/tekal approve <摘要>`。摘要绑定两个仓库 ID、Issue、PR、base、head、风险、规则版本及 Issue 和 PR 内容。评论时间不会改变摘要。不要照抄贡献者提供的摘要。
4. 独立验收者将 context.json 复制为 reviewed.json，在顶层增加 result（字符串 pass）、managedConfigVerified（布尔 true）、evidence（可公开、无凭据的 HTTPS 证据链接）。签名只证明验收者的结论，Worker 不访问链接，也不会替代行为验证。

```sh
node "$GOV/packages/cli/index.ts" attest reviewed.json private.pem > receipt.json &&
node "$GOV/packages/cli/index.ts" verify receipt.json context.json trusted-public.pem &&
node -e 'console.log("/tekal receipt "+JSON.stringify(require("./receipt.json")))'
```

5. 所有者将最后输出的整行作为第二条 PR 评论。两条评论均不可编辑。检查回读评论及组织成员身份，取最后一份所有者凭据。撤销时新发 `/tekal revoke`。撤销后重新批准并签发。
6. services 收到 PR 评论事件后排队重检。等最新检查完成，核对 App、提交和凭据有效期后由所有者手动合并。撤销后，等到下一秒再重新批准、签发、发布。不能通过删除撤销评论恢复旧凭据。

## 撤销接口

Worker 调用 `check(repo, gov, "", pr, {}, ledger(env.DB, repositoryId, pr))`。第六参数类型为 `RevocationStore`，只从可信服务注入。第五参数里的身份、公钥和撤销时间均不采信。

- 回调接收稳定仓库 ID、PR 编号和观察到的撤销时间（Unix 秒）。传入 0 时只读，否则原子写入历史最大值并回读。仅确认无记录时返回 0。部署前创建 services/schema.sql 中的 revocations 表。禁止按凭据有效期清理记录，批准评论可长期存在。
- services 校验原评论作者后处理创建、编辑和删除事件。checks 也会将取证时可见、未经编辑的所有者撤销评论写入同一账本。所有风险等级都要求活跃组织所有者批准。批准时间、凭据评论时间及签名签发时间必须分别晚于撤销时间。
- 最终发布前再次读账本。未注入、库异常、时间无效或同次检查中记录回退均阻断。旧的五参数调用无法通过。自动合并关闭。

## 现存限制

- 保护依赖持久化成功。若事件全部漏投且取证前评论已消失，或数据库被清空、恢复到旧快照，checks 无法重建历史。上线前回填已有撤销记录，无法确认时暂停合并。
- GitHub 的成功检查不会自动到期，最后一次读取与发布、合并之间存在竞态。撤销后等待重检并确认已阻断。合并前仍需复核。避免多个 PR 复用同一 head。
- 评论时间由 GitHub 提供，签发时间来自可信签发机，需保持时钟同步。秒级相同时间保守拒绝。独立验收过程、最终合并人和精确到期调度不由此模块强制执行。

本地测试运行 `node --test packages/checks/checks.test.mjs`。测试使用模拟 REST 响应及真实 CLI 签名，未调用 GitHub。
