/**
 * STS 临时凭证：格式规范化与缓存。
 *
 * 缓存在多次上传之间复用同一份凭证，到期前提前换新；并发调用共享同一次申请，申请失败不缓存，
 * 下次调用重新申请。凭证只保存在内存中，不持久化。
 */
import { OssUploadError } from './errors.ts';

/** 使用方提供的 STS 凭证（通常由自己的后端调用 STS AssumeRole 后返回） */
export interface StsCredentials {
  readonly accessKeyId: string;
  readonly accessKeySecret: string;
  readonly securityToken: string;
  /**
   * 到期时间。支持：毫秒时间戳、秒级时间戳（小于 10^12 的数字或纯数字字符串），
   * ISO 8601 字符串（STS AssumeRole 原样返回的 `Expiration`），或 Date。
   */
  readonly expiration: number | string | Date;
  /** Bucket 所在地域，`cn-hangzhou` 或 `oss-cn-hangzhou` 均可 */
  readonly region: string;
  readonly bucket: string;
}

/** 规范化后的凭证：到期时间统一为毫秒时间戳，地域统一带 `oss-` 前缀 */
export interface ResolvedCredentials {
  readonly accessKeyId: string;
  readonly accessKeySecret: string;
  readonly securityToken: string;
  readonly expiresAt: number;
  readonly region: string;
  readonly bucket: string;
}

/** 小于这个值的数字时间戳按秒处理（10^12 毫秒约为 2001 年，秒级时间戳在可见的将来都小于它） */
const SECONDS_TIMESTAMP_LIMIT = 1e12;

const parseExpiration = (value: unknown): number => {
  if (value instanceof Date) return value.getTime();
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value)
        ? Number(value)
        : undefined;
  if (numeric !== undefined) {
    return numeric < SECONDS_TIMESTAMP_LIMIT ? numeric * 1000 : numeric;
  }
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
};

const REQUIRED_FIELDS = [
  'accessKeyId',
  'accessKeySecret',
  'securityToken',
  'region',
  'bucket',
] as const satisfies readonly (keyof StsCredentials)[];

/**
 * 校验并规范化凭证。凭证来自后端接口，运行时可能缺字段，所以按 unknown 逐项检查。
 *
 * @throws {OssUploadError} kind 为 `credentials`：缺少字段或到期时间无法识别（报错信息只含字段名，不含凭证值）
 */
export const resolveCredentials = (input: StsCredentials): ResolvedCredentials => {
  const record = input as unknown as Partial<Record<string, unknown>>;
  for (const field of REQUIRED_FIELDS) {
    const value = record[field];
    if (typeof value !== 'string' || !value) {
      throw new OssUploadError('credentials', `Invalid STS credentials: missing ${field}`);
    }
  }
  const expiresAt = parseExpiration(record.expiration);
  if (!Number.isFinite(expiresAt)) {
    throw new OssUploadError('credentials', 'Invalid STS credentials: unrecognized expiration');
  }
  return {
    accessKeyId: input.accessKeyId,
    accessKeySecret: input.accessKeySecret,
    securityToken: input.securityToken,
    expiresAt,
    region: input.region.startsWith('oss-') ? input.region : `oss-${input.region}`,
    bucket: input.bucket,
  };
};

export interface CredentialCacheOptions {
  /** 申请新凭证 */
  readonly fetch: () => Promise<StsCredentials>;
  /** 到期前多久视为已过期（ms）：给签名与传输留出时间，避免上传途中凭证失效 */
  readonly renewBeforeExpiry: number;
}

export interface CredentialCache {
  /**
   * 取可用的凭证：缓存有效时直接返回，否则申请新凭证。
   *
   * @throws {OssUploadError} kind 为 `credentials`：凭证格式不对，或申请到时已经过期
   * @throws 申请函数自身的异常（原样传出）
   */
  get(): Promise<ResolvedCredentials>;
  /** 丢弃缓存的凭证（如服务端拒绝了签名），下次调用重新申请 */
  invalidate(): void;
}

export const createCredentialCache = ({
  fetch,
  renewBeforeExpiry,
}: CredentialCacheOptions): CredentialCache => {
  let cached: ResolvedCredentials | undefined;
  let pending: Promise<ResolvedCredentials> | undefined;
  /** 每次失效递增；进行中的申请完成时若代数已变，结果只返回给本次调用方，不写入缓存 */
  let generation = 0;

  const isUsable = (credentials: ResolvedCredentials) =>
    Date.now() < credentials.expiresAt - renewBeforeExpiry;

  const request = () => {
    const requestGeneration = generation;
    const promise = fetch()
      .then(resolveCredentials)
      .then(credentials => {
        // 刚申请到的凭证允许落在提前换新的窗口内（只是不缓存），但不能已经过期
        if (credentials.expiresAt <= Date.now()) {
          throw new OssUploadError('credentials', 'Invalid STS credentials: already expired');
        }
        if (requestGeneration === generation && isUsable(credentials)) cached = credentials;
        return credentials;
      })
      .finally(() => {
        if (pending === promise) pending = undefined;
      });
    pending = promise;
    return promise;
  };

  return {
    get: () => {
      if (cached && isUsable(cached)) return Promise.resolve(cached);
      return pending ?? request();
    },
    invalidate: () => {
      generation += 1;
      cached = undefined;
      pending = undefined;
    },
  };
};
