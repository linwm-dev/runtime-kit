import { describe, expectTypeOf, it } from 'vitest';

import type { Translate } from '../translate.ts';
import type { MessagePath, TranslationKey } from '../types.ts';

interface AppMessages {
  title: string;
  common: { save: string };
  home: { nested: { label: string } };
  compiled: { total: (count: number) => string };
}

// 断言由类型检查（pnpm type-check）执行，运行测试时只确认文件可以加载
describe('key 类型', () => {
  it('MessagePath 列出全部词条的完整路径，不含命名空间', () => {
    expectTypeOf<MessagePath<AppMessages>>().toEqualTypeOf<
      'title' | 'common.save' | 'home.nested.label' | 'compiled.total'
    >();
  });

  it('TranslationKey 允许默认前缀，也可以换成自定义前缀', () => {
    expectTypeOf<'common.save' | '+common.save' | '++title' | '@title' | '#title'>().toExtend<
      TranslationKey<AppMessages>
    >();
    expectTypeOf<'save'>().not.toExtend<TranslationKey<AppMessages>>();
    expectTypeOf<'+common.none'>().not.toExtend<TranslationKey<AppMessages>>();
    expectTypeOf<'!title'>().toExtend<TranslationKey<AppMessages, '!'>>();
    expectTypeOf<'+title'>().not.toExtend<TranslationKey<AppMessages, '!'>>();
  });

  it('通用翻译函数可以直接收窄为只接受已有 key 的函数', () => {
    type StrictTranslate = Translate<TranslationKey<AppMessages>>;
    expectTypeOf<Translate>().toExtend<StrictTranslate>();
    expectTypeOf<StrictTranslate>().not.toExtend<Translate>();
  });
});
