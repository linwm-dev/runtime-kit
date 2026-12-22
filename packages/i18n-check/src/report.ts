import type { CheckResult, Diagnostic } from './check.ts';

const LABELS = { error: '错误', warning: '警告' } as const;

const locationOf = ({ file, line, locale, key }: Diagnostic) => {
  if (file !== undefined) return `${file}:${String(line)}`;
  return locale === undefined ? key : `[${locale}] ${key}`;
};

/** 把检查结果排版为命令行输出：错误在前，最后一行是汇总 */
export const formatReport = ({ diagnostics, unusedKeys, stats }: CheckResult): string => {
  const errors = diagnostics.filter(({ severity }) => severity === 'error');
  const warnings = diagnostics.filter(({ severity }) => severity === 'warning');
  const lines = [...errors, ...warnings].map(
    diagnostic =>
      `${LABELS[diagnostic.severity]} ${locationOf(diagnostic)} ${diagnostic.message}（${diagnostic.rule}）`,
  );
  const summary = [
    `${stats.locales} 个语言包`,
    `${stats.messages} 个词条`,
    `${stats.files} 个文件`,
    `${stats.references} 处引用`,
    `${stats.dynamicCalls} 处动态 key 未检查`,
    `${unusedKeys.length} 个词条未被静态引用`,
  ].join('，');
  return [
    ...lines,
    `i18n 检查：${summary}；${errors.length} 个错误，${warnings.length} 个警告`,
  ].join('\n');
};

/** 是否存在错误级别的问题，用于决定进程退出码 */
export const hasErrors = ({ diagnostics }: CheckResult): boolean =>
  diagnostics.some(({ severity }) => severity === 'error');
