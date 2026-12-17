# @linwm-dev/http-client

基于 axios 的类型化请求客户端。它不替代 axios，而是在 axios 之上收拢每个项目都要重复处理的几件事：

- **响应包解包**：`{ code, message, data }` 一类的统一响应体按规则取出数据，业务失败转为错误；
- **错误归类**：所有请求失败归为 7 个类别（`HttpErrorKind`），调用方按类别处理，不解析错误文字；
- **会话失效**：认证失败时按请求发出时的会话快照处理失效，同一会话只处理一次，旧会话迟到的 401 不影响新会话；
- **凭证安全**：会话凭证只会发往 baseURL 所在的源，调用方传入其他域名的地址也不会泄露凭证；
- **回调隔离**：失败提示、进度、会话失效等回调出错时，请求本身的结果不受影响；
- **测试支持**：`/testing` 子入口提供在适配器层截断请求的模拟后端。

不包含任何业务约定：后端地址、响应包字段、公共请求头、登录态与失败提示都由使用方在创建客户端时决定。

## 安装

```sh
pnpm add @linwm-dev/http-client axios
```

`axios` 是 peer 依赖（`^1.20.0`），由使用方安装，与项目中其他直接使用 axios 的代码共用同一份。

## 快速开始

```ts
import { createCodeEnvelope, createHttpClient, isHttpError, toResult } from '@linwm-dev/http-client';

export const http = createHttpClient({
  baseURL: import.meta.env.VITE_API_URL, // 如 https://api.example.com 或 /api
  // { code, msg, data } 形式的响应包：code 为 0 时取 data，约定的失效码归为 unauthorized
  envelope: createCodeEnvelope({ successCode: 0, unauthorizedCodes: [401], fields: { message: 'msg' } }),
  // 每次请求时读取的公共请求头
  headers: () => ({ 'Accept-Language': i18n.locale }),
  // 登录会话由应用管理，客户端只读取与通知
  session: {
    current: () => auth.session, // { id, headers: { Authorization: `Bearer ${token}` } } 或 undefined
    expire: () => auth.logout({ redirect: true }),
  },
  // 请求最终失败时的统一提示（silent 请求、主动取消、已按会话失效处理的除外）
  onError: error => toast.error(error.message || '请求失败'),
});

// 抛出式
const user = await http.get<User>('/user/info');

// 结果对象：自己提示失败时传 silent，避免和全局提示重复
const result = await toResult(http.post<Order>('/orders', form, { silent: true }));
if (!result.ok) {
  if (isHttpError(result.error, 'business')) showFieldError(result.error.message);
  return;
}
```

## 核心概念

### 错误类别

请求失败统一抛出 `HttpError`，`kind` 为以下之一：

| kind | 含义 |
| --- | --- |
| `business` | 响应包表示业务失败（`code` 不是成功码） |
| `unauthorized` | 认证失败：HTTP 401，或响应包中约定的失效码 |
| `http` | 其他 HTTP 错误状态（4xx、5xx） |
| `timeout` | 请求超时 |
| `network` | 没有收到响应：无法连接、连接被中止或重置 |
| `canceled` | 调用方通过 `AbortSignal` 主动取消 |
| `contract` | 响应不符合约定：JSON 无法解析、不是合法的响应包、`parse` 校验失败，或返回了意料之外的 204 |

`HttpError` 另有 `status`（HTTP 状态码）、`code`（业务码）、`data`（原始响应体）与 `cause`（原始异常，不可枚举，不会被日志序列化带出）。

**不属于请求失败的异常不会转换**：配置错误（如非法 URL）、拦截器中的程序缺陷、自定义解包器自身的异常都原样抛出，不触发 `onError`，`toResult` 也不会吞掉它们。程序缺陷应该在开发阶段暴露，而不是被当成“请求失败”提示给用户。

### 响应包

`envelope` 决定 JSON 响应怎样变成数据。内置的 `createCodeEnvelope` 适用于 `{ code, message, data }` 形式（字段名可配置）：

```ts
createCodeEnvelope({
  successCode: 0,              // 默认 0，按 === 比较：后端返回字符串 "0" 时这里也写字符串
  unauthorizedCodes: [401, 4011],
  fields: { code: 'code', message: 'msg', data: 'data' },
});
```

后端是别的格式时，实现 `Envelope` 接口即可：成功返回数据，失败抛出 `HttpError`。不传 `envelope` 时直接返回响应体。只有 `responseType: 'json'`（默认）的响应会解包，`blob`、`text`、`arraybuffer` 原样返回。

### 会话与认证模式

会话状态归应用所有，客户端通过 `SessionAdapter` 读取和通知：

- `current()` 返回当前会话快照 `{ id, headers }`，未登录时返回 `undefined`；
- `expire(session)` 在会话失效时调用（清理登录态、跳转登录页），客户端会等待它完成。

`Session.id` 用来判断请求属于哪个会话：**每次登录必须产生新的 id，刷新 token 时保持不变**。请在应用层生成（如 `crypto.randomUUID()`），不要用 token 代替；恢复持久化的登录态时也为本次运行生成新的 id。有了它，客户端才能做到：

- 并发的多个 401 只触发一次 `expire`，且都等待它完成后才返回；
- 重新登录后，旧会话迟到的 401 不会把新会话登出；
- `expire` 失败时撤销记录，下次认证失败重试。

单次请求用 `authMode` 选择认证方式：

| authMode | 附加会话凭证 | 认证失败 |
| --- | --- | --- |
| `session`（默认） | 是，且禁止单次请求改写凭证请求头（同值允许） | 按会话失效处理，不触发 `onError` |
| `credential` | 是，允许单次请求覆盖（如用另一凭证校验当前密码） | 按普通错误处理 |
| `anonymous` | 否（登录、公开接口） | 按普通错误处理 |

### 请求头优先级

单次请求的 `headers` > 会话凭证 > 公共 `headers()` > axios 默认请求头。名称不区分大小写；值为 `null`、`undefined` 或空字符串时表示“不提供”，不会发送。

### 回调异常

`onError`、进度回调与 `session` 的方法出错属于应用代码缺陷，不能改变请求本身的结果。这些异常交给 `reportError` 处理；默认在微任务中重新抛出，交给浏览器的全局错误处理（`window` 的 `error` 事件与错误监控）。

## API

### `createHttpClient(options): HttpClient`

| 选项 | 类型 | 说明 |
| --- | --- | --- |
| `baseURL` | `string` | 必填。http(s) 绝对地址，或以单个 `/` 开头的同源路径（浏览器中按当前页面补全） |
| `timeout` | `number` | 默认超时（ms），默认 `15000` |
| `headers` | `() => HeaderRecord` | 公共请求头，每次请求时读取 |
| `paramsSerializer` | `(params: object) => string` | 查询参数序列化（如数组写作 `a=1&a=2`），默认使用 axios 规则 |
| `envelope` | `Envelope` | 响应包解包规则；不传则直接返回响应体 |
| `session` | `SessionAdapter` | 登录会话 |
| `onError` | `(error, { method, url }) => void \| Promise<void>` | 请求最终失败时的通知（静默请求、主动取消、已按会话失效处理的除外） |
| `reportError` | `(error: unknown) => void` | 接收回调自身的异常，默认在微任务中重新抛出 |
| `adapter` | `AxiosAdapter` | axios 适配器，用于测试或特殊运行环境 |

客户端方法：

| 方法 | 说明 |
| --- | --- |
| `get(url, options?)`、`delete(url, options?)` | 返回解包后的数据 |
| `post(url, body?, options?)`、`put(...)`、`patch(...)` | 同上；普通对象按 JSON 发送，`FormData`、`Blob` 按原样发送 |
| `request(config)` | 通用入口，`config` 含 `method`、`url`、`body` 与单次请求选项 |
| `requestWithResponse(config)` | 同 `request`，另返回 `status`、标准 `Headers` 与解包前的 `body` |
| `requestNoContent(config)` | 明确约定返回 HTTP 204 的接口，返回 `void`；收到其他成功状态时归为 `contract` |

普通入口收到 204 会归为 `contract`：声明返回数据的接口不能把“无内容”当成数据。

### 单次请求选项 `RequestOptions`

只开放以下字段，按白名单映射给 axios，其他字段不会进入 axios：

| 选项 | 说明 |
| --- | --- |
| `params` | 查询参数（普通对象，可直接传入具名的参数类型） |
| `headers` | 单次请求头，优先级最高 |
| `signal` | `AbortSignal`，取消时以 `canceled` 结束 |
| `timeout` | 本次请求的超时（ms） |
| `responseType` | `'json'`（默认，严格解析）、`'text'`、`'blob'`、`'arraybuffer'` |
| `withCredentials` | 跨域请求是否携带 Cookie |
| `onUploadProgress`、`onDownloadProgress` | 进度回调（axios 原生事件）；出错时交给 `reportError`，不影响请求 |
| `silent` | 失败时不触发 `onError`（错误照常抛出） |
| `authMode` | `'session'`（默认）、`'credential'`、`'anonymous'` |
| `parse` | `(data: unknown) => T`，运行时校验并确定类型（如 Schema 的 `parse`）；抛错时归为 `contract` |

不传 `parse` 时，数据类型由调用处的泛型参数保证，客户端不做运行时校验。需要校验的接口（外部数据、容易变动的接口）建议传入 `parse`：

```ts
const user = await http.get('/user/info', { parse: UserSchema.parse });
```

### 其他导出

| 导出 | 说明 |
| --- | --- |
| `createCodeEnvelope(options?)` | 见「响应包」 |
| `HttpError`、`isHttpError(error, kind?)` | 错误类型与类型守卫（可同时判断类别） |
| `toResult(promise)` | 转为 `{ ok: true, data } \| { ok: false, error }`；只转换 `HttpError` |

## 测试：`@linwm-dev/http-client/testing`

模拟后端在 axios 适配器层截断请求，客户端的请求组装、解包与会话处理都使用真实代码：

```ts
import { createMockBackend, replyStatus } from '@linwm-dev/http-client/testing';

// 响应包按你的后端约定构造
const apiOk = (data: unknown) => ({ body: { code: 0, msg: 'success', data } });

export const backend = createMockBackend();
backend.install(); // 设为 axios 默认适配器：须在被测代码创建客户端之前执行（如 setup 文件顶层）
afterEach(() => backend.reset());

it('提交订单', async () => {
  backend.mock('POST', '/api/orders', apiOk({ id: 1 }));
  await submitOrder();
  expect(backend.lastRequest('POST', '/api/orders').body).toEqual({ sku: 'a', count: 1 });
});
```

| 导出 | 说明 |
| --- | --- |
| `createMockBackend()` | 返回 `{ adapter, mock, requests, lastRequest, unhandledRequests, reset, install }` |
| `replyStatus(status, body?)` | HTTP 错误状态 |
| `replyNetworkError()`、`replyTimeout()` | 没有收到响应、超时 |
| `createPendingReply()` | 手动完成的响应，用于验证加载中、重复提交、卸载后返回等时序 |

- `mock(method, path, reply, { once })`：`path` 是完整路径，包含 baseURL 中的路径部分（baseURL 为 `/api` 时写 `/api/orders`）；`reply` 可以是固定响应或按请求计算响应的函数。
- 未登记的请求以程序错误失败，不会到达任何真实主机；漏桩的接口会立刻暴露。
- 也可以不安装为默认适配器，直接把 `backend.adapter` 传给 `createHttpClient` 的 `adapter` 选项。

## 安全约束

- `baseURL` 只接受 http(s) 绝对地址或以单个 `/` 开头的同源路径；相对路径、协议相对地址（`//host`）、含反斜杠或账号密码的地址在创建时报错，报错信息不回显输入。
- axios 的 `allowAbsoluteUrls` 被关闭：调用方传入 `https://other.example/x` 也会拼接到 baseURL 之下。
- 注入凭证前再次校验实际请求地址的源，不一致时请求不发出。

## 运行环境

- **浏览器**：主要使用场景。产物为 ES2020 语法的 ESM，更旧的环境由使用方的打包工具（如 `@vitejs/plugin-legacy`）转译。
- **Node.js 18+**：可以使用，但 `baseURL` 只能是绝对地址（没有页面地址可供补全）；默认的 `reportError` 会在 Node.js 中触发 `uncaughtException`，请传入自己的记录函数。
- 只提供 ESM，不提供 CommonJS 产物。TypeScript 项目的 `moduleResolution` 需为 `bundler`、`node16` 或 `nodenext`（Vite 等现代模板的默认值即可）；旧的 `node` / `node10` 无法解析 `exports`。

## 设计取舍

| 决定 | 原因 |
| --- | --- |
| 单次请求选项按白名单映射 | 调用方误传的 axios 选项（如 `auth`、`baseURL`）不会悄悄生效 |
| 错误按错误码与状态码归类，不匹配文字 | 文字会随 axios 版本、浏览器与语言变化 |
| 会话快照记在每个请求的配置上 | 并发请求互不干扰；失败处理按“发出时”的会话判断，而不是“返回时” |
| 不扩展 axios 的全局类型 | 不改动使用方整个应用的 axios 类型 |
| 不内置加载提示、重试、缓存 | 属于界面与业务策略，由应用在客户端之上实现 |
| axios 作为 peer 依赖 | 与应用共用同一份 axios，避免重复打包与版本分叉 |

## 本仓库开发

需要 Node.js（版本见 `.nvmrc`）与 pnpm（版本见 `package.json` 的 `packageManager`）。

```sh
pnpm install
pnpm check          # lint、类型检查、带覆盖率门槛的单元测试、构建与发布内容校验
```

| 命令 | 说明 |
| --- | --- |
| `pnpm lint` / `pnpm lint:fix` | ESLint 与 Prettier |
| `pnpm type-check` | 类型检查（源码、测试与配置文件） |
| `pnpm test` / `pnpm test:coverage` | 单元测试 / 带覆盖率门槛 |
| `pnpm build` | 编译到 `dist/`（ESM、类型声明与映射） |
| `pnpm lint:package` | 用 publint 与 Are the Types Wrong 校验发布内容 |

## 发布

1. 每个影响发布内容的改动附一条 changeset：`pnpm changeset`；
2. 发布前执行 `pnpm version-packages`，根据 changeset 更新版本号与 `CHANGELOG.md`，提交；
3. 执行 `pnpm release`（完整检查通过后执行 `changeset publish`）。

## 许可证

[MIT](LICENSE)
