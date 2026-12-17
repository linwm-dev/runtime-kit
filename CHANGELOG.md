# @linwm-dev/http-client

## 0.1.0

首个版本：基于 axios 的类型化请求客户端。

- `createHttpClient`：响应包解包、7 类错误归类、会话失效处理（同一会话只处理一次、忽略旧会话迟到的认证失败）、凭证同源保护、回调异常隔离（可通过 `reportError` 自定义）；
- `createCodeEnvelope`：`{ code, message, data }` 形式的响应包，字段名与成功码、失效码可配置；
- `HttpError`、`isHttpError`、`toResult`；
- `@linwm-dev/http-client/testing`：在适配器层截断请求的模拟后端。
