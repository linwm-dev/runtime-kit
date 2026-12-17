import { HttpError } from './errors.ts';

export type Result<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: HttpError };

/**
 * 把请求转换为结果对象，便于「失败就停止」的调用处写成 `if (!result.ok) return`。
 * - 只转换 HttpError；其他异常属于程序缺陷，照常抛出，不会被吞掉；
 * - 不影响全局提示：调用方要自己提示失败时，请求需传 `silent: true`。
 */
export const toResult = async <T>(promise: Promise<T>): Promise<Result<T>> => {
  try {
    return { ok: true, data: await promise };
  } catch (error) {
    if (error instanceof HttpError) return { ok: false, error };
    throw error;
  }
};
