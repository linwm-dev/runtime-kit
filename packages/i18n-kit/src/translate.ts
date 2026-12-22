import { createKeyParser } from './keys.ts';

import type { KeyPrefixes, ParsedKey } from './keys.ts';
import type { KeyResolver } from './resolver.ts';

/**
 * 翻译函数：key 之后的参数（插值、复数等）原样传给底层 i18n 库。
 *
 * `createTranslate` 返回的函数接受任意字符串，接口下发的动态 key 直接使用它；
 * 赋值给 `Translate<TranslationKey<typeof messages>>` 后，只接受语言包中存在的 key。
 */
export type Translate<TKey extends string = string> = (key: TKey, ...args: unknown[]) => string;

export interface TranslateOptions {
  /** 把 key 换成语言包中存在的完整路径，不存在时返回 null（通常由 `createKeyResolver` 创建） */
  resolve: KeyResolver;
  /**
   * 底层 i18n 库的翻译函数，只会收到存在的完整路径。
   * 用返回的函数覆盖底层库自己的 `t` 时，这里必须传覆盖之前取出的原函数，否则会无限递归。
   */
  translate: Translate;
  /** 前缀表，默认为 `CASE_PREFIXES`；传入时整体替换 */
  prefixes?: KeyPrefixes;
  /** 词条不存在时显示的文字，默认显示去掉前缀并转换后的 key */
  fallback?: (missing: ParsedKey) => string;
  /**
   * 词条不存在时的通知，用于开发环境提示或上报。
   * 界面每次重新渲染都会再次触发，需要时由使用方去重。
   */
  onMissing?: (missing: ParsedKey) => void;
}

const transformedKey = ({ key, transform }: ParsedKey) => transform(key);

/**
 * 创建翻译函数：解析前缀 → 定位词条 → 取译文 → 按前缀转换。
 *
 * 一次调用只对应一个词条。没有实际内容的 key（空字符串、只有前缀）返回空字符串，不算缺失。
 */
export const createTranslate = ({
  resolve,
  translate,
  prefixes,
  fallback = transformedKey,
  onMissing,
}: TranslateOptions): Translate => {
  const parseKey = createKeyParser(prefixes);

  return (rawKey, ...args) => {
    const parsed = parseKey(rawKey);
    if (!parsed.key) return '';

    const path = resolve(parsed.key);
    if (path === null) {
      onMissing?.(parsed);
      return fallback(parsed);
    }
    return parsed.transform(translate(path, ...args));
  };
};
