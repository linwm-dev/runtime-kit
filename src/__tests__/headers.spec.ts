/**
 * 请求头合并与响应头转换。
 */
import { AxiosHeaders } from 'axios';
import { describe, expect, it } from 'vitest';

import { mergeHeaders, toHeaders } from '../headers.ts';

describe('mergeHeaders', () => {
  it('后者覆盖前者，名称不区分大小写', () => {
    const headers = mergeHeaders({ 'X-Lang': 'zh', Accept: 'a' }, { 'x-lang': 'en' });
    expect(headers.get('X-Lang')).toBe('en');
    expect(headers.get('accept')).toBe('a');
  });

  it('null、undefined 与空字符串表示不提供，不会覆盖已有值', () => {
    const headers = mergeHeaders({ A: '1', B: '2', C: '3' }, { A: null, B: undefined, C: '' });
    expect(headers.toJSON()).toEqual({ A: '1', B: '2', C: '3' });
  });

  it('数字与布尔值转为字符串；跳过未提供的来源', () => {
    const headers = mergeHeaders(undefined, { 'X-Tenant': 2, 'X-Debug': false });
    expect(headers.get('X-Tenant')).toBe('2');
    expect(headers.get('X-Debug')).toBe('false');
  });
});

describe('toHeaders', () => {
  it('转换为标准 Headers，多值逐个追加，空值跳过', () => {
    const source = new AxiosHeaders({ 'content-type': 'application/json' });
    source.set('set-cookie', ['a=1', 'b=2']);
    const headers = toHeaders(source);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  });

  it('普通对象形式的响应头同样可以转换', () => {
    const headers = toHeaders({ 'x-trace': 'abc', 'x-empty': null, 'x-missing': undefined });
    expect(headers.get('x-trace')).toBe('abc');
    expect(headers.has('x-empty')).toBe(false);
    expect(headers.has('x-missing')).toBe(false);
  });
});
