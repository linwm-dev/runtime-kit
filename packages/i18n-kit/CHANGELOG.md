# @linwm-dev/i18n-kit

## 0.1.0

首个版本：翻译 key 规则，不绑定 i18n 库与框架。

- `createTranslate`：解析前缀、定位词条、透传插值参数、按前缀转换译文；缺失时的显示文字（`fallback`）与通知（`onMissing`）可自定义；
- `createKeyResolver`：定位词条的完整路径，支持历史 key 别名（`alias`）与省略命名空间的扁平 key（`flatKeys`，默认关闭）；
- `createKeyParser`、`CASE_PREFIXES`：`++` / `+` / `@` / `#` 大小写前缀，前缀表可扩展或替换；
- `MessagePath`、`TranslationKey`：由语言包推导的 key 类型，配合 `Translate<TKey>` 在编写代码时提示并检查 key；
- `hasMessage`、`capitalize`、`capitalizeWords`。
