import { describe, expect, it, vi } from 'vitest';

import { createUploadSession } from '../session.ts';

/** 可手动完成的上传：记录每次上传收到的 signal，按需完成或失败 */
const createControlledUpload = () => {
  const calls: { signal: AbortSignal; name: string; resolve: (reference: string) => void }[] = [];
  const upload = vi.fn(
    (signal: AbortSignal, name: string) =>
      new Promise<string>((resolve, reject) => {
        calls.push({ signal, name, resolve });
        signal.addEventListener('abort', () => {
          reject(new Error(`aborted ${name}`));
        });
      }),
  );
  const finish = (index: number, reference: string) => {
    const call = calls[index];
    if (!call) throw new Error(`No upload #${index}`);
    call.resolve(reference);
  };
  return { upload, calls, finish };
};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const setup = () => {
  const controlled = createControlledUpload();
  const remove = vi.fn((_reference: string) => Promise.resolve());
  const onRemoveError = vi.fn();
  const session = createUploadSession({ upload: controlled.upload, remove, onRemoveError });
  /** 立即完成的上传 */
  const uploadNow = async (reference: string) => {
    const pending = session.upload(reference);
    controlled.finish(controlled.calls.length - 1, reference);
    return pending;
  };
  return { ...controlled, remove, onRemoveError, session, uploadNow };
};

const removed = (remove: ReturnType<typeof setup>['remove']) =>
  remove.mock.calls.map(([reference]) => reference).sort();

describe('上传', () => {
  it('把会话的 signal 与调用参数传给上传函数，返回引用', async () => {
    const { session, upload, finish } = setup();
    const pending = session.upload('a.png');
    finish(0, 'https://cdn.test/a.png');
    await expect(pending).resolves.toBe('https://cdn.test/a.png');
    expect(upload).toHaveBeenCalledWith(expect.any(AbortSignal), 'a.png');
  });

  it('上传函数的异常原样传出', async () => {
    const failure = new Error('upload failed');
    const session = createUploadSession({
      upload: () => Promise.reject(failure),
      remove: () => Promise.resolve(),
    });
    await expect(session.upload()).rejects.toBe(failure);
  });
});

describe('commit 与 discard', () => {
  it('commit：删除换下的已保存文件与没有保存的新文件，保留已保存的引用', async () => {
    const { session, uploadNow, remove } = setup();
    await uploadNow('new-1');
    await uploadNow('new-2');
    session.release('old');
    session.commit(['new-2']);
    await flush();
    expect(removed(remove)).toEqual(['new-1', 'old']);
  });

  it('discard：删除本轮上传的文件，换下的已保存文件保留', async () => {
    const { session, uploadNow, remove } = setup();
    await uploadNow('new-1');
    session.release('old');
    session.discard();
    await flush();
    expect(removed(remove)).toEqual(['new-1']);
  });

  it('release 本轮上传的文件：立即删除，之后 commit 不再重复删除', async () => {
    const { session, uploadNow, remove } = setup();
    await uploadNow('new-1');
    session.release('new-1');
    await flush();
    expect(removed(remove)).toEqual(['new-1']);
    session.commit();
    await flush();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('结束一轮后会话可以继续使用，上一轮的记录已清空', async () => {
    const { session, uploadNow, remove } = setup();
    await uploadNow('round-1');
    session.commit(['round-1']);
    await uploadNow('round-2');
    session.discard();
    await flush();
    expect(removed(remove)).toEqual(['round-2']);
  });
});

describe('进行中的上传', () => {
  it('commit / discard 中止进行中的上传', async () => {
    const { session, calls } = setup();
    const pending = session.upload('a');
    session.discard();
    await expect(pending).rejects.toThrow('aborted a');
    expect(calls[0]?.signal.aborted).toBe(true);
  });

  it('cancelUploads 只中止上传，会话继续', async () => {
    const { session, uploadNow, remove } = setup();
    const pending = session.upload('a');
    session.cancelUploads();
    await expect(pending).rejects.toThrow('aborted a');
    await uploadNow('b');
    session.discard();
    await flush();
    expect(removed(remove)).toEqual(['b']);
  });

  it('一轮结束后才传完的文件立即删除，以 canceled 结束', async () => {
    const remove = vi.fn(() => Promise.resolve());
    let finish: (reference: string) => void = () => undefined;
    const session = createUploadSession({
      // 不响应 signal 的上传：结束一轮时仍会传完
      upload: () =>
        new Promise<string>(resolve => {
          finish = resolve;
        }),
      remove,
    });
    const pending = session.upload();
    session.commit();
    finish('late');
    await expect(pending).rejects.toMatchObject({ name: 'OssUploadError', kind: 'canceled' });
    await flush();
    expect(remove).toHaveBeenCalledWith('late');
  });
});

describe('删除失败', () => {
  it('交给 onRemoveError，不影响会话；remove 同步抛错同样处理', async () => {
    const failure = new Error('delete failed');
    const onRemoveError = vi.fn();
    const remove = vi
      .fn<(reference: string) => Promise<unknown>>()
      .mockRejectedValueOnce(failure)
      .mockImplementationOnce(() => {
        throw failure;
      });
    const session = createUploadSession({
      upload: (_signal, reference: string) => Promise.resolve(reference),
      remove,
      onRemoveError,
    });
    await session.upload('a');
    await session.upload('b');
    session.discard();
    await flush();
    // 同步抛错与异步失败经过的微任务数不同，通知顺序不固定
    expect(onRemoveError).toHaveBeenCalledTimes(2);
    expect(onRemoveError).toHaveBeenCalledWith(failure, 'a');
    expect(onRemoveError).toHaveBeenCalledWith(failure, 'b');
  });

  it('没有 onRemoveError 时忽略删除失败', async () => {
    const session = createUploadSession({
      upload: (_signal, reference: string) => Promise.resolve(reference),
      remove: () => Promise.reject(new Error('delete failed')),
    });
    await session.upload('a');
    session.discard();
    await flush();
  });

  it('onRemoveError 自身抛错时在微任务中重新抛出', async () => {
    const bug = new Error('logger bug');
    const rethrown = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(() => undefined);
    const session = createUploadSession({
      upload: (_signal, reference: string) => Promise.resolve(reference),
      remove: () => Promise.reject(new Error('delete failed')),
      onRemoveError: () => {
        throw bug;
      },
    });
    await session.upload('a');
    session.discard();
    await flush();
    expect(rethrown).toHaveBeenCalledTimes(1);
  });
});
