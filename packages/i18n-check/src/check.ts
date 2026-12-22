import { flattenMessages, messageName, placeholdersOf } from './messages.ts';
import { createReferenceScanner } from './references.ts';

import type { FlatMessages, Messages } from './messages.ts';
import type { KeyReference, SourceFile } from './references.ts';

/**
 * 检查规则：
 * - `missing-message`：基准语言中有、其他语言中没有的词条；
 * - `extra-message`：其他语言中多出的词条；
 * - `invalid-message`：词条为空，或不是字符串（预编译得到的函数除外）；
 * - `placeholder-mismatch`：与基准语言的插值占位符不一致；
 * - `invalid-name`：词条名称不符合 `namePattern`；
 * - `invalid-alias`：历史别名指向不存在的词条，或指向自身；
 * - `unresolved-key`：源码引用了不存在的 key；
 * - `ambiguous-key`：源码引用的 key 省略了命名空间，而多个命名空间有同名但文案不同的词条。
 */
export type RuleName =
  | 'missing-message'
  | 'extra-message'
  | 'invalid-message'
  | 'placeholder-mismatch'
  | 'invalid-name'
  | 'invalid-alias'
  | 'unresolved-key'
  | 'ambiguous-key';

export type Severity = 'error' | 'warning';

export interface Diagnostic {
  rule: RuleName;
  severity: Severity;
  /** 面向开发者的说明 */
  message: string;
  /** 相关的词条路径，或源码中的 key 原文 */
  key: string;
  /** 语言包类规则：所在语言 */
  locale?: string;
  /** 源码类规则：所在文件与行号 */
  file?: string;
  line?: number;
}

export interface CheckOptions {
  /** 全部语言包：语言代码 → 语言包 */
  locales: Readonly<Record<string, Messages>>;
  /** 基准语言：其他语言以它为准对齐，源码引用的 key 也在它之中查找 */
  baseLocale: string;
  /** 待检查的源码，不提供时只检查语言包 */
  sources?: Iterable<SourceFile>;
  /** 从源码原文中取出 key（去掉前缀等），应与运行时使用同一个函数；默认去掉首尾空白 */
  parseKey?: (raw: string) => { key: string };
  /**
   * 在基准语言包中定位 key，不存在时返回 null，应与运行时使用同一套规则（别名、是否允许省略命名空间）；
   * 默认只接受完整路径。
   */
  resolveKey?: (key: string) => string | null;
  /** 历史别名表：历史 key → 现行词条的完整路径 */
  aliases?: Readonly<Record<string, string>>;
  /** 词条名称（路径最后一段）的格式，如 `/^[a-z][A-Za-z0-9]*$/`；默认不检查 */
  namePattern?: RegExp;
  /** 翻译函数的名称，默认 `['t', '$t']` */
  functions?: readonly string[];
  /** 值为翻译 key 的属性名，如 `['labelKey']`；默认不检查 */
  keyProperties?: readonly string[];
  /** 判断独立的字符串常量是否为翻译 key，如带前缀的常量；默认不检查 */
  isKeyConstant?: (text: string) => boolean;
  /** 返回 true 时跳过该引用，用于排除确认无误的例外，如同名属性中不是 key 的值 */
  ignore?: (reference: KeyReference) => boolean;
  /** 调整规则的级别，或用 `off` 关闭 */
  rules?: Readonly<Partial<Record<RuleName, Severity | 'off'>>>;
}

export interface CheckResult {
  diagnostics: Diagnostic[];
  /**
   * 没有被源码静态引用的词条。可能由动态 key 使用，删除前需要人工确认，因此不作为问题报告；
   * 没有提供 `sources` 时为空。
   */
  unusedKeys: string[];
  stats: {
    locales: number;
    /** 基准语言的词条数 */
    messages: number;
    files: number;
    references: number;
    /** key 不是字符串字面量、无法静态检查的调用次数 */
    dynamicCalls: number;
  };
}

/** 省略命名空间的 key 只在存量代码中为兼容而保留，歧义默认只提示 */
const DEFAULT_SEVERITY: Readonly<Record<RuleName, Severity>> = {
  'missing-message': 'error',
  'extra-message': 'error',
  'invalid-message': 'error',
  'placeholder-mismatch': 'error',
  'invalid-name': 'error',
  'invalid-alias': 'error',
  'unresolved-key': 'error',
  'ambiguous-key': 'warning',
};

type Report = (rule: RuleName, detail: Omit<Diagnostic, 'rule' | 'severity'>) => void;

const isValidMessage = (value: unknown) =>
  typeof value === 'function' || (typeof value === 'string' && value.trim() !== '');

const checkLocale = (
  locale: string,
  messages: FlatMessages,
  namePattern: RegExp | undefined,
  report: Report,
) => {
  for (const [key, value] of messages) {
    if (!isValidMessage(value)) {
      report('invalid-message', { locale, key, message: '词条为空或不是字符串' });
    }
    // search 不受正则 g / y 标志的 lastIndex 影响
    if (namePattern && messageName(key).search(namePattern) < 0) {
      report('invalid-name', { locale, key, message: `词条名称不符合 ${String(namePattern)}` });
    }
  }
};

const compareWithBase = (
  locale: string,
  messages: FlatMessages,
  base: FlatMessages,
  report: Report,
) => {
  for (const [key, baseValue] of base) {
    if (!messages.has(key)) {
      report('missing-message', { locale, key, message: '缺少词条' });
      continue;
    }
    const value = messages.get(key);
    if (typeof value !== 'string' || typeof baseValue !== 'string') continue;
    const expected = placeholdersOf(baseValue).join('、');
    const actual = placeholdersOf(value).join('、');
    if (expected !== actual) {
      report('placeholder-mismatch', {
        locale,
        key,
        message: `插值占位符与基准语言不一致：应为 ${expected || '无'}，实际为 ${actual || '无'}`,
      });
    }
  }
  for (const key of messages.keys()) {
    if (!base.has(key)) {
      report('extra-message', { locale, key, message: '多出词条，基准语言中不存在' });
    }
  }
};

const checkAliases = (
  aliases: Readonly<Record<string, string>>,
  base: FlatMessages,
  report: Report,
) => {
  for (const [key, target] of Object.entries(aliases)) {
    if (key === target) {
      report('invalid-alias', { key, message: '别名指向自身' });
    } else if (!base.has(target)) {
      report('invalid-alias', { key, message: `别名指向不存在的词条 ${target}` });
    }
  }
};

/** 按「顶层命名空间.key」分组：key → 各命名空间中的同名词条路径 */
const groupByFlatKey = (base: FlatMessages) => {
  const groups = new Map<string, string[]>();
  for (const path of base.keys()) {
    const [, flatKey, ...rest] = path.split('.');
    if (flatKey === undefined || rest.length > 0) continue;
    const group = groups.get(flatKey);
    if (group) group.push(path);
    else groups.set(flatKey, [path]);
  }
  return groups;
};

/**
 * 检查语言包与源码中的翻译 key。
 *
 * 不读取文件、不输出内容，也不内置任何项目的 key 规则：语言包与源码由调用方提供
 * （可用 `loadLocale`、`readSources` 读取），前缀、别名等规则由 `parseKey`、`resolveKey` 注入，
 * 与运行时共用同一份实现，两边不会各自演变。
 *
 * @throws {TypeError} `locales` 中没有基准语言
 */
export const checkI18n = ({
  locales,
  baseLocale,
  sources = [],
  parseKey = raw => ({ key: raw.trim() }),
  resolveKey,
  aliases = {},
  namePattern,
  functions = ['t', '$t'],
  keyProperties = [],
  isKeyConstant,
  ignore = () => false,
  rules = {},
}: CheckOptions): CheckResult => {
  const flatLocales = new Map(
    Object.entries(locales).map(([locale, messages]) => [locale, flattenMessages(messages)]),
  );
  const base = flatLocales.get(baseLocale);
  if (!base) throw new TypeError(`Base locale "${baseLocale}" is not in locales`);

  const diagnostics: Diagnostic[] = [];
  const report: Report = (rule, detail) => {
    const severity = rules[rule] ?? DEFAULT_SEVERITY[rule];
    if (severity !== 'off') diagnostics.push({ rule, severity, ...detail });
  };

  for (const [locale, messages] of flatLocales) {
    checkLocale(locale, messages, namePattern, report);
    if (locale !== baseLocale) compareWithBase(locale, messages, base, report);
  }
  checkAliases(aliases, base, report);

  const resolve = resolveKey ?? ((key: string) => (base.has(key) ? key : null));
  const flatKeys = groupByFlatKey(base);
  const usedPaths = new Set<string>();

  const checkReference = ({ raw, file, line }: KeyReference) => {
    const { key } = parseKey(raw);
    // 没有实际内容（空字符串、只有前缀）不构成引用
    if (!key) return;
    const path = resolve(key);
    if (path === null) {
      report('unresolved-key', { file, line, key: raw, message: `引用了不存在的 key「${raw}」` });
      return;
    }
    usedPaths.add(path);
    if (key.includes('.')) return;

    // 省略命名空间时实际取哪一个由运行时的声明顺序决定，同名词条都视为已使用
    const candidates = flatKeys.get(messageName(path)) ?? [];
    for (const candidate of candidates) usedPaths.add(candidate);
    if (path !== key && new Set(candidates.map(candidate => base.get(candidate))).size > 1) {
      report('ambiguous-key', {
        file,
        line,
        key: raw,
        message: `「${raw}」在多个命名空间中文案不同，请写完整路径：${candidates.join('、')}`,
      });
    }
  };

  const scan = createReferenceScanner({ functions, keyProperties, isKeyConstant });
  const stats = { files: 0, references: 0, dynamicCalls: 0 };
  for (const source of sources) {
    const { references: found, dynamicCalls } = scan(source);
    const references = found.filter(reference => !ignore(reference));
    stats.files += 1;
    stats.references += references.length;
    stats.dynamicCalls += dynamicCalls;
    references.forEach(checkReference);
  }

  return {
    diagnostics,
    unusedKeys: stats.files > 0 ? [...base.keys()].filter(path => !usedPaths.has(path)) : [],
    stats: { locales: flatLocales.size, messages: base.size, ...stats },
  };
};
