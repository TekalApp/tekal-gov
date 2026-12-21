# 可信 PR 检查

只允许所有者手动合并。包括低风险 PR 在内，每次都需要所有者确认主 Issue 和当前变更。签名版本为 tekal-v3，旧凭据（包括 tekal-v2）需重新签发。Webhook 只触发检查，事件、PR 标签、同名工作流或已有成功状态均不能作为验收证明。

## 部署前

- Worker 使用受信配置 VERIFIER_PUBLIC_KEY（Ed25519 SPKI PEM）调用 ensureVerifier。只向 check 传入经服务端核对 App、安装和组织 ID 后签发的 Governance 安装令牌。需 Checks 写、Contents、Issues、Pull requests、Metadata 和组织 Members 读权限。独立调度者保管工作树外 0600 PKCS#8 私钥。
- 检查依赖服务端已验证的 Governance 安装令牌。调用方须核对预期 App ID，预检阶段没有可用于反查身份的规则绑定。
- 同仓仍使用原治理令牌。跨仓 Issue 仅支持 `TekalApp` 下的公开仓，调用方必须向 `check` 第七参数注入 `resolveReadToken(repo)`，参数为完整仓库名（如 `TekalApp/other`），返回仅限该仓的只读令牌。checks 不读取环境变量或保存令牌；每次跨仓取证先用该仓令牌回读仓库，要求 `full_name` 完全匹配、`visibility === "public"` 且有数字 ID，再读 Issue 和依赖。缺失解析器、空令牌、身份/公开性不符、非 TekalApp 仓库均拒绝。解析器异常与其他 API 故障一律拒绝。`context` 的第四参数接收同一可选解析器。单次列表超过 100 条或 API 返回下一页时阻断，需另行实现分页。SHA-1、未验证提交和草稿均不通过。

## 首次激活

1. 先在同仓准备两个指向 main、head 不同的真实 PR。按下方步骤完成正例验收，反例可使用被开放依赖阻塞的 Issue。未设置同名必需检查时，仍执行全部取证、签名、所有者批准及撤销校验。正例可成功，反例应以明确治理原因失败。检查标题显示「预检 · 未绑定」，失败摘要保留原始原因供 CLI 核验。
2. 将同一基线下各自最新的 Check Run ID 交给 CLI 激活流程（TEKAL_SUCCESS_RUN_ID、TEKAL_FAILURE_RUN_ID）。main 的生效规则应要求 PR、严格最新分支及 tekal/governance，integration_id 指向 Governance App 数字 ID。未指定来源、任意来源、错误来源或冲突绑定均阻断。规则读取失败、结构异常或前后绑定不一致时不得作为成功样例。
3. 激活后重跑，核对最新结果和生效规则。检查本身不写规则。返回值 passed 只表示本次校验结论。requiredCheckBound 为 true 表示前后两次读到同名检查绑定本 App，false 表示初读未绑定，null 表示未确认。只有通过且绑定得到确认后才考虑手动合并。历史成功记录不证明当前已激活，也不证明其他分支保护均生效。自动合并始终关闭。

## 真实操作

1. 在开放 PR 正文单独写一行 `Refs #12`；仅最终交付可改为 `Closes #12`。跨仓写 `Refs TekalApp/tekal-gov#12`。全文必须恰好有一条独立主引用行，不能出现第二条独立 `Refs`/`Closes`，也不能把主引用嵌在句子中。其他叙述可有辅助编号（如“背景 #8，关联 TekalApp/other#9”），但叙述中的 GitHub 官方 closing keywords（close/closes/closed、fix/fixes/fixed、resolve/resolves/resolved）不得引用编号或 Issue URL。PR 标题和引入提交同样不得包含关闭指令，避免 GitHub 意外关闭其它 Issue。主 Issue 须开放、有正文、属于五种正式类型之一。通过 GitHub blocked_by 接口检查阻塞项，开放依赖或数量不一致均拒绝。

   `Closes` 还必须在签名凭据中显式包含下方 `finalDelivery`、`evidenceDigest`、`evidenceDescription`，且 `result: "pass"`、三个 pending 均为 `false`。缺字段、任一发布/部署/跨仓事项待验或摘要无效一律拒绝。`Refs` 不需要这些新增字段。Worker 只验证签名字段和绑定，绝不访问凭据中的 `evidence` URL；附件是否真实、摘要是否对应，由可信签发者线下核验，本模块不声称已在线验证。
2. 独立调度者使用可信治理仓版本和 Node 24，在工作树外的私有目录执行以下命令。GOV 指向可信治理仓绝对路径，通过安全环境注入 TEKAL_GOVERNANCE_TOKEN。示例目标为 tekal-app 的 PR 42。

```sh
umask 077
node "$GOV/packages/checks/context.mjs" tekal-app 42 > context.json
```

3. 对照 GitHub 确认主 Issue 确实授权该 PR，复核分支、实际行为、依赖及受管配置。通过后组织所有者在该 PR 新发独立评论，内容为上一步标准错误输出的完整 `/tekal approve <摘要>`。摘要绑定两个仓库 ID、Issue、PR、base、head、风险、规则版本及 Issue 和 PR 内容。评论时间不会改变摘要。不要照抄贡献者提供的摘要。
4. 独立验收者将 context.json 复制为 reviewed.json，在顶层增加 result（字符串 pass）、managedConfigVerified（布尔 true）、evidence（可公开、无凭据的 HTTPS 证据链接）。签名只证明验收者的结论，Worker 不访问链接，也不会替代行为验证。最终交付使用 `Closes` 时，还必须加入以下三个顶层字段（摘要为实际附件或交付物的 SHA-256，不是 URL 的哈希）：

```json
{
  "evidenceDigest": "d64位小写十六进制摘要",
  "evidenceDescription": "附件名称、版本及可信验收者核对方式，不超过 500 字",
  "finalDelivery": {
    "result": "pass",
    "releasePending": false,
    "deploymentPending": false,
    "crossRepositoryPending": false,
    "evidence": {
      "algorithm": "SHA-256",
      "digest": "与 evidenceDigest 相同的 64 位小写十六进制摘要",
      "description": "与 evidenceDescription 相同"
    }
  }
}
```

`finalDelivery.evidence` 必须与两个顶层字段一致。字段是 `tekal-v3` 的可选扩展，同仓/跨仓共用；旧 CLI 的 context 绑定和 Refs 凭据格式保持不变，`packages/cli` 的 `attest` 现已原生支持校验并签发上述 `Closes` 最终交付字段（也可由受信调度者调用本模块导出的 `sign` 签发）。不要手工伪造签名。

```sh
node "$GOV/packages/cli/index.ts" attest reviewed.json private.pem > receipt.json &&
node "$GOV/packages/cli/index.ts" verify receipt.json context.json trusted-public.pem &&
node -e 'console.log("/tekal receipt "+JSON.stringify(require("./receipt.json")))'
```

5. 所有者将最后输出的整行作为第二条 PR 评论。两条评论均不可编辑。检查回读评论及组织成员身份，取最后一份所有者凭据。撤销时新发 `/tekal revoke`。撤销后重新批准并签发。
6. services 收到 PR 评论事件后排队重检。等最新检查完成，核对 App、提交和凭据有效期后由所有者手动合并。撤销后，等到下一秒再重新批准、签发、发布。不能通过删除撤销评论恢复旧凭据。

## 撤销接口

Worker 同仓调用 `check(repo, gov, "", pr, {}, ledger(env.DB, repositoryId, pr))`。第六参数类型为 `RevocationStore`，只从可信服务注入。第五参数里的身份、公钥和撤销时间均不采信。第七参数类型为 `ResolveReadToken = (repo: string) => Promise<string>`；跨仓调用形如 `check(repo, gov, "", pr, {}, ledger(...), repo => issueReadTokenFor(repo))`，同仓可省略。解析器只应由可信服务实现，按完整仓库名返回对应单仓只读令牌，不得回退到治理令牌或访问任意 URL。

- 对组织成员接口返回 404 的评论作者按非成员忽略，不阻断其他有效所有者评论。401/403/5xx、网络故障或其它非 404 故障均拒绝，不能把身份核验失败当作非成员。

- 回调接收稳定仓库 ID、PR 编号和观察到的撤销时间（Unix 秒）。传入 0 时只读，否则原子写入历史最大值并回读。仅确认无记录时返回 0。部署前创建 services/schema.sql 中的 revocations 表。禁止按凭据有效期清理记录，批准评论可长期存在。
- services 校验原评论作者后处理创建、编辑和删除事件。checks 也会将取证时可见、未经编辑的所有者撤销评论写入同一账本。所有风险等级都要求活跃组织所有者批准。批准时间、凭据评论时间及签名签发时间必须分别晚于撤销时间。
- 最终发布前再次读账本。未注入、库异常、时间无效或同次检查中记录回退均阻断。旧的五参数调用无法通过。自动合并关闭。

## 现存限制

- 保护依赖持久化成功。若事件全部漏投且取证前评论已消失，或数据库被清空、恢复到旧快照，checks 无法重建历史。上线前回填已有撤销记录，无法确认时暂停合并。
- GitHub 的成功检查不会自动到期，最后一次读取与发布、合并之间存在竞态。撤销后等待重检并确认已阻断。合并前仍需复核。避免多个 PR 复用同一 head。
- 评论时间由 GitHub 提供，签发时间来自可信签发机，需保持时钟同步。秒级相同时间保守拒绝。独立验收过程、最终合并人和精确到期调度不由此模块强制执行。

本地测试运行 `node --test packages/checks/*.test.mjs`。测试使用模拟 REST 响应及真实签名，未调用 GitHub。覆盖独立主引用与混合关闭指令、叙述辅助编号、最终交付签名、缺失/无效 Issue、阻塞依赖、外部用户、成员 404 与其它故障、跨仓单仓令牌和身份回读，以及旧凭据重放。
