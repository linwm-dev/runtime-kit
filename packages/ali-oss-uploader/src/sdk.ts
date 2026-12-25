/**
 * ali-oss SDK 的加载与客户端创建。
 *
 * SDK 在浏览器端是单个预打包文件（压缩后约 660KB），这里在首次签名或分片上传时才动态加载，
 * 不随页面加载；加载失败不缓存，下次调用重新加载（如断网后恢复、版本更新后旧分包已下线）。
 *
 * 本文件的类型只在包内部使用，公开的类型声明不引用 ali-oss 的类型，使用方不需要安装 @types/ali-oss。
 */
import { OssUploadError } from './errors.ts';

import type OSS from 'ali-oss';
import type { ResolvedCredentials } from './credentials.ts';

export type OssClient = OSS;
export type OssCheckpoint = OSS.Checkpoint;
type OssClientConstructor = typeof OSS;

let sdk: Promise<OssClientConstructor> | undefined;

/**
 * 加载 SDK。
 *
 * @throws {OssUploadError} kind 为 `network`：分包加载失败
 */
export const loadSdk = (): Promise<OssClientConstructor> => {
  sdk ??= import('ali-oss').then(
    module => module.default,
    (error: unknown) => {
      sdk = undefined;
      throw new OssUploadError('network', 'Failed to load the ali-oss SDK', {}, { cause: error });
    },
  );
  return sdk;
};

/** 创建客户端的公共配置：凭证、地域、Bucket，始终使用 https（http 地址在 https 页面中会被当作混合内容拦截） */
export const toClientOptions = (credentials: ResolvedCredentials): OSS.Options => ({
  region: credentials.region,
  bucket: credentials.bucket,
  accessKeyId: credentials.accessKeyId,
  accessKeySecret: credentials.accessKeySecret,
  stsToken: credentials.securityToken,
  secure: true,
});

/** 签名用的客户端：同一份凭证复用同一个实例，凭证换新后旧实例随旧凭证一起被回收 */
const signers = new WeakMap<ResolvedCredentials, OssClient>();

export const getSigner = async (credentials: ResolvedCredentials): Promise<OssClient> => {
  const Client = await loadSdk();
  let client = signers.get(credentials);
  if (!client) {
    client = new Client(toClientOptions(credentials));
    signers.set(credentials, client);
  }
  return client;
};
