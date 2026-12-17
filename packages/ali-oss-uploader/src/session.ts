/**
 * 上传会话：表单编辑中「选择文件后立即上传，保存或取消时再清理」，避免在 OSS 上留下孤儿文件。
 *
 * 文件在用户保存前就已上传；如果用户换了文件、取消编辑或关闭页面，这些文件不会被业务数据引用。
 * 会话记录本次编辑中上传与换下的文件，在结束时删除不再被引用的那些：
 *
 * - `upload`：上传并登记为本次会话的文件。会话结束后才传完的文件立即删除，并以 canceled 结束；
 * - `release`：编辑中换下一个文件。本次上传的立即删除；之前已保存的文件等 `commit` 时再删（取消编辑则保留）；
 * - `cancelUploads`：中止进行中的上传，会话继续；
 * - `commit`：保存成功后调用。删除换下的已保存文件，以及本次上传但最终没有保存的文件；
 * - `discard`：未保存就结束（取消编辑、组件卸载）。中止进行中的上传，删除本次上传的文件，已保存的文件不动。
 *
 * `commit` 与 `discard` 之后会话可以继续使用（开始新一轮编辑）。
 * 与框架无关：在组件卸载时调用 `discard`（如 Vue 的 `onScopeDispose`、React effect 的清理函数）。
 */
import { rethrowAsync } from './callbacks.ts';
import { createCanceledError } from './errors.ts';

export interface UploadSessionOptions<TArgs extends readonly unknown[]> {
  /**
   * 上传一个文件，返回保存到业务数据中的引用（访问地址或对象键）。
   * 第一个参数是会话提供的 AbortSignal，必须传给上传过程，会话据此中止上传；其余参数由 `session.upload` 原样传入。
   */
  readonly upload: (signal: AbortSignal, ...args: TArgs) => Promise<string>;
  /** 删除一个不再被引用的文件（通常请求自己的后端）。删除失败不影响业务结果 */
  readonly remove: (reference: string) => Promise<unknown>;
  /** 删除失败时调用（如记录日志）；默认忽略。它自身抛出的异常在微任务中重新抛出 */
  readonly onRemoveError?: (error: unknown, reference: string) => void;
}

export interface UploadSession<TArgs extends readonly unknown[]> {
  /**
   * 上传并登记为本次会话的文件，返回引用。
   *
   * @throws {OssUploadError} kind 为 `canceled`：上传完成时会话已经结束或上传已被中止（文件已被删除）
   * @throws 上传函数自身的异常（原样传出）
   */
  upload(...args: TArgs): Promise<string>;
  /** 编辑中换下一个文件 */
  release(reference: string): void;
  /** 中止进行中的上传，会话继续 */
  cancelUploads(): void;
  /**
   * 保存成功后调用，结束本轮编辑。
   *
   * @param savedReferences 已保存到业务数据中、仍被引用的文件
   */
  commit(savedReferences?: readonly string[]): void;
  /** 未保存就结束本轮编辑 */
  discard(): void;
}

export const createUploadSession = <TArgs extends readonly unknown[]>({
  upload,
  remove,
  onRemoveError,
}: UploadSessionOptions<TArgs>): UploadSession<TArgs> => {
  /** 本轮上传成功、尚未清理的文件 */
  const uploaded = new Set<string>();
  /** 本轮换下的已保存文件：保存成功后删除，取消编辑时保留 */
  const released = new Set<string>();
  const activeUploads = new Set<AbortController>();
  /** 每次 commit / discard 递增：进行中的上传据此判断完成时本轮编辑是否已经结束 */
  let generation = 0;

  const removeQuietly = (reference: string) => {
    // 包一层 Promise：remove 同步抛错时同样按删除失败处理
    Promise.resolve()
      .then(() => remove(reference))
      .catch((error: unknown) => {
        if (!onRemoveError) return;
        try {
          onRemoveError(error, reference);
        } catch (failure) {
          rethrowAsync(failure);
        }
      });
  };

  const cancelUploads = () => {
    for (const controller of activeUploads) controller.abort();
    activeUploads.clear();
  };

  const endRound = () => {
    generation += 1;
    cancelUploads();
    uploaded.clear();
    released.clear();
  };

  return {
    upload: async (...args) => {
      const controller = new AbortController();
      const startedGeneration = generation;
      activeUploads.add(controller);
      try {
        const reference = await upload(controller.signal, ...args);
        // 传输已完成，但期间本轮编辑结束或上传被中止：这个文件不会再被引用
        if (startedGeneration !== generation || controller.signal.aborted) {
          removeQuietly(reference);
          throw createCanceledError();
        }
        uploaded.add(reference);
        return reference;
      } finally {
        activeUploads.delete(controller);
      }
    },
    release: reference => {
      if (uploaded.delete(reference)) removeQuietly(reference);
      else released.add(reference);
    },
    cancelUploads,
    commit: (savedReferences = []) => {
      const saved = new Set(savedReferences);
      for (const reference of [...released, ...uploaded]) {
        if (!saved.has(reference)) removeQuietly(reference);
      }
      endRound();
    },
    discard: () => {
      for (const reference of uploaded) removeQuietly(reference);
      endRound();
    },
  };
};
