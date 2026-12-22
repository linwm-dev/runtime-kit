import { describe, expect, it } from 'vitest';

import { createReferenceScanner } from '../references.ts';

import type { ReferenceOptions } from '../references.ts';

const scan = (content: string, options: Partial<ReferenceOptions> = {}) =>
  createReferenceScanner({ functions: ['t', '$t'], keyProperties: [], ...options })({
    path: 'src/a.vue',
    content,
  });

const keysOf = (content: string, options?: Partial<ReferenceOptions>) =>
  scan(content, options).references.map(({ raw }) => raw);

describe('翻译函数调用', () => {
  it.each([
    ["t('a.b')", 'a.b'],
    ['t("a.b")', 'a.b'],
    ['t(`a.b`)', 'a.b'],
    ["t('+a.b', [count])", '+a.b'],
    ["t(\n  'a.b',\n  { count },\n)", 'a.b'],
    ["i18n.global.t('a.b')", 'a.b'],
    ["this.$t('a.b')", 'a.b'],
    [`<p :title="$t('a.b')" />`, 'a.b'],
    ["<p>{{ $t('a.b') }}</p>", 'a.b'],
    [String.raw`t('it\'s')`, "it's"],
  ])('识别 %s', (content, key) => {
    expect(keysOf(content)).toEqual([key]);
  });

  it.each(["format('a.b')", "emit('a.b')", "_t('a.b')", "$$t('a.b')", "at('a.b')"])(
    '不把 %s 当成翻译函数',
    content => {
      expect(scan(content)).toEqual({ references: [], dynamicCalls: 0 });
    },
  );

  it.each(['t(key)', "t('a.' + name)", 't(`a.${name}`)', "t(ok ? 'a.b' : 'a.c')"])(
    '%s 无法静态检查，只计数',
    content => {
      expect(scan(content)).toEqual({ references: [], dynamicCalls: 1 });
    },
  );

  it('没有参数的写法不计数', () => {
    expect(scan('t(); const t = () => 1;')).toEqual({ references: [], dynamicCalls: 0 });
  });

  it('可以指定函数名，名称中的特殊字符按原文匹配', () => {
    expect(
      keysOf("translate('a.b'); t('a.c'); $x('a.d')", { functions: ['translate', '$x'] }),
    ).toEqual(['a.b', 'a.d']);
  });
});

describe('属性与常量', () => {
  it('识别指定属性的值', () => {
    const content = `{ labelKey: 'a.b', "titleKey": "a.c", otherKey: 'a.d', labelKey: \`a.\${x}\` }`;
    expect(keysOf(content, { keyProperties: ['labelKey', 'titleKey'] })).toEqual(['a.b', 'a.c']);
  });

  it('识别符合条件的字符串常量，撇号不影响配对', () => {
    const isKeyConstant = (text: string) => /^\+[a-z]/.test(text);
    const content = "// don't\nconst MAP = { 1: '+a.b', 2: 'plain', 3: \"+a.c\" }; // it's '+a.d'";
    expect(keysOf(content, { isKeyConstant })).toEqual(['+a.b', '+a.c', '+a.d']);
  });

  it('同一处符合多种规则时只报告一次', () => {
    const { references } = scan("const a = { labelKey: '+a.b', text: t('+a.c') };", {
      keyProperties: ['labelKey'],
      isKeyConstant: text => text.startsWith('+'),
    });
    expect(references.map(({ raw }) => raw)).toEqual(['+a.b', '+a.c']);
  });
});

it('跳过注释中的示例，不影响之后的行号', () => {
  const content = [
    '/**',
    " * 如 t('a.b')",
    ' */',
    "// t('a.c')",
    "<!-- <p>{{ $t('a.d') }}</p>",
    "     {{ $t('a.e') }} -->",
    "{/* t('a.f') */}",
    "const url = 'https://api.test/**'; t('a.g');",
  ].join('\n');
  expect(scan(content)).toEqual({
    references: [{ raw: 'a.g', file: 'src/a.vue', line: 8 }],
    dynamicCalls: 0,
  });
});

it('按出现顺序给出文件与行号', () => {
  const content = "\nt('a.b');\n\nconst x = { labelKey: 'a.c' }; t('a.d');\n";
  expect(scan(content, { keyProperties: ['labelKey'] }).references).toEqual([
    { raw: 'a.b', file: 'src/a.vue', line: 2 },
    { raw: 'a.c', file: 'src/a.vue', line: 4 },
    { raw: 'a.d', file: 'src/a.vue', line: 4 },
  ]);
});
