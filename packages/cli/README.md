# Tekal 本地治理

Node 24 原生 TypeScript，无需安装依赖。下文用 tekal 代表 `node /可信安装路径/packages/cli/index.ts`。保留相邻 checks 目录。使用稳定、只读的可信版本，禁止从待审分支运行签发程序。输出 JSON，成功退出 0，失败或诊断异常退出 1。

## 提交

在目标仓运行 `tekal plan` 预览，`tekal init` 安装 commit-msg，支持 --dry-run。安装幂等；已有不同文件时保留原件并拒绝覆盖，可在已有 Hook 中调用 `tekal commit-msg "$1" || exit 1`。存在 `core.hooksPath` 时拒绝安装，须先移除或自行串联；手动串联须自行核实，doctor 仅识别原版。关联 worktree 共用同一 Hook。迁移安装路径后须在新位置重新运行 `plan`、`init` 核对，并在确认旧内容属于本工具后人工迁移；仅移动 CLI 不会自动重装 Hook。

`tekal doctor` 或 `tekal audit` 检查 SHA-256、commit.gpgsign、签名格式和 Hook。配置不能证明签名有效。追加 `--probe-signing` 才执行显式实测：在 `/tmp` 新建一次性 Ed25519 测试密钥及独立临时对象库，禁用系统/全局 Git 配置，用 SSH 签名并验证一个临时提交，然后删除临时目录；不读取真实签名密钥、不写当前仓库对象库、不发远端。当前仅实测 `gpg.format=ssh`，其他格式保守判失败。退出码：0=检查通过且签名已实测；1=配置、Hook 或实测失败；2=配置与 Hook 正常但未实测，绝不称签名可用。

commit-msg Hook 还验证 `commit.gpgsign=true`，并检查 Conventional Commits、作者、提交者和 Claude 尾注。Hook 可被绕过，`git commit --no-gpg-sign` 也无法完全由 Hook 阻止；最终以远端逐提交核验为准。

## 交接

`tekal handoff input.json /工作树外共享目录/交接.md` 支持 --dry-run，拒绝覆盖（预检也检查目标已存在）。写入前枚举当前、主工作树及全部关联 worktree，并解析其 Git 元数据；目标位于任一工作树或元数据目录内均拒绝。逐级打开父目录并拒绝符号链接，最终以目录句柄和 `O_EXCL|O_NOFOLLOW` 创建 0600 文件，避免路径检查与写入之间的链接替换竞态。输入也放在工作树外，使用以下 JSON 字段，每项填写非空字符串。先人工脱敏，简单模式检查无法识别全部密钥。生成后交还写入权。

```json
{"目标和验收条件":"…","已完成":"…","已验证":"…","待完成及未验证":"…","工作区及未提交文件":"…","失败原因":"…","技术决策":"…","依赖与阻塞":"…","允许修改范围":"…","下一步":"…"}
```

## 工作树清理预检

`tekal cleanup /关联工作树路径` 永远只读，不提供删除参数，也不会删除任何工作树。它拒绝当前、主工作树、Git 元数据、非关联路径、分离 HEAD、已锁定（活动交接）工作树，以及含未提交、未跟踪或忽略文件的工作树；HEAD 与注册信息不一致、存在未合入 main 的提交时也拒绝。

Squash 场景必须提供可信调度者签发且未过期的验收信封、完整 Binding 和可信公钥，并显式给出与本地 origin 完全一致的仓库 URL：

```sh
tekal cleanup /关联工作树路径 receipt.json context.json trusted-public.pem https://example.org/repo.git
```

只有签名验证通过、Binding 的 PR 为正整数、head 匹配工作树 HEAD（或 Squash 场景下经 `diff` 核实内容一致）、仓库身份一致，才返回 `squashBindingVerified:true, delete:false`。这只是清理预检通过，不代表远端 PR 状态可由本地证明；缺少可信证据、签名无效或过期时保守拒绝。实际删除仍须由有权调度者另行执行并重新预检。

## 独立验收

仅独立调度者持有工作树外权限 0600 的 Ed25519 私钥。执行者不得访问。调度者从可信来源重建 checks/acceptance.ts 的 Binding，保存为 context.json。repositoryId、issueRepositoryId、issue、pr 为正整数，base、head、issueDigest 为 64 位小写十六进制，version 对应 checks/policy.ts，risk 为 low 或 high。摘要计算须使用远端相同输入和顺序。

独立核实行为和受管配置后，在上述对象同层增加 result 为 pass、managedConfigVerified 为 true、evidence 为无凭据 HTTPS 证据链接，保存为 reviewed.json。最终交付使用 `Closes #N` 时，还可在同层附带 `evidenceDigest`、`evidenceDescription` 与 `finalDelivery`（须通过 `checks/acceptance.ts` 的 `validFinalDelivery` 校验且摘要与说明完全一致）。CLI 只签署结论，不代替验收。禁止使用 PR 提供的上下文或公钥。

```sh
tekal attest reviewed.json private.pem --dry-run
tekal attest reviewed.json private.pem > receipt.json
tekal verify receipt.json context.json trusted-public.pem
```

有效期 1800 秒，签发返回 checks 原生信封。远端调用 verify 时必须传完整可信 Binding，不能传空对象或字段子集。变更后重新验收。签发和交接均不上传。

本目录运行 `node --test test.ts`。真实 Git 行为测试只在 `/tmp` 新建的隔离 fixture 中运行，使用独立 HOME、禁用系统/全局配置和一次性测试密钥，不访问真实仓库配置。新增本地安全实现位于 `safety.ts`，导出 `worktrees`、`safeParent`、`exclusiveWrite`、`probeSigning`、`cleanup`；CLI 新增 `doctor/audit --probe-signing` 与 `cleanup`，原有 `attest`、`verify` 接口不变。

## 远端治理

固定目标为 TekalApp 下的单个公开仓库。仅使用环境变量 TEKAL_GOVERNANCE_TOKEN，执行 provision 或 upgrade 写入时另需 TEKAL_AUTOMATION_TOKEN。分别注入两个应用的短期安装令牌，签发时限定到目标仓库 ID 和所需最小权限。只读操作使用只读令牌。CLI 检查安装可见仓库列表和目标身份，不验证令牌签发应用身份。不接受命令行令牌或通用 GITHUB_TOKEN。不要将凭据写入文件或日志。

```sh
tekal plan --repo tekal-app
tekal audit --repo tekal-app
tekal verify --repo tekal-app
tekal provision --repo tekal-app --dry-run
tekal upgrade --repo tekal-app --dry-run
```

上述命令只发 GET，拒绝重定向。plan、audit、verify 禁用 --apply。远端模式必须指定 --repo 和短名，原有本地命令保持不变。

- plan 输出基线差异。audit 和 verify 复用同一检查，有偏差时退出 1。检查仓库合并设置、Issues、main 提交长度、按提交固定的受管文件（通过 `mergeManagedFile` 保留合法扩展，仅更新或冲突项计为差异）及生效分支规则。缺少 main 时不能验证文件和规则。所有同名必需检查都须精确绑定可信的 Governance App ID。常规审计不验证提交签名、验收或部署结果。
- provision、upgrade 省略 --dry-run 仍为预演。只有明确追加 --apply 才调用 core/index.ts 的 reconcile，事件含 action 和 repository。接入、升级共用核心幂等逻辑，实际变更取决于执行时的仓库状态。预演不模拟核心的 Issue 和 PR 流程。
- needs-review 表示仍有偏差，pending-live-validation 表示待实测。reconcile-returned 仅表示核心调用正常返回。合并接入或升级 PR 后重新运行远端 verify。异常可能发生在部分写入后，先 audit 再决定是否重试。

离线测试运行 `node --test test.ts remote.test.ts`。远端测试注入模拟 HTTP 和 reconcile，不需要任何真实令牌。

### 第二阶段 activate

从组织管理员控制的配置注入 TEKAL_GOVERNANCE_APP_ID，值为 Governance App 的十进制数字 ID，与服务端 GOV_ID 一致。不要使用安装 ID、机器人 ID、仓库文件、PR 内容或从样例推断的值。所有远端预演、audit、verify 和 activate 都需要该配置。

1. 第一阶段合并受管文件，确认 main 已启用签名、线性历史、禁止删除和强推、PR 及讨论解决规则。运行 `tekal audit --repo tekal-app`，预期只缺 rule:required_status_checks。
2. 准备本仓两个不同的签名提交和指向当前 main 的 PR。通过可信配置传入 TEKAL_SUCCESS_RUN_ID 和 TEKAL_FAILURE_RUN_ID，使用 GitHub Check Run 的数字 ID，不能填 Workflow Run ID。CLI 从 GitHub 重读检查、关联 PR、最新结果和提交签名。两例必须来自指定 App 的 tekal/governance 检查，分别为 completed/success 和 completed/failure。反例限主 Issue 引用错误、Issue 或类型无效、依赖阻塞、缺少有效验收凭据。API 故障、缺少规则绑定、过期样例均不能充当反例。
3. 运行 `tekal activate --repo tekal-app` 或追加 --dry-run。仅 GET，would-create 返回拟创建的规则。仅使用 TEKAL_GOVERNANCE_TOKEN，限定目标仓库，需读取 Checks、PR、Contents 和管理配置。写入时需 Administration 写权限。若 GitHub 对只读身份隐藏 bypass_actors，已有规则将无法确认，须以有权查看的令牌重新预演。
4. 串行运行 `tekal activate --repo tekal-app --apply`。仅允许 POST 新建 Tekal governance required checks，限定 refs/heads/main，严格检查最新分支，无绕过。不会 PATCH 或删除基线。创建后核对 ID、独立规则详情及 main 生效绑定。已匹配返回 active，不再要求历史样例或重复写入。冲突、分页不完整或回读失败时停止，先重新预演，再运行 verify。并发调用没有分布式锁。
5. 若 checks 版本在绑定前一律拒绝运行，首次激活会被阻断。须由 checks 侧提供可信的激活前验证路径，禁止用缺少绑定的失败或模拟结果代替真实样例。若 core 将多套 main 规则报告为偏差，保留两套规则并核查来源，勿删除基线。
