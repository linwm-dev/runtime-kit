import { describe, expect, it } from 'vitest';

import { OssUploadError, abortable, isOssUploadError, throwIfAborted } from '../errors.ts';

describe('OssUploadError', () => {
  it('保存类别与 OSS 返回的详情', () => {
    const error = new OssUploadError('http', 'rejected', {
      status: 403,
      code: 'AccessDenied',
      requestId: 'req-1',
    });
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: 'OssUploadError',
      kind: 'http',
      message: 'rejected',
      status: 403,
      code: 'AccessDenied',
      requestId: 'req-1',
    });
  });

  it('cause 不可枚举，日志序列化时不会带出原始异常', () => {
    const cause = { config: { accessKeySecret: 'secret' } };
    const error = new OssUploadError('network', 'failed', {}, { cause });
    expect(error.cause).toBe(cause);
    expect(Object.keys(error)).not.toContain('cause');
    expect(JSON.stringify(error)).not.toContain('secret');
  });

  it('isOssUploadError 可同时判断类别', () => {
    const error = new OssUploadError('timeout', 'slow');
    expect(isOssUploadError(error)).toBe(true);
    expect(isOssUploadError(error, 'timeout')).toBe(true);
    expect(isOssUploadError(error, 'network')).toBe(false);
    expect(isOssUploadError(new Error('x'))).toBe(false);
  });
});

describe('throwIfAborted', () => {
  it('已取消时抛出 canceled', () => {
    expect(() => {
      throwIfAborted(AbortSignal.abort());
    }).toThrow(expect.objectContaining({ kind: 'canceled' }));
    expect(() => {
      throwIfAborted(undefined);
    }).not.toThrow();
  });
});

describe('abortable', () => {
  it('没有 signal 时原样返回', async () => {
    const promise = Promise.resolve(1);
    expect(abortable(promise, undefined)).toBe(promise);
    await expect(promise).resolves.toBe(1);
  });

  it('已取消时立即以 canceled 结束', async () => {
    await expect(abortable(Promise.resolve(1), AbortSignal.abort())).rejects.toMatchObject({
      kind: 'canceled',
    });
  });

  it('等待中取消时立即结束，不等原 Promise 完成', async () => {
    const controller = new AbortController();
    const waiting = abortable(new Promise(() => undefined), controller.signal);
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ kind: 'canceled' });
  });

  it('传出原 Promise 的结果与异常', async () => {
    const { signal } = new AbortController();
    await expect(abortable(Promise.resolve('ok'), signal)).resolves.toBe('ok');
    const failure = new Error('boom');
    await expect(abortable(Promise.reject(failure), signal)).rejects.toBe(failure);
  });
});
