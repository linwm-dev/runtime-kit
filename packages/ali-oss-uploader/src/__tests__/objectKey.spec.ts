import { describe, expect, it } from 'vitest';

import { getFileExtension, normalizeObjectKey, toObjectKey, toObjectUrl } from '../objectKey.ts';

describe('toObjectKey', () => {
  it.each([
    ['https://cdn.test/images/a.png', 'images/a.png'],
    ['http://bucket.oss-cn-hangzhou.aliyuncs.com/images/a.png?x=1#y', 'images/a.png'],
    ['https://cdn.test/docs/%E6%8A%A5%E5%91%8A%201.pdf', 'docs/报告 1.pdf'],
    ['//cdn.test/images/a.png', 'images/a.png'],
    ['images/a.png', 'images/a.png'],
    ['/images/a.png', 'images/a.png'],
    ['  images/a.png  ', 'images/a.png'],
  ])('%s → %s', (reference, key) => {
    expect(toObjectKey(reference)).toBe(key);
  });

  it.each([
    ['空串', ''],
    ['只有空白', '   '],
    ['只有斜杠', '/'],
    ['没有路径的地址', 'https://cdn.test/'],
    ['blob 地址', 'blob:https://app.test/1234'],
    ['data 地址', 'data:image/png;base64,AAAA'],
    ['无法解码的路径', 'https://cdn.test/%E0%A4%A'],
    ['不合法的地址', 'https://'],
  ])('%s 返回 undefined', (_, reference) => {
    expect(toObjectKey(reference)).toBeUndefined();
  });
});

describe('toObjectUrl', () => {
  it('域名与键之间恰好一个斜杠', () => {
    expect(toObjectUrl('https://cdn.test/', '/images/a.png')).toBe('https://cdn.test/images/a.png');
    expect(toObjectUrl('https://cdn.test', 'images/a.png')).toBe('https://cdn.test/images/a.png');
  });

  it('保留域名中的路径前缀', () => {
    expect(toObjectUrl('https://cdn.test/static//', 'a.png')).toBe('https://cdn.test/static/a.png');
  });

  it('按段编码，并能由 toObjectKey 换算回原来的键', () => {
    const key = 'docs/报告 #1?.pdf';
    const url = toObjectUrl('https://cdn.test', key);
    expect(url).toBe('https://cdn.test/docs/%E6%8A%A5%E5%91%8A%20%231%3F.pdf');
    expect(toObjectKey(url)).toBe(key);
  });
});

describe('normalizeObjectKey', () => {
  it('去掉前导斜杠', () => {
    expect(normalizeObjectKey('//images/a.png')).toBe('images/a.png');
  });

  it.each([
    ['空串', ''],
    ['只有斜杠', '///'],
    ['以反斜杠开头', '\\images\\a.png'],
    ['超过 1023 字节', '键'.repeat(342)],
  ])('%s 抛出 TypeError', (_, key) => {
    expect(() => normalizeObjectKey(key)).toThrow(TypeError);
  });

  it('1023 字节以内可用', () => {
    expect(normalizeObjectKey('a'.repeat(1023))).toHaveLength(1023);
  });
});

describe('getFileExtension', () => {
  it.each([
    ['photo.PNG', '.png'],
    ['archive.tar.gz', '.gz'],
    ['README', ''],
    ['.env', ''],
    ['trailing.', ''],
  ])('%s → "%s"', (name, ext) => {
    expect(getFileExtension(name)).toBe(ext);
  });
});
