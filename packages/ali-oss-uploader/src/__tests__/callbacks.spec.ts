import { describe, expect, it, vi } from 'vitest';

import { createReporter, rethrowAsync } from '../callbacks.ts';

describe('rethrowAsync', () => {
  it('在微任务中重新抛出', () => {
    const scheduled: (() => void)[] = [];
    vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(task => {
      scheduled.push(task);
    });
    const error = new Error('callback bug');
    rethrowAsync(error);
    expect(scheduled).toHaveLength(1);
    expect(() => scheduled[0]?.()).toThrow(error);
  });
});

describe('createReporter', () => {
  it('未提供时使用默认方式', () => {
    expect(createReporter(undefined)).toBe(rethrowAsync);
  });

  it('使用自定义的上报函数', () => {
    const custom = vi.fn();
    const error = new Error('x');
    createReporter(custom)(error);
    expect(custom).toHaveBeenCalledWith(error);
  });

  it('自定义的上报函数抛错时，它的异常退回默认方式', () => {
    const rethrown = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(() => undefined);
    const failure = new Error('reporter bug');
    createReporter(() => {
      throw failure;
    })(new Error('x'));
    expect(rethrown).toHaveBeenCalledTimes(1);
  });
});
