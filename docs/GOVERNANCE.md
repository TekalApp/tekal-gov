# TekalApp 公开仓库治理规范

本文规定目标要求，生效情况以[操作手册](OPERATIONS.md)中的实测记录为准。另见[设计决策](DECISIONS.md)和[AI 工作制度](AI.md)。

## Issue 生命周期

一个独立交付目标对应一个 Issue。使用简洁中文标题，省略类型、编号和里程碑前缀。小任务可用两三句话说明，不设字数或章节门槛。返工、重试沿用原单。自动创建同样适用。

| 原生类型 | 创建时说明 | 验收依据 |
|---|---|---|
| Task | 目标、验收条件 | 实际交付结果 |
| Bug | 实际与预期行为、复现条件 | 修复前后对照及适用回归结果 |
| Feature | 用户需求、预期行为 | 功能及边界验证 |
| Design | 决策问题、关键约束 | 取舍、结论及影响 |
| Spike | 研究问题、投入上限 | 实验记录、结论及局限 |

1. 创建时先查重。外部反馈可暂缺信息，进入 Backlog 待整理。
2. 开工前补齐类型、范围及可验证条件。用 Sub-issues 拆解，用 Dependencies 表示阻塞。就绪转 Todo，解除阻塞后开工转 In progress。
3. 提交验收转 In review。核对实际行为、依赖和证据。失败退回 In progress。目标、依赖或条件改变须重新评估。
4. 全部交付及约定的发布、部署、跨仓验证通过后方可关闭为 Done。取消用 Not planned 并说明原因，重复用 Duplicate 并链接原单。

里程碑名称统一使用 `M数字 交付目标`，大写 M 后接不补零的阶段编号，再用一个半角空格分隔交付目标，例如 `M0 组织治理搭建与新仓自动接入`。目录仅使用阶段编号，如 `M0/`。调整目标时原地更新名称和描述，保留 GitHub 编号与关联。

优先级优先用 Priority 字段，不可用时用标签。标签可展示领域和风险，风险以可信检查判定为准。类型和状态不重复打标。Projects 仅作可选视图，避免同步提前关单。

## 提交与合并

- 使用 SHA-256、main 和短期分支，如 `fix/23-login`。正式提交均须真实身份签名，包括根提交、机器人提交和最终合并。遵循 Conventional Commits，英文类型配中文摘要。禁止在作者、提交者或联合署名中列入 Claude。
- 默认每个 PR 关联一个主 Issue。中间 PR 用 `Refs #12`，仅合并即完成交付的最终 PR 可用 `Closes #12`。跨仓写全名，如 `Refs TekalApp/tekal-gov#12`。最终合并记录保留引用。
- main 禁止强推和删除。初始化后仅经 PR Squash 合并。解决全部审核讨论，确认有效 Issue、依赖解除、受管文件完整、逐提交检查和独立验收通过。必需检查绑定 Governance App，无常规绕过。
- 所有风险等级均由所有者通过 GitHub 评论授权（`Refs` 用 `/tekal approve <摘要>`，`Closes` 用 `/tekal approve-close <摘要>`）后手动合并，自动合并关闭。所有者在当前对话中针对具体仓库与 PR 编号直接发出一次性明确授权后，可由 AI 代理代执行标准 `gh pr comment` 审批评论与 `gh pr merge --squash --delete-branch`（合并前须确认全部必需检查通过，严禁 `--admin`、`--auto` 及任何间接或常驻授权）。功能、修复、重构须所有者确认。治理、安全、权限、依赖、部署变更须明确批准。外部贡献须人工审核。混合变更按最高风险处理，无法判定时禁止自动合并。
- **已批准治理例外（新建空仓初始接入 PR）**：仅限 `TekalApp` 下新建空公开 SHA-256 仓库（非共享三仓 `tekal-app`/`.github`/`tekal-gov`、接入 Issue 处于 `open`、已提供 `governanceAppId`、基线规则集 `Tekal main baseline` 合规且 `Tekal governance required checks` 尚未激活、`main` 仅有经核验的 0 父签名根提交且文件树为空或仅含初始 `README.md`、无非受管文件漂移）的初始受管文件接入 PR，经所有者批准（`TekalApp/tekal-gov#52`）免手动点击并由 `tekal-automation` 自动 Squash 合并（显式绑定 `merge_method: "squash"` 与 `sha: head`）；合并后必须回读核验 `main` 引用、`tree.sha`、单父提交与 `verification.verified === true`，通过后立即激活 `Tekal governance required checks` 并关闭接入 Issue 与 `M0`。任一条件不满足、存量非空仓、升级同步 PR 或日常 PR 均保持禁止自动合并；撤销该例外仅需在 `TekalApp/tekal-gov` 关闭 `allowAutoMerge`。

## 必须覆盖的反向测试

治理相关变更必须保持[反向测试清单](REVERSE-TESTS.md)所列场景的覆盖；新增或修改强制规则时，应同时补充对应的正向与反向用例，并更新清单中的测试文件与用例名。
