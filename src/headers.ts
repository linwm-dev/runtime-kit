import { AxiosHeaders } from 'axios';

import type { AxiosResponse } from 'axios';

/** 请求头取值：null、undefined 与空字符串表示「不提供」，不会发送 */
export type HeaderValue = string | number | boolean | null | undefined;
export type HeaderRecord = Readonly<Record<string, HeaderValue>>;

/** 按顺序合并请求头：后者覆盖前者，名称不区分大小写，空值跳过 */
export const mergeHeaders = (...sources: (HeaderRecord | undefined)[]): AxiosHeaders => {
  const headers = new AxiosHeaders();
  for (const source of sources) {
    if (!source) continue;
    for (const [name, value] of Object.entries(source)) {
      if (value === null || value === undefined || value === '') continue;
      headers.set(name, String(value));
    }
  }
  return headers;
};

/** 把 axios 的响应头转换为标准 Headers；多值响应头（如 set-cookie）逐个追加 */
export const toHeaders = (source: AxiosResponse['headers']): Headers => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(source)) {
    if (value === null || value === undefined) continue;
    const values: unknown[] = Array.isArray(value) ? value : [value];
    for (const item of values) headers.append(name, String(item));
  }
  return headers;
};
