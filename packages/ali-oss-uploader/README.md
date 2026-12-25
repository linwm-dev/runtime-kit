# @linwm/ali-oss-uploader

浏览器直传阿里云 OSS：文件用 STS 临时凭证从浏览器直接上传到 OSS，不经过应用服务器。在 [ali-oss](https://github.com/ali-sdk/ali-oss) 之上收拢每个项目都要重复处理的几件事：

- **凭证缓存**：STS 凭证在多次上传之间复用，到期前自动换新；并发上传共享同一次申请，申请失败不缓存；
- **进度与取消**：简单上传用 V4 预签名地址 + XMLHttpRequest，支持上传进度与 `AbortSignal` 取消（SDK 的 `put` 在浏览器中两者都不支持）；
- **自动重试**：签名被拒（403，多为凭证在服务端提前失效）时换新凭证重试一次，分片上传从已完成的分片继续；
- **大文件分片**：超过阈值的文件自动使用分片上传，长时间上传中自动换新凭证，失败或取消后尽力清理已上传的分片；
- **错误归类**：失败统一为 5 个类别（`OssUploadErrorKind`），带 OSS 的错误码与请求 ID；
- **防孤儿文件**：上传会话在「选择即上传、保存或取消时再清理」的表单编辑中，删除最终没有被引用的文件；
- **按需加载**：ali-oss SDK 在首次上传时才动态加载，不随页面加载。

不包含任何业务约定：凭证从哪里来、对象键怎样分配、文件怎样删除，都由使用方以函数形式提供。

## 安装

```sh
pnpm add @linwm/ali-oss-uploader ali-oss
```

`ali-oss` 是 peer 依赖（`^6.23.0`），由使用方安装。不需要安装 `@types/ali-oss`：本包公开的类型不引用它。

## 快速开始

```ts
import { createOssUploader, isOssUploadError } from '@linwm/ali-oss-uploader';

export const uploader = createOssUploader({
  // 申请 STS 临时凭证（请求自己的后端），字段映射为 StsCredentials
  getCredentials: async () => {
    const sts = await api.getStsToken();
    return {
      accessKeyId: sts.accessKeyId,
      accessKeySecret: sts.accessKeySecret,
      securityToken: sts.securityToken,
      expiration: sts.expiration, // 毫秒或秒级时间戳、ISO 字符串均可
      region: sts.regionId, // cn-hangzhou 或 oss-cn-hangzhou
      bucket: sts.bucket,
    };
  },
  baseURL: 'https://cdn.example.com', // 可选：访问域名，默认为 Bucket 的外网域名
});

const controller = new AbortController();
try {
  const { key, url } = await uploader.upload(file, {
    key: `avatars/${crypto.randomUUID()}.png`, // 或由后端分配
    signal: controller.signal,
    onProgress: ({ percent }) => (progress.value = percent),
  });
  form.avatar = url;
} catch (error) {
  if (isOssUploadError(error, 'canceled')) return; // 主动取消不提示
  toast.error('上传失败');
}
```

## 接入前的准备

### STS 凭证

凭证由使用方的后端调用 STS `AssumeRole` 签发，前端不持有长期密钥。角色的权限策略至少需要：

| 操作 | 用途 |
| --- | --- |
| `oss:PutObject` | 简单上传，以及分片上传的初始化、上传分片与合并 |
| `oss:AbortMultipartUpload` | 可选：分片上传失败或取消后清理已上传的分片 |

建议把 `Resource` 限制在允许上传的目录（如 `acs:oss:*:*:bucket/uploads/*`），并为 Bucket 配置生命周期规则，定期清理未完成的分片上传。删除文件建议经后端完成，前端凭证只给写权限。

### Bucket 跨域（CORS）

浏览器直传需要在 Bucket 上配置跨域规则：

| 项 | 值 |
| --- | --- |
| 来源（AllowedOrigin） | 应用的域名，如 `https://app.example.com` |
| 允许 Methods | `PUT`、`POST`、`GET`（分片上传使用 POST 与 PUT） |
| 允许 Headers | `*` |
| 暴露 Headers | `ETag`、`x-oss-request-id`（分片上传依赖 ETag） |

## API

### `createOssUploader(options): OssUploader`

| 选项 | 类型 | 说明 |
| --- | --- | --- |
| `getCredentials` | `() => Promise<StsCredentials>` | 必填。申请 STS 凭证；抛出的异常原样传给 `upload` 的调用方 |
| `baseURL` | `string` | 访问域名（可带路径前缀），用于生成结果中的 `url`；默认 `https://{bucket}.{region}.aliyuncs.com` |
| `multipartThreshold` | `number` | 超过这个大小（字节）使用分片上传，默认 100 MiB；`Infinity` 表示始终简单上传 |
| `partSize` | `number` | 分片大小（字节），默认由 SDK 决定 |
| `parallel` | `number` | 分片并行数，默认由 SDK 决定（5） |
| `timeout` | `number` | 单次请求超时（ms）：简单上传为整个文件，分片上传为每个分片；默认 `0` 不限 |
| `renewBeforeExpiry` | `number` | 凭证到期前多久换新（ms），默认 `60000`。应明显小于凭证的有效期，否则凭证不会被缓存，每次上传、每个分片都会重新申请 |
| `transport` | `OssTransport` | 简单上传的传输函数，默认 `xhrTransport` |
| `reportError` | `(error: unknown) => void` | 接收 `onProgress` 自身的异常，默认在微任务中重新抛出 |

`StsCredentials`：

| 字段 | 说明 |
| --- | --- |
| `accessKeyId`、`accessKeySecret`、`securityToken` | STS 返回的临时凭证 |
| `expiration` | 到期时间：毫秒时间戳、秒级时间戳、ISO 8601 字符串（STS 原样返回的 `Expiration`）或 `Date` |
| `region` | Bucket 所在地域，`cn-hangzhou` 或 `oss-cn-hangzhou` |
| `bucket` | Bucket 名称 |

上传器方法：

| 方法 | 说明 |
| --- | --- |
| `upload(file, options)` | 上传 `Blob` / `File`，返回 `{ key, url }` |
| `invalidateCredentials()` | 丢弃缓存的凭证，下次上传重新申请（如切换账号后） |

### 上传选项 `UploadOptions`

| 选项 | 说明 |
| --- | --- |
| `key` | 必填。对象键，如 `images/2026/a.png`；前导 `/` 会被去掉；为空、以 `\` 开头或超过 1023 字节时抛出 `TypeError` |
| `contentType` | 内容类型；默认取文件的 `type`，没有时为 `application/octet-stream` |
| `headers` | 其他请求头，如 `Cache-Control`、`Content-Disposition`、`x-oss-forbid-overwrite`（禁止覆盖同名对象）；名称不区分大小写 |
| `metadata` | 自定义元数据，写入为 `x-oss-meta-{name}`（名称转为小写） |
| `signal` | `AbortSignal`；任一阶段取消都以 `canceled` 结束 |
| `onProgress` | `({ loaded, total, percent }) => void`；`percent` 为 0–100 的整数，完成时才为 100 |

请求头与元数据的值需为 ASCII 字符（HTTP 请求头的限制），中文等内容请先用 `encodeURIComponent` 编码。

### 错误

上传失败抛出 `OssUploadError`，`kind` 为以下之一：

| kind | 含义 |
| --- | --- |
| `canceled` | 调用方通过 `AbortSignal` 取消，或上传会话已经结束 |
| `timeout` | 传输超时 |
| `network` | 没有收到响应：无法连接、连接中断，或 SDK 分包加载失败 |
| `http` | OSS 返回错误状态；`status`、`code`（如 `AccessDenied`、`FileAlreadyExists`）与 `requestId` 说明原因 |
| `credentials` | `getCredentials` 返回的凭证不可用：缺少字段、到期时间无法识别或已经过期 |

`getCredentials`、上传会话中 `upload` 与 `remove` 等使用方函数抛出的异常**原样传出**，不转换为 `OssUploadError`：它们来自应用自己的请求层，应用已有自己的错误类型。对象键不合法属于调用错误，抛出 `TypeError`。

`isOssUploadError(error, kind?)` 是类型守卫，可同时判断类别。`cause` 保存原始异常，不可枚举，日志序列化时不会带出 SDK 的请求配置。

### 工具函数

| 导出 | 说明 |
| --- | --- |
| `toObjectKey(reference)` | 访问地址或对象键 → 对象键。http(s) 地址取路径并解码（CDN 与源站域名得到同一个键）；不带协议的值视为对象键；其他协议或无法解析时返回 `undefined` |
| `toObjectUrl(baseURL, key)` | 访问域名 + 对象键 → 访问地址；键按段编码，可由 `toObjectKey` 换算回来 |
| `getFileExtension(fileName)` | 扩展名（带点、小写），如 `.png`；没有扩展名时为空串。常用于向后端申请上传位置 |

## 上传会话：避免孤儿文件

表单中「选择文件后立即上传」很常见，但文件在用户保存前就已经上传：换了文件、取消编辑或关闭页面，这些文件不会被业务数据引用，长期留在 OSS 上。上传会话记录本轮编辑中上传与换下的文件，在结束时删除不再被引用的那些。

```ts
import { createUploadSession, getFileExtension, toObjectKey } from '@linwm/ali-oss-uploader';
import type { UploadProgress } from '@linwm/ali-oss-uploader';

const session = createUploadSession({
  // 第一个参数是会话提供的 signal，其余参数由 session.upload 原样传入；返回保存到业务数据中的引用
  upload: async (signal, file: File, onProgress?: (progress: UploadProgress) => void) => {
    const target = await api.getUploadTarget({ ext: getFileExtension(file.name) }, { signal });
    const { url } = await uploader.upload(file, { key: target.key, signal, onProgress });
    return url;
  },
  // 删除不再被引用的文件（经后端）；失败不影响业务结果
  remove: async url => {
    const key = toObjectKey(url);
    if (key) await api.deleteObject({ key });
  },
  onRemoveError: (error, url) => {
    logger.warn('清理未引用的文件失败', url, error);
  },
});

// Vue：组件卸载时结束会话；React 在 effect 的清理函数中调用
onScopeDispose(session.discard);

form.cover = await session.upload(file, onProgress); // 选择文件后立即上传
session.release(oldCover); // 编辑中换下文件
session.commit([form.cover]); // 保存成功后；取消编辑时 session.discard()
```

| 方法 | 说明 |
| --- | --- |
| `upload(...args)` | 上传并登记为本轮的文件。本轮结束后才传完的文件立即删除，并以 `canceled` 结束 |
| `release(reference)` | 换下一个文件：本轮上传的立即删除；之前已保存的等 `commit` 时再删，取消编辑则保留 |
| `cancelUploads()` | 中止进行中的上传，会话继续 |
| `commit(saved?)` | 保存成功后调用：删除换下的已保存文件，以及本轮上传但没有保存的文件 |
| `discard()` | 未保存就结束：中止进行中的上传，删除本轮上传的文件，已保存的文件不动 |

`commit` 与 `discard` 之后会话可以继续使用。会话与框架无关，也不限于本包的上传器：`upload` 可以是任何返回引用的上传过程。

## 运行环境

- **浏览器**：主要使用场景。产物为 ES2020 语法的 ESM；ali-oss 通过动态 `import()` 加载，打包工具（Vite、webpack 等）会把它拆为独立的分包。
- **其他环境**：没有 `XMLHttpRequest` 的环境（如 Node.js、小程序）需要通过 `transport` 选项提供自己的传输函数；分片上传使用 ali-oss 自身的实现。
- 只提供 ESM。TypeScript 项目的 `moduleResolution` 需为 `bundler`、`node16` 或 `nodenext`。

## 设计取舍

| 决定 | 原因 |
| --- | --- |
| SDK 只用于签名与分片上传，简单上传用 XMLHttpRequest | SDK 的 `put` 在浏览器中不报告进度、不能单独取消；fetch 不支持上传进度 |
| SDK 首次使用时才加载，失败不缓存 | 浏览器端 SDK 体积较大，不应随页面加载；断网恢复后可以重新加载 |
| 凭证、对象键、删除都由使用方提供 | 这些是各项目后端的约定；上传器不依赖任何请求库 |
| 分片上传的每个请求前都从缓存取凭证 | SDK 默认每 5 分钟才取一次，取到的凭证可能在下次取之前过期，使长时间上传中途失败 |
| 只在 403 时换新凭证重试一次 | 网络错误、超时不自动重试：文件体积大，重试交给用户操作 |
| 每次分片上传使用独立的 SDK 客户端 | SDK 的 `cancel` 作用于整个客户端，共用会误取消其他上传 |
| 签名有效期不超过 15 分钟，且不超过凭证剩余时间 | 签名后立即上传，OSS 只在收到请求时校验有效期 |
| 使用方函数的异常原样传出 | 应用已有自己的错误类型与提示方式，不在中间多包一层 |

## 参与开发

本包位于 [runtime-kit](https://github.com/linwm-dev/runtime-kit) 仓库的 `packages/ali-oss-uploader` 目录，开发、测试与发布流程见仓库根目录的 README。

单元测试用替身代替 ali-oss 与 XMLHttpRequest，不访问真实的 OSS。真实环境中的跨域配置、STS 权限、签名与分片上传需要在目标 Bucket 上验收。

## 许可证

[MIT](LICENSE)
