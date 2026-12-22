# 协作规范

> `AGENTS.md` 与 `CLAUDE.md` 是同一份文件的硬链接，修改任一文件都会同步反映到另一文件。

## 仓库说明

- runtime-kit：`@linwm-dev` 作用域下浏览器运行时库及配套开发工具的 monorepo（pnpm 工作区），各包独立发布到 npm、独立版本。
- 包位于 `packages/<去掉作用域的包名>`：
  - `@linwm-dev/http-client`：基于 axios 的类型化请求客户端（peer 依赖 `axios`），另有 `/testing` 子入口；
  - `@linwm-dev/ali-oss-uploader`：浏览器直传阿里云 OSS（peer 依赖 `ali-oss`）；
  - `@linwm-dev/i18n-kit`：i18n 翻译 key 规则（零依赖，不绑定 i18n 库）；
  - `@linwm-dev/i18n-check`：i18n 静态检查，运行在 Node.js 中的开发工具（零依赖）。
- 根目录不发布（`private`），只放共用的工具链：TypeScript 基础配置、ESLint、Prettier、Vitest 项目与覆盖率、changesets、CI。
- 通用库，面向任意项目：代码、注释、文档、测试数据都不得包含特定公司、产品或业务的信息（域名、接口路径、Bucket、业务码等用 `api.test`、`/users`、`bucket`、`images/a.png` 这类中性示例）。
- 与框架无关：`packages/` 下的包不依赖 Vue、React 等任何框架。各包的设计说明与 API 见包内的 README.md。
- `docs/` 放跨项目共用的文档，不属于任何发布包。目前只有 `docs/ui-interaction/`：前端界面交互约定（[界面交互与表单规范](docs/ui-interaction/界面交互与表单规范.md)）。同样不得包含特定公司、产品或业务的信息；修改规则时同步更新文档的版本号与修订记录，规则编号一经发布不复用。只改文档不需要检查，也不需要 changeset。

## 约定

- 各包之间没有依赖，保持互相独立；需要共用代码时先评估，不为几十行代码新增内部包。
- 每个包的运行时依赖只有 peer 依赖；新增运行时依赖须先说明理由并确认。共用的开发工具装在根目录，包内只装本包特有的开发依赖（如 peer 依赖本身、类型包、测试环境）。
- 公共 API 即各包 `src/index.ts`（及子入口）的导出；改变导出、选项或默认行为属于破坏性改动，需写 changeset 并说明迁移方式。
- 源码中的相对导入写 `.ts` 扩展名（构建时改写为 `.js`）；运行时库的 `tsconfig.build.json` 不加载 Node 类型，源码误用 Node 专有 API 时构建失败；i18n-check 相反，不加载 DOM 类型。
- http-client：错误归类依赖 axios 的错误码与 `transitional` 行为，调整 axios 的 peer 版本范围时复核 `src/errors.ts` 并跑完整测试。
- ali-oss-uploader：ali-oss 只能经 `src/sdk.ts` 动态加载，公开导出的类型不得引用 ali-oss 的类型；SDK 的行为（取消对象、异常的 `status` 约定、`progress` 的 checkpoint）属于 ali-oss 6.x，调整 peer 版本范围时复核 `src/uploader.ts` 的归类与测试。凭证与预签名地址不得出现在错误信息、日志或测试快照中。
- i18n-kit：只处理 key 的解析与查找，语言包、别名表、语言切换与各 i18n 库、框架的接线都留在使用方；前缀含义与查找顺序决定使用方界面显示的文字，改变它们属于破坏性改动。
- i18n-check：不内置 key 规则，前缀、别名与查找方式由使用方通过 `parseKey`、`resolveKey` 注入，不引用 i18n-kit；源码按文本扫描，调整 `src/references.ts` 的识别规则时兼顾漏检与误报并补充用例；新增默认为错误级别的规则属于破坏性改动。
- 单元测试放在被测文件同级的 `__tests__/`；需要页面地址的用例在文件头用 `@vitest-environment happy-dom`。新增包时在根目录 `vitest.config.ts` 中为它设置覆盖率门槛。
- 运行时的异常信息使用英文（不随使用方语言变化，便于检索）；代码注释、文档与命令行输出使用简体中文。
- 提交信息使用简体中文、Conventional Commits 风格；只涉及一个包时可加作用域，如 `fix(http-client): ...`。

## 检查

- 改动源码或配置：在根目录执行 `pnpm check`（lint、类型检查、带覆盖率门槛的单元测试、构建、publint 与 Are the Types Wrong）。
- 只改文档：不需要检查。
