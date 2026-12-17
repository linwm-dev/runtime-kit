/**
 * 地址边界：baseURL 的校验与规范化，以及发送前确认请求地址仍在 baseURL 的源（origin）内。
 * 两者共同保证会话凭证只会发往配置的后端，不会因为拼接规则或调用方传入的地址泄露到其他域名。
 */

/** 解析以 / 开头的 baseURL 时的基准：浏览器中为当前页面地址，其他环境没有基准 */
const pageHref = () => (typeof location === 'undefined' ? undefined : location.href);

/** http(s) 绝对地址 */
const ABSOLUTE_HTTP_URL = /^https?:\/\//i;
/** 以单个 / 开头的同源路径（排除协议相对地址 //host 与 /\host） */
const ROOT_PATH = /^\/(?![/\\])/;

/**
 * 解析并规范化 baseURL，返回绝对地址。只接受两种形式：
 * - http(s) 绝对地址；
 * - 以单个 / 开头的同源路径（如 /api），在浏览器中按当前页面补全为绝对地址，且补全后必须与页面同源。
 *
 * 其他形式都视为配置错误：相对路径（api）、协议相对地址（//host）、含反斜杠（URL 标准中
 * 反斜杠可改变主机）、含账号密码，以及无法确定源的环境（如 Node.js）中的路径形式。
 * 报错信息不回显输入：被拒绝的地址可能正含有账号密码。
 *
 * @throws {TypeError} baseURL 不符合上述形式
 */
export const resolveBaseURL = (baseURL: string): URL => {
  const page = pageHref();
  const pageOrigin = page === undefined ? undefined : new URL(page).origin;
  const isAbsolute = ABSOLUTE_HTTP_URL.test(baseURL);
  const isRootPath = ROOT_PATH.test(baseURL) && pageOrigin !== undefined;
  let resolved: URL | undefined;
  try {
    resolved =
      !baseURL.includes('\\') && (isAbsolute || isRootPath) ? new URL(baseURL, page) : undefined;
  } catch {
    resolved = undefined;
  }
  if (
    !resolved ||
    resolved.username ||
    resolved.password ||
    // 正则只看得到原始字符串；URL 解析会删除 Tab 与换行，'/\t/host' 会变成 //host，
    // 所以路径形式以解析结果为准，必须仍与页面同源
    (!isAbsolute && resolved.origin !== pageOrigin)
  ) {
    throw new TypeError('Invalid baseURL: expected an http(s) URL or a root-relative path');
  }
  return resolved;
};

/**
 * 确认请求地址在 baseURL 的源内。地址中可能含查询参数等数据，异常信息不包含地址本身。
 *
 * @throws {Error} 请求地址属于其他源
 */
export const assertSameOrigin = (requestURL: string, base: URL): void => {
  if (new URL(requestURL, base).origin !== base.origin) {
    throw new Error('Request URL is outside the baseURL origin');
  }
};
