/**
 * 模拟后端：与真实客户端组合使用，验证登记响应、请求记录、错误模拟、取消与安装到 axios 默认适配器。
 */
import axios from 'axios';
import { afterEach, describe, expect, it } from 'vitest';

import { createHttpClient } from '../../client.ts';
import { createCodeEnvelope } from '../../envelope.ts';
import {
  createMockBackend,
  createPendingReply,
  replyNetworkError,
  replyStatus,
  replyTimeout,
} from '../index.ts';

const apiOk = (data: unknown) => ({ body: { code: 0, message: 'ok', data } });

const backend = createMockBackend();
const http = createHttpClient({
  baseURL: 'https://api.test/v1',
  adapter: backend.adapter,
  envelope: createCodeEnvelope(),
  headers: () => ({ 'X-Lang': 'zh' }),
});

afterEach(() => {
  backend.reset();
});

describe('登记与匹配', () => {
  it('按方法与完整路径（含 baseURL 的路径部分）匹配，返回登记的响应', async () => {
    backend.mock('GET', '/v1/users', apiOk([{ id: 1 }]));
    await expect(http.get('/users')).resolves.toEqual([{ id: 1 }]);
  });

  it('未登记的接口以程序错误失败，并记录在 unhandledRequests 中', async () => {
    await expect(http.get('/missing')).rejects.toThrow(
      'Mock backend has no reply for GET /v1/missing',
    );
    expect(backend.unhandledRequests().map(request => request.path)).toEqual(['/v1/missing']);
  });

  it('once 响应先于常驻响应使用，用完后回到最后登记的常驻响应', async () => {
    backend.mock('GET', '/v1/count', apiOk(1));
    backend.mock('GET', '/v1/count', apiOk(2));
    backend.mock('GET', '/v1/count', apiOk(0), { once: true });
    await expect(http.get('/count')).resolves.toBe(0);
    await expect(http.get('/count')).resolves.toBe(2);
    await expect(http.get('/count')).resolves.toBe(2);
  });

  it('响应可以按请求计算', async () => {
    backend.mock('GET', '/v1/echo', request => apiOk(request.query.name));
    await expect(http.get('/echo', { params: { name: 'a' } })).resolves.toBe('a');
  });

  it('reset 清空登记与记录', async () => {
    backend.mock('GET', '/v1/a', apiOk(1));
    await http.get('/a');
    backend.reset();
    expect(backend.requests()).toEqual([]);
    await expect(http.get('/a')).rejects.toThrow('no reply');
  });
});

describe('请求记录', () => {
  it('记录方法、地址、查询参数、JSON 请求体与小写的请求头', async () => {
    backend.mock('POST', '/v1/users', apiOk(null));
    await http.post('/users', { name: 'a' }, { params: { from: 'x' } });
    const request = backend.lastRequest('POST', '/v1/users');
    expect(request).toMatchObject({
      method: 'POST',
      url: 'https://api.test/v1/users?from=x',
      path: '/v1/users',
      query: { from: 'x' },
      body: { name: 'a' },
    });
    expect(request.headers['x-lang']).toBe('zh');
  });

  it('表单编码的请求体解析为对象，FormData 原样保留', async () => {
    backend.mock('POST', '/v1/form', apiOk(null));
    await http.post('/form', 'a=1&b=2', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    expect(backend.lastRequest('POST', '/v1/form').body).toEqual({ a: '1', b: '2' });

    const form = new FormData();
    form.append('k', 'v');
    await http.post('/form', form);
    expect(backend.lastRequest('POST', '/v1/form').body).toBe(form);
  });

  it('非 JSON 的字符串请求体原样保留', async () => {
    backend.mock('POST', '/v1/raw', apiOk(null));
    await http.post('/raw', 'plain text', { headers: { 'Content-Type': 'text/plain' } });
    expect(backend.lastRequest('POST', '/v1/raw').body).toBe('plain text');
  });

  it('requests 按方法与路径筛选；lastRequest 找不到时抛错', async () => {
    backend.mock('GET', '/v1/a', apiOk(1));
    backend.mock('DELETE', '/v1/a', apiOk(null));
    await http.get('/a');
    await http.delete('/a');
    expect(backend.requests()).toHaveLength(2);
    expect(backend.requests('GET')).toHaveLength(1);
    expect(backend.requests(undefined, '/v1/a')).toHaveLength(2);
    expect(() => backend.lastRequest('PUT', '/v1/a')).toThrow('No request was sent to PUT /v1/a');
  });
});

describe('错误与时序', () => {
  it.each([
    ['HTTP 500', replyStatus(500, '<html>error</html>'), 'http'],
    ['HTTP 404', replyStatus(404), 'http'],
    ['网络错误', replyNetworkError(), 'network'],
    ['超时', replyTimeout(), 'timeout'],
  ] as const)('%s 被客户端归为 %s', async (_, reply, kind) => {
    backend.mock('GET', '/v1/x', reply);
    await expect(http.get('/x', { silent: true })).rejects.toMatchObject({ kind });
  });

  it('非 JSON 响应类型的响应体原样返回', async () => {
    backend.mock('GET', '/v1/file', { body: 'a,b', headers: { 'content-type': 'text/csv' } });
    await expect(http.get('/file', { responseType: 'text' })).resolves.toBe('a,b');
  });

  it('createPendingReply：手动完成前请求保持进行中', async () => {
    const pending = createPendingReply();
    backend.mock('GET', '/v1/slow', pending.resolver);
    let settled = false;
    const request = http.get('/slow').then(data => {
      settled = true;
      return data;
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    pending.resolve(apiOk('done'));
    await expect(request).resolves.toBe('done');
  });

  it('等待响应时被取消，以 canceled 结束', async () => {
    const pending = createPendingReply();
    backend.mock('GET', '/v1/slow', pending.resolver);
    const controller = new AbortController();
    const request = http.get('/slow', { signal: controller.signal });
    controller.abort();
    await expect(request).rejects.toMatchObject({ kind: 'canceled' });
  });
});

describe('install', () => {
  it('设为 axios 的默认适配器，之后创建的客户端使用模拟后端；恢复后还原', async () => {
    const original = axios.defaults.adapter;
    const restore = backend.install();
    try {
      const client = createHttpClient({ baseURL: 'https://other.test' });
      backend.mock('GET', '/ping', { body: { pong: true } });
      await expect(client.get('/ping')).resolves.toEqual({ pong: true });
    } finally {
      restore();
    }
    expect(axios.defaults.adapter).toBe(original);
  });
});
