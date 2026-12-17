/**
 * 结果对象：只转换 HttpError，程序缺陷照常抛出。
 */
import { describe, expect, it } from 'vitest';

import { HttpError } from '../errors.ts';
import { toResult } from '../result.ts';

describe('toResult', () => {
  it('成功时 ok 为 true 并带上数据', async () => {
    await expect(toResult(Promise.resolve(1))).resolves.toEqual({ ok: true, data: 1 });
  });

  it('HttpError 转为失败结果', async () => {
    const error = new HttpError('business', 'x');
    await expect(toResult(Promise.reject(error))).resolves.toEqual({ ok: false, error });
  });

  it('其他异常原样抛出，不会被吞掉', async () => {
    const bug = new TypeError('bug');
    await expect(toResult(Promise.reject(bug))).rejects.toBe(bug);
  });
});
