/**
 * 对象键、访问地址与文件扩展名的换算。
 *
 * 对象键（object key）是对象在 Bucket 中的完整路径，如 `images/2026/a.png`，不带前导 `/`。
 * 业务数据里常保存访问地址（经 CDN 或源站域名），删除等操作需要换回对象键。
 */

/** 对象键的最大长度（UTF-8 字节），OSS 的限制 */
const MAX_KEY_BYTES = 1023;

/** URL 协议前缀，如 `https:`、`blob:` */
const SCHEME = /^[a-z][a-z\d+.-]*:/i;

/**
 * 规范化上传时使用的对象键：去掉前导 `/`（后端返回的路径常带 `/`，OSS 的键不带）。
 *
 * @throws {TypeError} 键为空、以 `\` 开头或超过 1023 字节
 */
export const normalizeObjectKey = (key: string): string => {
  const normalized = key.replace(/^\/+/, '');
  if (
    !normalized ||
    normalized.startsWith('\\') ||
    new TextEncoder().encode(normalized).length > MAX_KEY_BYTES
  ) {
    throw new TypeError('Invalid OSS object key');
  }
  return normalized;
};

/**
 * 访问地址或对象键 → 对象键。
 *
 * - http(s) 地址取路径部分并解码，不论经 CDN 还是源站域名访问，得到同一个键；
 * - 不带协议的值视为对象键，去掉前导 `/`（以 `//` 开头的视为省略协议的地址）；
 * - 其他协议（`blob:`、`data:` 等）、无法解析的地址或空路径返回 `undefined`，调用方据此跳过删除。
 */
export const toObjectKey = (reference: string): string | undefined => {
  const value = reference.trim();
  if (!value) return undefined;
  const isUrl = SCHEME.test(value) || value.startsWith('//');
  if (!isUrl) return value.replace(/^\/+/, '') || undefined;
  try {
    const url = new URL(value.startsWith('//') ? `https:${value}` : value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return decodeURIComponent(url.pathname).replace(/^\/+/, '') || undefined;
  } catch {
    // 地址不合法，或路径中有无法解码的 % 序列
    return undefined;
  }
};

/**
 * 访问域名 + 对象键 → 访问地址。两者之间恰好一个 `/`；键的每一段按 URL 规则编码，
 * 与 `toObjectKey` 的解码对应（含空格、中文等字符的键也能往返换算）。
 *
 * @param baseURL 访问域名（可带路径前缀），如 `https://cdn.example.com`
 */
export const toObjectUrl = (baseURL: string, key: string): string => {
  const path = key.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
  return `${baseURL.replace(/\/+$/, '')}/${path}`;
};

/**
 * 文件扩展名（带点，小写），如 `.png`。没有扩展名时为空串；以点开头的隐藏文件（如 `.env`）
 * 不视为扩展名。常用于向后端申请上传位置。
 */
export const getFileExtension = (fileName: string): string => {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 && dot < fileName.length - 1 ? fileName.slice(dot).toLowerCase() : '';
};
