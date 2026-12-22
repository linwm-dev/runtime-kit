# @linwm-dev/i18n-check

## 0.1.0

首个版本：i18n 静态检查，不绑定 i18n 库与框架。

- `checkI18n`：检查语言包对齐、空词条、插值占位符、词条名称、历史别名，以及源码中引用的 key；key 规则由 `parseKey`、`resolveKey` 注入，规则级别可调整；
- `loadLocale`、`readSources`：读取语言包与源码；
- `formatReport`、`hasErrors`：命令行输出与退出码。
