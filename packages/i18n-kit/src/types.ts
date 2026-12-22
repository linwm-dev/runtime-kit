/**
 * 由语言包推导的 key 类型：编写代码时提示可用的 key，写错时在类型检查阶段报错。只有类型，不产生运行时代码。
 */

/** 语言包的叶子：字符串，或预编译得到的函数（与 `hasMessage` 的判断一致） */
type MessageLeaf = string | ((...args: never[]) => unknown);

/**
 * 语言包中全部词条的完整路径。
 *
 * @example
 * ```ts
 * MessagePath<{ common: { save: string } }> // 'common.save'
 * ```
 */
export type MessagePath<TMessages> = {
  [Key in keyof TMessages & string]: TMessages[Key] extends MessageLeaf
    ? Key
    : TMessages[Key] extends object
      ? `${Key}.${MessagePath<TMessages[Key]>}`
      : never;
}[keyof TMessages & string];

/** 默认前缀表 `CASE_PREFIXES` 中的前缀 */
export type CasePrefix = '++' | '+' | '@' | '#';

/**
 * 代码中可以书写的翻译 key：完整路径，以及带前缀的完整路径。省略命名空间的写法不在其中。
 * 使用自定义前缀表时，用第二个类型参数给出实际的前缀。
 */
export type TranslationKey<TMessages, TPrefix extends string = CasePrefix> =
  MessagePath<TMessages> | `${TPrefix}${MessagePath<TMessages>}`;
