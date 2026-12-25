/**
 * OSS 直传：用 STS 临时凭证把文件从浏览器直接上传到 OSS，不经过应用服务器。
 *
 * 两种传输方式按文件大小选择：
 * - 简单上传（默认）：SDK 生成 V4 预签名 PUT 地址，由传输函数（默认 XMLHttpRequest）上传，支持进度与取消。
 *   不用 SDK 的 put，是因为它在浏览器中既不报告进度，也不能取消单个请求；
 * - 分片上传（超过 multipartThreshold）：使用 SDK 的 multipartUpload，并行上传分片，长时间上传中自动换新凭证；
 *   失败或取消后尽力中止这次分片上传，清理已上传的分片。
 *
 * 两种方式被拒（403）时都换新凭证重试一次，分片上传从已完成的分片继续。
 */
import { createReporter } from './callbacks.ts';
import { createCredentialCache } from './credentials.ts';
import { OssUploadError, abortable, throwIfAborted } from './errors.ts';
import { normalizeObjectKey, toObjectUrl } from './objectKey.ts';
import { getSigner, loadSdk, toClientOptions } from './sdk.ts';
import { xhrTransport } from './transport.ts';

import type { ErrorReporter } from './callbacks.ts';
import type { ResolvedCredentials, StsCredentials } from './credentials.ts';
import type { OssCheckpoint, OssClient } from './sdk.ts';
import type { OssTransport, TransportResponse } from './transport.ts';

export interface OssUploaderOptions {
  /**
   * 申请 STS 临时凭证（通常请求自己的后端）。凭证会被缓存，到期前自动重新申请；
   * 并发上传共享同一次申请。抛出的异常原样传给 upload 的调用方。
   */
  readonly getCredentials: () => Promise<StsCredentials>;
  /**
   * 访问域名，用于生成上传结果中的 `url`，如 CDN 域名 `https://cdn.example.com`。
   * 默认使用 Bucket 的外网域名 `https://{bucket}.{region}.aliyuncs.com`。
   */
  readonly baseURL?: string;
  /** 超过这个大小（字节）的文件使用分片上传，默认 100 MiB；传 `Infinity` 始终使用简单上传 */
  readonly multipartThreshold?: number;
  /** 分片大小（字节），默认由 SDK 决定 */
  readonly partSize?: number;
  /** 分片并行数，默认由 SDK 决定（5） */
  readonly parallel?: number;
  /** 单次请求的超时（ms）：简单上传为整个文件，分片上传为每个分片。默认 0，不限 */
  readonly timeout?: number;
  /**
   * 凭证到期前多久换新（ms），默认 60 秒。应明显小于凭证的有效期，否则申请到的凭证不会被缓存，
   * 每次上传、每个分片都会重新申请
   */
  readonly renewBeforeExpiry?: number;
  /** 简单上传的传输函数，默认使用 XMLHttpRequest；在没有 XMLHttpRequest 的环境中提供 */
  readonly transport?: OssTransport;
  /** 接收回调（onProgress）自身的异常，默认在微任务中重新抛出 */
  readonly reportError?: ErrorReporter;
}

export interface UploadProgress {
  /** 已上传的字节数 */
  readonly loaded: number;
  /** 文件总字节数 */
  readonly total: number;
  /** 0 到 100 的整数，上传完成时才为 100 */
  readonly percent: number;
}

export interface UploadOptions {
  /** 对象键，如 `images/2026/a.png`；前导 `/` 会被去掉 */
  readonly key: string;
  /** 内容类型，默认取文件的 type，没有时为 `application/octet-stream` */
  readonly contentType?: string;
  /**
   * 其他请求头，如 `Cache-Control`、`Content-Disposition`、`x-oss-forbid-overwrite`、`x-oss-object-acl`。
   * 名称不区分大小写；`x-oss-*` 参与签名。值需为 ASCII 字符，非 ASCII 内容请先编码。
   */
  readonly headers?: Readonly<Record<string, string>>;
  /** 自定义元数据，以 `x-oss-meta-{name}` 请求头写入对象（名称转为小写；值需为 ASCII 字符） */
  readonly metadata?: Readonly<Record<string, string>>;
  /** 取消上传：任一阶段取消都以 kind 为 `canceled` 的 OssUploadError 结束 */
  readonly signal?: AbortSignal;
  /** 上传进度；出错时交给 reportError，不影响上传 */
  readonly onProgress?: (progress: UploadProgress) => void;
}

export interface UploadResult {
  /** 对象键（规范化后），删除等操作使用 */
  readonly key: string;
  /** 访问地址：访问域名 + 对象键 */
  readonly url: string;
}

export interface OssUploader {
  /**
   * 上传文件。
   *
   * @throws {OssUploadError} 传输失败、OSS 拒绝、凭证不可用或被取消
   * @throws {TypeError} 对象键不合法
   * @throws getCredentials 自身的异常（原样传出）
   */
  upload(file: Blob, options: UploadOptions): Promise<UploadResult>;
  /** 丢弃缓存的凭证，下次上传重新申请（如用户切换账号后） */
  invalidateCredentials(): void;
}

const DEFAULT_MULTIPART_THRESHOLD = 100 * 1024 * 1024;
const DEFAULT_RENEW_BEFORE_EXPIRY = 60_000;
const DEFAULT_CONTENT_TYPE = 'application/octet-stream';
/** 预签名地址的最长有效期（秒）：签名后立即上传，OSS 只在收到请求时校验有效期 */
const MAX_SIGNATURE_LIFETIME = 15 * 60;
/** 按凭证剩余时间截断签名有效期时预留的余量（秒） */
const SIGNATURE_SAFETY_MARGIN = 5;
/** 签名被拒（多为凭证在服务端提前失效）时，换新凭证后重试一次 */
const SIGNATURE_REJECTED_STATUS = 403;

const isRecord = (value: unknown): value is Partial<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

const readXmlTag = (xml: string, tag: string) =>
  new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)?.[1] || undefined;

/** OSS 的错误响应体是 XML：`<Error><Code>…</Code><Message>…</Message><RequestId>…</RequestId></Error>` */
const toResponseError = (response: TransportResponse) => {
  const code = readXmlTag(response.body, 'Code');
  return new OssUploadError(
    'http',
    `OSS rejected the upload with status ${response.status}${code ? ` (${code})` : ''}`,
    {
      status: response.status,
      code,
      requestId: response.getHeader('x-oss-request-id') ?? readXmlTag(response.body, 'RequestId'),
    },
  );
};

/**
 * SDK（分片上传）的异常归类。SDK 的异常带数字 status：收到响应时为 HTTP 状态码，没有收到响应时为
 * 0 或负数；取消时抛出 name 为 `cancel` 的普通对象。没有 status 的异常不是请求失败，原样传出。
 */
const toSdkError = (error: unknown, signal: AbortSignal | undefined): unknown => {
  if (error instanceof OssUploadError) return error;
  if (signal?.aborted || (isRecord(error) && error.name === 'cancel')) {
    return new OssUploadError('canceled', 'OSS upload canceled', {}, { cause: error });
  }
  if (!isRecord(error) || typeof error.status !== 'number') return error;
  const detail = {
    status: error.status >= 100 ? error.status : undefined,
    code: typeof error.code === 'string' ? error.code : undefined,
    requestId: typeof error.requestId === 'string' ? error.requestId : undefined,
  };
  if (detail.status) {
    return new OssUploadError(
      'http',
      `OSS rejected the upload with status ${detail.status}${detail.code ? ` (${detail.code})` : ''}`,
      detail,
      { cause: error },
    );
  }
  const isTimeout = /timeout/i.test(`${String(error.name)} ${detail.code ?? ''}`);
  return isTimeout
    ? new OssUploadError('timeout', 'OSS upload timed out', detail, { cause: error })
    : new OssUploadError('network', 'Network error while uploading to OSS', detail, {
        cause: error,
      });
};

/** SDK 的异常是否为签名被拒 */
const isSignatureRejected = (error: unknown) =>
  isRecord(error) && error.status === SIGNATURE_REJECTED_STATUS;

/** 合并请求头：名称统一为小写，避免大小写不同的同名请求头同时出现、签名与发送不一致 */
const buildHeaders = (file: Blob, options: UploadOptions): Record<string, string> => {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    headers[name.toLowerCase()] = value;
  }
  headers['content-type'] =
    options.contentType || headers['content-type'] || file.type || DEFAULT_CONTENT_TYPE;
  for (const [name, value] of Object.entries(options.metadata ?? {})) {
    headers[`x-oss-meta-${name.toLowerCase()}`] = value;
  }
  return headers;
};

/** 进度通知：限制在 [0, total]，完成前不报 100；回调出错交给 report */
const createProgressNotifier = (
  onProgress: UploadOptions['onProgress'],
  total: number,
  report: ErrorReporter,
) => {
  let lastLoaded = -1;
  return (loaded: number) => {
    const clamped = Math.min(Math.max(Math.round(loaded), 0), total);
    if (!onProgress || clamped === lastLoaded) return;
    lastLoaded = clamped;
    const percent = total > 0 ? Math.floor((clamped / total) * 100) : 100;
    try {
      onProgress({ loaded: clamped, total, percent });
    } catch (error) {
      report(error);
    }
  };
};

export const createOssUploader = (options: OssUploaderOptions): OssUploader => {
  const {
    getCredentials,
    baseURL,
    multipartThreshold = DEFAULT_MULTIPART_THRESHOLD,
    partSize,
    parallel,
    timeout = 0,
    renewBeforeExpiry = DEFAULT_RENEW_BEFORE_EXPIRY,
    transport = xhrTransport,
  } = options;
  const report = createReporter(options.reportError);
  const credentialCache = createCredentialCache({ fetch: getCredentials, renewBeforeExpiry });

  const toUrl = (key: string, credentials: ResolvedCredentials) =>
    toObjectUrl(baseURL ?? `https://${credentials.bucket}.${credentials.region}.aliyuncs.com`, key);

  /** 签名有效期（秒）：不超过凭证剩余时间 */
  const getSignatureLifetime = (credentials: ResolvedCredentials) => {
    const remaining = Math.floor((credentials.expiresAt - Date.now()) / 1000);
    return Math.max(1, Math.min(MAX_SIGNATURE_LIFETIME, remaining - SIGNATURE_SAFETY_MARGIN));
  };

  const putObject = async (
    file: Blob,
    key: string,
    headers: Readonly<Record<string, string>>,
    signal: AbortSignal | undefined,
    notify: (loaded: number) => void,
  ) => {
    const attempt = async () => {
      const credentials = await abortable(credentialCache.get(), signal);
      const signer = await abortable(getSigner(credentials), signal);
      const url = await signer.signatureUrlV4(
        'PUT',
        getSignatureLifetime(credentials),
        { headers },
        key,
      );
      throwIfAborted(signal);
      const response = await transport({
        method: 'PUT',
        url,
        headers,
        body: file,
        timeout,
        signal,
        onUploadProgress: notify,
      });
      return { response, credentials };
    };

    let result = await attempt();
    if (result.response.status === SIGNATURE_REJECTED_STATUS) {
      credentialCache.invalidate();
      result = await attempt();
    }
    const { response, credentials } = result;
    if (response.status < 200 || response.status >= 300) throw toResponseError(response);
    return credentials;
  };

  const multipartUpload = async (
    file: Blob,
    key: string,
    headers: Readonly<Record<string, string>>,
    signal: AbortSignal | undefined,
    notify: (loaded: number) => void,
  ) => {
    const credentials = await abortable(credentialCache.get(), signal);
    const Client = await abortable(loadSdk(), signal);
    /** 上传途中换新凭证失败的原因。SDK 会把分片中的异常复制为新的 Error，这里保留原始异常 */
    let renewalFailure: { readonly error: unknown } | undefined;
    // 每次分片上传使用独立的客户端：SDK 的 cancel 作用于整个客户端，共用会误取消其他上传
    const client: OssClient = new Client({
      ...toClientOptions(credentials),
      ...(timeout > 0 ? { timeout } : {}),
      // SDK 默认每 5 分钟才取一次凭证，期间凭证可能已经过期。设为 0 后每个请求前都来取，
      // 何时换新只由缓存决定；缓存仍有效时直接返回，不会增加申请次数
      refreshSTSTokenInterval: 0,
      refreshSTSToken: async () => {
        try {
          const next = await credentialCache.get();
          return {
            accessKeyId: next.accessKeyId,
            accessKeySecret: next.accessKeySecret,
            stsToken: next.securityToken,
          };
        } catch (error) {
          renewalFailure = { error };
          throw error;
        }
      },
    });

    const { 'content-type': mime, ...otherHeaders } = headers;
    /** SDK 的断点：初始化成功后才有，SDK 每传完一个分片就地更新它 */
    let checkpoint: OssCheckpoint | undefined;
    const attempt = () => {
      // SDK 开始上传时会清除取消标记，所以必须在调用前同步检查，否则会丢失两次尝试之间的取消
      throwIfAborted(signal);
      return client.multipartUpload(key, file, {
        mime,
        headers: { ...otherHeaders },
        ...(partSize ? { partSize } : {}),
        ...(parallel ? { parallel } : {}),
        ...(checkpoint ? { checkpoint } : {}),
        progress: (ratio: number, current?: OssCheckpoint | null) => {
          checkpoint ??= current ?? undefined;
          notify(ratio * file.size);
        },
      });
    };

    const cancel = () => {
      client.cancel();
    };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      try {
        await attempt();
      } catch (error) {
        // 换新凭证失败的异常可能也带有 403（来自使用方的接口），不是 OSS 拒绝，不重试
        if (signal?.aborted || renewalFailure || !isSignatureRejected(error)) throw error;
        credentialCache.invalidate();
        // 先取到新凭证再继续：申请失败时直接抛出原始异常，等待期间也可以取消
        await abortable(credentialCache.get(), signal);
        await attempt();
      }
    } catch (error) {
      // 尽力中止这次分片上传，清理已上传的分片；失败（如凭证没有 AbortMultipartUpload 权限）时忽略，
      // 残留的分片由 Bucket 的生命周期规则清理
      if (checkpoint) {
        client.abortMultipartUpload(key, checkpoint.uploadId).catch(() => undefined);
      }
      if (renewalFailure && !signal?.aborted) throw renewalFailure.error;
      throw toSdkError(error, signal);
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
    return credentials;
  };

  const upload = async (file: Blob, uploadOptions: UploadOptions): Promise<UploadResult> => {
    const key = normalizeObjectKey(uploadOptions.key);
    const { signal } = uploadOptions;
    throwIfAborted(signal);
    const headers = buildHeaders(file, uploadOptions);
    const notify = createProgressNotifier(uploadOptions.onProgress, file.size, report);

    const transfer = file.size > multipartThreshold ? multipartUpload : putObject;
    const credentials = await transfer(file, key, headers, signal, notify);
    // 传输已完成；完成后才得知取消的，文件已经写入，仍按成功返回，由调用方决定是否删除
    notify(file.size);
    return { key, url: toUrl(key, credentials) };
  };

  return {
    upload,
    invalidateCredentials: () => {
      credentialCache.invalidate();
    },
  };
};
