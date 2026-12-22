/** 从磁盘读取语言包与源码，供 `checkI18n` 使用 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Messages } from './messages.ts';
import type { SourceFile } from './references.ts';

const MODULE_FILE = /\.(?:[cm]?[jt]s|json)$/;
const DECLARATION_FILE = /\.d\.[cm]?ts$/;

const isMessages = (value: unknown): value is Messages =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const loadFile = async (file: string): Promise<Messages> => {
  const content: unknown = file.endsWith('.json')
    ? JSON.parse(readFileSync(file, 'utf8'))
    : ((await import(pathToFileURL(file).href)) as { default?: unknown }).default;
  if (!isMessages(content))
    throw new TypeError(`Locale file must default export an object: ${file}`);
  return content;
};

/**
 * 加载一种语言的语言包。
 *
 * - 文件：取默认导出（.json 取整个内容）；
 * - 目录：每个文件是一个命名空间，子目录是嵌套的命名空间，名称取自文件名；忽略 index 文件与类型声明。
 *
 * 语言包作为模块执行，只用于自己项目的文件。.ts 文件由 Node.js 直接加载（去除类型），
 * 因此不能使用 enum 等需要编译的语法，文件中的相对导入也需要带扩展名（类型导入不受影响）。
 * 目录中的命名空间按文件名排序，可能与应用中的声明顺序不同。
 */
export const loadLocale = async (target: string): Promise<Messages> => {
  if (!statSync(target).isDirectory()) return loadFile(target);

  const messages: Record<string, Messages> = {};
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    const { name } = path.parse(entry.name);
    const isNamespaceFile =
      MODULE_FILE.test(entry.name) && !DECLARATION_FILE.test(entry.name) && name !== 'index';
    if (entry.isDirectory()) messages[entry.name] = await loadLocale(path.join(target, entry.name));
    else if (isNamespaceFile) messages[name] = await loadFile(path.join(target, entry.name));
  }
  return messages;
};

export interface ReadSourcesOptions {
  /** 参与检查的扩展名，默认 `['.ts', '.tsx', '.js', '.jsx', '.vue']` */
  extensions?: readonly string[];
  /** 返回 true 时跳过该文件或整个目录；路径相对 `directory`，以 `/` 分隔 */
  exclude?: (relativePath: string) => boolean;
}

/** 读取目录下的源码。始终跳过 node_modules；返回的路径相对当前工作目录，以 `/` 分隔 */
export const readSources = (
  directory: string,
  {
    extensions = ['.ts', '.tsx', '.js', '.jsx', '.vue'],
    exclude = () => false,
  }: ReadSourcesOptions = {},
): SourceFile[] => {
  const toPosix = (file: string) => file.split(path.sep).join('/');
  const visit = (current: string): SourceFile[] =>
    readdirSync(current, { withFileTypes: true }).flatMap(entry => {
      const file = path.join(current, entry.name);
      if (entry.name === 'node_modules' || exclude(toPosix(path.relative(directory, file)))) {
        return [];
      }
      if (entry.isDirectory()) return visit(file);
      if (!extensions.includes(path.extname(entry.name))) return [];
      return [{ path: toPosix(path.relative('', file)), content: readFileSync(file, 'utf8') }];
    });
  return visit(directory);
};
