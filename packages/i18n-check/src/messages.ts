/** 语言包：命名空间可以嵌套任意层，叶子为词条 */
export interface Messages {
  readonly [key: string]: unknown;
}

/** 按词条的完整路径展开的语言包：路径 → 词条内容 */
export type FlatMessages = ReadonlyMap<string, unknown>;

const isNamespace = (value: unknown): value is Messages =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** 展开嵌套的语言包，保持声明顺序；不是对象的值（包括不合法的数组、null）都作为叶子保留，留给检查报告 */
export const flattenMessages = (messages: Messages): FlatMessages => {
  const result = new Map<string, unknown>();
  const visit = (node: Messages, prefix: string) => {
    for (const [key, value] of Object.entries(node)) {
      if (isNamespace(value)) visit(value, `${prefix}${key}.`);
      else result.set(`${prefix}${key}`, value);
    }
  };
  visit(messages, '');
  return result;
};

/** 路径的最后一段，即词条自身的名称 */
export const messageName = (path: string): string => path.slice(path.lastIndexOf('.') + 1);

/** 译文中的插值占位符（`{0}`、`{name}`），去重并排序，便于比较 */
export const placeholdersOf = (text: string): string[] =>
  [...new Set(Array.from(text.matchAll(/\{\s*(\w+)\s*\}/g), match => match[1] ?? ''))].sort();
