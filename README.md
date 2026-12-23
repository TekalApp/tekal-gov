# TekalApp 工程治理

TekalApp 组织治理规范、自动化服务与接入能力，统一使用 TypeScript、Node.js、npm Workspaces、Cloudflare Workers 和 GitHub Actions。新仓同步与日常 PR 审批均在 GitHub 端与 Cloudflare 端完成，无需本地安装额外的 `tekal` CLI。

## 环境要求

- Node.js 24.x，使用内置 TypeScript 类型擦除运行 `.ts` 文件，无需构建步骤。
- npm。依赖版本固定在 `package.json`，正式安装使用根目录 `package-lock.json`。
- TypeScript 源码须使用可擦除语法；枚举、命名空间、参数属性等需要转换的语法不能直接由 Node.js 执行。

## 本地开发

```sh
npm ci --ignore-scripts --no-audit
npm run typecheck
npm test
```

`npm test` 通过 `run-tests.mjs` 递归发现 `packages/` 和 `services/` 下的 `test.ts`、`*.test.ts`、`test.mjs` 和 `*.test.mjs`，跳过 node_modules。任一目录未发现测试时返回失败。使用 `npm run test:coverage` 查看覆盖率。

## 目录与类型

- `packages/`：共享规则核心与可信 PR 检查工作区。
- `services/`：Webhook 接收、事件队列与定时巡检 Cloudflare Workers 工作区。
- `docs/`：治理、工程、自动化、安全与运维文档。

根 `tsconfig.json` 启用严格检查和 `@cloudflare/workers-types`，提供 Worker 全局类型。共享规则核心不得依赖 Node.js 专属模块。纯 Worker 工作区应通过自己的 `tsconfig.json` 将 `types` 限定为 `@cloudflare/workers-types`，避免与 Node.js 全局类型混用。

`staging/` 仅存放临时材料，除 `staging/README.md` 外默认不提交；不得存放凭据、完整对话或内部推理记录。

## CI 与依赖更新

`.github/workflows/ci.yml` 在推送 `main`、PR 和手动触发时执行锁定依赖安装、类型检查与全部测试，仅授予 `contents: read` 权限。

所有 Action 均固定完整 40 位提交 SHA，不使用浮动标签。Action 所在上游仓库的提交 SHA 是其版本标识，与本仓库是否采用 Git SHA-256 对象格式相互独立。SHA-256 仓库检出兼容性已通过远端 GitHub Actions（`Node.js 24 检查`）实测验证。

`.github/dependabot.yml` 每周检查 npm 依赖与 Action 更新。升级 Action 时应同时核对其完整提交 SHA；依赖、锁文件和工作流属于治理高风险范围，不由 Dependabot 自动合并。

## 开发约束

正式变更通过 Issue 和 PR 驱动，提交使用 Conventional Commits 和有效签名，合并统一采用 Squash Merge。涉及治理规则、权限、依赖、安全策略或工作流的变更必须人工审批，不得自动合并。

仓库不保存 Token、私钥、密码或真实敏感数据。部署所需秘密由 Cloudflare Workers Secrets 或相应平台凭据机制提供。

更多规范参见组织治理仓库 `TekalApp/tekal-gov` 的 [docs/GOVERNANCE.md](docs/GOVERNANCE.md) 与 [docs/OPERATIONS.md](docs/OPERATIONS.md)；尚未实现的规划不得表述为已交付能力。
