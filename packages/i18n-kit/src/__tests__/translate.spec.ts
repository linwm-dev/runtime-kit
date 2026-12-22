import { describe, expect, it, vi } from 'vitest';

import { createKeyResolver } from '../resolver.ts';
import { createTranslate } from '../translate.ts';

import type { Translate, TranslateOptions } from '../translate.ts';

const TEXTS: Readonly<Record<string, string | undefined>> = {
  'common.save': 'save all',
  'common.total': '{0} items in total',
};

/** 最小的底层翻译函数：按路径取词条并替换列表插值 */
const nativeTranslate: Translate = (path, ...args) => {
  const values = Array.isArray(args[0]) ? (args[0] as unknown[]) : [];
  return (TEXTS[path] ?? path).replace('{0}', String(values[0]));
};

const setup = (options: Partial<TranslateOptions> = {}) => {
  const translate = vi.fn(nativeTranslate);
  const resolve = createKeyResolver({
    messages: () => ({ common: { save: 'save all', total: '{0} items in total' } }),
    flatKeys: true,
  });
  return { translate, t: createTranslate({ resolve, translate, ...options }) };
};

describe('createTranslate', () => {
  it('用完整路径取译文，再按前缀转换', () => {
    const { t, translate } = setup();
    expect(t('common.save')).toBe('save all');
    expect(t('+save')).toBe('Save all');
    expect(t('++common.save')).toBe('Save All');
    expect(translate.mock.calls).toEqual([['common.save'], ['common.save'], ['common.save']]);
  });

  it('key 之后的参数原样传给底层翻译函数', () => {
    const { t, translate } = setup();
    const values = [3];
    const options = { plural: 2 };
    expect(t('+total', values, options)).toBe('3 items in total');
    expect(translate).toHaveBeenCalledExactlyOnceWith('common.total', values, options);
  });

  it('词条不存在时默认显示转换后的 key，不调用底层翻译函数', () => {
    const { t, translate } = setup();
    expect(t('+barCode')).toBe('BarCode');
    expect(t('Smart Valve')).toBe('Smart Valve');
    expect(translate).not.toHaveBeenCalled();
  });

  it('词条不存在时每次都通知，并给出原文与 key', () => {
    const onMissing = vi.fn<NonNullable<TranslateOptions['onMissing']>>();
    const { t } = setup({ onMissing });
    t(' +common.none ');
    t(' +common.none ');
    expect(onMissing).toHaveBeenCalledTimes(2);
    expect(onMissing.mock.calls[0]?.[0]).toMatchObject({
      raw: ' +common.none ',
      key: 'common.none',
    });
    t('common.save');
    expect(onMissing).toHaveBeenCalledTimes(2);
  });

  it('fallback 决定缺失时显示的文字', () => {
    const { t } = setup({ fallback: ({ raw }) => raw });
    expect(t('+08:00')).toBe('+08:00');
    expect(t('+save')).toBe('Save all');
  });

  it('没有实际内容的 key 返回空字符串，不算缺失', () => {
    const onMissing = vi.fn();
    const { t } = setup({ onMissing });
    expect(t('')).toBe('');
    expect(t(' + ')).toBe('');
    expect(onMissing).not.toHaveBeenCalled();
  });

  it('可以替换前缀表', () => {
    const { t } = setup({ prefixes: { '!': text => text.toUpperCase() } });
    expect(t('!save')).toBe('SAVE ALL');
    expect(t('+save')).toBe('+save');
  });
});
