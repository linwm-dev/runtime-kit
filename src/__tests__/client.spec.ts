/**
 * 请求核心（客户端、响应包、错误归类、会话失效与回调隔离）。
 */
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createHttpClient } from '../client.ts';
import { createCodeEnvelope } from '../envelope.ts';
import { HttpError } from '../errors.ts';
import { toResult } from '../result.ts';

import type { AxiosAdapter, AxiosProgressEvent, InternalAxiosRequestConfig } from 'axios';
import type { HttpClientOptions, Session } from '../client.ts';

interface Reply {
  status?: number;
  data?: unknown;
  headers?: Record<string, string | string[]>;
  /** 以该错误码抛出 AxiosError（模拟没有响应的失败） */
  error?: string;
  /** 直接抛出的异常（模拟适配器内部的程序缺陷） */
  throws?: Error;
  delay?: number;
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** 测试用适配器：按请求返回预设响应，4xx / 5xx 按 axios 的规则抛出 AxiosError */
const createAdapter = (reply: (config: InternalAxiosRequestConfig) => Reply) => {
  const calls: InternalAxiosRequestConfig[] = [];
  const adapter: AxiosAdapter = async config => {
    calls.push(config);
    const { status = 200, data, headers = {}, error, throws, delay } = reply(config);
    if (delay) await wait(delay);
    if (throws) throw throws;
    if (config.signal?.aborted) throw new AxiosError('canceled', AxiosError.ERR_CANCELED, config);
    if (error) throw new AxiosError(error, error, config);
    config.onUploadProgress?.({ loaded: 1, total: 2, progress: 0.5 } as AxiosProgressEvent);
    const response = { data, status, statusText: '', headers: new AxiosHeaders(headers), config };
    if (status >= 400) {
      throw new AxiosError('Request failed', AxiosError.ERR_BAD_RESPONSE, config, null, response);
    }
    return response;
  };
  return { adapter, calls };
};

const ok = (data: unknown): Reply => ({ data: { code: 0, message: 'ok', data } });

/** 当前登录会话；每次登录生成新的 id */
let session: Session | undefined;
const login = (id: string) => {
  session = { id, headers: { Authorization: `Bearer ${id}` } };
};

const setup = (
  reply: (config: InternalAxiosRequestConfig) => Reply,
  extra: Partial<HttpClientOptions> = {},
) => {
  const { adapter, calls } = createAdapter(reply);
  const onError = vi.fn();
  /** 与常见实现一致：先同步清除登录态，再异步跳转 */
  const expire = vi.fn(async () => {
    session = undefined;
    await wait(20);
  });
  const http = createHttpClient({
    baseURL: 'https://api.test',
    adapter,
    envelope: createCodeEnvelope({ unauthorizedCodes: [1001] }),
    session: { current: () => session, expire },
    onError,
    ...extra,
  });
  return { http, calls, onError, expire };
};

/**
 * 截获客户端转交给全局错误处理的异常：客户端用 queueMicrotask 重新抛出，
 * 这里在原有微任务时机执行并捕获，避免成为测试进程的未捕获异常。
 */
const captureGlobalErrors = () => {
  const errors: unknown[] = [];
  const enqueue = queueMicrotask.bind(globalThis);
  vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(callback => {
    enqueue(() => {
      try {
        callback();
      } catch (error) {
        errors.push(error);
      }
    });
  });
  return errors;
};

login('s1');
afterEach(() => {
  login('s1');
  vi.restoreAllMocks();
});

describe('响应与错误归类', () => {
  it('成功时返回解包后的数据', async () => {
    const { http } = setup(() => ok({ id: 1 }));
    await expect(http.get<{ id: number }>('/user')).resolves.toEqual({ id: 1 });
  });

  it.each([
    ['业务失败', { data: { code: 2001, message: '密码错误' } }, 'business'],
    ['HTTP 500', { status: 500 }, 'http'],
    ['HTTP 502 返回 HTML 错误页', { status: 502, data: '<html>Bad Gateway</html>' }, 'http'],
    ['超时', { error: 'ETIMEDOUT' }, 'timeout'],
    ['连接被中止', { error: 'ECONNABORTED' }, 'network'],
    ['无法连接', { error: 'ERR_NETWORK' }, 'network'],
    ['非法 JSON', { data: '{bad json' }, 'contract'],
    ['不是响应包', { data: [1, 2] }, 'contract'],
  ] as const)('%s 归为 %s，并触发一次 onError', async (_, reply, kind) => {
    const { http, onError } = setup(() => reply);
    await expect(http.get('/x')).rejects.toMatchObject({ kind });
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('没有响应包规则时，非法 JSON 同样归为 contract，而不是作为字符串返回', async () => {
    const { http } = setup(() => ({ data: '<html>' }), { envelope: undefined });
    await expect(http.get('/x')).rejects.toMatchObject({ kind: 'contract' });
  });

  it('parse 校验失败归为 contract', async () => {
    const { http } = setup(() => ok({ id: 'x' }));
    const parse = (data: unknown) => {
      if (typeof (data as { id?: unknown }).id !== 'number') throw new TypeError('id');
      return data as { id: number };
    };
    await expect(http.get('/user', { parse })).rejects.toMatchObject({ kind: 'contract' });
  });

  it('主动取消、静默请求不触发 onError', async () => {
    const { http, onError } = setup(() => ({ status: 500 }));
    const controller = new AbortController();
    controller.abort();
    await expect(http.get('/x', { signal: controller.signal })).rejects.toMatchObject({
      kind: 'canceled',
    });
    await expect(http.get('/x', { silent: true })).rejects.toMatchObject({ kind: 'http' });
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('非预期异常原样抛出', () => {
  it.each([
    ['配置错误', { error: 'ERR_INVALID_URL' }, AxiosError],
    ['适配器中的程序缺陷', { throws: new TypeError('bug') }, TypeError],
  ] as const)(
    '%s：不转换为 HttpError、不触发 onError，toResult 也不吞掉',
    async (_, reply, type) => {
      const { http, onError } = setup(() => reply);
      await expect(http.get('/x')).rejects.toBeInstanceOf(type);
      await expect(toResult(http.get('/x'))).rejects.toBeInstanceOf(type);
      expect(onError).not.toHaveBeenCalled();
    },
  );

  it('自定义解包器自身的异常原样抛出，不触发 onError', async () => {
    const { http, onError } = setup(() => ok(1), {
      envelope: {
        unwrap: () => {
          throw new TypeError('envelope bug');
        },
      },
    });
    await expect(toResult(http.get('/x'))).rejects.toBeInstanceOf(TypeError);
    expect(onError).not.toHaveBeenCalled();
  });

  it('公共请求头读取失败：原样抛出，请求不发出', async () => {
    const { http, calls } = setup(() => ok(null), {
      headers: () => {
        throw new TypeError('store broken');
      },
    });
    await expect(http.get('/x')).rejects.toBeInstanceOf(TypeError);
    expect(calls).toHaveLength(0);
  });
});

describe('回调隔离', () => {
  it('onError 同步抛错：调用方仍收到原始错误，回调异常转交全局错误处理', async () => {
    const globalErrors = captureGlobalErrors();
    const broken = new Error('toast broken');
    const { http } = setup(() => ({ status: 500 }), {
      onError: () => {
        throw broken;
      },
    });
    const error = await http.get('/x').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ kind: 'http', status: 500 });
    await wait(0);
    expect(globalErrors).toEqual([broken]);
  });

  // 未处理的 Promise 拒绝会被 Vitest 判为测试失败，因此这里只需断言异常被转交
  it('onError 异步失败：不产生未处理的拒绝，异常转交全局错误处理', async () => {
    const globalErrors = captureGlobalErrors();
    const broken = new Error('async toast broken');
    const { http } = setup(() => ({ status: 500 }), {
      onError: () => Promise.reject(broken),
    });
    await expect(http.get('/x')).rejects.toMatchObject({ kind: 'http' });
    await wait(10);
    expect(globalErrors).toEqual([broken]);
  });

  it('进度回调收到 axios 原生事件；同步、异步失败都转交全局错误处理，请求照常成功', async () => {
    const globalErrors = captureGlobalErrors();
    const events: AxiosProgressEvent[] = [];
    const { http } = setup(() => ok(1));
    await http.post('/upload', {}, { onUploadProgress: event => void events.push(event) });
    expect(events[0]).toMatchObject({ loaded: 1, total: 2, progress: 0.5 });

    const syncBroken = new Error('progress broken');
    const asyncBroken = new Error('async progress broken');
    await expect(
      http.post(
        '/upload',
        {},
        {
          onUploadProgress: () => {
            throw syncBroken;
          },
        },
      ),
    ).resolves.toBe(1);
    await expect(
      http.post('/upload', {}, { onUploadProgress: () => Promise.reject(asyncBroken) }),
    ).resolves.toBe(1);
    await wait(10);
    expect(globalErrors).toEqual([syncBroken, asyncBroken]);
  });

  it('提供 reportError 时回调异常交给它，不再转交全局错误处理', async () => {
    const globalErrors = captureGlobalErrors();
    const reported: unknown[] = [];
    const broken = new Error('toast broken');
    const { http } = setup(() => ({ status: 500 }), {
      onError: () => {
        throw broken;
      },
      reportError: error => reported.push(error),
    });
    await expect(http.get('/x')).rejects.toMatchObject({ kind: 'http' });
    await wait(0);
    expect(reported).toEqual([broken]);
    expect(globalErrors).toEqual([]);
  });

  it('reportError 自身抛错时，它的异常转交全局错误处理，请求结果不受影响', async () => {
    const globalErrors = captureGlobalErrors();
    const reporterBroken = new Error('reporter broken');
    const { http } = setup(() => ({ status: 500 }), {
      onError: () => {
        throw new Error('toast broken');
      },
      reportError: () => {
        throw reporterBroken;
      },
    });
    await expect(http.get('/x')).rejects.toMatchObject({ kind: 'http' });
    await wait(0);
    expect(globalErrors).toEqual([reporterBroken]);
  });

  it('会话失效处理失败同样交给 reportError', async () => {
    const reported: unknown[] = [];
    const broken = new Error('navigation failed');
    const { http, expire } = setup(() => ({ status: 401 }), {
      reportError: error => reported.push(error),
    });
    expire.mockRejectedValueOnce(broken);
    await expect(http.get('/a')).rejects.toMatchObject({ kind: 'unauthorized' });
    expect(reported).toEqual([broken]);
  });
});

describe('会话失效', () => {
  it('expire 同步清除登录态时，并发的 401 仍都等待同一次失效完成', async () => {
    const { http, expire } = setup(config => ({ status: 401, delay: Number(config.url) }));
    const settledAt: number[] = [];
    let expiredAt = Number.POSITIVE_INFINITY;
    expire.mockImplementation(async () => {
      session = undefined;
      await wait(30);
      expiredAt = Date.now();
    });
    const requests = ['0', '5', '10'].map(url =>
      http.get(url).catch(() => settledAt.push(Date.now())),
    );
    await Promise.all(requests);
    expect(expire).toHaveBeenCalledTimes(1);
    expect(settledAt).toHaveLength(3);
    expect(settledAt.every(time => time >= expiredAt)).toBe(true);
  });

  it('401 返回 HTML 错误页时按状态码归为认证失败，触发会话失效', async () => {
    const { http, expire } = setup(() => ({ status: 401, data: '<html>Unauthorized</html>' }));
    await expect(http.get('/a')).rejects.toMatchObject({ kind: 'unauthorized', status: 401 });
    expect(expire).toHaveBeenCalledTimes(1);
  });

  it('响应包中的失效码同样触发会话失效，且不触发 onError', async () => {
    const { http, expire, onError } = setup(() => ({ data: { code: 1001, message: 'expired' } }));
    await expect(http.get('/a')).rejects.toMatchObject({ kind: 'unauthorized', code: 1001 });
    expect(expire).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('旧会话迟到的 401 不影响新会话', async () => {
    const { http, expire } = setup(() => ({ status: 401, delay: 20 }));
    const pending = http.get('/slow');
    login('s2'); // 请求返回前已重新登录
    await expect(pending).rejects.toMatchObject({ kind: 'unauthorized' });
    expect(expire).not.toHaveBeenCalled();
    expect(session?.id).toBe('s2');
  });

  it('失效处理失败时转交全局错误处理，同一会话下次认证失败会重试', async () => {
    const globalErrors = captureGlobalErrors();
    const broken = new Error('navigation failed');
    const { http, expire } = setup(() => ({ status: 401 }));
    expire.mockRejectedValueOnce(broken);
    await expect(http.get('/a')).rejects.toMatchObject({ kind: 'unauthorized' });
    await wait(0);
    expect(globalErrors).toEqual([broken]);
    await expect(http.get('/b')).rejects.toMatchObject({ kind: 'unauthorized' });
    expect(expire).toHaveBeenCalledTimes(2);
  });

  it('失效后重新登录，再次失效会再处理一次', async () => {
    const { http, expire } = setup(() => ({ status: 401 }));
    await expect(http.get('/a')).rejects.toBeInstanceOf(HttpError);
    login('s2');
    await expect(http.get('/b')).rejects.toBeInstanceOf(HttpError);
    expect(expire).toHaveBeenCalledTimes(2);
  });

  it('失效处理中读取会话失败：转交全局错误处理并跳过失效，调用方仍收到原始错误', async () => {
    const globalErrors = captureGlobalErrors();
    const broken = new Error('store broken');
    let reads = 0;
    const expire = vi.fn();
    const { http } = setup(() => ({ status: 401 }), {
      session: {
        current: () => {
          reads += 1;
          if (reads > 1) throw broken;
          return session;
        },
        expire,
      },
    });
    await expect(http.get('/a')).rejects.toMatchObject({ kind: 'unauthorized' });
    expect(expire).not.toHaveBeenCalled();
    await wait(0);
    expect(globalErrors).toEqual([broken]);
  });

  it('未登录、credential、anonymous 的 401 按普通错误处理', async () => {
    const { http, expire, onError, calls } = setup(() => ({ status: 401 }));
    await expect(http.get('/a', { authMode: 'credential' })).rejects.toBeInstanceOf(HttpError);
    await expect(http.post('/login', {}, { authMode: 'anonymous' })).rejects.toBeInstanceOf(
      HttpError,
    );
    session = undefined;
    await expect(http.get('/b')).rejects.toBeInstanceOf(HttpError);
    expect(expire).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(3);
    expect(calls[0]?.headers.Authorization).toBe('Bearer s1');
    expect(calls[1]?.headers.Authorization).toBeUndefined();
  });
});

describe('请求组装', () => {
  it('请求头按顺序覆盖（不区分大小写），空值不发送，自定义字段不进入 axios', async () => {
    const { http, calls } = setup(() => ok(null), {
      headers: () => ({ 'X-Lang': 'zh', 'x-tenant': 2, 'X-Empty': '' }),
    });
    const options = {
      headers: { 'x-lang': 'en', authorization: 'Custom' },
      auth: { username: 'u' },
    };
    // 变量传入不做多余属性检查：模拟调用方误传 axios 的 auth 字段
    await http.get('/x', { ...options, authMode: 'credential' as const });
    const headers = calls[0]?.headers;
    expect(headers?.get('X-Lang')).toBe('en');
    expect(headers?.get('X-Tenant')).toBe('2');
    expect(headers?.has('X-Empty')).toBe(false);
    expect(headers?.get('Authorization')).toBe('Custom');
    expect(calls[0]?.auth).toBeUndefined();
  });

  it('session 模式禁止单次请求更改会话凭证，且请求不发出；同值允许', async () => {
    const { http, calls, onError } = setup(() => ok(null));
    await expect(http.get('/x', { headers: { authorization: 'Bearer other' } })).rejects.toThrow(
      /credential/,
    );
    expect(calls).toHaveLength(0);
    expect(onError).not.toHaveBeenCalled();
    await expect(http.get('/x', { headers: { Authorization: 'Bearer s1' } })).resolves.toBeNull();
  });

  it('并发请求的会话快照互不干扰（记在各自的请求配置上）', async () => {
    const { http, calls } = setup(() => ok(null));
    await Promise.all([http.get('/a'), http.get('/b', { authMode: 'anonymous' }), http.get('/c')]);
    const auth = calls.map(call => call.headers.Authorization);
    expect(auth).toEqual(['Bearer s1', undefined, 'Bearer s1']);
  });

  it('保留 axios 默认请求头，单次超时覆盖默认超时', async () => {
    const { http, calls } = setup(() => ok(null));
    await http.get('/a');
    await http.get('/b', { timeout: 5000 });
    expect(calls[0]?.headers.get('Accept')).toContain('application/json');
    expect(calls[0]?.timeout).toBe(15_000);
    expect(calls[1]?.timeout).toBe(5000);
  });

  it('请求头优先级为 单次 > 会话 > 公共 > axios 默认', async () => {
    const { http, calls } = setup(() => ok(null), {
      headers: () => ({ accept: 'application/vnd.app+json', 'X-Lang': 'zh', authorization: 'x' }),
    });
    await http.get('/a');
    await http.get('/b', { headers: { 'x-lang': 'en' } });
    // 公共请求头覆盖 axios 默认的 Accept；会话凭证覆盖公共请求头中的同名字段
    expect(calls[0]?.headers.get('Accept')).toBe('application/vnd.app+json');
    expect(calls[0]?.headers.get('Authorization')).toBe('Bearer s1');
    expect(calls[0]?.headers.get('X-Lang')).toBe('zh');
    // 单次请求头覆盖公共请求头
    expect(calls[1]?.headers.get('X-Lang')).toBe('en');
  });

  it('查询参数使用自定义序列化规则', async () => {
    const uris: string[] = [];
    const { http } = setup(
      config => {
        uris.push(axios.getUri(config));
        return ok(null);
      },
      {
        paramsSerializer: params =>
          new URLSearchParams(
            Object.entries(params).flatMap(([key, value]) =>
              (Array.isArray(value) ? value : [value]).map(item => [key, String(item)]),
            ),
          ).toString(),
      },
    );
    await http.get('/list', { params: { id: [1, 2] } });
    expect(uris[0]).toBe('https://api.test/list?id=1&id=2');
  });

  it('FormData 原样发送，不设置 JSON Content-Type', async () => {
    const { http, calls } = setup(() => ok(null));
    const form = new FormData();
    form.append('file', new Blob(['x']), 'a.txt');
    await http.post('/upload', form);
    expect(calls[0]?.data).toBe(form);
    expect(String(calls[0]?.headers.getContentType() ?? '')).not.toContain('application/json');
  });

  it('快捷方法使用对应的 HTTP 方法，并把请求体按 JSON 发送', async () => {
    const { http, calls } = setup(() => ok(null));
    await http.put('/item/1', { name: 'a' });
    await http.patch('/item/1', { name: 'b' }, { params: { force: 1 } });
    expect(calls.map(call => call.method)).toEqual(['put', 'patch']);
    expect(calls[0]?.data).toBe('{"name":"a"}');
    expect(calls[1]?.params).toEqual({ force: 1 });
  });

  it('查询参数可直接传入没有索引签名的具名参数类型', async () => {
    interface DeviceListParams {
      hid: number;
      keyword?: string;
    }
    const params: DeviceListParams = { hid: 1 };
    const { http, calls } = setup(() => ok([]));
    await http.get('/devices', { params });
    expect(calls[0]?.params).toEqual({ hid: 1 });
  });
});

describe('原始响应与文件下载', () => {
  it('requestWithResponse 与 request 一样解包，另返回状态码、标准 Headers 与原始响应体', async () => {
    const { http } = setup(() => ({
      data: { code: 0, message: 'ok', data: [1], ts: 1700000000000 },
      headers: { 'x-trace': 'abc', 'x-multi': ['1', '2'] },
    }));
    const response = await http.requestWithResponse<number[]>({ method: 'GET', url: '/models' });
    expect(response.data).toEqual([1]);
    expect(response.body).toMatchObject({ ts: 1700000000000 });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-trace')).toBe('abc');
    expect(response.headers.get('x-multi')).toBe('1, 2');
  });

  it('requestWithResponse 遇到失效码同样触发会话失效', async () => {
    const { http, expire } = setup(() => ({ data: { code: 1001, message: 'expired' } }));
    await expect(http.requestWithResponse({ method: 'GET', url: '/models' })).rejects.toMatchObject(
      {
        kind: 'unauthorized',
      },
    );
    expect(expire).toHaveBeenCalledTimes(1);
  });

  it('文件下载原样返回：JSON 文件即使内容像失败的响应包，也不因 Content-Type 判为失败', async () => {
    const file = new Blob([JSON.stringify({ code: 2001, message: 'x' })], {
      type: 'application/json',
    });
    const { http } = setup(() => ({ data: file, headers: { 'content-type': 'application/json' } }));
    await expect(http.get('/export', { responseType: 'blob' })).resolves.toBe(file);
  });

  it('普通入口收到 204 归为 contract；requestNoContent 收到 204 返回 undefined', async () => {
    const { http } = setup(() => ({ status: 204, data: '' }));
    await expect(http.delete('/item')).rejects.toMatchObject({ kind: 'contract' });
    await expect(
      http.requestNoContent({ method: 'DELETE', url: '/item' }),
    ).resolves.toBeUndefined();
  });

  it('requestNoContent 收到 200：业务失败按业务错误，成功包按 contract', async () => {
    const failure = setup(() => ({ data: { code: 2001, message: 'x' } }));
    await expect(
      failure.http.requestNoContent({ method: 'DELETE', url: '/item' }),
    ).rejects.toMatchObject({ kind: 'business' });
    const success = setup(() => ok(null));
    await expect(
      success.http.requestNoContent({ method: 'DELETE', url: '/item' }),
    ).rejects.toMatchObject({ kind: 'contract' });
  });

  it('text 响应不解包、不解析', async () => {
    const { http } = setup(() => ({ data: '{"code":2001}' }));
    await expect(http.get('/file', { responseType: 'text' })).resolves.toBe('{"code":2001}');
  });
});

describe('安全与诊断', () => {
  it('指向其他地址的绝对 URL 仍发往 baseURL 所在的源', async () => {
    const uris: string[] = [];
    const { http } = setup(config => {
      uris.push(axios.getUri(config));
      return ok(null);
    });
    await http.get('https://evil.test/steal');
    expect(new URL(uris[0] ?? '').origin).toBe('https://api.test');
  });

  it.each([
    '',
    '   ',
    'ftp://files.test',
    'javascript:alert(1)',
    'http://',
    '//other.example',
    'api',
    'https://user:pass@api.test',
    'https://api.test\\path',
    // 没有页面地址（非浏览器环境）时无法确定路径所属的源
    '/api',
  ])('baseURL 不符合约定的形式时创建失败：%j', baseURL => {
    expect(() => createHttpClient({ baseURL })).toThrow(TypeError);
  });

  it('baseURL 校验失败时报错信息不回显输入（被拒绝的地址可能含账号密码）', () => {
    expect(() => createHttpClient({ baseURL: 'https://user:secret@api.test' })).toThrow(
      /^Invalid baseURL: expected an http\(s\) URL or a root-relative path$/,
    );
  });

  it('注入凭证前校验实际请求地址的源，不一致时不发送', async () => {
    // 模拟地址拼接得到其他源（正常情况下 baseURL 规范化与 allowAbsoluteUrls 已避免），验证最后一道检查
    vi.spyOn(axios.Axios.prototype, 'getUri').mockReturnValue('https://evil.test/steal');
    const { http, calls, onError } = setup(() => ok(null));
    await expect(http.get('/x')).rejects.toThrow('outside the baseURL origin');
    expect(calls).toHaveLength(0);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('toResult', () => {
  it('HttpError 转为失败结果', async () => {
    const { http } = setup(() => ({ status: 500 }));
    const result = await toResult(http.get('/x'));
    expect(result.ok).toBe(false);
  });
});
