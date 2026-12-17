/**
 * 上传失败的类别。调用方按类别处理（如取消时不提示、网络错误时提示重试），不解析错误文字。
 *
 * 使用方传入的函数（获取凭证、上传会话中的上传与删除）抛出的异常原样传出，不转换为 OssUploadError：
 * 它们来自应用自己的请求层，应用已有自己的错误类型与处理方式。
 */
export type OssUploadErrorKind =
  | 'canceled' // 调用方通过 AbortSignal 取消，或上传会话已经结束
  | 'timeout' // 传输超时
  | 'network' // 没有收到响应：无法连接、连接中断，或 SDK 加载失败
  | 'http' // OSS 返回错误状态（签名被拒、权限不足、对象已存在等），详见 status 与 code
  | 'credentials'; // 获取到的 STS 凭证不可用：缺少字段、到期时间无法识别或已经过期

export interface OssUploadErrorDetail {
  /** OSS 返回的 HTTP 状态码 */
  readonly status?: number;
  /** OSS 的错误码，如 `AccessDenied`、`SignatureDoesNotMatch`、`FileAlreadyExists` */
  readonly code?: string;
  /** OSS 的请求 ID（`x-oss-request-id`），向阿里云排查问题时使用 */
  readonly requestId?: string;
}

/** 上传失败时抛出的错误；原始异常保存在 cause 中 */
export class OssUploadError extends Error {
  override readonly name = 'OssUploadError';
  readonly kind: OssUploadErrorKind;
  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly requestId: string | undefined;
  declare readonly cause: unknown;

  constructor(
    kind: OssUploadErrorKind,
    message: string,
    detail: OssUploadErrorDetail = {},
    options?: { readonly cause?: unknown },
  ) {
    super(message);
    // ES2020 不提供 ErrorOptions；cause 保持不可枚举，避免日志序列化时遍历 SDK 的请求配置（其中有凭证）
    Object.defineProperty(this, 'cause', {
      value: options?.cause,
      writable: true,
      configurable: true,
    });
    this.kind = kind;
    this.status = detail.status;
    this.code = detail.code;
    this.requestId = detail.requestId;
  }
}

/** 类型守卫，可同时判断类别 */
export const isOssUploadError = (
  error: unknown,
  kind?: OssUploadErrorKind,
): error is OssUploadError =>
  error instanceof OssUploadError && (kind === undefined || error.kind === kind);

export const createCanceledError = () => new OssUploadError('canceled', 'OSS upload canceled');

export const throwIfAborted = (signal: AbortSignal | undefined) => {
  if (signal?.aborted) throw createCanceledError();
};

/**
 * 让等待可被取消：signal 先触发时立即以 canceled 结束，不等原 Promise 完成。
 *
 * 用于等待共享的操作（如多个上传共用的一次凭证申请）：一个调用方取消不应中止其他调用方等待的申请，
 * 所以不把 signal 传给操作本身，只放弃自己的等待。
 */
export const abortable = <T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> => {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createCanceledError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createCanceledError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    // 原 Promise 结束后移除监听，再原样传出它的结果或异常（已取消时这里的 resolve / reject 不再生效）
    promise
      .finally(() => {
        signal.removeEventListener('abort', onAbort);
      })
      .then(resolve, reject);
  });
};
