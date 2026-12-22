import { expect, it } from 'vitest';

import { checkI18n } from '../check.ts';
import { formatReport, hasErrors } from '../report.ts';

it('错误在前、警告在后，最后一行汇总', () => {
  const result = checkI18n({
    locales: { en: { a: { ok: 'x', no: 'no' }, b: { ok: 'y' } }, fr: { a: { ok: 'x', no: 'no' } } },
    baseLocale: 'en',
    sources: [{ path: 'src/a.ts', content: "t('ok');\nt('none'); t(key)" }],
    resolveKey: key => (key === 'ok' ? 'a.ok' : null),
    aliases: { old: 'a.gone' },
  });
  expect(formatReport(result).split('\n')).toEqual([
    '错误 [fr] b.ok 缺少词条（missing-message）',
    '错误 old 别名指向不存在的词条 a.gone（invalid-alias）',
    '错误 src/a.ts:2 引用了不存在的 key「none」（unresolved-key）',
    '警告 src/a.ts:1 「ok」在多个命名空间中文案不同，请写完整路径：a.ok、b.ok（ambiguous-key）',
    'i18n 检查：2 个语言包，3 个词条，1 个文件，2 处引用，1 处动态 key 未检查，1 个词条未被静态引用；3 个错误，1 个警告',
  ]);
  expect(hasErrors(result)).toBe(true);
});

it('只有警告或没有问题时不算失败', () => {
  const result = checkI18n({ locales: { en: { a: 'a' } }, baseLocale: 'en' });
  expect(hasErrors(result)).toBe(false);
  expect(formatReport(result)).toMatch(/^i18n 检查：.*0 个错误，0 个警告$/);
});
