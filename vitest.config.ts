import { defineConfig } from 'vitest/config';

/**
 * 单元测试：测试文件放在被测文件同级的 __tests__/ 目录。默认运行在 Node.js 中；
 * 依赖页面地址的用例在文件头部用 `@vitest-environment happy-dom` 切换到浏览器环境。
 */
export default defineConfig({
  test: {
    include: ['src/**/__tests__/**/*.spec.ts'],
    environment: 'node',
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/__tests__/**'],
      reporter: ['text', 'html'],
      // 门槛低于当前实际覆盖率少许，防止新增代码不带测试；提高覆盖率后同步上调
      thresholds: {
        statements: 97,
        branches: 92,
        functions: 97,
        lines: 98,
      },
    },
  },
});
