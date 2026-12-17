# 协作规范

> `AGENTS.md` 与 `CLAUDE.md` 是同一份文件的硬链接，修改任一文件都会同步反映到另一文件。

## 仓库说明

- `@linwm-dev/http-client`：基于 axios 的类型化请求客户端，公开发布到 npm。单包仓库，根目录即包本身。
- 通用库，面向任意项目：代码、注释、文档、测试数据都不得包含特定公司、产品或业务的信息（域名、接口路径、业务码等用 `api.test`、`/users` 这类中性示例）。
- 与框架无关：不依赖 Vue、React 等任何框架。
- 设计说明与 API 见 README.md。

## 约定

- 运行时依赖只有 peer 依赖 `axios`；新增运行时依赖须先说明理由并确认。
- 公共 API 即 `src/index.ts` 与 `src/testing/index.ts` 的导出；改变导出、选项或默认行为属于破坏性改动，需写 changeset 并说明迁移方式。
- 源码中的相对导入写 `.ts` 扩展名（构建时改写为 `.js`）；源码只能使用浏览器与 Node.js 18+ 共有的 API（`tsconfig.build.json` 不加载 Node 类型，误用时构建失败）。
- 错误归类依赖 axios 的错误码与 `transitional` 行为：调整 axios 的 peer 版本范围时，复核 `src/errors.ts` 并跑完整测试。
- 单元测试放在被测文件同级的 `__tests__/`；需要页面地址的用例在文件头用 `@vitest-environment happy-dom`。
- 运行时的异常信息使用英文（不随使用方语言变化，便于检索）；代码注释、文档与命令行输出使用简体中文。
- 提交信息使用简体中文、Conventional Commits 风格。

## 检查

- 改动源码或配置：`pnpm check`（lint、类型检查、带覆盖率门槛的单元测试、构建、publint 与 Are the Types Wrong）。
- 只改文档：不需要检查。
