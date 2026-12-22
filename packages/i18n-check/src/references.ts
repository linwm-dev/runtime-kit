/**
 * 从源码中找出对翻译 key 的引用。
 *
 * 按文本扫描而不解析语法：同一套规则适用于 .ts、.js、.vue 等文件（Vue 模板中的表达式也能识别），
 * 不需要引入 TypeScript 或各框架的编译器。代价是 key 不是单个字符串字面量的调用
 * （变量、三元表达式、拼接）无法判断，只计数；写在代码之后的行尾注释仍会被检查。
 */

/** 待检查的源码文件 */
export interface SourceFile {
  /** 用于在结果中定位，一般为相对项目根目录的路径 */
  path: string;
  content: string;
}

/** 源码中的一处 key 引用 */
export interface KeyReference {
  /** 源码中的原文，可能带前缀 */
  raw: string;
  file: string;
  /** 行号，从 1 开始 */
  line: number;
}

export interface ReferenceOptions {
  /** 翻译函数的名称；`i18n.global.t(...)`、`this.$t(...)` 这类带对象的调用同样识别 */
  functions: readonly string[];
  /** 值为翻译 key 的属性名，如 `labelKey: 'common.save'` */
  keyProperties: readonly string[];
  /** 判断一个独立的字符串常量是否为翻译 key，用于识别常量表中的 key */
  isKeyConstant?: ((text: string) => boolean) | undefined;
}

export interface FileReferences {
  references: KeyReference[];
  /** key 不是单个字符串字面量、无法静态检查的调用次数 */
  dynamicCalls: number;
}

const escapeRegExp = (text: string) => text.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&');
const anyOf = (names: readonly string[]) => names.map(escapeRegExp).join('|');

/** 字符串字面量的内容（不跨行），支持转义；与开头的引号（编号 1 的捕获组）配对 */
const LITERAL = String.raw`(['"\`])((?:\\.|(?!\1)[^\\\n])*)\1`;
/** 排除更长标识符的结尾，如 `format(` 中的 t */
const NOT_IDENTIFIER_BEFORE = String.raw`(?<![\w$])`;

/**
 * HTML 注释，以及从行首开始的块注释（含 JSX 的 `{/*`）与行注释。
 * 只认行首：字符串中的网址（`https://`）与路径模式（`src/**`）不会被误当成注释而漏掉后面的 key。
 */
const COMMENT = /<!--[\s\S]*?-->|^[ \t]*\{?\/\*[\s\S]*?\*\/|^[ \t]*\/\/.*$/gm;

/** 把注释替换为等长的空白，保留换行，后续得到的位置与行号不变 */
const blankComments = (content: string) =>
  content.replace(COMMENT, comment => comment.replace(/[^\n]/g, ' '));

const unescape = (text: string) => text.replace(/\\(.)/g, '$1');

/** 创建扫描函数。选项在所有文件之间共用，正则只构造一次 */
export const createReferenceScanner = ({
  functions,
  keyProperties,
  isKeyConstant,
}: ReferenceOptions): ((file: SourceFile) => FileReferences) => {
  const callStart = new RegExp(
    `${NOT_IDENTIFIER_BEFORE}(?:${anyOf(functions)})\\(\\s*(?=\\S)`,
    'g',
  );
  // 字面量之后必须是参数分隔或结束，排除 t('a.' + name) 这类拼接
  const literalArgument = new RegExp(`${LITERAL}\\s*[,)]`, 'y');
  const property = keyProperties.length
    ? new RegExp(
        `${NOT_IDENTIFIER_BEFORE}(?:${anyOf(keyProperties)})['"]?\\s*[:=]\\s*${LITERAL}`,
        'g',
      )
    : undefined;
  // 内容只向前查看、不消费：文字中的撇号（don't）会打乱引号配对，因此每个引号都尝试作为开头
  const constant = /(['"`])(?=([^'"`\\\n]+)\1)/g;

  return ({ path, content: source }) => {
    const content = blankComments(source);
    /** 字面量内容的起始位置 → 原文；同一处可能同时符合多种规则，按位置去重 */
    const found = new Map<number, string>();
    let dynamicCalls = 0;

    for (const call of content.matchAll(callStart)) {
      const start = call.index + call[0].length;
      // 没有参数，或函数声明 t(): string
      if (content[start] === ')') continue;
      literalArgument.lastIndex = start;
      const [, quote, text] = literalArgument.exec(content) ?? [];
      if (text === undefined || (quote === '`' && text.includes('${'))) dynamicCalls += 1;
      else found.set(start + 1, unescape(text));
    }

    for (const match of property ? content.matchAll(property) : []) {
      const [, quote, text = ''] = match;
      if (quote === '`' && text.includes('${')) continue;
      // 匹配以右引号结尾，由此反推内容的起始位置
      found.set(match.index + match[0].length - 1 - text.length, unescape(text));
    }

    if (isKeyConstant) {
      for (const match of content.matchAll(constant)) {
        const text = match[2] ?? '';
        if (isKeyConstant(text)) found.set(match.index + 1, text);
      }
    }

    // 按位置排序后逐段累计换行数，避免每个引用都从文件开头数起
    let line = 1;
    let counted = 0;
    const references = [...found]
      .sort(([a], [b]) => a - b)
      .map(([position, raw]) => {
        line += content.slice(counted, position).split('\n').length - 1;
        counted = position;
        return { raw, file: path, line };
      });
    return { references, dynamicCalls };
  };
};
