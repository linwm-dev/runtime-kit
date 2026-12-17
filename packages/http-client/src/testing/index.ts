/**
 * 测试用的模拟后端：在 axios 适配器层截断请求，客户端的请求组装、响应包解包、公共请求头与会话处理
 * 都使用真实代码，只有「发出网络请求」被替换。只供测试导入（`@linwm-dev/http-client/testing`）。
 *
 * - 用 mock 登记接口的响应；未登记的请求直接以程序错误失败（不会到达任何真实主机），
 *   漏桩的接口会立刻暴露，而不是静默得到空数据；
 * - 记录全部请求（方法、路径、查询参数、请求体与请求头），用于断言最终提交给后端的内容；
 * - 每个用例结束后调用 reset 清空登记与记录。
 *
 * 模拟后端不假设响应包的格式：成功、失败的响应包由使用方按自己的后端约定构造，例如
 * `const apiOk = (data: unknown) => ({ body: { code: 0, message: 'ok', data } })`。
 */
import axios, { AxiosError, AxiosHeaders, CanceledError } from 'axios';

import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import type { HttpMethod } from '../client.ts';

/** 适配器收到的一次请求（已经过客户端的全部处理） */
export interface MockRequest {
  readonly method: HttpMethod;
  /** 完整地址（含查询参数） */
  readonly url: string;
  /** 路径（含 baseURL 中的路径部分），如 /api/users */
  readonly path: string;
  /** 查询参数（同名参数取最后一个） */
  readonly query: Readonly<Record<string, string>>;
  /** 请求体：JSON 与表单编码的请求体解析为对象，FormData 等按原样保留 */
  readonly body: unknown;
  /** 请求头（名称为小写） */
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * 一次模拟响应：
 * - `{ status, body, headers }`：收到响应，status 默认 200；body 为对象时按 JSON 返回；
 * - `{ error: 'network' | 'timeout' }`：没有收到响应。
 */
export type MockReply =
  | {
      readonly status?: number;
      readonly body?: unknown;
      readonly headers?: Readonly<Record<string, string>>;
    }
  | { readonly error: 'network' | 'timeout' };

/** 按请求计算响应；可返回 Promise，用于模拟慢请求 */
export type MockResolver = (request: MockRequest) => MockReply | Promise<MockReply>;

export interface MockOptions {
  /** 只响应一次，之后由同一接口的其他登记响应 */
  readonly once?: boolean;
}

export interface MockBackend {
  /** axios 适配器：传给 createHttpClient 的 adapter，或用 install 设为 axios 的默认适配器 */
  readonly adapter: AxiosAdapter;
  /**
   * 登记接口响应。同一接口登记多次时，先使用尚未用完的 once 响应，其次使用最后登记的常驻响应。
   */
  mock(
    method: HttpMethod,
    path: string,
    reply: MockReply | MockResolver,
    options?: MockOptions,
  ): void;
  /** 已发出的请求，可按方法与路径筛选 */
  requests(method?: HttpMethod, path?: string): readonly MockRequest[];
  /** 最近一次发往该接口的请求；没有时抛错，让断言直接失败并说明原因 */
  lastRequest(method: HttpMethod, path: string): MockRequest;
  /** 未登记就被请求的接口（正常应为空） */
  unhandledRequests(): readonly MockRequest[];
  /** 清空登记的响应与请求记录 */
  reset(): void;
  /**
   * 把本模拟后端设为 axios 的默认适配器，返回恢复原适配器的函数。axios 在创建实例时复制默认配置，
   * 所以必须在被测代码调用 createHttpClient 之前安装（如测试的 setup 文件顶层）。
   */
  install(): () => void;
}

/** HTTP 错误状态（如 500、502） */
export const replyStatus = (status: number, body: unknown = ''): MockReply => ({ status, body });

/** 没有收到响应：无法连接、连接被重置 */
export const replyNetworkError = (): MockReply => ({ error: 'network' });

/** 请求超时 */
export const replyTimeout = (): MockReply => ({ error: 'timeout' });

/**
 * 可在用例中手动完成的响应：用于验证加载状态、重复提交、页面卸载后响应返回等时序。
 * @example
 * const pending = createPendingReply();
 * backend.mock('GET', '/api/users', pending.resolver);
 * // ...断言加载中
 * pending.resolve({ body: { code: 0, data: [] } });
 */
export const createPendingReply = () => {
  let resolveReply: ((reply: MockReply) => void) | undefined;
  const promise = new Promise<MockReply>(resolve => {
    resolveReply = resolve;
  });
  return {
    resolver: (): Promise<MockReply> => promise,
    resolve: (reply: MockReply): void => {
      resolveReply?.(reply);
    },
  };
};

interface MockHandler {
  readonly method: HttpMethod;
  readonly path: string;
  readonly resolve: MockResolver;
  readonly isOnce: boolean;
}

const toRecord = (headers: AxiosHeaders) =>
  Object.fromEntries(
    Object.entries(headers.toJSON()).map(([name, value]) => [name.toLowerCase(), String(value)]),
  );

/** 请求体还原为对象，便于断言：JSON 字符串与表单编码按内容类型解析，其他按原样保留 */
const parseBody = (data: unknown, contentType: string): unknown => {
  if (typeof data !== 'string') return data;
  if (contentType.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(data));
  }
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return data;
  }
};

const toMockRequest = (config: InternalAxiosRequestConfig): MockRequest => {
  const url = new URL(axios.getUri(config));
  const headers = toRecord(AxiosHeaders.from(config.headers));
  return {
    method: (config.method ?? 'get').toUpperCase() as HttpMethod,
    url: url.href,
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    body: parseBody(config.data, headers['content-type'] ?? ''),
    headers,
  };
};

/** 请求被调用方取消（AbortSignal）时，以 axios 的取消错误结束 */
const waitForAbort = (config: InternalAxiosRequestConfig) =>
  new Promise<never>((_resolve, reject) => {
    // axios 的 signal 类型兼容旧版 AbortSignal 形状，这里只用标准 API
    const signal = config.signal as AbortSignal | undefined;
    if (!signal) return;
    const abort = () => {
      reject(new CanceledError(undefined, undefined, config));
    };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });

/** 按 axios 浏览器适配器的行为构造响应：JSON 响应体以字符串交给 axios，由它按 responseType 严格解析 */
const toResponse = (
  config: InternalAxiosRequestConfig,
  { status = 200, body, headers = {} }: Exclude<MockReply, { error: unknown }>,
): AxiosResponse => {
  const data =
    typeof body === 'string' || config.responseType !== 'json' ? body : JSON.stringify(body);
  const response: AxiosResponse = {
    data,
    status,
    statusText: '',
    headers: new AxiosHeaders({ 'content-type': 'application/json', ...headers }),
    config,
  };
  const validateStatus = config.validateStatus ?? ((value: number) => value >= 200 && value < 300);
  if (!validateStatus(status)) {
    throw new AxiosError(
      `Request failed with status code ${status}`,
      status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
      config,
      null,
      response,
    );
  }
  return response;
};

export const createMockBackend = (): MockBackend => {
  let handlers: MockHandler[] = [];
  const requests: MockRequest[] = [];
  const unhandled: MockRequest[] = [];

  const findHandler = (request: MockRequest) => {
    const matched = handlers.filter(
      handler => handler.method === request.method && handler.path === request.path,
    );
    const handler = matched.find(item => item.isOnce) ?? matched[matched.length - 1];
    if (handler?.isOnce) handlers = handlers.filter(item => item !== handler);
    return handler;
  };

  const adapter: AxiosAdapter = async config => {
    const request = toMockRequest(config);
    requests.push(request);
    const handler = findHandler(request);
    if (!handler) {
      unhandled.push(request);
      // 不是 AxiosError：客户端按程序缺陷原样抛出，测试会以该信息失败
      throw new Error(`Mock backend has no reply for ${request.method} ${request.path}`);
    }

    const reply = await Promise.race([handler.resolve(request), waitForAbort(config)]);
    if ('error' in reply) {
      if (reply.error === 'timeout') {
        throw new AxiosError(
          `timeout of ${config.timeout ?? 0}ms exceeded`,
          config.transitional?.clarifyTimeoutError ? AxiosError.ETIMEDOUT : AxiosError.ECONNABORTED,
          config,
        );
      }
      throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, config);
    }
    return toResponse(config, reply);
  };

  const filterRequests = (method?: HttpMethod, path?: string) =>
    requests.filter(
      request =>
        (method === undefined || request.method === method) &&
        (path === undefined || request.path === path),
    );

  return {
    adapter,
    mock: (method, path, reply, { once = false } = {}) => {
      handlers.push({
        method,
        path,
        resolve: typeof reply === 'function' ? reply : () => reply,
        isOnce: once,
      });
    },
    requests: filterRequests,
    lastRequest: (method, path) => {
      const matched = filterRequests(method, path);
      const request = matched[matched.length - 1];
      if (!request) throw new Error(`No request was sent to ${method} ${path}`);
      return request;
    },
    unhandledRequests: () => [...unhandled],
    reset: () => {
      handlers = [];
      requests.length = 0;
      unhandled.length = 0;
    },
    install: () => {
      const previous = axios.defaults.adapter;
      axios.defaults.adapter = adapter;
      return () => {
        axios.defaults.adapter = previous;
      };
    },
  };
};
