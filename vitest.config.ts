import { defineConfig } from 'vitest/config';

/**
 * 单元测试入口：每个包是一个测试项目（各包的 vitest.config.ts 定义测试文件与运行环境），
 * 覆盖率在这里统一收集，门槛按包分别设置。
 */
export default defineConfig({
  test: {
    projects: ['packages/*'],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['**/__tests__/**'],
      reporter: ['text', 'html'],
      // 门槛低于各包当前实际覆盖率少许，防止新增代码不带测试；提高覆盖率后同步上调
      thresholds: {
        'packages/http-client/src/**': {
          statements: 97,
          branches: 92,
          functions: 97,
          lines: 98,
        },
        'packages/ali-oss-uploader/src/**': {
          statements: 98,
          branches: 96,
          functions: 98,
          lines: 98,
        },
        // 纯逻辑、没有环境差异，要求完全覆盖
        'packages/i18n-kit/src/**': {
          statements: 100,
          branches: 100,
          functions: 100,
          lines: 100,
        },
        'packages/i18n-check/src/**': {
          statements: 98,
          branches: 94,
          functions: 98,
          lines: 98,
        },
      },
    },
  },
});
