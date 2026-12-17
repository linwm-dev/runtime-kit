/**
 * 浏览器环境下的地址边界：页面固定在 https://app.test/console/，验证相对 baseURL 的规范化，
 * 以及协议相对地址、反斜杠等写法不会让请求发往其他源。
 * @vitest-environment happy-dom
 * @vitest-environment-options { "url": "https://app.test/console/" }
 */
import axios from 'axios';
import { describe, expect, it } from 'vitest';

import { createHttpClient } from '../client.ts';

import type { AxiosAdapter } from 'axios';

/** 记录 axios 实际拼接出的请求地址（与发送时的规则一致），按页面地址解析为绝对地址 */
const setup = (baseURL: string) => {
  const urls: URL[] = [];
  const adapter: AxiosAdapter = config => {
    urls.push(new URL(axios.getUri(config), location.href));
    return Promise.resolve({ data: null, status: 200, statusText: '', headers: {}, config });
  };
  const http = createHttpClient({
    baseURL,
    adapter,
    session: {
      current: () => ({ id: 's1', headers: { Authorization: 'Bearer s1' } }),
      expire: () => undefined,
    },
  });
  return { http, urls };
};

describe('浏览器中的 baseURL 与请求地址', () => {
  it('页面环境就绪', () => {
    expect(location.href).toBe('https://app.test/console/');
  });

  it('以 / 开头的路径按当前页面补全为同源绝对地址', async () => {
    const { http, urls } = setup('/api');
    await http.get('/devices');
    expect(urls[0]?.href).toBe('https://app.test/api/devices');
  });

  it('根路径加反斜杠开头的请求地址仍发往同源', async () => {
    const { http, urls } = setup('/');
    await http.get('\\other.example/path');
    expect(urls[0]?.origin).toBe('https://app.test');
  });

  it('指向其他地址的绝对 URL、协议相对地址仍发往 baseURL 所在的源', async () => {
    const { http, urls } = setup('https://api.test/v1');
    await http.get('https://other.example/steal');
    await http.get('//other.example/steal');
    expect(urls.map(url => url.origin)).toEqual(['https://api.test', 'https://api.test']);
  });

  it.each(['//other.example', '/\\other.example', '\\\\other.example', 'api', './api', '../api'])(
    '在浏览器中也会解析为 https 的非约定写法，创建时拒绝：%j',
    baseURL => {
      expect(() => setup(baseURL)).toThrow(TypeError);
    },
  );

  it.each(['/\t/other.example', '/\n/other.example', '/\r/other.example'])(
    '以 / 开头但解析后指向其他源的路径（URL 解析会删除 Tab 与换行），创建时拒绝：%j',
    baseURL => {
      expect(new URL(baseURL, location.href).origin).toBe('https://other.example');
      expect(() => setup(baseURL)).toThrow(TypeError);
    },
  );
});
