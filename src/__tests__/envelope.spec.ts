/**
 * 响应包解包规则：成功取数据，失败按业务码归类，不是合法响应包时归为 contract。
 */
import { describe, expect, it } from 'vitest';

import { createCodeEnvelope } from '../envelope.ts';
import { HttpError } from '../errors.ts';

/** 执行解包并返回抛出的错误；没有抛错时让断言失败 */
const unwrapError = (run: () => unknown): HttpError => {
  try {
    run();
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error('expected unwrap to throw');
};

describe('createCodeEnvelope', () => {
  it('默认规则：code 为 0 时返回 data', () => {
    const envelope = createCodeEnvelope();
    expect(envelope.unwrap({ code: 0, message: 'ok', data: { id: 1 } }, 200)).toEqual({ id: 1 });
  });

  it('成功但没有 data 字段时返回 undefined', () => {
    expect(createCodeEnvelope().unwrap({ code: 0 }, 200)).toBeUndefined();
  });

  it('自定义字段名与字符串成功码', () => {
    const envelope = createCodeEnvelope({
      successCode: '0000',
      fields: { code: 'status', message: 'msg', data: 'result' },
    });
    expect(envelope.unwrap({ status: '0000', result: [1] }, 200)).toEqual([1]);
    const error = unwrapError(() => envelope.unwrap({ status: 'E01', msg: '库存不足' }, 200));
    expect(error).toMatchObject({
      kind: 'business',
      code: 'E01',
      message: '库存不足',
      status: 200,
    });
  });

  it('业务码按 === 比较：字符串 "0" 不等于数字 0', () => {
    const error = unwrapError(() => createCodeEnvelope().unwrap({ code: '0', data: 1 }, 200));
    expect(error.kind).toBe('business');
  });

  it('约定的失效码归为 unauthorized，并保留原始响应体', () => {
    const body = { code: 401, message: 'expired' };
    const error = unwrapError(() =>
      createCodeEnvelope({ unauthorizedCodes: [401] }).unwrap(body, 200),
    );
    expect(error).toMatchObject({ kind: 'unauthorized', code: 401, data: body });
  });

  it('message 不是字符串时错误信息为空串', () => {
    const error = unwrapError(() => createCodeEnvelope().unwrap({ code: 1, message: 42 }, 200));
    expect(error.message).toBe('');
  });

  it.each([
    ['null', null],
    ['数组', [1]],
    ['字符串', 'ok'],
    ['缺少 code', { data: 1 }],
    ['code 不是字符串或数字', { code: true }],
  ])('%s 不是合法的响应包，归为 contract', (_, body) => {
    const error = unwrapError(() => createCodeEnvelope().unwrap(body, 200));
    expect(error).toMatchObject({ kind: 'contract', status: 200, data: body });
  });
});
