import { HttpError } from './errors.ts';

/** 后端统一响应包的解包规则 */
export interface Envelope {
  /**
   * 从响应体中取出业务数据。业务失败时抛 HttpError：约定的失效码为 'unauthorized'，
   * 其余为 'business'；不是合法的响应包时为 'contract'。
   */
  unwrap(body: unknown, status: number): unknown;
}

export interface CodeEnvelopeOptions {
  /**
   * 成功业务码，默认 0。按 === 比较：后端返回字符串 "0" 时这里也要写字符串。
   */
  successCode?: string | number;
  /** 表示会话失效的业务码（同样按 === 比较） */
  unauthorizedCodes?: readonly (string | number)[];
  /** 字段名，默认 code / message / data */
  fields?: { code?: string; message?: string; data?: string };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `{ code, message, data }` 形式的响应包（字段名可配置） */
export const createCodeEnvelope = ({
  successCode = 0,
  unauthorizedCodes = [],
  fields = {},
}: CodeEnvelopeOptions = {}): Envelope => {
  const {
    code: codeField = 'code',
    message: messageField = 'message',
    data: dataField = 'data',
  } = fields;

  const invalid = (body: unknown, status: number) =>
    new HttpError('contract', 'Response body is not a valid envelope', { status, data: body });

  return {
    unwrap(body, status) {
      if (!isRecord(body)) throw invalid(body, status);
      const code = body[codeField];
      if (typeof code !== 'string' && typeof code !== 'number') throw invalid(body, status);
      if (code === successCode) return body[dataField];

      const message = body[messageField];
      const kind = unauthorizedCodes.includes(code) ? 'unauthorized' : 'business';
      throw new HttpError(kind, typeof message === 'string' ? message : '', {
        status,
        code,
        data: body,
      });
    },
  };
};
