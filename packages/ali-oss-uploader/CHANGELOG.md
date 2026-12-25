# @linwm/ali-oss-uploader

## 0.1.1

### Patch Changes

- d558230: 修复长时间分片上传中途因凭证过期失败：
  
  - 分片上传的每个请求前都检查凭证，到期前及时换新；此前 SDK 每 5 分钟才取一次，有效期较短的凭证会在两次之间过期；
  - 分片上传被拒（403）时换新凭证重试一次，从已完成的分片继续，与简单上传一致；
  - 分片上传途中 `getCredentials` 失败时原样抛出它的异常，不再变成 SDK 复制的错误，也不再被误归为 OSS 拒绝。
  
  使用方无需改动。此前为避免凭证过期而调大 `renewBeforeExpiry`，或在外层对分片上传的 403 自行重试的，可以移除。

## 0.1.0

首个版本：浏览器直传阿里云 OSS。

- `createOssUploader`：STS 凭证缓存（并发共享申请、到期前换新）、V4 预签名简单上传（进度与取消）、403 时换新凭证重试一次、超过阈值自动分片上传（失败或取消后尽力清理分片）、SDK 按需加载；
- `createUploadSession`：表单编辑中「选择即上传」的会话，结束时删除没有被引用的文件；
- `OssUploadError`、`isOssUploadError`：5 类错误，带 OSS 错误码与请求 ID；
- `toObjectKey`、`toObjectUrl`、`getFileExtension`、`xhrTransport`。
