/**
 * key 的定位：把代码或接口给出的 key 换成语言包中真实存在的完整路径。
 */

/** 语言包：命名空间可以嵌套任意层，叶子为词条（字符串，或预编译得到的函数） */
export interface Messages {
  readonly [key: string]: unknown;
}

/**
 * key 定位函数：返回确实存在的词条路径，不存在时返回 null。
 * 多个定位函数可以用 `??` 组合，如先查当前语言、再查兜底语言。
 */
export type KeyResolver = (key: string) => string | null;

export interface KeyResolverOptions {
  /** 读取当前语言的语言包。每次定位都会调用，切换语言后自动使用新的语言包 */
  messages: () => Messages;
  /**
   * 历史 key 的兼容映射：接收 key，返回现行 key；不需要映射时原样返回。相同输入必须返回相同结果。
   * 开启 `flatKeys` 时还会收到补上命名空间后的路径，因此带与不带命名空间的写法只需登记一种。
   */
  alias?: (key: string) => string;
  /**
   * 是否允许省略命名空间（如用 `confirm` 表示 `common.confirm`），默认 false。
   *
   * 开启后按命名空间的声明顺序查找，取第一个命中的词条。不同命名空间存在同名词条时，
   * 结果取决于声明顺序，因此只建议用于兼容存量代码与接口数据，新代码写完整路径。
   */
  flatKeys?: boolean;
}

const isMessages = (value: unknown): value is Messages =>
  typeof value === 'object' && value !== null;

/** 只读取自身属性：key 可能来自接口，`constructor` 这类原型属性不能当成词条 */
const getOwn = (messages: Messages, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(messages, key) ? messages[key] : undefined;

/**
 * 判断语言包中是否存在某个词条。路径指向命名空间（而不是词条）时返回 false。
 * 空字符串是合法的词条，视为存在。
 */
export const hasMessage = (messages: Messages, path: string): boolean => {
  let node: unknown = messages;
  for (const segment of path.split('.')) {
    if (!isMessages(node)) return false;
    node = getOwn(node, segment);
  }
  return typeof node === 'string' || typeof node === 'function';
};

/** 逐个补上顶层命名空间查找，返回第一个命中的词条路径 */
const findFlatPath = (
  messages: Messages,
  key: string,
  alias: (key: string) => string,
): string | undefined => {
  for (const namespace of Object.keys(messages)) {
    const candidate = alias(`${namespace}.${key}`);
    if (hasMessage(messages, candidate)) return candidate;
  }
  return undefined;
};

/**
 * 创建 key 定位函数，依次尝试：
 * 1. key 本身（经过 `alias`）就是完整路径；
 * 2. 开启 `flatKeys` 且 key 不含 `.` 时，逐个补上顶层命名空间（再经过 `alias`）查找。
 */
export const createKeyResolver = ({
  messages: getMessages,
  alias = key => key,
  flatKeys = false,
}: KeyResolverOptions): KeyResolver => {
  /**
   * 扁平 key 的查找结果，按语言包对象分别缓存：切换语言或整体替换语言包后使用新的缓存，旧的随对象释放。
   * 只缓存命中的结果：接口下发的任意文字都可能走到这里，缓存未命中会让缓存无限增长，
   * 也会让之后补充进语言包的词条一直查不到。
   */
  const flatPaths = new WeakMap<Messages, Map<string, string>>();

  const resolveFlatKey = (messages: Messages, key: string): string | null => {
    const cached = flatPaths.get(messages)?.get(key);
    // 语言包可能被原地修改，使用缓存前确认词条仍然存在
    if (cached !== undefined && hasMessage(messages, cached)) return cached;

    const path = findFlatPath(messages, key, alias);
    if (path === undefined) return null;
    const paths = flatPaths.get(messages) ?? new Map<string, string>();
    flatPaths.set(messages, paths.set(key, path));
    return path;
  };

  return key => {
    const messages = getMessages();
    const path = alias(key);
    if (hasMessage(messages, path)) return path;
    return flatKeys && !path.includes('.') ? resolveFlatKey(messages, path) : null;
  };
};
