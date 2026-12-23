# 治理设计决策

以下设计已完成部署与实测验证，具体生效终态见 [M0 实测快照](M0.md) 与 [操作手册](OPERATIONS.md)。

## 组织边界

TekalApp/.github 提供组织简介、五类 Issue Forms、选择配置、PR 模板、贡献、安全、支持和行为准则。消费仓避免自建 Issue 模板或配置覆盖默认入口。tekal-gov 统一维护规范、CLI、共享检查、工作流及版本。tekal-app 为首个业务接入仓。临时破坏性测试仓需另行授权。

按 Free 公开仓库能力设计，逐仓配置 Rulesets。两个私有 App 选 All repositories 以覆盖新增仓。授权可能覆盖私仓，每次处理前核验组织和公开性，未知即停止。Cloudflare Worker 验证 Webhook 签名、按投递 ID 去重，Cron 分页巡检补漏。按仓库稳定 ID 串行协调，重试前回读现状。

## 权限与信任

- TekalApp Automation 读元数据及 Issue，写内容和 PR，负责签名交付及低风险合并。工作流写权限按需评估。不得管理仓库、写可信检查或绕过规则。
- TekalApp Governance 管理仓库配置、Issue、里程碑和可信检查，只读交付内容，依据实际差异判定风险并验证凭据。两套身份隔离。
- 单人维护不统一要求一次原生批准。机器人 PR 优先原生审核。本人 PR 由可信服务（协议 `tekal-v4`）核验活跃组织管理员身份及绑定当前提交与内容摘要的未编辑评论（`Refs` 用 `/tekal approve <摘要>`，`Closes` 用 `/tekal approve-close <摘要>`，撤销用 `/tekal revoke`）。所有者确认不能替代独立行为验收。
- 新仓接入采用全云端自动完成：新建空公开 SHA-256 仓（非共享三仓、接入单开放、仅含经过验证的 0 父签名根提交与初始 `README.md`、基线规则集合规且无非受管漂移）经所有者批准的受限例外（`TekalApp/tekal-gov#52`）在建仓后由 Worker 单步自动补齐配置（含 `delete_branch_on_merge`、`private-vulnerability-reporting`）、创建基线规则集与受管文件 PR、执行绑定 `sha` 的 Squash 自动合并并回读核验签名与文件树，随后立即激活 `Tekal governance required checks` 并关闭接入 Issue 与 `M0`；存量非空仓、共享三仓、存在漂移或已关单后的升级 PR 仍保持人工审核与手动合并。
- 无需在本地维护任何 `tekal` CLI 或独立验签私钥；本地仅需标准 `gh` 命令与一次性全局 Git SSH 签名配置。

## 分发与例外

消费仓保留版本配置、离线核心规则、AI 入口和必要工作流。扩展可加严规则。例外须在 Issue 记录范围、理由、补偿措施、所有者批准及到期时间，到期复核恢复。版本升级经试点 PR 验证后分批推广。
