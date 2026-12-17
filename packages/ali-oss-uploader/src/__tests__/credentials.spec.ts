import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createCredentialCache, resolveCredentials } from '../credentials.ts';

import type { StsCredentials } from '../credentials.ts';

const NOW = Date.parse('2026-01-01T00:00:00Z');
const HOUR = 3_600_000;

const credentials = (overrides: Partial<StsCredentials> = {}): StsCredentials => ({
  accessKeyId: 'id',
  accessKeySecret: 'secret',
  securityToken: 'token',
  expiration: NOW + HOUR,
  region: 'cn-hangzhou',
  bucket: 'bucket',
  ...overrides,
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('resolveCredentials', () => {
  it.each([
    ['毫秒时间戳', NOW + HOUR],
    ['秒级时间戳', (NOW + HOUR) / 1000],
    ['纯数字字符串（秒）', String((NOW + HOUR) / 1000)],
    ['ISO 8601 字符串', new Date(NOW + HOUR).toISOString()],
    ['Date', new Date(NOW + HOUR)],
  ])('到期时间：%s', (_, expiration) => {
    expect(resolveCredentials(credentials({ expiration })).expiresAt).toBe(NOW + HOUR);
  });

  it('地域统一带 oss- 前缀', () => {
    expect(resolveCredentials(credentials({ region: 'cn-shanghai' })).region).toBe(
      'oss-cn-shanghai',
    );
    expect(resolveCredentials(credentials({ region: 'oss-cn-shanghai' })).region).toBe(
      'oss-cn-shanghai',
    );
  });

  it.each(['accessKeyId', 'accessKeySecret', 'securityToken', 'region', 'bucket'] as const)(
    '缺少 %s 时归为 credentials，报错信息不含凭证值',
    field => {
      expect(() => resolveCredentials({ ...credentials(), [field]: '' })).toThrow(
        expect.objectContaining({
          kind: 'credentials',
          message: `Invalid STS credentials: missing ${field}`,
        }),
      );
    },
  );

  it('到期时间无法识别时归为 credentials', () => {
    expect(() => resolveCredentials(credentials({ expiration: 'tomorrow' }))).toThrow(
      expect.objectContaining({ kind: 'credentials' }),
    );
    expect(() =>
      resolveCredentials({ ...credentials(), expiration: null } as unknown as StsCredentials),
    ).toThrow(expect.objectContaining({ kind: 'credentials' }));
  });
});

describe('createCredentialCache', () => {
  const setup = (fetch = vi.fn(() => Promise.resolve(credentials()))) => ({
    fetch,
    cache: createCredentialCache({ fetch, renewBeforeExpiry: 60_000 }),
  });

  it('缓存有效时复用，不重复申请', async () => {
    const { fetch, cache } = setup();
    const first = await cache.get();
    await expect(cache.get()).resolves.toBe(first);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('并发调用共享同一次申请', async () => {
    const { fetch, cache } = setup();
    const [a, b] = await Promise.all([cache.get(), cache.get()]);
    expect(a).toBe(b);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('进入提前换新的窗口后重新申请', async () => {
    const { fetch, cache } = setup();
    await cache.get();
    vi.setSystemTime(NOW + HOUR - 60_000);
    await cache.get();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('申请失败不缓存，下次调用重新申请', async () => {
    const failure = new Error('sts down');
    const fetch = vi
      .fn<() => Promise<StsCredentials>>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue(credentials());
    const { cache } = setup(fetch);
    await expect(cache.get()).rejects.toBe(failure);
    await expect(cache.get()).resolves.toMatchObject({ accessKeyId: 'id' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('申请到的凭证已经过期时归为 credentials，且不缓存', async () => {
    const { fetch, cache } = setup(vi.fn(() => Promise.resolve(credentials({ expiration: NOW }))));
    await expect(cache.get()).rejects.toMatchObject({ kind: 'credentials' });
    await expect(cache.get()).rejects.toMatchObject({ kind: 'credentials' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('剩余时间不足换新窗口的凭证可以使用，但不缓存', async () => {
    const { fetch, cache } = setup(
      vi.fn(() => Promise.resolve(credentials({ expiration: NOW + 30_000 }))),
    );
    await expect(cache.get()).resolves.toMatchObject({ expiresAt: NOW + 30_000 });
    await cache.get();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('invalidate 丢弃缓存；失效前发出的申请完成后不写入缓存', async () => {
    let resolveFirst: (value: StsCredentials) => void = () => undefined;
    const fetch = vi
      .fn<() => Promise<StsCredentials>>()
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValue(credentials({ accessKeyId: 'second' }));
    const { cache } = setup(fetch);

    const stale = cache.get();
    cache.invalidate();
    resolveFirst(credentials({ accessKeyId: 'first' }));
    await expect(stale).resolves.toMatchObject({ accessKeyId: 'first' });
    await expect(cache.get()).resolves.toMatchObject({ accessKeyId: 'second' });
    await expect(cache.get()).resolves.toMatchObject({ accessKeyId: 'second' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
