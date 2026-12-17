import axios from 'axios';

/**
 * 请求失败的类别。调用方与全局提示按类别处理，不解析错误文字。
 * 不属于这些类别的异常（配置错误、程序缺陷）不会转换为 HttpError，而是原样抛出。
 */
export type HttpErrorKind =
  | 'business' // 响应包表示业务失败
  | 'unauthorized' // 认证失败：HTTP 401，或响应包中约定的失效业务码
  | 'http' // 其他 HTTP 错误状态
  | 'timeout' // 请求超时
  | 'network' // 没有收到响应：无法连接、连接被中止或重置
  | 'canceled' // 调用方通过 AbortSignal 主动取消
  | 'contract'; // 响应不符合约定：JSON 无法解析、不是合法的响应包，或 parse 校验失败

export interface HttpErrorDetail {
  /** HTTP 状态码（收到响应时） */
  readonly status?: number;
  /** 业务码（响应包表示失败时） */
  readonly code?: string | number;
  /** 原始响应体，便于读取后端返回的附加信息 */
  readonly data?: unknown;
}

/** 请求失败时统一抛出的错误；原始异常保存在 cause 中 */
export class HttpError extends Error {
  override readonly name = 'HttpError';
  readonly kind: HttpErrorKind;
  readonly status: number | undefined;
  readonly code: string | number | undefined;
  readonly data: unknown;
  declare readonly cause: unknown;

  constructor(
    kind: HttpErrorKind,
    message: string,
    detail: HttpErrorDetail = {},
    options?: { readonly cause?: unknown },
  ) {
    super(message);
    // ES2020 不提供 ErrorOptions；cause 保持不可枚举，避免日志序列化时遍历原始请求配置（其中可能有凭证）
    Object.defineProperty(this, 'cause', {
      value: options?.cause,
      writable: true,
      configurable: true,
    });
    this.kind = kind;
    this.status = detail.status;
    this.code = detail.code;
    this.data = detail.data;
  }
}

/** 类型守卫，可同时判断类别 */
export const isHttpError = (error: unknown, kind?: HttpErrorKind): error is HttpError =>
  error instanceof HttpError && (kind === undefined || error.kind === kind);

/** 浏览器适配器的网络错误码；配置错误不归入网络故障 */
const NETWORK_ERROR_CODES: ReadonlySet<string> = new Set(['ERR_NETWORK', 'ECONNABORTED']);

const isSuccessStatus = (status: number) => status >= 200 && status < 300;

/**
 * 把请求失败归类为 HttpError；不属于请求失败的异常返回 undefined，由调用方原样抛出。
 *
 * 只按 axios 的错误码、响应状态与原始异常类型判断，不匹配错误文字。客户端开启了
 * clarifyTimeoutError 与严格 JSON 解析：超时报 ETIMEDOUT；JSON 解析失败报 ERR_BAD_RESPONSE，
 * cause 为 SyntaxError。这些错误码属于 axios 1.x 的行为（peerDependencies 声明的范围），
 * 调整 axios 的版本范围时需要复核这里的分类与对应的单元测试。
 */
export const toHttpError = (error: unknown): HttpError | undefined => {
  if (error instanceof HttpError) return error;
  if (axios.isCancel(error)) {
    return new HttpError('canceled', 'Request canceled', {}, { cause: error });
  }
  if (!axios.isAxiosError(error)) return undefined;

  const { response, code = '', message } = error;
  const options = { cause: error };
  // axios 把响应体声明为 any，这里收窄为 unknown，由使用方按需判断
  const data: unknown = response?.data;
  const detail = { status: response?.status, data };
  // 状态码优先：错误状态的响应体（如 HTML 错误页）即使无法解析为 JSON，也按 HTTP 状态归类
  if (response && !isSuccessStatus(response.status)) {
    const kind = response.status === 401 ? 'unauthorized' : 'http';
    return new HttpError(kind, message, detail, options);
  }
  if (code === 'ERR_BAD_RESPONSE' && error.cause instanceof SyntaxError) {
    return new HttpError('contract', message, detail, options);
  }
  if (code === 'ETIMEDOUT') return new HttpError('timeout', message, {}, options);
  if (NETWORK_ERROR_CODES.has(code)) return new HttpError('network', message, {}, options);
  // 其余（ERR_INVALID_URL、ERR_BAD_OPTION_VALUE、ERR_NOT_SUPPORT 等）是配置或程序问题
  return undefined;
};
