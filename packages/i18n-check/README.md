# @linwm-dev/i18n-check

i18n 静态检查：在提交或 CI 中发现漏翻的词条、写错的 key 和失效的历史别名，不必等到界面上看见。

- **语言包**：各语言的词条是否对齐、是否为空、插值占位符是否一致、名称是否符合约定；
- **历史别名**：是否指向仍然存在的词条；
- **源码**：引用的 key 是否存在、省略命名空间时是否有歧义，并列出没有被静态引用的词条。

零依赖，与框架和 i18n 库无关。包内不含任何 key 规则：前缀、别名等由使用方注入，与运行时共用同一份实现。

## 安装

```sh
pnpm add -D @linwm-dev/i18n-check
```

需要 Node.js 22.18 以上（直接加载 `.ts` 语言包）。

## 快速开始

在项目中新建 `scripts/check-i18n.ts`，用 `node scripts/check-i18n.ts` 执行：

```ts
import { checkI18n, formatReport, hasErrors, loadLocale, readSources } from '@linwm-dev/i18n-check';

const result = checkI18n({
  locales: {
    en: await loadLocale('src/locales/en'),
    'zh-CN': await loadLocale('src/locales/zh-CN'),
  },
  baseLocale: 'en',
  sources: readSources('src', {
    exclude: file => file === 'locales' || file.includes('__tests__'),
  }),
});

console.log(formatReport(result));
if (hasErrors(result)) process.exitCode = 1;
```

```text
错误 [zh-CN] common.save 缺少词条（missing-message）
错误 src/views/home.vue:12 引用了不存在的 key「home.titel」（unresolved-key）
i18n 检查：2 个语言包，120 个词条，35 个文件，210 处引用，8 处动态 key 未检查，6 个词条未被静态引用；2 个错误，0 个警告
```

### 配合 `@linwm-dev/i18n-kit`

运行时使用了前缀、别名或扁平 key 时，把同样的规则交给检查：

```ts
import { createKeyParser, createKeyResolver } from '@linwm-dev/i18n-kit';

const en = await loadLocale('src/locales/en');

checkI18n({
  locales: { en, 'zh-CN': await loadLocale('src/locales/zh-CN') },
  baseLocale: 'en',
  sources: readSources('src'),
  parseKey: createKeyParser(), // 运行时自定义了前缀表时传入同一份
  resolveKey: createKeyResolver({
    messages: () => en,
    alias: key => KEY_ALIASES[key] ?? key,
    flatKeys: true,
  }),
  aliases: KEY_ALIASES,
  keyProperties: ['labelKey', 'titleKey'],
  isKeyConstant: text => /^\+{1,2}[a-z][\w.]*$/i.test(text), // { 1: '+common.on' } 这类常量
});
```

## 检查规则

| 规则 | 默认级别 | 含义 |
| --- | --- | --- |
| `missing-message` | 错误 | 基准语言中有、该语言中没有的词条 |
| `extra-message` | 错误 | 该语言中多出的词条 |
| `invalid-message` | 错误 | 词条为空，或不是字符串（预编译得到的函数除外） |
| `placeholder-mismatch` | 错误 | `{0}`、`{name}` 等占位符与基准语言不一致 |
| `invalid-name` | 错误 | 词条名称不符合 `namePattern`，未提供时不检查 |
| `invalid-alias` | 错误 | 历史别名指向不存在的词条，或指向自身 |
| `unresolved-key` | 错误 | 源码引用了不存在的 key |
| `ambiguous-key` | 警告 | 省略了命名空间，而多个命名空间有同名但文案不同的词条 |

用 `rules` 调整级别或关闭，便于存量项目逐步收紧：

```ts
checkI18n({
  // ...
  rules: { 'extra-message': 'warning', 'placeholder-mismatch': 'off' },
});
```

## 识别范围

源码按文本扫描，不解析语法，因此 `.ts`、`.js`、`.vue` 等文件使用同一套规则：

- **识别**：翻译函数的第一个参数是单个字符串，如 `t('a.b')`、`$t("a.b", [1])`、`i18n.global.t('a.b')`；`keyProperties` 列出的属性；符合 `isKeyConstant` 的字符串；
- **只计数**：参数是变量、三元表达式或拼接的调用（`dynamicCalls`）。需要检查其中的 key 时，把它们写成 `keyProperties` 或 `isKeyConstant` 能识别的常量；
- **忽略**：HTML 注释，以及从行首开始的 `//`、`/* */` 注释。写在代码之后的行尾注释仍会检查。

`unusedKeys` 是没有被静态引用的词条。它们可能由动态 key 或接口数据使用，**删除前需要人工确认**，因此不作为错误或警告。

## API

### `checkI18n(options): CheckResult`

| 选项 | 类型 | 说明 |
| --- | --- | --- |
| `locales` | `Record<string, Messages>` | 全部语言包：语言代码 → 语言包 |
| `baseLocale` | `string` | 基准语言，不在 `locales` 中时抛出 `TypeError` |
| `sources` | `Iterable<SourceFile>` | 待检查的源码 `{ path, content }`，不提供时只检查语言包 |
| `parseKey` | `(raw) => { key }` | 从原文取出 key，默认去掉首尾空白 |
| `resolveKey` | `(key) => string \| null` | 在基准语言包中定位 key，默认只接受完整路径 |
| `aliases` | `Record<string, string>` | 历史别名表：历史 key → 现行词条的完整路径 |
| `namePattern` | `RegExp` | 词条名称（路径最后一段）的格式 |
| `functions` | `string[]` | 翻译函数的名称，默认 `['t', '$t']` |
| `keyProperties` | `string[]` | 值为翻译 key 的属性名 |
| `isKeyConstant` | `(text) => boolean` | 判断独立的字符串是否为翻译 key |
| `ignore` | `(reference) => boolean` | 跳过确认无误的引用，参数为 `{ raw, file, line }` |
| `rules` | `Record<RuleName, 'error' \| 'warning' \| 'off'>` | 调整规则级别，只写需要改变的 |

返回 `{ diagnostics, unusedKeys, stats }`，不读取文件、不输出内容，可以直接用在单元测试中。

### 其他导出

| 导出 | 说明 |
| --- | --- |
| `loadLocale(path)` | 加载语言包：文件取默认导出，目录中每个文件与子目录是一个命名空间（忽略 `index`） |
| `readSources(directory, options?)` | 读取源码，`extensions` 指定扩展名，`exclude` 排除文件或目录，始终跳过 `node_modules` |
| `formatReport(result)` | 排版为命令行输出 |
| `hasErrors(result)` | 是否存在错误级别的问题 |

`loadLocale` 会执行语言包模块，只用于自己项目的文件。`.ts` 语言包由 Node.js 去除类型后加载：不能使用 `enum` 等需要编译的语法，文件中的相对导入要写扩展名（类型导入不受影响）。目录中的命名空间按文件名排序；开启扁平 key 且结果依赖声明顺序时，请自行导入各文件并按应用中的顺序组合。

## 许可证

[MIT](LICENSE)
