/**
 * 翻译 key 的书写规则：key 前面可以带一个前缀，声明译文取出后怎样转换（如首字母大写）。
 * 有了前缀，词条统一按小写维护一份，不必为按钮、标题、句中等不同位置各写一条。
 */

/** 译文转换：接收译文，返回实际显示的文字 */
export type TextTransform = (text: string) => string;

/** 前缀表：前缀 → 译文转换。多个前缀同时匹配时取最长的一个，与声明顺序无关 */
export type KeyPrefixes = Readonly<Record<string, TextTransform>>;

/** 解析后的翻译 key */
export interface ParsedKey {
  /** 调用方传入的原文，未做任何处理 */
  raw: string;
  /** 去掉前缀与首尾空白后的 key；原文没有实际内容时为空字符串 */
  key: string;
  /** 前缀对应的译文转换；没有前缀时原样返回 */
  transform: TextTransform;
}

/** 不转换 */
const identity: TextTransform = text => text;

/** 首字母大写，其余字符不变；对没有大小写之分的文字（如中文）没有影响 */
export const capitalize: TextTransform = text => text.charAt(0).toUpperCase() + text.slice(1);

/** 每个单词（以空格分隔）首字母大写，其余字符不变 */
export const capitalizeWords: TextTransform = text => text.split(' ').map(capitalize).join(' ');

/**
 * 默认的大小写前缀：
 *
 * | 前缀 | 效果 | 说明 |
 * | --- | --- | --- |
 * | `++` | 每个单词首字母大写 | |
 * | `+` | 首字母大写 | |
 * | `@` | 首字母大写 | 与 `+` 等价，兼容接口下发的历史 key |
 * | `#` | 不转换 | 与不写前缀等价，兼容接口下发的历史 key |
 */
export const CASE_PREFIXES: KeyPrefixes = {
  '++': capitalizeWords,
  '+': capitalize,
  '@': capitalize,
  '#': identity,
};

/**
 * 创建 key 解析函数。运行时翻译与静态检查共用它，两边对前缀的理解不会出现差异。
 *
 * @param prefixes 前缀表，默认为 {@link CASE_PREFIXES}；传入时整体替换，需要保留默认前缀时自行展开
 */
export const createKeyParser = (
  prefixes: KeyPrefixes = CASE_PREFIXES,
): ((raw: string) => ParsedKey) => {
  // 长前缀优先，否则 `++` 会先被 `+` 匹配
  const entries = Object.entries(prefixes).sort(([a], [b]) => b.length - a.length);

  return raw => {
    // 接口返回的 key 可能带首尾空白，容错后再匹配
    const text = raw.trim();
    const [prefix, transform] = entries.find(([candidate]) => text.startsWith(candidate)) ?? [
      '',
      identity,
    ];
    return { raw, key: text.slice(prefix.length).trim(), transform };
  };
};
