import { describe, expect, it } from 'vitest';

import { checkI18n } from '../check.ts';

import type { CheckOptions } from '../check.ts';

const en = {
  title: 'app',
  common: { save: 'save', total: '{0} of {max}' },
  home: { save: 'save home', nested: { label: 'label' } },
};

const check = (options: Partial<CheckOptions> = {}) =>
  checkI18n({ locales: { en }, baseLocale: 'en', ...options });

/** 只取规则与 key，便于断言 */
const issuesOf = (options: Partial<CheckOptions>) =>
  check(options).diagnostics.map(({ rule, key }) => `${rule} ${key}`);

const source = (content: string) => [{ path: 'src/a.ts', content }];

/** 与运行时一致的示例规则：去掉 + 前缀，允许省略命名空间 */
const parseKey = (raw: string) => ({ key: raw.trim().replace(/^\++/, '') });
const resolveKey = (key: string) =>
  ({ save: 'common.save', total: 'common.total', title: 'title', 'common.save': 'common.save' })[
    key
  ] ?? null;

describe('语言包', () => {
  it('对齐的语言包没有问题', () => {
    const result = check({ locales: { en, 'zh-CN': structuredClone(en) } });
    expect(result.diagnostics).toEqual([]);
    expect(result.stats).toEqual({
      locales: 2,
      messages: 5,
      files: 0,
      references: 0,
      dynamicCalls: 0,
    });
  });

  it('报告缺少与多出的词条，并注明语言', () => {
    const zh = {
      title: '应用',
      common: { save: '保存', total: '{max} 中的 {0}', extra: '多' },
      home: {},
    };
    expect(check({ locales: { en, 'zh-CN': zh } }).diagnostics).toMatchObject([
      { rule: 'missing-message', severity: 'error', locale: 'zh-CN', key: 'home.save' },
      { rule: 'missing-message', locale: 'zh-CN', key: 'home.nested.label' },
      { rule: 'extra-message', locale: 'zh-CN', key: 'common.extra' },
    ]);
  });

  it('报告空词条与不合法的值，允许预编译得到的函数', () => {
    const messages = { a: { blank: ' ', list: ['x'], none: null, count: 1, compiled: () => 'x' } };
    expect(issuesOf({ locales: { en: messages } })).toEqual([
      'invalid-message a.blank',
      'invalid-message a.list',
      'invalid-message a.none',
      'invalid-message a.count',
    ]);
  });

  it('插值占位符与顺序、次数、空白无关，只比较名称', () => {
    const base = { a: '{0} {name}', b: '{0}', c: 'text', d: '{x}' };
    const other = { a: '{ name } {0} {0}', b: '{1}', c: '{0}', d: () => 'x' };
    const { diagnostics } = checkI18n({ locales: { en: base, fr: other }, baseLocale: 'en' });
    expect(diagnostics.map(({ key, message }) => `${key} ${message}`)).toEqual([
      'b 插值占位符与基准语言不一致：应为 0，实际为 1',
      'c 插值占位符与基准语言不一致：应为 无，实际为 0',
    ]);
  });

  it('按 namePattern 检查词条自身的名称，不受 g 标志影响', () => {
    const messages = { My_Space: { ok: 'x', not_ok: 'x', fine: 'x' } };
    expect(issuesOf({ locales: { en: messages }, namePattern: /^[a-z][A-Za-z0-9]*$/g })).toEqual([
      'invalid-name My_Space.not_ok',
    ]);
  });

  it('报告指向自身或不存在词条的别名', () => {
    const aliases = { old: 'common.save', self: 'self', stale: 'common.removed' };
    expect(issuesOf({ aliases })).toEqual(['invalid-alias self', 'invalid-alias stale']);
  });

  it('基准语言不存在时抛出异常', () => {
    expect(() => check({ baseLocale: 'fr' })).toThrow('Base locale "fr" is not in locales');
  });
});

describe('源码', () => {
  it('默认只接受完整路径', () => {
    const sources = source("t('common.save'); t(' title '); t('save'); t('common'); t('')");
    expect(check({ sources }).diagnostics).toMatchObject([
      { rule: 'unresolved-key', key: 'save', file: 'src/a.ts', line: 1 },
      { rule: 'unresolved-key', key: 'common' },
    ]);
  });

  it('使用注入的规则解析与定位 key', () => {
    const sources = source("t('+save'); t('+title'); t('+none'); t('+')");
    expect(issuesOf({ sources, parseKey, resolveKey })).toEqual([
      'ambiguous-key +save',
      'unresolved-key +none',
    ]);
  });

  it('省略命名空间且文案不同才算歧义，完整路径不提示', () => {
    const same = { a: { ok: 'ok' }, b: { ok: 'ok' } };
    const resolve = (key: string) => (key === 'ok' ? 'a.ok' : key);
    expect(
      issuesOf({ locales: { en: same }, sources: source("t('ok')"), resolveKey: resolve }),
    ).toEqual([]);
    const { diagnostics } = check({ sources: source("t('save')"), resolveKey });
    expect(diagnostics).toMatchObject([
      { severity: 'warning', message: expect.stringContaining('common.save、home.save') as string },
    ]);
    expect(issuesOf({ sources: source("t('common.save')"), resolveKey })).toEqual([]);
  });

  it('列出未被静态引用的词条，省略命名空间的引用覆盖全部同名词条', () => {
    const { unusedKeys, stats } = check({ sources: source("t('save'); t(key)"), resolveKey });
    expect(unusedKeys).toEqual(['title', 'common.total', 'home.nested.label']);
    expect(stats).toMatchObject({ files: 1, references: 1, dynamicCalls: 1 });
  });

  it('ignore 跳过的引用不检查，也不计数', () => {
    const { diagnostics, stats } = check({
      sources: source("t('common.save'); const a = { labelKey: 'chart' };"),
      keyProperties: ['labelKey'],
      ignore: ({ raw, file }) => file === 'src/a.ts' && !raw.includes('.'),
    });
    expect(diagnostics).toEqual([]);
    expect(stats.references).toBe(1);
  });

  it('没有提供源码时不列出未使用的词条', () => {
    expect(check().unusedKeys).toEqual([]);
  });
});

it('可以调整规则级别或关闭规则', () => {
  const locales = { en, fr: { ...en, title: '', extra: 'x' } };
  const { diagnostics } = check({
    locales,
    rules: { 'extra-message': 'warning', 'invalid-message': 'off' },
  });
  expect(diagnostics).toMatchObject([{ rule: 'extra-message', severity: 'warning' }]);
});
