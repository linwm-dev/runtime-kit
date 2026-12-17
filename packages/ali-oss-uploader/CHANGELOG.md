# @linwm-dev/ali-oss-uploader

## 0.1.0

首个版本：浏览器直传阿里云 OSS。

- `createOssUploader`：STS 凭证缓存（并发共享申请、到期前换新）、V4 预签名简单上传（进度与取消）、403 时换新凭证重试一次、超过阈值自动分片上传（失败或取消后尽力清理分片）、SDK 按需加载；
- `createUploadSession`：表单编辑中「选择即上传」的会话，结束时删除没有被引用的文件；
- `OssUploadError`、`isOssUploadError`：5 类错误，带 OSS 错误码与请求 ID；
- `toObjectKey`、`toObjectUrl`、`getFileExtension`、`xhrTransport`。
