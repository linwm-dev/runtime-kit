import { describe, expect, it } from 'vitest';

import { capitalize, capitalizeWords, CASE_PREFIXES, createKeyParser } from '../keys.ts';

describe('capitalize / capitalizeWords', () => {
  it('只改首字母，其余字符保持不变', () => {
    expect(capitalize('save API key')).toBe('Save API key');
    expect(capitalizeWords('save API key')).toBe('Save API Key');
  });

  it('保留连续空格，不改变中文与空字符串', () => {
    expect(capitalizeWords('a  b')).toBe('A  B');
    expect(capitalize('确认')).toBe('确认');
    expect(capitalize('')).toBe('');
    expect(capitalizeWords('')).toBe('');
  });
});

describe('createKeyParser', () => {
  const parse = createKeyParser();

  it.each([
    ['common.save', 'common.save', 'save all'],
    ['+common.save', 'common.save', 'Save all'],
    ['++common.save', 'common.save', 'Save All'],
    ['@common.save', 'common.save', 'Save all'],
    ['#common.save', 'common.save', 'save all'],
  ])('%s 去掉前缀并给出对应的转换', (raw, key, text) => {
    const parsed = parse(raw);
    expect(parsed).toMatchObject({ raw, key });
    expect(parsed.transform('save all')).toBe(text);
  });

  it('容忍首尾以及前缀之后的空白，raw 保留原文', () => {
    expect(parse('  + common.save ')).toMatchObject({
      raw: '  + common.save ',
      key: 'common.save',
    });
  });

  it('只剥离一个前缀，其余部分属于 key', () => {
    expect(parse('+++save').key).toBe('+save');
    expect(parse('@#save').key).toBe('#save');
  });

  it.each(['', '   ', '+', ' ++ '])('「%s」没有实际内容，key 为空', raw => {
    expect(parse(raw).key).toBe('');
  });

  it('自定义前缀表整体替换默认前缀，长前缀优先且与声明顺序无关', () => {
    const upper = (text: string) => text.toUpperCase();
    const custom = createKeyParser({ '!': capitalize, '!!': upper });
    expect(custom('!!save').transform('save')).toBe('SAVE');
    expect(custom('!save').transform('save')).toBe('Save');
    expect(custom('+save').key).toBe('+save');
  });

  it('可以在默认前缀表的基础上覆盖单个前缀', () => {
    const extended = createKeyParser({ ...CASE_PREFIXES, '++': text => text.toUpperCase() });
    expect(extended('++save').transform('save all')).toBe('SAVE ALL');
    expect(extended('+save').transform('save all')).toBe('Save all');
  });
});
