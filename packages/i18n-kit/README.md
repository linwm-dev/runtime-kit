# @linwm-dev/i18n-kit

翻译 key 的书写与查找规则。它不替代 vue-i18n、i18next 等 i18n 库，而是在它们的翻译函数之前收拢每个项目都要重复处理的几件事：

- **大小写前缀**：词条统一按小写维护一份，用 `+common.save`、`++common.save` 声明首字母或每个单词大写；
- **历史 key 别名**：接口、菜单、字典仍在下发的旧 key 映射到现行词条，语言包不必保留重复的词条；
- **扁平 key**：可选地允许省略命名空间，兼容存量代码与接口数据；
- **缺失处理**：词条不存在时显示什么、怎样提示由使用方决定，不会把缺失的 key 交给底层库。

零依赖，与框架和 i18n 库无关。语言包、别名表、语言切换与持久化都由使用方负责。

## 安装

```sh
pnpm add @linwm-dev/i18n-kit
```

## 快速开始

```ts
import { createKeyResolver, createTranslate } from '@linwm-dev/i18n-kit';

const messages = {
  en: { common: { save: 'save all', total: '{0} items in total' } },
  'zh-CN': { common: { save: '全部保存', total: '共 {0} 项' } },
};

const translate = createTranslate({
  resolve: createKeyResolver({ messages: () => messages[currentLocale()] }),
  translate: nativeTranslate, // 底层 i18n 库的翻译函数
});

translate('common.save');         // save all
translate('+common.save');        // Save all
translate('++common.save');       // Save All
translate('common.total', [3]);   // 3 items in total（参数原样传给底层库）
```

### 配合 vue-i18n

用项目的翻译函数覆盖全局 `t` 后，模板中的 `$t`、组件内的 `useI18n().t` 与组件外的 `translate` 规则一致：

```ts
import { createKeyResolver, createTranslate } from '@linwm-dev/i18n-kit';
import { createI18n } from 'vue-i18n';

import type { Messages, Translate } from '@linwm-dev/i18n-kit';

export const i18n = createI18n({ legacy: false, locale: 'en', messages });

export const translate = createTranslate({
  resolve: createKeyResolver({
    messages: () => i18n.global.getLocaleMessage(i18n.global.locale.value) as Messages,
  }),
  // 覆盖之前取出原函数。写成 key => i18n.global.t(key) 会在覆盖后无限递归
  translate: i18n.global.t as Translate,
});

i18n.global.t = translate as typeof i18n.global.t;
```

读取当前语言与语言包的函数在每次翻译时调用，因此切换语言后界面照常响应式更新。

## 核心概念

### 前缀

| 前缀 | 效果 | 示例（词条为 `save all`） |
| --- | --- | --- |
| 无 | 原样显示 | `save all` |
| `+` | 首字母大写 | `Save all` |
| `++` | 每个单词首字母大写 | `Save All` |
| `@` | 与 `+` 等价，兼容接口下发的历史 key | `Save all` |
| `#` | 与不写前缀等价，兼容接口下发的历史 key | `save all` |

对中文等没有大小写之分的文字没有影响。`prefixes` 可以扩展或替换前缀表，多个前缀同时匹配时取最长的一个：

```ts
import { CASE_PREFIXES, createTranslate } from '@linwm-dev/i18n-kit';

createTranslate({
  // ...
  prefixes: { ...CASE_PREFIXES, '++': text => text.toUpperCase() },
});
```

### 定位词条

`createKeyResolver` 依次尝试：

1. key 经过 `alias` 后就是完整路径（命名空间可以嵌套任意层）；
2. 开启 `flatKeys` 且 key 不含 `.` 时，按声明顺序逐个补上顶层命名空间查找，取第一个命中的词条。

```ts
const ALIASES: Readonly<Record<string, string | undefined>> = {
  'common.save_all': 'common.save',
};

createKeyResolver({
  messages: () => currentMessages(),
  alias: key => (Object.hasOwn(ALIASES, key) ? ALIASES[key] : undefined) ?? key,
  flatKeys: true, // save 与 save_all 都会定位到 common.save
});
```

不同命名空间存在同名词条时，扁平 key 的结果取决于声明顺序，因此 `flatKeys` 默认关闭，只建议用于兼容，新代码写完整路径。

定位函数只是 `(key: string) => string | null`，可以自行实现或组合。例如当前语言缺少词条时使用兜底语言（底层库也需要配置相同的兜底语言）：

```ts
const current = createKeyResolver({ messages: () => messages[currentLocale()] });
const backup = createKeyResolver({ messages: () => messages.en });

createTranslate({ resolve: key => current(key) ?? backup(key), translate: nativeTranslate });
```

扁平 key 的查找结果会按语言包缓存，因此 `alias` 对相同的 key 必须返回相同的结果。

### key 的类型检查

`translate` 接受任意字符串，用于接口下发的动态 key。代码中写死的 key 可以换成更严格的类型，编辑器会提示可用的 key，写错时类型检查报错：

```ts
import type { Translate, TranslationKey } from '@linwm-dev/i18n-kit';

export const strictTranslate: Translate<TranslationKey<typeof messages.en>> = translate;

strictTranslate('+common.save'); // 通过
strictTranslate('common.svae');  // 类型错误
```

只有类型，没有运行时开销。语言包不能标注为 `Record<string, string>` 这类宽泛的类型，否则推导不出具体的 key；省略命名空间的写法不在类型之内。

### 缺失的词条

默认显示去掉前缀并转换后的 key。接口下发的普通文字（不是 key）也会走到这里，并按原文显示。

`fallback` 改变显示的文字，`onMissing` 用于提示或上报，两者都会收到 `{ raw, key, transform }`。界面每次重新渲染都会再次触发 `onMissing`，需要时自行去重：

```ts
const warned = new Set<string>();

createTranslate({
  // ...
  fallback: ({ raw }) => raw, // 连同前缀原样显示
  onMissing: ({ key }) => {
    if (!import.meta.env.DEV || warned.has(key)) return;
    warned.add(key);
    console.warn(`[i18n] 缺少词条：${key}`);
  },
});
```

`onMissing` 与 `fallback` 在渲染过程中同步执行，抛出的异常不会被捕获。

## API

### `createTranslate(options): Translate`

| 选项 | 类型 | 说明 |
| --- | --- | --- |
| `resolve` | `KeyResolver` | 把 key 换成存在的完整路径，不存在时返回 `null` |
| `translate` | `Translate` | 底层库的翻译函数，只会收到存在的完整路径 |
| `prefixes` | `KeyPrefixes` | 前缀表，默认 `CASE_PREFIXES`；传入时整体替换 |
| `fallback` | `(missing: ParsedKey) => string` | 缺失时显示的文字，默认为转换后的 key |
| `onMissing` | `(missing: ParsedKey) => void` | 缺失时的通知 |

返回 `(key: string, ...args: unknown[]) => string`。一次调用只对应一个词条，不会按空格拆分；没有实际内容的 key 返回空字符串，不算缺失。

### `createKeyResolver(options): KeyResolver`

| 选项 | 类型 | 说明 |
| --- | --- | --- |
| `messages` | `() => Messages` | 读取当前语言的语言包，每次定位都会调用 |
| `alias` | `(key: string) => string` | 历史 key 映射，不需要映射时原样返回 |
| `flatKeys` | `boolean` | 是否允许省略命名空间，默认 `false` |

### 其他导出

| 导出 | 说明 |
| --- | --- |
| `createKeyParser(prefixes?)` | 创建解析函数，返回 `{ raw, key, transform }`；静态检查等工具可用它保持与运行时一致的规则 |
| `CASE_PREFIXES` | 默认前缀表 |
| `MessagePath<TMessages>` | 类型：语言包中全部词条的完整路径 |
| `TranslationKey<TMessages, TPrefix?>` | 类型：可以书写的 key（完整路径及其带前缀的写法），自定义前缀表时用 `TPrefix` 给出实际的前缀 |
| `hasMessage(messages, path)` | 判断词条是否存在；命名空间与原型属性不算词条，空字符串算 |
| `capitalize` / `capitalizeWords` | 首字母大写 / 每个单词首字母大写，用于组合自定义前缀表 |

语言包的叶子可以是字符串或预编译得到的函数。使用其他格式（如预编译为 AST 对象、键名本身含 `.` 的扁平语言包）时，请自行实现 `resolve`。

## 运行环境

发布 ES2020 语法的 ESM，不使用浏览器或 Node.js 专有 API。

## 许可证

[MIT](LICENSE)
