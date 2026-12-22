import { describe, expect, it, vi } from 'vitest';

import { createKeyResolver, hasMessage } from '../resolver.ts';

import type { Messages } from '../resolver.ts';

const messages: Messages = {
  title: 'app',
  common: { save: 'save', home: 'home page', empty: '' },
  home: { save: 'save home', nested: { deep: { label: 'label' } } },
  compiled: { total: () => 'total' },
  broken: null,
};

describe('hasMessage', () => {
  it.each(['title', 'common.save', 'home.nested.deep.label', 'compiled.total'])(
    '%s 是词条',
    path => {
      expect(hasMessage(messages, path)).toBe(true);
    },
  );

  it('空字符串是合法的词条', () => {
    expect(hasMessage(messages, 'common.empty')).toBe(true);
  });

  it.each(['common', 'home.nested', 'broken', 'broken.save', 'common.none', 'title.length', ''])(
    '「%s」不是词条',
    path => {
      expect(hasMessage(messages, path)).toBe(false);
    },
  );

  it.each(['constructor', 'common.toString', 'common.constructor.name', '__proto__.toString'])(
    '不把原型属性 %s 当成词条',
    path => {
      expect(hasMessage(messages, path)).toBe(false);
    },
  );
});

describe('createKeyResolver', () => {
  it('默认只接受完整路径', () => {
    const resolve = createKeyResolver({ messages: () => messages });
    expect(resolve('common.save')).toBe('common.save');
    expect(resolve('home.nested.deep.label')).toBe('home.nested.deep.label');
    expect(resolve('common.none')).toBeNull();
    expect(resolve('save')).toBeNull();
  });

  describe('flatKeys', () => {
    const resolve = createKeyResolver({ messages: () => messages, flatKeys: true });

    it('按命名空间的声明顺序取第一个命中的词条', () => {
      expect(resolve('save')).toBe('common.save');
    });

    it('与命名空间同名的 key 查找词条，而不是返回命名空间', () => {
      expect(resolve('home')).toBe('common.home');
    });

    it('顶层词条优先于命名空间中的同名词条', () => {
      const own = createKeyResolver({
        messages: () => ({ common: { title: 'common title' }, title: 'app' }),
        flatKeys: true,
      });
      expect(own('title')).toBe('title');
    });

    it('都未命中时返回 null，含「.」的 key 不再逐个查找命名空间', () => {
      expect(resolve('none')).toBeNull();
      expect(resolve('nested.deep')).toBeNull();
    });

    it('只在顶层命名空间中查找，不进入更深的层级', () => {
      expect(resolve('label')).toBeNull();
    });
  });

  describe('alias', () => {
    const ALIASES: Readonly<Record<string, string | undefined>> = {
      'common.store_it': 'common.save',
      keep: 'common.save',
      'common.stale': 'common.removed',
    };
    const alias = (key: string) => ALIASES[key] ?? key;
    const resolve = createKeyResolver({ messages: () => messages, alias, flatKeys: true });

    it('映射完整路径与不带命名空间的 key', () => {
      expect(resolve('common.store_it')).toBe('common.save');
      expect(resolve('keep')).toBe('common.save');
    });

    it('只登记带命名空间的写法时，省略命名空间也能命中', () => {
      expect(resolve('store_it')).toBe('common.save');
    });

    it('别名指向不存在的词条时返回 null', () => {
      expect(resolve('common.stale')).toBeNull();
      expect(resolve('stale')).toBeNull();
    });
  });

  it('每次定位都读取当前语言包，切换语言后立即生效', () => {
    const getMessages = vi.fn<() => Messages>().mockReturnValue({ common: { save: '保存' } });
    const resolve = createKeyResolver({ messages: getMessages });
    expect(resolve('common.save')).toBe('common.save');
    getMessages.mockReturnValue({ common: {} });
    expect(resolve('common.save')).toBeNull();
  });

  it('多个定位函数可以用 ?? 组合出兜底语言', () => {
    const current = createKeyResolver({ messages: () => ({ common: { save: '保存' } }) });
    const backup = createKeyResolver({ messages: () => messages });
    const resolve = (key: string) => current(key) ?? backup(key);
    expect(resolve('common.home')).toBe('common.home');
    expect(resolve('common.none')).toBeNull();
  });
});
