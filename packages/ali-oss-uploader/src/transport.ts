/**
 * 预签名地址的传输：把文件 PUT 到 OSS。默认使用 XMLHttpRequest，它是浏览器中唯一能报告上传进度的
 * 请求方式（fetch 不支持上传进度）。其他运行环境可以通过 `transport` 选项提供自己的实现。
 */
import { OssUploadError, createCanceledError } from './errors.ts';

export interface TransportRequest {
  readonly method: 'PUT';
  /** 预签名地址（签名与临时凭证都在查询参数中） */
  readonly url: string;
  /** 参与签名的请求头，必须原样发送 */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Blob;
  /** 超时（ms），0 表示不限 */
  readonly timeout: number;
  readonly signal?: AbortSignal;
  readonly onUploadProgress?: (loaded: number, total: number) => void;
}

export interface TransportResponse {
  readonly status: number;
  /** 读取响应头（名称不区分大小写），不存在时返回 null */
  readonly getHeader: (name: string) => string | null;
  /** 响应体文本（OSS 失败时为 XML） */
  readonly body: string;
}

/**
 * 传输函数。约定：
 * - 收到响应时（不论状态码）都 resolve，由上传器判断成败；
 * - 没有收到响应时以 OssUploadError 结束：超时为 `timeout`，取消为 `canceled`，其余为 `network`。
 */
export type OssTransport = (request: TransportRequest) => Promise<TransportResponse>;

/** 基于 XMLHttpRequest 的默认传输 */
export const xhrTransport: OssTransport = request =>
  new Promise<TransportResponse>((resolve, reject) => {
    const { signal, onUploadProgress } = request;
    if (signal?.aborted) {
      reject(createCanceledError());
      return;
    }

    const xhr = new XMLHttpRequest();
    const onAbort = () => {
      xhr.abort();
    };
    const settle = (finish: () => void) => () => {
      signal?.removeEventListener('abort', onAbort);
      finish();
    };

    xhr.open(request.method, request.url);
    xhr.timeout = request.timeout;
    for (const [name, value] of Object.entries(request.headers)) {
      xhr.setRequestHeader(name, value);
    }
    if (onUploadProgress) {
      // 监听 xhr.upload 必须在 send 之前；总大小不可知时以文件大小为准
      xhr.upload.onprogress = event => {
        onUploadProgress(event.loaded, event.lengthComputable ? event.total : request.body.size);
      };
    }

    xhr.onload = settle(() => {
      resolve({
        status: xhr.status,
        getHeader: name => xhr.getResponseHeader(name),
        body: xhr.responseText,
      });
    });
    xhr.onerror = settle(() => {
      reject(new OssUploadError('network', 'Network error while uploading to OSS'));
    });
    xhr.ontimeout = settle(() => {
      reject(new OssUploadError('timeout', 'OSS upload timed out'));
    });
    xhr.onabort = settle(() => {
      reject(createCanceledError());
    });

    signal?.addEventListener('abort', onAbort, { once: true });
    xhr.send(request.body);
  });
