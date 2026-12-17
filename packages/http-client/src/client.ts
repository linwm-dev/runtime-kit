import axios from 'axios';

import { createNotifier, createReporter } from './callbacks.ts';
import { HttpError, toHttpError } from './errors.ts';
import { mergeHeaders, toHeaders } from './headers.ts';
import { assertSameOrigin, resolveBaseURL } from './url.ts';

import type {
  AxiosAdapter,
  AxiosProgressEvent,
  AxiosRequestConfig,
  AxiosResponse,
  InternalAxiosRequestConfig,
} from 'axios';
import type { ErrorReporter } from './callbacks.ts';
import type { Envelope } from './envelope.ts';
import type { HeaderRecord } from './headers.ts';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * 认证策略（不叫 auth，避免与 axios 的 HTTP Basic 认证选项混淆）：
 * - 'session'（默认）：附加并保护会话凭证；认证失败按会话快照处理失效
 * - 'credential'：允许覆盖凭证，认证失败按普通错误处理（如校验当前密码或其他凭证）
 * - 'anonymous'：不附加会话凭证，认证失败按普通错误处理（登录、公开接口）
 */
export type AuthMode = 'session' | 'credential' | 'anonymous';

/** 单次请求的选项。只开放这些字段，按白名单逐项映射给 axios */
export interface RequestOptions<T = unknown> {
  /** 查询参数（普通对象，可直接传入具名的参数类型） */
  params?: object;
  /** 单次请求头，优先级最高；session 模式禁止更改会话凭证（同值重传允许） */
  headers?: HeaderRecord;
  signal?: AbortSignal;
  /** 超时（ms），不传使用客户端默认值 */
  timeout?: number;
  /** 响应类型，默认 'json'（严格解析，非法 JSON 归为 'contract'）；只有 'json' 按响应包解包 */
  responseType?: 'json' | 'text' | 'blob' | 'arraybuffer';
  /** 跨域请求是否携带 Cookie */
  withCredentials?: boolean;
  /** 上传进度（axios 原生事件）；回调失败交给 reportError，不影响请求 */
  onUploadProgress?: (event: AxiosProgressEvent) => void | Promise<void>;
  /** 下载进度（axios 原生事件）；同上 */
  onDownloadProgress?: (event: AxiosProgressEvent) => void | Promise<void>;
  /** 失败时不触发全局 onError（错误照常抛出），由调用方自行提示 */
  silent?: boolean;
  authMode?: AuthMode;
  /** 运行时校验并确定数据类型（如 Schema 的 parse）；抛错时归为 'contract' */
  parse?: (data: unknown) => T;
}

export interface RequestConfig<T = unknown> extends RequestOptions<T> {
  method: HttpMethod;
  url: string;
  /** 请求体：普通对象按 JSON 发送，FormData / Blob 等按原样发送 */
  body?: unknown;
}

/**
 * 明确返回 HTTP 204 的接口配置：不执行数据校验，也不开放其他响应类型。
 * 失败响应仍按 JSON 解析，支持统一 HTTP 与业务错误处理。
 */
export type NoContentRequestConfig = Omit<RequestConfig, 'parse' | 'responseType'>;

/** 完整响应：数据与 request 相同（同样解包、检查业务码），另附状态码、响应头与解包前的响应体 */
export interface HttpResponse<T> {
  readonly data: T;
  /** 解包前的响应体（如响应包中 data 以外的字段） */
  readonly body: unknown;
  readonly status: number;
  readonly headers: Headers;
}

/** 登录会话；current 返回快照，不返回后续会被原地修改的对象 */
export interface Session {
  /**
   * 会话标识，用来判断请求属于哪个会话。每次登录必须产生新的标识，刷新 token 时保持不变；
   * 在应用层生成，不用 token 代替；恢复持久化登录态时也产生本次运行的新标识。
   */
  readonly id: string;
  /** 该会话附加到请求上的凭证请求头 */
  readonly headers: HeaderRecord;
}

/** 会话适配器：会话状态归应用所有，客户端只读取当前会话、通知会话失效 */
export interface SessionAdapter {
  /** 状态读取：当前会话，未登录时返回 undefined */
  current(): Session | undefined;
  /** 命令：会话失效（清理登录态、跳转登录页等）。客户端会等待它完成；失败后下次认证失败会重试 */
  expire(session: Session): void | Promise<void>;
}

export interface RequestContext {
  readonly method: HttpMethod;
  readonly url: string;
}

export interface HttpClientOptions {
  /**
   * 接口根地址：http(s) 绝对地址，或以单个 / 开头的同源路径（如 /api，浏览器中按当前页面补全）。
   * 创建时校验并规范化；不接受相对路径、协议相对地址（//host）、反斜杠与账号密码。
   * 所有请求都发往它所在的源（origin），注入凭证前会再次校验实际请求地址。
   */
  baseURL: string;
  /** 默认超时（ms），默认 15000 */
  timeout?: number;
  /** 状态读取：公共请求头，每次请求时读取；凭证由 session 提供，不放在这里 */
  headers?: () => HeaderRecord;
  /** 查询参数序列化（如数组写作 a=1&a=2），不传使用 axios 默认规则 */
  paramsSerializer?: (params: object) => string;
  /** 响应包解包规则；不传则直接返回响应体 */
  envelope?: Envelope;
  session?: SessionAdapter;
  /** 通知：请求最终失败（静默请求、主动取消、已按会话失效处理的除外）；回调失败交给 reportError */
  onError?: (error: HttpError, context: RequestContext) => void | Promise<void>;
  /**
   * 回调（onError、进度回调、session 的方法）自身抛出的异常交给它处理。回调失败属于应用代码缺陷，
   * 不能改变请求本身的结果。默认在微任务中重新抛出，交给运行环境的全局错误处理（浏览器中为
   * window 的 error 事件与错误监控）；Node.js 中默认行为会触发 uncaughtException，应传入自己的记录函数。
   */
  reportError?: ErrorReporter;
  /** axios 适配器：用于测试或特殊运行环境 */
  adapter?: AxiosAdapter;
}

export interface HttpClient {
  /** 发送请求并返回数据（JSON 响应按响应包解包） */
  request<T>(config: RequestConfig<T>): Promise<T>;
  /** 同 request，另返回状态码、响应头与解包前的响应体 */
  requestWithResponse<T>(config: RequestConfig<T>): Promise<HttpResponse<T>>;
  /** 明确约定 HTTP 204 成功的接口，返回 void；其他成功状态表示契约不符 */
  requestNoContent(config: NoContentRequestConfig): Promise<void>;
  get<T>(url: string, options?: RequestOptions<T>): Promise<T>;
  delete<T>(url: string, options?: RequestOptions<T>): Promise<T>;
  post<T>(url: string, body?: unknown, options?: RequestOptions<T>): Promise<T>;
  put<T>(url: string, body?: unknown, options?: RequestOptions<T>): Promise<T>;
  patch<T>(url: string, body?: unknown, options?: RequestOptions<T>): Promise<T>;
}

/**
 * 随 axios 请求配置传递的自定义字段。它们是普通字符串键，axios 合并配置时原样保留：
 * - authMode、requestHeaders：封装层写入，请求拦截器读取。单次请求头不放进 axios 的 headers，
 *   因为进入拦截器时 headers 已混入 axios 默认头，无法再区分「单次」与「默认」两层优先级；
 * - session：请求拦截器写入的发送时会话快照，失败处理从 error.config / response.config 读取。
 * 不做全局类型扩展（declare module 'axios'），不改动使用方整个应用的 axios 类型。
 */
interface RequestExtras {
  authMode?: AuthMode;
  requestHeaders?: HeaderRecord | undefined;
  session?: Session | undefined;
}

const DEFAULT_TIMEOUT = 15_000;

/** 读取请求拦截器记录在本次请求配置上的会话快照 */
const readSession = (config: (InternalAxiosRequestConfig & RequestExtras) | undefined) =>
  config?.session;

export const createHttpClient = (options: HttpClientOptions): HttpClient => {
  // 交给 axios 的是规范化后的绝对地址：之后的地址拼接不再受页面路径与根路径写法影响
  const base = resolveBaseURL(options.baseURL);
  const report = createReporter(options.reportError);
  const notify = createNotifier(report);
  const instance = axios.create({
    baseURL: base.href,
    // 指向其他地址的绝对 URL 也拼接到 baseURL 之下，请求始终发往 baseURL 所在的源
    allowAbsoluteUrls: false,
    timeout: options.timeout ?? DEFAULT_TIMEOUT,
    transitional: {
      // 超时单独报 ETIMEDOUT，ECONNABORTED 只表示连接被中止
      clarifyTimeoutError: true,
      // 严格解析 JSON：非法 JSON 报错，而不是作为字符串成功返回
      silentJSONParsing: false,
    },
    adapter: options.adapter,
    paramsSerializer: options.paramsSerializer && { serialize: options.paramsSerializer },
  });

  // ---- 会话失效：同一会话只处理一次，忽略旧会话迟到的认证失败 ----

  /** 同会话已开始的失效任务；expire 同步清除登录态后，并发的认证失败仍复用它 */
  let expiration: { readonly sessionId: string; readonly task: Promise<void> } | undefined;

  const expireSession = (snapshot: Session): Promise<void> => {
    if (expiration?.sessionId === snapshot.id) return expiration.task;
    const adapter = options.session;
    if (!adapter) return Promise.resolve();

    let current: Session | undefined;
    try {
      current = adapter.current();
    } catch (cause) {
      // 无法确认会话：跳过失效，保留原始请求错误
      report(cause);
      return Promise.resolve();
    }
    // 当前未登录，或请求属于已结束的旧会话（迟到的认证失败）：不影响当前会话
    if (!current || current.id !== snapshot.id) return Promise.resolve();

    // 先登记任务，再异步调用命令，避免命令同步执行期间重入
    const session = current;
    const task: Promise<void> = Promise.resolve()
      .then(() => adapter.expire(session))
      .catch((cause: unknown) => {
        report(cause);
        // 失效处理失败时登录态可能没有清理：撤销记录，下次认证失败再重试
        if (expiration?.task === task) expiration = undefined;
      });
    expiration = { sessionId: session.id, task };
    return task;
  };

  // ---- axios 请求拦截器：读取会话快照并注入请求头（每个客户端实例只注册一次） ----

  instance.interceptors.request.use(
    (config: InternalAxiosRequestConfig & RequestExtras) => {
      // 注入凭证前确认目标仍在 baseURL 的源内。getUri 与 axios 发送时的地址拼接规则一致
      assertSameOrigin(instance.getUri(config), base);

      const authMode = config.authMode ?? 'session';
      const current = authMode === 'anonymous' ? undefined : options.session?.current();
      const session = current && { id: current.id, headers: { ...current.headers } };
      const credentials = mergeHeaders(session?.headers);
      const requested = mergeHeaders(config.requestHeaders);

      if (authMode === 'session') {
        // AxiosHeaders 按名称忽略大小写；空值已跳过、不算改写；同值重传允许
        for (const [name, value] of Object.entries(credentials.toJSON())) {
          if (requested.has(name) && requested.get(name) !== value) {
            // 只包含字段名，不把凭证值写入异常；配置错误原样抛出且阻止发送
            throw new Error(
              `Cannot override session credential header "${name}" in session mode; use credential mode`,
            );
          }
        }
      }

      // 优先级：单次 > 会话 > 公共 > axios 默认（此时 config.headers 只含 axios 默认头）
      config.headers.set(
        mergeHeaders(options.headers?.(), session?.headers, config.requestHeaders),
      );
      config.session = session;
      return config;
    },
    undefined,
    // 准备逻辑全同步；不设置 onRejected，准备失败时 axios 直接拒绝、不发送请求
    { synchronous: true },
  );

  // ---- 薄封装：类型化返回、业务解包与唯一的失败处理入口 ----

  /**
   * 包装调用方的进度回调。XHR 适配器中进度回调抛错本就不影响请求，但 fetch 适配器在数据流中
   * 调用它，抛错可能中断请求，因此统一按通知处理。
   */
  const toProgressHandler = (
    handler: ((event: AxiosProgressEvent) => void | Promise<void>) | undefined,
  ) =>
    handler &&
    ((event: AxiosProgressEvent) => {
      notify(() => handler(event));
    });

  /** 按白名单映射为 axios 配置，调用方的其他字段不会进入 axios */
  const toAxiosConfig = (config: RequestConfig): AxiosRequestConfig & RequestExtras => ({
    method: config.method,
    url: config.url,
    data: config.body,
    params: config.params,
    signal: config.signal,
    timeout: config.timeout,
    responseType: config.responseType ?? 'json',
    withCredentials: config.withCredentials,
    onUploadProgress: toProgressHandler(config.onUploadProgress),
    onDownloadProgress: toProgressHandler(config.onDownloadProgress),
    authMode: config.authMode ?? 'session',
    requestHeaders: config.headers,
  });

  /**
   * 发送请求并用 read 读取结果。
   * - 请求失败：归类为 HttpError，按发送时的会话快照处理失效，或通知一次 onError，然后抛出；
   * - 非预期异常（配置错误、请求准备失败、程序缺陷）：不转换、不通知，原样抛出。
   */
  const execute = async <R>(
    config: RequestConfig,
    read: (response: AxiosResponse<unknown>) => R,
  ): Promise<R> => {
    let response: AxiosResponse<unknown> | undefined;
    try {
      response = await instance.request<unknown>(toAxiosConfig(config));
      return read(response);
    } catch (cause) {
      const error = toHttpError(cause);
      if (!error) throw cause;
      // 传输失败从 error.config 取快照；业务解包失败从 response.config 取快照
      const session = readSession(axios.isAxiosError(cause) ? cause.config : response?.config);
      const authMode = config.authMode ?? 'session';
      if (error.kind === 'unauthorized' && authMode === 'session' && session) {
        // 会话失效由 session.expire 统一处理（清理登录态、跳转），不再触发全局错误通知
        await expireSession(session);
      } else if (!config.silent && error.kind !== 'canceled') {
        notify(() => options.onError?.(error, { method: config.method, url: config.url }));
      }
      throw error;
    }
  };

  /** 确定数据类型：提供 parse 时由它校验，失败归为 'contract' */
  const parseData = <T>(data: unknown, config: RequestConfig<T>, status: number): T => {
    // 信任边界：未提供 parse 时，类型由接口声明保证（整个客户端唯一的类型断言）
    if (!config.parse) return data as T;
    try {
      return config.parse(data);
    } catch (cause) {
      throw new HttpError(
        'contract',
        'Response data failed validation',
        { status, data },
        { cause },
      );
    }
  };

  /** JSON 解包，其他类型保持原样；校验在同一失败流程内执行 */
  const readData = <T>(response: AxiosResponse<unknown>, config: RequestConfig<T>): T => {
    if (response.status === 204) {
      // 普通入口声明会返回数据，不能把无内容响应断言为 T；204 走专用的 void 入口
      throw new HttpError('contract', 'Expected response data; use requestNoContent for HTTP 204', {
        status: response.status,
        data: response.data,
      });
    }
    const isJson = (config.responseType ?? 'json') === 'json';
    const data =
      options.envelope && isJson
        ? options.envelope.unwrap(response.data, response.status)
        : response.data;
    return parseData(data, config, response.status);
  };

  const request = <T>(config: RequestConfig<T>): Promise<T> =>
    execute(config, response => readData(response, config));

  const requestWithResponse = <T>(config: RequestConfig<T>): Promise<HttpResponse<T>> =>
    execute(config, response => ({
      data: readData(response, config),
      body: response.data,
      status: response.status,
      headers: toHeaders(response.headers),
    }));

  const requestNoContent = (config: NoContentRequestConfig): Promise<void> =>
    execute({ ...config, responseType: 'json' }, response => {
      if (response.status === 204) return;
      // 后端可能用 HTTP 200 返回认证或业务失败，仍在受控流程内识别它
      if (options.envelope) options.envelope.unwrap(response.data, response.status);
      throw new HttpError('contract', 'Expected HTTP 204 No Content', {
        status: response.status,
        data: response.data,
      });
    });

  return {
    request,
    requestWithResponse,
    requestNoContent,
    get: <T>(url: string, requestOptions?: RequestOptions<T>) =>
      request<T>({ ...requestOptions, method: 'GET', url }),
    delete: <T>(url: string, requestOptions?: RequestOptions<T>) =>
      request<T>({ ...requestOptions, method: 'DELETE', url }),
    post: <T>(url: string, body?: unknown, requestOptions?: RequestOptions<T>) =>
      request<T>({ ...requestOptions, method: 'POST', url, body }),
    put: <T>(url: string, body?: unknown, requestOptions?: RequestOptions<T>) =>
      request<T>({ ...requestOptions, method: 'PUT', url, body }),
    patch: <T>(url: string, body?: unknown, requestOptions?: RequestOptions<T>) =>
      request<T>({ ...requestOptions, method: 'PATCH', url, body }),
  };
};
