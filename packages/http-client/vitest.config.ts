import { defineProject } from 'vitest/config';

/**
 * 本包的测试项目：测试文件放在被测文件同级的 __tests__/ 目录。
 * 在仓库根目录执行 `pnpm test` 运行全部包（覆盖率在根目录统一收集）；在本目录执行 `pnpm test` 只运行本包。
 */
export default defineProject({
  test: {
    name: 'http-client',
    include: ['src/**/__tests__/**/*.spec.ts'],
    // 默认运行在 Node.js 中；依赖页面地址的用例在文件头部用 `@vitest-environment happy-dom` 切换到浏览器环境
    environment: 'node',
    restoreMocks: true,
  },
});
