# TekalApp 治理 Worker

运行仅依赖 Workers Web API、D1、Queues 和仓内共享核心。部署前确认 ../packages/core/index.ts 导出 reconcile，失败时抛错。事件用于触发核对，核心须回读最新状态并幂等写入，处理乱序和写入后崩溃重试。不可执行事件中的代码。

## 部署

1. 在 TekalApp 安装两个独立 GitHub App，均选 All repositories。Governance 负责检查、Issue 和管理设置，仅 Automation 写入仓库内容与 PR。按核心实际调用授予最小权限。仅 Governance 开启 Webhook，订阅 Repository、Pull request、Issues、Issue comment 和 Issue dependencies（可订阅时）。避免订阅自身生成的检查。
2. 在本目录使用已登录的 Wrangler 4 执行以下命令。将返回的数据库 UUID 填入 wrangler.toml，并填写组织数字 ID、两个 App 数字 ID、各自安装 ID 和两个机器人用户数字 ID（BOT_IDS 用逗号分隔）。

   ```sh
   wrangler queues create tekal-events
   wrangler queues create tekal-failed
   wrangler d1 create tekal-events
   wrangler d1 execute tekal-events --remote --file schema.sql
   ```

3. 将下载的 PEM 存在工作区外，限制文件权限。以下管道直接写入 Secrets。交互输入与 Governance Webhook 一致的随机秘密。首次提示创建 Worker 时使用配置中的名称。

   ```sh
   openssl pkcs8 -topk8 -nocrypt -in "$GOV_PEM" | wrangler secret put GOV_KEY
   openssl pkcs8 -topk8 -nocrypt -in "$AUTO_PEM" | wrangler secret put AUTO_KEY
   wrangler secret put WEBHOOK_SECRET
   wrangler secret put QUEUE_SECRET
   wrangler deploy
   ```

4. 统一域名路由与物理命名规范：
   - **路由规范**：`https://cfworker-{org}.ipzz.net/{repo}/{service}/*`（一级子域兼容免费 Universal SSL，并按组织隔离 Web Origin）。本仓物理 Worker 名为 `tekalapp--tekal-gov--governance`，Webhook 入口为 `https://cfworker-tekalapp.ipzz.net/tekal-gov/governance/github`（`ROUTE_PREFIX = "/tekal-gov/governance"`）。
   - **DNS 与兜底**：由管理员在 Cloudflare Dashboard 为 `cfworker-tekalapp.ipzz.net` 配置橙云代理的 `AAAA 100::` 占位记录（RFC 6666 丢弃地址，无真实源站）并附管理备注，例如 `Placeholder (no origin) for TekalApp Workers routes. Maintained by TekalApp/tekal-gov.`；同时对未命中路由的请求配置兜底 404/WAF 拦截。
   - **Workers Route 与最小权限部署**：在 `ipzz.net` Zone 创建 `cfworker-tekalapp.ipzz.net/tekal-gov/governance/*` 绑定至 `tekalapp--tekal-gov--governance`。仓内 `wrangler.toml` 不托管 `[[routes]]`；CI 仅配置限定到单个 Worker（`Specific worker: tekalapp--tekal-gov--governance`）的 `Account -> Workers Scripts -> Edit` API Token（不授予 `Workers Routes: Edit`、`D1: Edit`、`Queues: Edit`），放入受保护 GitHub Environment，所有 Action 固定 40 位提交 SHA，通过 `npx wrangler versions upload` / `npx wrangler versions deploy` 发布代码版本（严禁在 `pull_request` 事件读取该 Secret）。
   - **切流与验证**：过渡期可临时配置 `LEGACY_HOST = "gov.tekal.app"` 仅对旧主机兼容 `POST /github`（避免停机）。设置 GitHub App Webhook 为新地址，选择 `application/json`，开启 SSL 验证，检查 `ping` 返回 `204`、公开仓库真实事件返回 `202`、重复投递同一 ID 后核对 D1 和 GitHub 实际结果，完成后移除 `LEGACY_HOST` 与旧 `gov.tekal.app` 路由（新建/迁移 Worker 切换 Queue Consumer 时先停旧 Consumer 避免双消费）。Cron 每 15 分钟巡检开放 PR，每六小时第 17 分钟 UTC 核对仓库配置，使用只读元数据令牌列仓，执行时分别签发单仓令牌。

`wrangler.toml` 必须保留 `compatibility_flags = ["fetch_redirect_error"]`。真实 Worker 的原生 `fetch` 遇到重定向会抛出 `Invalid redirect value`；该标志使显式 `redirect: "error"` 按错误处理，避免把 3xx 误当成功响应。

### 既有 D1 增量迁移

新数据库直接执行 `schema.sql`。已有数据库不要删除表或重建投递历史，在部署新 Worker 前对原 D1 执行一次以下增量 SQL（可重复执行）；随后按常规流程部署并排空旧队列：

```sql
CREATE TABLE IF NOT EXISTS repository_leases (
  repository_id INTEGER PRIMARY KEY CHECK(repository_id > 0),
  owner TEXT NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at > 0)
);
```

迁移只增加租约表，不改 `deliveries` 主键、不清理 `revocations`。租约有效期 10 分钟，进程崩溃后由后续投递原子接管；正常结束只删除 owner 匹配的行。租约争抢或临时 API/D1 故障走既有 240 秒重试，不在 Worker 内固定睡眠。

## 运维

- 消费串行，失败间隔 240 秒，重试五次后转 tekal-failed。监控积压、死信、Cron 失败和 GitHub 投递记录。修复后将死信原消息重新送回 tekal-events，确认入队后再确认死信。投递运行锁 15 分钟过期，仓库治理租约 10 分钟过期，已完成及失败记录保留约 30 天。丢失 D1 后暂停合并，恢复撤销表及备份后的投递，无法恢复完整历史时先轮换验收密钥并重新验收。
- 处理失败会输出脱敏结构化日志 `tekal.jobFailed`，字段固定为 `event`、`repository`（稳定仓库 ID）、`job`（任务 ID）、`stage`（失败阶段）和 `error`；存在 HTTP 状态时额外带 `status`。`Blocked` 与 `ReconcileError` 的文案是代码常量，可以记录；其他错误只记录 `error.name`，不记录 message、堆栈、URL、请求体或评论正文。排障时先按 `job` 定位投递，再用 `stage` 判断 token、repository、lease、reconcile、check、scan、revoke 或 complete 阶段，最后按 `error`/`status` 选择恢复动作。该日志不改变 D1 表结构。
- 接收器最多读取 1 MiB 原文并先验 HMAC，之后才解析。队列只存签名任务标识、仓库 ID 和最小公开投影；PR/依赖/巡检任务只存 `{}`。新仓投影仅含路由与核心回读校验所需的公开仓库字段及组织 ID/login，评论、正文、发送者和额外字段不入队。投影签名后仍超过 127 KiB 返回 413，入队异常返回 503。巡检只恢复当前状态，无法重建历史事件。必要时从 GitHub 重投。组织扩大时关注单次 Cron 子请求额度。
- 本地使用 Node 24 执行 `node --experimental-transform-types test.mjs`。测试替换 GitHub 和共享核心，使用内存 SQLite，无网络；覆盖同窗关键投递、租约争抢/过期/安全释放、请求投影、跨仓只读令牌负例及既有重试行为。`services/package.json` 仅声明 ESM 模块类型，不增加依赖。

### #16 离线整链路回归

根目录 `tests/integration/onboarding.test.mjs` 直接加载真实 `services/index.ts`、`packages/core/index.ts` 和 `packages/checks/index.ts`，覆盖签名 Webhook → Worker Queue → D1 → reconcile/check、崩溃重试、已完成消息重放、队列防篡改及同窗撤销重检。辅助文件仅有 `offline-guard.mjs`、`d1.mjs` 和 `github-mock.mjs`。

模拟边界：Queue 的 `EVENTS.send` 与消息确认/重试回调仅在内存中记录，随后调用真实 `worker.queue`；D1 接口由 `node:sqlite` 内存库执行真实 `schema.sql`；GitHub REST 由有状态模拟器响应。模拟器不替代 Worker、core 或 checks。全局 `fetch` 只允许模拟 GitHub API，Node HTTP/HTTPS/TCP/TLS 客户端被禁用。RSA、Ed25519、Webhook/Queue 秘密及模拟访问令牌均运行时随机生成，仅存于内存，不读取环境变量、不接触真实授权。

```sh
node --test tests/integration/onboarding.test.mjs
# 或由根目录 npm test 在原有测试之后执行
```

同 10 秒窗口内的撤销重检回归已纳入验证（禁止删除或放宽断言）；最终检查必须为 `failure` 而非复用窗口内的旧 `success`。

## 信任边界与升级

- 部署不再需要验收公钥 Secret（`VERIFIER_PUBLIC_KEY` 已随 `tekal-v4` 纯云端审批移除）；仅需 4 项 Secrets：`GOV_KEY`、`AUTO_KEY`、`WEBHOOK_SECRET`、`QUEUE_SECRET`。
- QUEUE_SECRET 交互输入独立的高熵随机值（至少 32 随机字节），与 Webhook 密钥分离。消息签名覆盖任务 ID、仓库 ID 和原文；升级改为最小投影时须先排空旧队列和死信。旧密钥消息无法消费。不要给其他服务队列写权限、D1 写权限或读取 Worker Secrets 的权限。
- BOT_IDS 填两个机器人数字用户 ID，顺序为 `<GOV_BOT_ID>,<AUTO_BOT_ID>`，以英文逗号分隔且无空格。组织成员身份检查需要 Governance 的组织 Members 读权限。仅向 `ROUTE_PREFIX + "/github"`（本仓 `/tekal-gov/governance/github`；过渡期若显式设置 `LEGACY_HOST` 则同时仅允许旧主机 `/github`）发送 Governance App 的原生 JSON 投递。域名仅承载无浏览器会话/Cookie/HTML 的纯后端 API 与 Webhook，所有响应固定返回 `X-Content-Type-Options: nosniff`、`Cache-Control: no-store`、`X-Frame-Options: DENY` 与 `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`。新仓事件应含 organization、installation、repository（含 owner、private、visibility 和稳定 ID）。不完整事件由巡检补偿。
- Webhook 只触发重查或同步。组织所有者用未编辑的独立 PR 评论提交 `/tekal approve <绑定摘要>`（`Refs`）或 `/tekal approve-close <绑定摘要>`（`Closes`）；撤销用 `/tekal revoke`。在任意非 PR Issue 评论 `/tekal sync`（核实活跃组织管理员后）可手动触发一次 `reconcile` 同步。合入 `main` 的 PR 关闭事件（`pull_request.closed` 且 `merged: true`）也会立即入队 `:sync:` 触发自动激活或巡检。不得在评论中放私钥、令牌或敏感证据。

## 发布前本地验证

在 services 目录执行以下命令。第一条强制加载真实 Worker、core 和 checks，缺少任一模块时禁止发布。第二条加载真实 core，验证新仓创建 Task、根提交 API 故障和重试。第三条在独立进程验证原始新仓事件、入队失败、消息防篡改、重试、仓库改名及转私有、Cron、PR 合并同步、`/tekal sync` 鉴权与撤销重检。test.mjs 仅替换 core 入口和外部服务。

```sh
node --input-type=module -e 'import worker from "./index.ts"; if(!worker.fetch || !worker.queue || !worker.scheduled) throw Error("missing handler")'
node test.mjs --real
node --test test.mjs ../packages/checks/checks.test.mjs
```

仓库改名后，旧名称的非 PR 事件按稳定 ID 转为当前仓库巡检。PR 验收评论事件延迟入队后调用 checks 重新取证。禁止将带管理权限的令牌交给业务工作流。上线前用隔离仓验证双 App 权限，特别核对 core 实际用于创建根提交、分支和 PR 的身份。模拟根提交失败只能验证失败重试，不能证明 GitHub 接受空仓 Contents API 写入或签名有效。

## 重检范围与时效

- PR 事件及 PR 下新建的 `/tekal ` 评论触发本 PR 重检。编辑和删除也触发，包括删除批准、将命令改为普通文字。普通请求按仓库和 PR 合并同一 10 秒窗口；关键 PR 评论（含 approve、approve-close、revoke 及编辑/删除）按 GitHub delivery ID 独立入队，同一 delivery 仍幂等。不同投递不会互相吞掉，同窗撤销完成后必须再次读取当前评论与撤销表，不能复用窗口内旧检查。延迟 10 秒后读取 GitHub 当前数据。已入库的撤销时间不受评论删除影响。
- Issue 及依赖变更按来源仓库每分钟合并，延迟 60 秒后扫描组织公开仓库的全部开放 PR，以覆盖跨仓引用及间接影响。每个目标仓同一窗口只扫描一次。普通 Issue 评论忽略。PR 和依赖重检消息仅保留签名任务标识及仓库 ID，原始评论不入队。新仓接入仅传最小公开仓库投影（不含评论、正文、发送者和额外字段）。
- 每小时 UTC 第 02、17、32、47 分钟独立补扫，按创建时间顺序每页 25 个 PR。分页期间列表变化可能导致漏项，后续巡检补偿。跳过私有、归档、禁用和 fork 仓库。列仓仅 Metadata 读，列 PR 增加 Pull requests 读。重检仅使用目标单仓 Governance 令牌，增加 Issues、组织 Members 读及 Checks 写，不请求 Automation 或管理写权限。依赖不可读时不能据此放行。
- 保持消费者并发和批大小均为 1。PR 取证后不再固定等待 20 秒，避免一个仓库阻塞其他仓库；按 GitHub 限流和队列积压调整消费者。单次检查包含多次 API 请求，仍需监控最老消息年龄、死信和 API 配额。
- 管理员审批评论及撤销记录长期保留；每次合并前须确认最新检查结论、目标提交与授权状态仍有效。撤销、依赖变更或服务异常时暂停合并，等新检查完成。禁止据此开启无人自动合并。

## 安装令牌权限

所有请求显式列出权限，均含 Metadata 读。除组织列仓外均指定一个仓库 ID。Members 为组织级权限。每个 App 的安装授权取对应各行的并集。

| App 和用途 | 额外读权限 | 写权限 |
|---|---|---|
| Governance 列仓及影响分析入口 | 无 | 无 |
| Governance 列开放 PR | Pull requests | 无 |
| Governance 核实撤销作者 | Members | 无 |
| Governance 跨仓 Issue 只读 | Issues、Pull requests | 无 |
| Governance PR 重检 | Pull requests、Issues、Members | Checks |
| Governance 接入和配置修复 | Contents、Pull requests | Issues、Administration |
| Governance 验证 `/tekal sync` 作者 | Members | 无 |
| Automation 初始化、分支及接入 PR | 无 | Contents、Pull requests |

Administration 用于规则集、仓库设置、Secret Scanning 和推送保护开关、Dependabot 告警及自动安全修复开关。不授予读取告警详情、Secrets 或 Workflows 写权限。跨仓公开 Issue 若无法读取，停止验收。参考 [GitHub 仓库 API](https://docs.github.com/en/rest/repos/repos)。

## 共享模块接口

Worker 按向后兼容方式调用共享模块：

- `check(repo, governanceToken, automationToken, number, event, revocations?, resolveReadToken?)`：第七参数为可选 `(repo: string) => Promise<string>`。仅跨仓主 Issue 读取时调用；解析器只签发目标单仓、含 Metadata/Issues/Pull requests 读权限的 Governance installation token，并在返回前回读稳定仓库 ID、组织及公开、非归档、非 fork 状态。checks 收到 token 后仍须回读仓库 ID 和组织，严禁把当前 PR 的管理令牌跨仓传递。
- `reconcile(repo, governanceToken, automationToken, event, options?)`：第五参数为可选 `{ governanceAppId?: number, governanceBotId?: number, resolveReadToken?: (repo: string) => Promise<string>, revocations?: RevocationStore }`。Worker 传入 `Number(GOV_ID)`、`Number(BOT_IDS.split(',')[0])` 和上述解析器；旧四参调用保持有效。

上述第七/第五参数已与 `../packages/checks` 和 `../packages/core` 同步集成。双 App 隔离、审批/撤销存储和禁止自动合并保持不变。漂移、待验、权限不足或临时故障均不得表述为治理合规。

## 撤销记录

升级前在原 D1 执行 schema.sql 增量建表。revocations 按仓库数字 ID 和 PR 编号永久保存最大撤销 Unix 秒，不随投递记录清理。checks 第六参数使用该表，传 0 只读。审批、凭据评论及签发时间都须严格晚于撤销时间，同秒需重新签发和批准。存储读取失败时拒绝通过。

接收器检查创建、编辑前后及删除事件中的撤销命令。向 GitHub 查询评论作者当前的 active admin 身份并匹配用户 ID，不信任 sender 或评论自报角色。查询或落库异常时，签名重试任务仅保留必要身份、时间及固定命令，成功后再触发重检。巡检也会记录仍可见的有效撤销。若事件从未送达且评论已消失，巡检无法还原，请重投或再次撤销。监控死信，确认新检查失败后再视为 GitHub 合并门禁已更新。
