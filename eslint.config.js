// 代码检查：typescript-eslint strictTypeChecked，规则一律 error；豁免注释必须写明原因。
import js from '@eslint/js';
import prettierConfig from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores([
    'dist/**',
    'coverage/**',
    // 编辑器扩展在本地生成的运行时脚本（自带 .gitignore，不入库）；ESLint 不读取嵌套的 .gitignore
    '.github/modernize/**',
  ]),
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
      reportUnusedInlineConfigs: 'error',
    },
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      eqeqeq: ['error', 'smart'],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
      ],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // 库源码运行在浏览器（也可在 Node.js 18+ 中使用），只允许两者共有的全局对象由类型检查兜底
    files: ['src/**/*.ts'],
    ignores: ['src/**/__tests__/**'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['src/**/__tests__/**/*.ts', '*.{js,ts}', 'scripts/**/*.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    // JS 配置与脚本没有完整的类型信息，关闭依赖类型的规则
    files: ['**/*.{js,mjs}'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  prettierConfig,
);
