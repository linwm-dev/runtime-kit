import { defineProject } from 'vitest/config';

/**
 * 本包的测试项目：测试文件放在被测文件同级的 __tests__/ 目录。
 * 在仓库根目录执行 `pnpm test` 运行全部包（覆盖率在根目录统一收集）；在本目录执行 `pnpm test` 只运行本包。
 */
export default defineProject({
  test: {
    name: 'ali-oss-uploader',
    include: ['src/**/__tests__/**/*.spec.ts'],
    // 运行在 Node.js 中：ali-oss 与 XMLHttpRequest 都用替身代替，不访问真实的 OSS
    environment: 'node',
    restoreMocks: true,
  },
});
