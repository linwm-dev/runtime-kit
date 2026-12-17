/**
 * SDK 的懒加载：加载失败归为 network 且不缓存，下次调用重新加载；加载成功后复用。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.doUnmock('ali-oss');
  vi.resetModules();
});

describe('loadSdk', () => {
  it('加载失败归为 network，下次调用重新加载', async () => {
    let attempts = 0;
    class FakeClient {
      readonly fake = true;
    }
    vi.doMock('ali-oss', () => {
      attempts += 1;
      if (attempts === 1) throw new Error('chunk load failed');
      return { default: FakeClient };
    });
    const { loadSdk } = await import('../sdk.ts');

    const error = await loadSdk().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ name: 'OssUploadError', kind: 'network' });
    expect((error as { cause: unknown }).cause).toBeInstanceOf(Error);

    await expect(loadSdk()).resolves.toBe(FakeClient);
    await expect(loadSdk()).resolves.toBe(FakeClient);
    expect(attempts).toBe(2);
  });
});
