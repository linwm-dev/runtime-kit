/**
 * 回调异常的隔离：使用方提供的回调（失败提示、进度、会话失效）出错属于应用代码缺陷，
 * 不能改变请求本身的结果，统一交给上报函数处理。
 */

/** 接收回调异常的函数 */
export type ErrorReporter = (error: unknown) => void;

/**
 * 默认上报方式：在微任务中重新抛出，交给运行环境的全局错误处理。浏览器中由 window 的 error 事件
 * 与错误监控接收，和应用中其他未捕获异常走同一条路（脱敏也由那里统一负责）。
 */
export const rethrowAsync: ErrorReporter = error => {
  queueMicrotask(() => {
    throw error;
  });
};

/**
 * 包装使用方的上报函数：它自身抛错时退回默认方式，保证上报这一步不会再产生新的未处理异常。
 * 未提供时使用默认方式。
 */
export const createReporter = (custom: ErrorReporter | undefined): ErrorReporter => {
  if (!custom) return rethrowAsync;
  return error => {
    try {
      custom(error);
    } catch (failure) {
      rethrowAsync(failure);
    }
  };
};

/** 通知类回调的执行器：不等待回调完成；同步抛错与异步失败都交给上报函数 */
export const createNotifier =
  (report: ErrorReporter) =>
  (run: () => void | Promise<void>): void => {
    try {
      void Promise.resolve(run()).catch(report);
    } catch (cause) {
      report(cause);
    }
  };
