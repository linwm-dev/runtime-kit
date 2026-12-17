/**
 * 默认传输：用可控的 XMLHttpRequest 替身验证请求组装、进度、响应读取与各类失败的归类。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { xhrTransport } from '../transport.ts';

import type { TransportRequest } from '../transport.ts';

class FakeXhr {
  static last: FakeXhr | undefined;
  method = '';
  url = '';
  timeout = -1;
  status = 0;
  responseText = '';
  body: unknown;
  readonly requestHeaders: Record<string, string> = {};
  responseHeaders: Record<string, string> = {};
  readonly upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  readonly abort = vi.fn(() => this.onabort?.());

  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.requestHeaders[name] = value;
  }
  getResponseHeader(name: string) {
    return this.responseHeaders[name.toLowerCase()] ?? null;
  }
  send(body: unknown) {
    this.body = body;
  }
  respond(status: number, responseText = '', headers: Record<string, string> = {}) {
    this.status = status;
    this.responseText = responseText;
    this.responseHeaders = headers;
    this.onload?.();
  }
}

const lastXhr = () => {
  if (!FakeXhr.last) throw new Error('No XMLHttpRequest was created');
  return FakeXhr.last;
};

const request = (overrides: Partial<TransportRequest> = {}): TransportRequest => ({
  method: 'PUT',
  url: 'https://bucket.oss-cn-hangzhou.aliyuncs.com/a.png?x-oss-signature=1',
  headers: { 'content-type': 'image/png', 'x-oss-meta-owner': 'u1' },
  body: new Blob(['0123456789']),
  timeout: 5000,
  ...overrides,
});

beforeEach(() => {
  FakeXhr.last = undefined;
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('xhrTransport', () => {
  it('按请求发送方法、地址、请求头、超时与文件', async () => {
    const input = request();
    const pending = xhrTransport(input);
    const xhr = lastXhr();
    expect(xhr).toMatchObject({
      method: 'PUT',
      url: input.url,
      timeout: 5000,
      body: input.body,
      requestHeaders: input.headers,
    });
    xhr.respond(200, '', { 'x-oss-request-id': 'req-1' });
    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.getHeader('X-OSS-Request-Id')).toBe('req-1');
    expect(response.body).toBe('');
  });

  it('任何状态码都 resolve，由上传器判断成败', async () => {
    const pending = xhrTransport(request());
    lastXhr().respond(403, '<Error><Code>AccessDenied</Code></Error>');
    await expect(pending).resolves.toMatchObject({
      status: 403,
      body: '<Error><Code>AccessDenied</Code></Error>',
    });
  });

  it('报告上传进度；总大小不可知时以文件大小为准', async () => {
    const onUploadProgress = vi.fn();
    const pending = xhrTransport(request({ onUploadProgress }));
    const xhr = lastXhr();
    xhr.upload.onprogress?.({ loaded: 4, total: 10, lengthComputable: true } as ProgressEvent);
    xhr.upload.onprogress?.({ loaded: 6, total: 0, lengthComputable: false } as ProgressEvent);
    xhr.respond(200);
    await pending;
    expect(onUploadProgress.mock.calls).toEqual([
      [4, 10],
      [6, 10],
    ]);
  });

  it('没有进度回调时不监听上传进度（减少不必要的事件）', async () => {
    const pending = xhrTransport(request());
    expect(lastXhr().upload.onprogress).toBeNull();
    lastXhr().respond(200);
    await pending;
  });

  it.each([
    ['网络错误', 'onerror', 'network'],
    ['超时', 'ontimeout', 'timeout'],
  ] as const)('%s 归为 %s', async (_, handler, kind) => {
    const pending = xhrTransport(request());
    lastXhr()[handler]?.();
    await expect(pending).rejects.toMatchObject({ name: 'OssUploadError', kind });
  });

  it('已取消的 signal 不发出请求', async () => {
    await expect(xhrTransport(request({ signal: AbortSignal.abort() }))).rejects.toMatchObject({
      kind: 'canceled',
    });
    expect(FakeXhr.last).toBeUndefined();
  });

  it('传输中取消：中止请求并以 canceled 结束，之后移除监听', async () => {
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
    const pending = xhrTransport(request({ signal: controller.signal }));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'canceled' });
    expect(lastXhr().abort).toHaveBeenCalledTimes(1);
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});
