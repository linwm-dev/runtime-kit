/**
 * 错误类型与归类：HttpError 的字段、cause 不可枚举，以及 toHttpError 对各类异常的处理。
 */
import { AxiosError, AxiosHeaders, CanceledError } from 'axios';
import { describe, expect, it } from 'vitest';

import { HttpError, isHttpError, toHttpError } from '../errors.ts';

import type { InternalAxiosRequestConfig } from 'axios';

const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;

const responseError = (status: number, data: unknown = null) =>
  new AxiosError('Request failed', AxiosError.ERR_BAD_REQUEST, config, null, {
    data,
    status,
    statusText: '',
    headers: new AxiosHeaders(),
    config,
  });

describe('HttpError', () => {
  it('保存类别、状态码、业务码与响应体', () => {
    const error = new HttpError('business', '失败', { status: 200, code: 2001, data: { a: 1 } });
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: 'HttpError',
      kind: 'business',
      message: '失败',
      status: 200,
      code: 2001,
      data: { a: 1 },
    });
  });

  it('cause 可读但不可枚举，序列化时不带出原始请求配置', () => {
    const cause = new Error('raw');
    const error = new HttpError('http', 'x', {}, { cause });
    expect(error.cause).toBe(cause);
    expect(Object.keys(error)).not.toContain('cause');
    expect(JSON.stringify(error)).not.toContain('raw');
  });

  it('isHttpError 可同时判断类别', () => {
    const error = new HttpError('timeout', 'x');
    expect(isHttpError(error)).toBe(true);
    expect(isHttpError(error, 'timeout')).toBe(true);
    expect(isHttpError(error, 'network')).toBe(false);
    expect(isHttpError(new Error('x'))).toBe(false);
  });
});

describe('toHttpError', () => {
  it('HttpError 原样返回', () => {
    const error = new HttpError('business', 'x');
    expect(toHttpError(error)).toBe(error);
  });

  it('axios 取消归为 canceled，保留 cause', () => {
    const cause = new CanceledError();
    expect(toHttpError(cause)).toMatchObject({ kind: 'canceled', cause });
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'http'],
    [404, 'http'],
    [500, 'http'],
  ] as const)('HTTP %i 归为 %s，并带上状态码与响应体', (status, kind) => {
    expect(toHttpError(responseError(status, { reason: 'x' }))).toMatchObject({
      kind,
      status,
      data: { reason: 'x' },
    });
  });

  it('成功状态下 JSON 解析失败归为 contract', () => {
    const error = new AxiosError('Unexpected token', AxiosError.ERR_BAD_RESPONSE, config);
    error.cause = new SyntaxError('Unexpected token');
    expect(toHttpError(error)?.kind).toBe('contract');
  });

  it.each([
    [AxiosError.ETIMEDOUT, 'timeout'],
    [AxiosError.ECONNABORTED, 'network'],
    [AxiosError.ERR_NETWORK, 'network'],
  ] as const)('错误码 %s 归为 %s', (code, kind) => {
    expect(toHttpError(new AxiosError('x', code, config))?.kind).toBe(kind);
  });

  it.each([
    ['配置错误', new AxiosError('x', AxiosError.ERR_INVALID_URL, config)],
    ['没有原因的 ERR_BAD_RESPONSE', new AxiosError('x', AxiosError.ERR_BAD_RESPONSE, config)],
    ['普通异常', new TypeError('bug')],
    ['非 Error 值', 'oops'],
  ])('%s 不属于请求失败，返回 undefined', (_, error) => {
    expect(toHttpError(error)).toBeUndefined();
  });
});
