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
   wrangler secret put VERIFIER_PUBLIC_KEY < "$VERIFIER_PUBLIC_PEM"
   wrangler deploy
   ```

4. 设置 HTTPS 地址为部署域名下的 /github，选择 application/json，开启 SSL 验证。检查 ping 返回 204，公开仓库真实事件返回 202，重复投递同一 ID 后核对 D1 和 GitHub 实际结果。Cron 每 15 分钟巡检开放 PR，每六小时第 17 分钟 UTC 核对仓库配置，使用只读元数据令牌列仓，执行时分别签发单仓令牌。

## 运维

- 消费串行，失败间隔 240 秒，重试五次后转 tekal-failed。监控积压、死信、Cron 失败和 GitHub 投递记录。修复后将死信原消息重新送回 tekal-events，确认入队后再确认死信。运行锁 15 分钟过期，已完成及失败记录保留约 30 天。丢失 D1 后暂停合并，恢复撤销表及备份后的投递，无法恢复完整历史时先轮换验收密钥并重新验收。
- 队列含原始事件，限制读取权限，禁止记录正文和凭据。序列化超过 127 KiB 返回 413，入队异常返回 503。巡检只恢复当前状态，无法重建历史事件。必要时从 GitHub 重投。组织扩大时关注单次 Cron 子请求额度。
- 本地使用 Node 24 执行 `node test.mjs`。测试替换 GitHub 和共享核心，使用内存 SQLite，无网络。

## 信任边界与升级

- 部署前将 VERIFIER_PUBLIC_PEM 指向独立验收者通过受控渠道提供并核对指纹的 Ed25519 SPKI 公钥文件（BEGIN PUBLIC KEY）。验收私钥留在独立签发端。每个 Worker 实例在首次消费前固定一次公钥，缺失、格式错误或实例内更换均拒绝处理。轮换时重新部署并停用旧版本。
- QUEUE_SECRET 交互输入独立的高熵随机值（至少 32 随机字节），与 Webhook 密钥分离。消息签名覆盖任务 ID、仓库 ID 和原文。升级或轮换前排空原队列和死信，旧格式及旧密钥消息无法消费。不要给其他服务队列写权限、D1 写权限或读取 Worker Secrets 的权限。
- BOT_IDS 填两个机器人数字用户 ID，以英文逗号分隔且无空格。组织成员身份检查需要 Governance 的组织 Members 读权限。只向 /github 发送 Governance App 的原生 JSON 投递。新仓事件应含 organization、installation、repository（含 owner、private、visibility 和稳定 ID）。不完整事件由巡检补偿。
- Webhook 只触发重查。组织所有者用未编辑的独立 PR 评论提交 /tekal approve <绑定摘要> 和 /tekal receipt <独立签发的单行 JSON 信封>。撤销用 /tekal revoke。不得在评论中放私钥、令牌或敏感证据。

## 发布前本地验证

在 services 目录执行以下命令。第一条强制加载真实 Worker、core 和 checks，缺少任一模块时禁止发布。第二条加载真实 core，验证新仓创建 Task、根提交 API 故障和重试。第三条在独立进程验证原始新仓事件、入队失败、消息防篡改、重试、仓库改名及转私有、Cron 和真实验签。test.mjs 仅替换 core 入口和外部服务，verifier.test.mjs 直接运行真实 checks 并模拟 GitHub。

```sh
node --experimental-transform-types --input-type=module -e 'import worker from "./index.ts"; if(!worker.fetch || !worker.queue || !worker.scheduled) throw Error("missing handler")'
node --experimental-transform-types test.mjs --real
node --experimental-transform-types --test test.mjs verifier.test.mjs ../packages/checks/checks.test.mjs
```

仓库改名后，旧名称的非 PR 事件按稳定 ID 转为当前仓库巡检。PR 验收评论事件延迟入队后调用 checks 重新取证。禁止将带管理权限的令牌交给业务工作流。上线前用隔离仓验证双 App 权限，特别核对 core 实际用于创建根提交、分支和 PR 的身份。模拟根提交失败只能验证失败重试，不能证明 GitHub 接受空仓 Contents API 写入或签名有效。

## 重检范围与时效

- PR 事件及 PR 下新建的 `/tekal ` 评论触发本 PR 重检。编辑和删除也触发，包括删除批准或凭据、将命令改为普通文字。按仓库和 PR 合并同一 10 秒窗口的请求，延迟 10 秒后读取 GitHub 当前数据。撤销请发布独立的 `/tekal revoke`。已入库的撤销时间不受评论删除影响。
- Issue 及依赖变更按来源仓库每分钟合并，延迟 60 秒后扫描组织公开仓库的全部开放 PR，以覆盖跨仓引用及间接影响。每个目标仓同一窗口只扫描一次。普通 Issue 评论忽略。PR 和依赖重检消息仅保留签名任务标识及仓库 ID，原始评论不入队。新仓接入仍传原始事件。
- 每小时 UTC 第 02、17、32、47 分钟独立补扫，按创建时间顺序每页 25 个 PR。分页期间列表变化可能导致漏项，后续巡检补偿。跳过私有、归档、禁用和 fork 仓库。列仓仅 Metadata 读，列 PR 增加 Pull requests 读。重检仅使用目标单仓 Governance 令牌，增加 Issues、组织 Members 读及 Checks 写，不请求 Automation 或管理写权限。依赖不可读时不能据此放行。
- 保持消费者并发和批大小均为 1。每次 PR 取证后等待 20 秒，理论上每分钟最多启动约 3 次完整重检。单次检查包含多次 API 请求，此限速不保证不会触发 GitHub 限流。全组织每轮接近 45 个 PR 时可能持续积压，需监控最老消息年龄、死信和 API 配额。
- 验收凭据最长有效 30 分钟。GitHub 已发布的成功检查不会随凭据到期自动失效。15 分钟是调度周期，另有事件投递、排队、分页、重试和故障恢复时间，没有硬性失效上界。合并前须确认最新取证时间、目标提交、批准和凭据仍有效。撤销、依赖变更、过期或服务异常时暂停合并，等新检查完成。禁止据此开启无人自动合并。

## 安装令牌权限

所有请求显式列出权限，均含 Metadata 读。除组织列仓外均指定一个仓库 ID。Members 为组织级权限。每个 App 的安装授权取对应各行的并集。

| App 和用途 | 额外读权限 | 写权限 |
|---|---|---|
| Governance 列仓及影响分析入口 | 无 | 无 |
| Governance 列开放 PR | Pull requests | 无 |
| Governance 核实撤销作者 | Members | 无 |
| Governance PR 重检 | Pull requests、Issues、Members | Checks |
| Governance 接入和配置修复 | Contents、Pull requests | Issues、Administration |
| Automation 初始化、分支及接入 PR | 无 | Contents、Pull requests |

Administration 用于规则集、仓库设置、Secret Scanning 和推送保护开关、Dependabot 告警及自动安全修复开关。不授予读取告警详情、Secrets 或 Workflows 写权限。跨仓公开 Issue 若无法读取，停止验收。参考 [GitHub 仓库 API](https://docs.github.com/en/rest/repos/repos)。

## 撤销记录

升级前在原 D1 执行 schema.sql 增量建表。revocations 按仓库数字 ID 和 PR 编号永久保存最大撤销 Unix 秒，不随投递记录清理。checks 第六参数使用该表，传 0 只读。审批、凭据评论及签发时间都须严格晚于撤销时间，同秒需重新签发和批准。存储读取失败时拒绝通过。

接收器检查创建、编辑前后及删除事件中的撤销命令。向 GitHub 查询评论作者当前的 active admin 身份并匹配用户 ID，不信任 sender 或评论自报角色。查询或落库异常时，签名重试任务仅保留必要身份、时间及固定命令，成功后再触发重检。巡检也会记录仍可见的有效撤销。若事件从未送达且评论已消失，巡检无法还原，请重投或再次撤销。监控死信，确认新检查失败后再视为 GitHub 合并门禁已更新。
