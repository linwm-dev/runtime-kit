# runtime-kit

[![CI](https://github.com/linwm-dev/runtime-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/linwm-dev/runtime-kit/actions/workflows/ci.yml)

`@linwm-dev` 作用域下的浏览器运行时库及配套的开发工具：把各项目反复实现、又逐渐分叉的基础能力（请求、上传、国际化等）收拢为独立发布的包。

| 包 | 说明 | 依赖 |
| --- | --- | --- |
| [`@linwm-dev/http-client`](packages/http-client) | 基于 axios 的类型化请求客户端：响应包解包、错误归类、会话失效处理、凭证同源保护，附带测试用的模拟后端 | peer：`axios` |
| [`@linwm-dev/ali-oss-uploader`](packages/ali-oss-uploader) | 浏览器直传阿里云 OSS：STS 凭证缓存、预签名上传（进度与取消）、大文件分片、防孤儿文件的上传会话 | peer：`ali-oss` |
| [`@linwm-dev/i18n-kit`](packages/i18n-kit) | i18n 翻译 key 规则：大小写前缀、历史 key 别名、扁平 key 查找与缺失处理，不绑定 i18n 库 | 无 |
| [`@linwm-dev/i18n-check`](packages/i18n-check) | 开发工具，i18n 静态检查：语言包对齐、插值占位符、历史别名，以及源码中的 key 是否存在 | 无 |

各包的安装、用法与 API 见包内的 README。

## 设计原则

- **不含业务约定**：后端地址、响应包格式、凭证来源、对象路径等都由使用方在创建实例时提供；
- **与框架无关**：不依赖 Vue、React；需要绑定生命周期的地方（如上传会话的清理）由使用方一行代码接入；
- **包之间互相独立**：各包最多只有自己的 peer 依赖，按需安装，独立版本；
- **类型与产物**：TypeScript 严格模式编写，发布 ESM（运行时库为 ES2020 语法）、类型声明与源码映射；发布前用 publint 与 Are the Types Wrong 校验；
- **失败可归类**：每个包把请求失败归为有限的几个类别，调用方按类别处理，不解析错误文字。

## 仓库结构

```text
runtime-kit/
├─ packages/
│  ├─ http-client/          # @linwm-dev/http-client
│  ├─ ali-oss-uploader/     # @linwm-dev/ali-oss-uploader
│  ├─ i18n-kit/             # @linwm-dev/i18n-kit
│  └─ i18n-check/           # @linwm-dev/i18n-check
├─ scripts/                 # 构建用的小工具
├─ .changeset/              # 待发布的变更说明
├─ .github/workflows/       # CI（每次推送完整检查）与发布（手动触发）
├─ tsconfig.base.json       # 各包共用的编译选项
├─ eslint.config.js         # 全仓库共用的代码检查
└─ vitest.config.ts         # 测试项目与覆盖率门槛（按包设置）
```

每个包目录包含 `package.json`、`tsconfig.json`（类型检查，含测试）、`tsconfig.build.json`（发布产物）、`vitest.config.ts`（测试项目）、README、CHANGELOG 与 LICENSE。

## 开发

需要 Node.js（版本见 `.nvmrc`）与 pnpm（版本见 `package.json` 的 `packageManager`，可通过 Corepack 启用）。

```sh
pnpm install
pnpm check          # lint、类型检查、带覆盖率门槛的单元测试、构建与发布内容校验（CI 执行同一命令）
```

| 命令（根目录） | 说明 |
| --- | --- |
| `pnpm lint` / `pnpm lint:fix` | ESLint 与 Prettier |
| `pnpm type-check` | 类型检查（根目录配置与各包） |
| `pnpm test` / `pnpm test:coverage` | 全部包的单元测试 / 带覆盖率门槛 |
| `pnpm build` | 编译各包到各自的 `dist/` |
| `pnpm lint:package` | 用 publint 与 Are the Types Wrong 校验各包的发布内容 |

只处理一个包时可以用过滤：`pnpm --filter @linwm-dev/http-client test`，或在包目录中执行 `pnpm test`。

### 新增一个包

1. 在 `packages/` 下新建目录，参照现有包准备 `package.json`、`tsconfig.json`、`tsconfig.build.json`、`vitest.config.ts`、README、CHANGELOG 与 LICENSE；
2. 在根目录 `vitest.config.ts` 中为它设置覆盖率门槛；
3. 在本 README 的包列表与 `CLAUDE.md` 中登记。

## 发布

版本由 [changesets](https://github.com/changesets/changesets) 管理，各包独立版本：

1. 每个影响发布内容的改动附一条 changeset：`pnpm changeset`，选择涉及的包与变更级别（规则见 `.changeset/README.md`）；
2. 发布：在 GitHub Actions 中手动运行 **Release** 工作流。它会先创建「发布新版本」合并请求（更新版本号与 CHANGELOG）；合并后再次运行，完整检查通过后发布到 npm，并附带来源证明。首次使用前的设置见 `.github/workflows/release.yml` 文件头。

也可以在本地发布：`pnpm version-packages` 后提交，再执行 `pnpm release`（需要先 `npm login`，本地发布不附带来源证明）。

## 许可证

[MIT](LICENSE)
