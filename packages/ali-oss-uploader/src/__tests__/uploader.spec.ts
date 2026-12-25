/**
 * 上传器：用 SDK 替身与可控的传输函数验证签名、传输、重试、凭证缓存、进度、取消与分片上传。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createOssUploader } from '../uploader.ts';

import type { StsCredentials } from '../credentials.ts';
import type { OssTransport, TransportRequest, TransportResponse } from '../transport.ts';
import type { OssUploaderOptions } from '../uploader.ts';

/** ali-oss 替身：记录创建参数与调用，分片上传的行为由各用例指定 */
const sdk = vi.hoisted(() => {
  type MultipartImpl = (
    client: FakeClient,
    key: string,
    file: Blob,
    options: {
      mime?: string;
      headers?: object;
      partSize?: number;
      parallel?: number;
      checkpoint?: { uploadId: string };
      progress: (ratio: number, checkpoint?: { uploadId: string } | null) => void;
    },
  ) => Promise<unknown>;

  const defaultMultipart: MultipartImpl = (_client, _key, _file, options) => {
    options.progress(0, { uploadId: 'upload-1' });
    options.progress(0.5, { uploadId: 'upload-1' });
    // SDK 合并完成时传入的断点为 null
    options.progress(1, null);
    return Promise.resolve({});
  };

  class FakeClient {
    static instances: FakeClient[] = [];
    static multipart: MultipartImpl = defaultMultipart;
    /** 签名在它完成后才返回，用于在签名期间取消 */
    static signGate: Promise<void> = Promise.resolve();

    static reset() {
      FakeClient.instances = [];
      FakeClient.multipart = defaultMultipart;
      FakeClient.signGate = Promise.resolve();
    }

    readonly options: Record<string, unknown>;
    readonly signatureUrlV4 = vi.fn(
      async (_method: string, expires: number, _request: unknown, key: string) => {
        await FakeClient.signGate;
        return `https://${String(this.options.bucket)}.${String(this.options.region)}.aliyuncs.com/${key}?token=${String(this.options.stsToken)}&expires=${expires}`;
      },
    );
    readonly multipartUpload = vi.fn(
      (key: string, file: Blob, options: Parameters<MultipartImpl>[3]) =>
        FakeClient.multipart(this, key, file, options),
    );
    readonly cancel = vi.fn();
    readonly abortMultipartUpload = vi.fn(() => Promise.resolve({}));

    constructor(options: Record<string, unknown>) {
      this.options = options;
      FakeClient.instances.push(this);
    }
  }
  return { FakeClient };
});

vi.mock('ali-oss', () => ({ default: sdk.FakeClient }));

const { FakeClient } = sdk;
const NOW = Date.parse('2026-01-01T00:00:00Z');
const HOUR = 3_600_000;

const credentials = (overrides: Partial<StsCredentials> = {}): StsCredentials => ({
  accessKeyId: 'id',
  accessKeySecret: 'secret',
  securityToken: 'token-1',
  expiration: NOW + HOUR,
  region: 'cn-hangzhou',
  bucket: 'bucket',
  ...overrides,
});

const ok = (headers: Record<string, string> = {}): TransportResponse => ({
  status: 200,
  getHeader: name => headers[name.toLowerCase()] ?? null,
  body: '',
});

const fail = (status: number, code: string, requestId = 'req-xml'): TransportResponse => ({
  status,
  getHeader: name => (name.toLowerCase() === 'x-oss-request-id' ? 'req-header' : null),
  body: `<?xml version="1.0"?><Error><Code>${code}</Code><Message>m</Message><RequestId>${requestId}</RequestId></Error>`,
});

const setup = (options: Partial<OssUploaderOptions> = {}) => {
  const getCredentials = vi.fn(() => Promise.resolve(credentials()));
  const transport = vi.fn<OssTransport>(() => Promise.resolve(ok()));
  const uploader = createOssUploader({ getCredentials, transport, ...options });
  return { uploader, getCredentials, transport };
};

const sentRequest = (transport: ReturnType<typeof setup>['transport'], index = 0) => {
  const call = transport.mock.calls[index];
  if (!call) throw new Error(`No transport call #${index}`);
  return call[0];
};

/** SDK 的异常：带 status、code 等属性的 Error（取消时为 name 为 cancel 的对象，归类只看属性） */
const sdkError = (props: Record<string, unknown>) => Object.assign(new Error('sdk error'), props);

const file = (size = 10, type = 'image/png') => new Blob(['x'.repeat(size)], { type });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  FakeClient.reset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('简单上传', () => {
  it('签名的请求头与发送的请求头一致；返回规范化的键与默认访问地址', async () => {
    const { uploader, transport } = setup();
    const result = await uploader.upload(file(), {
      key: '/images/a.png',
      headers: { 'Cache-Control': 'no-cache', 'X-Oss-Forbid-Overwrite': 'true' },
      metadata: { Owner: 'u1' },
    });

    const expectedHeaders = {
      'cache-control': 'no-cache',
      'x-oss-forbid-overwrite': 'true',
      'content-type': 'image/png',
      'x-oss-meta-owner': 'u1',
    };
    const [signer] = FakeClient.instances;
    expect(signer?.options).toMatchObject({
      region: 'oss-cn-hangzhou',
      bucket: 'bucket',
      accessKeyId: 'id',
      accessKeySecret: 'secret',
      stsToken: 'token-1',
      secure: true,
    });
    expect(signer?.signatureUrlV4).toHaveBeenCalledWith(
      'PUT',
      900,
      { headers: expectedHeaders },
      'images/a.png',
    );
    const sent: TransportRequest = sentRequest(transport);
    expect(sent).toMatchObject({ method: 'PUT', headers: expectedHeaders, timeout: 0 });
    expect(sent.url).toContain('/images/a.png?token=token-1');
    expect(result).toEqual({
      key: 'images/a.png',
      url: 'https://bucket.oss-cn-hangzhou.aliyuncs.com/images/a.png',
    });
  });

  it('访问地址使用 baseURL，键按段编码', async () => {
    const { uploader } = setup({ baseURL: 'https://cdn.test/' });
    await expect(uploader.upload(file(), { key: 'docs/报告 1.pdf' })).resolves.toEqual({
      key: 'docs/报告 1.pdf',
      url: 'https://cdn.test/docs/%E6%8A%A5%E5%91%8A%201.pdf',
    });
  });

  it('内容类型：contentType 选项 > 请求头 > 文件类型 > application/octet-stream', async () => {
    const { uploader, transport } = setup();
    await uploader.upload(file(1, ''), { key: 'a' });
    await uploader.upload(file(1, ''), { key: 'a', headers: { 'Content-Type': 'text/csv' } });
    await uploader.upload(file(1, 'text/plain'), { key: 'a', contentType: 'text/markdown' });
    expect(transport.mock.calls.map(([request]) => request.headers['content-type'])).toEqual([
      'application/octet-stream',
      'text/csv',
      'text/markdown',
    ]);
  });

  it('传入超时', async () => {
    const { uploader, transport } = setup({ timeout: 30_000 });
    await uploader.upload(file(), { key: 'a' });
    expect(sentRequest(transport).timeout).toBe(30_000);
  });

  it('签名有效期不超过凭证剩余时间（预留 5 秒）', async () => {
    const { uploader } = setup({
      getCredentials: () => Promise.resolve(credentials({ expiration: NOW + 120_000 })),
      renewBeforeExpiry: 0,
    });
    await uploader.upload(file(), { key: 'a' });
    expect(FakeClient.instances[0]?.signatureUrlV4.mock.calls[0]?.[1]).toBe(115);
  });

  it('对象键不合法时抛出 TypeError，不申请凭证', async () => {
    const { uploader, getCredentials } = setup();
    await expect(uploader.upload(file(), { key: '/' })).rejects.toBeInstanceOf(TypeError);
    expect(getCredentials).not.toHaveBeenCalled();
  });
});

describe('凭证', () => {
  it('多次上传复用缓存的凭证与签名客户端；并发上传共享一次申请', async () => {
    const { uploader, getCredentials } = setup();
    await Promise.all([
      uploader.upload(file(), { key: 'a' }),
      uploader.upload(file(), { key: 'b' }),
    ]);
    await uploader.upload(file(), { key: 'c' });
    expect(getCredentials).toHaveBeenCalledTimes(1);
    expect(FakeClient.instances).toHaveLength(1);
  });

  it('invalidateCredentials 后重新申请', async () => {
    const { uploader, getCredentials } = setup();
    await uploader.upload(file(), { key: 'a' });
    uploader.invalidateCredentials();
    await uploader.upload(file(), { key: 'b' });
    expect(getCredentials).toHaveBeenCalledTimes(2);
  });

  it('申请凭证的异常原样传出', async () => {
    const failure = new Error('sts down');
    const { uploader } = setup({ getCredentials: () => Promise.reject(failure) });
    await expect(uploader.upload(file(), { key: 'a' })).rejects.toBe(failure);
  });

  it('凭证格式不对时归为 credentials', async () => {
    const { uploader, transport } = setup({
      getCredentials: () => Promise.resolve(credentials({ bucket: '' })),
    });
    await expect(uploader.upload(file(), { key: 'a' })).rejects.toMatchObject({
      kind: 'credentials',
    });
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('OSS 拒绝', () => {
  it('403 时换新凭证重试一次', async () => {
    const getCredentials = vi
      .fn<() => Promise<StsCredentials>>()
      .mockResolvedValueOnce(credentials())
      .mockResolvedValue(credentials({ securityToken: 'token-2' }));
    const { uploader, transport } = setup({ getCredentials });
    transport.mockResolvedValueOnce(fail(403, 'InvalidAccessKeyId'));

    await expect(uploader.upload(file(), { key: 'a' })).resolves.toMatchObject({ key: 'a' });
    expect(getCredentials).toHaveBeenCalledTimes(2);
    expect(sentRequest(transport, 1).url).toContain('token=token-2');
  });

  it('重试后仍为 403：归为 http，带状态码、错误码与请求 ID', async () => {
    const { uploader, transport } = setup();
    transport.mockResolvedValue(fail(403, 'AccessDenied'));
    await expect(uploader.upload(file(), { key: 'a' })).rejects.toMatchObject({
      name: 'OssUploadError',
      kind: 'http',
      status: 403,
      code: 'AccessDenied',
      requestId: 'req-header',
      message: 'OSS rejected the upload with status 403 (AccessDenied)',
    });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('其他错误状态不重试；没有响应头时从响应体读取请求 ID', async () => {
    const { uploader, transport } = setup();
    transport.mockResolvedValue({
      ...fail(409, 'FileAlreadyExists', 'req-body'),
      getHeader: () => null,
    });
    await expect(uploader.upload(file(), { key: 'a' })).rejects.toMatchObject({
      kind: 'http',
      status: 409,
      code: 'FileAlreadyExists',
      requestId: 'req-body',
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('响应体不是 OSS 的错误格式时只带状态码', async () => {
    const { uploader, transport } = setup();
    transport.mockResolvedValue({ status: 502, getHeader: () => null, body: 'Bad Gateway' });
    await expect(uploader.upload(file(), { key: 'a' })).rejects.toMatchObject({
      kind: 'http',
      status: 502,
      code: undefined,
      requestId: undefined,
      message: 'OSS rejected the upload with status 502',
    });
  });

  it('传输失败的 OssUploadError 原样传出', async () => {
    const { uploader, transport } = setup();
    const { OssUploadError } = await import('../errors.ts');
    transport.mockRejectedValue(new OssUploadError('network', 'offline'));
    await expect(uploader.upload(file(), { key: 'a' })).rejects.toMatchObject({ kind: 'network' });
  });
});

describe('进度', () => {
  it('报告已上传字节与百分比，完成时为 100；重复的进度不重复通知', async () => {
    const { uploader, transport } = setup();
    transport.mockImplementation(request => {
      request.onUploadProgress?.(0, 10);
      request.onUploadProgress?.(5, 10);
      request.onUploadProgress?.(5, 10);
      request.onUploadProgress?.(10, 10);
      return Promise.resolve(ok());
    });
    const onProgress = vi.fn();
    await uploader.upload(file(10), { key: 'a', onProgress });
    expect(onProgress.mock.calls.map(([progress]) => progress as unknown)).toEqual([
      { loaded: 0, total: 10, percent: 0 },
      { loaded: 5, total: 10, percent: 50 },
      { loaded: 10, total: 10, percent: 100 },
    ]);
  });

  it('传输没有报告进度时，完成后补报 100；空文件也报 100', async () => {
    const { uploader } = setup();
    const onProgress = vi.fn();
    await uploader.upload(file(0), { key: 'a', onProgress });
    expect(onProgress).toHaveBeenCalledExactlyOnceWith({ loaded: 0, total: 0, percent: 100 });
  });

  it('进度回调出错交给 reportError，不影响上传', async () => {
    const reportError = vi.fn();
    const { uploader } = setup({ reportError });
    const failure = new Error('ui bug');
    await expect(
      uploader.upload(file(), {
        key: 'a',
        onProgress: () => {
          throw failure;
        },
      }),
    ).resolves.toMatchObject({ key: 'a' });
    expect(reportError).toHaveBeenCalledWith(failure);
  });
});

describe('取消', () => {
  it('开始前已取消：不申请凭证', async () => {
    const { uploader, getCredentials } = setup();
    await expect(
      uploader.upload(file(), { key: 'a', signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ kind: 'canceled' });
    expect(getCredentials).not.toHaveBeenCalled();
  });

  it('等待凭证时取消：立即结束，不发出传输', async () => {
    const controller = new AbortController();
    const { uploader, transport } = setup({ getCredentials: () => new Promise(() => undefined) });
    const pending = uploader.upload(file(), { key: 'a', signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'canceled' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('签名完成时已取消：不发出传输', async () => {
    let openGate: () => void = () => undefined;
    FakeClient.signGate = new Promise(resolve => {
      openGate = resolve;
    });
    const controller = new AbortController();
    const { uploader, transport } = setup();
    const pending = uploader.upload(file(), { key: 'a', signal: controller.signal });
    await vi.waitFor(() => {
      expect(FakeClient.instances[0]?.signatureUrlV4).toHaveBeenCalled();
    });
    controller.abort();
    openGate();
    await expect(pending).rejects.toMatchObject({ kind: 'canceled' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('把 signal 传给传输函数', async () => {
    const { signal } = new AbortController();
    const { uploader, transport } = setup();
    await uploader.upload(file(), { key: 'a', signal });
    expect(sentRequest(transport).signal).toBe(signal);
  });
});

describe('分片上传', () => {
  const big = () => file(2048);
  /** 模拟 SDK 在请求前取凭证 */
  const refreshToken = (client: InstanceType<typeof FakeClient>) =>
    (client.options.refreshSTSToken as () => Promise<Record<string, string>>)();

  it('超过阈值时使用 SDK 分片上传：独立客户端、内容类型与其他请求头分开传入', async () => {
    const { uploader, transport } = setup({
      multipartThreshold: 1024,
      partSize: 512,
      parallel: 2,
      timeout: 10_000,
    });
    const onProgress = vi.fn();
    const result = await uploader.upload(big(), {
      key: 'big.bin',
      metadata: { owner: 'u1' },
      onProgress,
    });

    expect(transport).not.toHaveBeenCalled();
    const [client] = FakeClient.instances;
    expect(client?.options).toMatchObject({
      region: 'oss-cn-hangzhou',
      stsToken: 'token-1',
      secure: true,
      timeout: 10_000,
    });
    expect(client?.multipartUpload).toHaveBeenCalledWith('big.bin', expect.any(Blob), {
      mime: 'image/png',
      headers: { 'x-oss-meta-owner': 'u1' },
      partSize: 512,
      parallel: 2,
      progress: expect.any(Function) as unknown,
    });
    expect(
      onProgress.mock.calls.map(([progress]) => (progress as { percent: number }).percent),
    ).toEqual([0, 50, 100]);
    expect(result.url).toBe('https://bucket.oss-cn-hangzhou.aliyuncs.com/big.bin');
  });

  it('不传可选项时不覆盖 SDK 的默认值', async () => {
    const { uploader } = setup({ multipartThreshold: 1024 });
    await uploader.upload(big(), { key: 'big.bin' });
    const [client] = FakeClient.instances;
    expect(client?.options).not.toHaveProperty('timeout');
    const options = client?.multipartUpload.mock.calls[0]?.[2];
    expect(options).not.toHaveProperty('partSize');
    expect(options).not.toHaveProperty('parallel');
  });

  it('每次分片上传使用新的客户端；SDK 每个请求前取凭证，缓存有效时不重新申请', async () => {
    const { uploader, getCredentials } = setup({ multipartThreshold: 1024 });
    await uploader.upload(big(), { key: 'a' });
    await uploader.upload(big(), { key: 'b' });
    expect(FakeClient.instances).toHaveLength(2);
    expect(FakeClient.instances[0]?.options.refreshSTSTokenInterval).toBe(0);

    const refresh = FakeClient.instances[0]?.options.refreshSTSToken as () => Promise<unknown>;
    await expect(refresh()).resolves.toEqual({
      accessKeyId: 'id',
      accessKeySecret: 'secret',
      stsToken: 'token-1',
    });
    expect(getCredentials).toHaveBeenCalledTimes(1);
  });

  it('上传途中凭证进入换新窗口时，下一个请求使用新凭证', async () => {
    const getCredentials = vi
      .fn<() => Promise<StsCredentials>>()
      .mockResolvedValueOnce(credentials())
      .mockResolvedValue(credentials({ securityToken: 'token-2', expiration: NOW + 2 * HOUR }));
    FakeClient.multipart = async client => {
      vi.setSystemTime(NOW + HOUR - 60_000);
      await expect(refreshToken(client)).resolves.toMatchObject({ stsToken: 'token-2' });
      return {};
    };
    const { uploader } = setup({ multipartThreshold: 1024, getCredentials });
    await uploader.upload(big(), { key: 'a' });
    expect(getCredentials).toHaveBeenCalledTimes(2);
  });

  it('403 时换新凭证，从断点继续一次', async () => {
    const getCredentials = vi
      .fn<() => Promise<StsCredentials>>()
      .mockResolvedValueOnce(credentials())
      .mockResolvedValue(credentials({ securityToken: 'token-2' }));
    const checkpoint = { uploadId: 'upload-3' };
    const checkpoints: unknown[] = [];
    FakeClient.multipart = async (client, _key, _file, options) => {
      checkpoints.push(options.checkpoint);
      if (checkpoints.length === 1) {
        options.progress(0.5, checkpoint);
        throw sdkError({ status: 403, code: 'InvalidAccessKeyId' });
      }
      await expect(refreshToken(client)).resolves.toMatchObject({ stsToken: 'token-2' });
      options.progress(1, null);
      return {};
    };
    const { uploader } = setup({ multipartThreshold: 1024, getCredentials });
    await expect(uploader.upload(big(), { key: 'a' })).resolves.toMatchObject({ key: 'a' });

    expect(checkpoints).toEqual([undefined, checkpoint]);
    expect(checkpoints[1]).toBe(checkpoint);
    expect(getCredentials).toHaveBeenCalledTimes(2);
    expect(FakeClient.instances).toHaveLength(1);
    expect(FakeClient.instances[0]?.abortMultipartUpload).not.toHaveBeenCalled();
  });

  it('重试后仍为 403：只重试一次，归为 http 并中止这次分片上传', async () => {
    FakeClient.multipart = (_client, _key, _file, options) => {
      options.progress(0, { uploadId: 'upload-4' });
      return Promise.reject(sdkError({ status: 403, code: 'AccessDenied' }));
    };
    const { uploader, getCredentials } = setup({ multipartThreshold: 1024 });
    await expect(uploader.upload(big(), { key: 'a' })).rejects.toMatchObject({
      kind: 'http',
      status: 403,
      code: 'AccessDenied',
    });
    const [client] = FakeClient.instances;
    expect(client?.multipartUpload).toHaveBeenCalledTimes(2);
    expect(client?.abortMultipartUpload).toHaveBeenCalledExactlyOnceWith('a', 'upload-4');
    expect(getCredentials).toHaveBeenCalledTimes(2);
  });

  it('403 后申请新凭证失败：抛出原始异常，不再上传', async () => {
    const failure = new Error('sts down');
    const getCredentials = vi
      .fn<() => Promise<StsCredentials>>()
      .mockResolvedValueOnce(credentials())
      .mockRejectedValue(failure);
    FakeClient.multipart = () => Promise.reject(sdkError({ status: 403 }));
    const { uploader } = setup({ multipartThreshold: 1024, getCredentials });
    await expect(uploader.upload(big(), { key: 'a' })).rejects.toBe(failure);
    expect(FakeClient.instances[0]?.multipartUpload).toHaveBeenCalledTimes(1);
  });

  it('403 后等待新凭证时取消：立即以 canceled 结束，不再上传', async () => {
    const controller = new AbortController();
    const getCredentials = vi
      .fn<() => Promise<StsCredentials>>()
      .mockResolvedValueOnce(credentials())
      .mockImplementation(() => new Promise(() => undefined));
    FakeClient.multipart = () => Promise.reject(sdkError({ status: 403 }));
    const { uploader } = setup({ multipartThreshold: 1024, getCredentials });
    const pending = uploader.upload(big(), { key: 'a', signal: controller.signal });
    await vi.waitFor(() => {
      expect(getCredentials).toHaveBeenCalledTimes(2);
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'canceled' });
    expect(FakeClient.instances[0]?.multipartUpload).toHaveBeenCalledTimes(1);
  });

  it('上传途中换新凭证失败：抛出原始异常；接口自身的 403 不当作 OSS 拒绝，不重试', async () => {
    const failure = Object.assign(new Error('forbidden'), { status: 403 });
    const getCredentials = vi
      .fn<() => Promise<StsCredentials>>()
      .mockResolvedValueOnce(credentials())
      .mockRejectedValue(failure);
    FakeClient.multipart = async client => {
      vi.setSystemTime(NOW + HOUR);
      // SDK 把分片中的异常复制为新的 Error
      await refreshToken(client).catch((error: unknown) => {
        throw sdkError({ ...(error as object) });
      });
    };
    const { uploader } = setup({ multipartThreshold: 1024, getCredentials });
    await expect(uploader.upload(big(), { key: 'a' })).rejects.toBe(failure);
    expect(FakeClient.instances[0]?.multipartUpload).toHaveBeenCalledTimes(1);
  });

  it('取消：调用 SDK 的 cancel，以 canceled 结束，并尽力中止这次分片上传', async () => {
    const controller = new AbortController();
    FakeClient.multipart = (client, _key, _file, options) => {
      options.progress(0, { uploadId: 'upload-9' });
      return new Promise((_, reject) => {
        client.cancel.mockImplementation(() => {
          reject(sdkError({ status: 0, name: 'cancel' }));
        });
      });
    };
    const { uploader } = setup({ multipartThreshold: 1024 });
    const pending = uploader.upload(big(), { key: 'big.bin', signal: controller.signal });
    await vi.waitFor(() => {
      expect(FakeClient.instances[0]?.multipartUpload).toHaveBeenCalled();
    });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ kind: 'canceled' });
    const [client] = FakeClient.instances;
    expect(client?.cancel).toHaveBeenCalledTimes(1);
    expect(client?.abortMultipartUpload).toHaveBeenCalledWith('big.bin', 'upload-9');
  });

  it.each([
    [
      'HTTP 错误',
      { status: 403, code: 'AccessDenied', requestId: 'r1' },
      { kind: 'http', status: 403, code: 'AccessDenied', requestId: 'r1' },
    ],
    [
      '连接超时',
      { status: -1, name: 'ConnectionTimeoutError' },
      { kind: 'timeout', status: undefined },
    ],
    [
      '响应超时（按错误码）',
      { status: -2, name: 'Error', code: 'ResponseTimeoutError' },
      { kind: 'timeout' },
    ],
    ['网络错误', { status: -1, name: 'RequestError' }, { kind: 'network' }],
    ['SDK 的取消对象', { status: 0, name: 'cancel' }, { kind: 'canceled' }],
  ])('%s 的归类', async (_, props, expected) => {
    FakeClient.multipart = () => Promise.reject(sdkError(props));
    const { uploader } = setup({ multipartThreshold: 1024 });
    const error = await uploader.upload(big(), { key: 'a' }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ name: 'OssUploadError', ...expected });
    expect((error as { cause: unknown }).cause).toMatchObject(props);
  });

  it('没有 status 的异常不是请求失败，原样传出', async () => {
    const failure = new TypeError('sdk bug');
    FakeClient.multipart = () => Promise.reject(failure);
    const { uploader } = setup({ multipartThreshold: 1024 });
    await expect(uploader.upload(big(), { key: 'a' })).rejects.toBe(failure);
  });

  it('已经初始化的分片上传失败后尽力中止；中止失败被忽略', async () => {
    FakeClient.multipart = (client, _key, _file, options) => {
      options.progress(0, { uploadId: 'upload-2' });
      client.abortMultipartUpload.mockRejectedValue(new Error('no permission'));
      return Promise.reject(sdkError({ status: 500, code: 'InternalError' }));
    };
    const { uploader } = setup({ multipartThreshold: 1024 });
    await expect(uploader.upload(big(), { key: 'a' })).rejects.toMatchObject({
      kind: 'http',
      status: 500,
    });
    expect(FakeClient.instances[0]?.abortMultipartUpload).toHaveBeenCalledWith('a', 'upload-2');
  });

  it('初始化之前失败时没有可中止的分片上传', async () => {
    FakeClient.multipart = () => Promise.reject(sdkError({ status: 403, code: 'AccessDenied' }));
    const { uploader } = setup({ multipartThreshold: 1024 });
    await expect(uploader.upload(big(), { key: 'a' })).rejects.toMatchObject({ kind: 'http' });
    expect(FakeClient.instances[0]?.abortMultipartUpload).not.toHaveBeenCalled();
  });
});
