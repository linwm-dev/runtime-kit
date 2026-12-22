import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadLocale, readSources } from '../files.ts';

let root: string;

const write = (file: string, content: string) => {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
};

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'i18n-check-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('loadLocale', () => {
  it('目录中的文件与子目录组成命名空间，忽略 index、类型声明与其他文件', async () => {
    write('en/common.ts', "const text: string = 'save';\nexport default { save: text };");
    write('en/home.json', '{ "title": "home" }');
    write('en/device/status.mjs', "export default { online: 'online' };");
    write('en/index.ts', "throw new Error('不应加载');");
    write('en/common.d.ts', 'export {};');
    write('en/README.md', '# en');
    await expect(loadLocale(path.join(root, 'en'))).resolves.toEqual({
      common: { save: 'save' },
      home: { title: 'home' },
      device: { status: { online: 'online' } },
    });
  });

  it('加载单个文件', async () => {
    write('en.mjs', "export default { common: { save: 'save' } };");
    await expect(loadLocale(path.join(root, 'en.mjs'))).resolves.toEqual({
      common: { save: 'save' },
    });
  });

  it.each([
    ['named.mjs', 'export const a = 1;'],
    ['list.json', '[]'],
  ])('%s 不是语言包对象时抛出异常', async (file, content) => {
    write(file, content);
    await expect(loadLocale(path.join(root, file))).rejects.toThrow(
      'Locale file must default export an object',
    );
  });
});

describe('readSources', () => {
  beforeEach(() => {
    write('src/a.vue', 'a');
    write('src/views/b.ts', 'b');
    write('src/i18n/en.ts', 'en');
    write('src/style.css', 'css');
    write('src/node_modules/x/index.js', 'x');
  });

  /** 临时目录之后的部分 */
  const pathsOf = (files: { path: string }[]) =>
    files.map(file => file.path.slice(file.path.indexOf('src/')));

  it('递归读取默认扩展名的文件，跳过 node_modules', () => {
    const files = readSources(path.join(root, 'src'));
    expect(pathsOf(files)).toEqual(['src/a.vue', 'src/i18n/en.ts', 'src/views/b.ts']);
    expect(files[0]?.content).toBe('a');
  });

  it('可以排除目录与指定扩展名', () => {
    const files = readSources(path.join(root, 'src'), {
      extensions: ['.ts'],
      exclude: file => file === 'i18n',
    });
    expect(pathsOf(files)).toEqual(['src/views/b.ts']);
  });
});
