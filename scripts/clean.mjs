/**
 * 删除构建产物目录（跨平台替代 rm -rf）。只允许删除仓库内的相对路径，防止误删。
 * 用法：node scripts/clean.mjs dist
 */
import { rmSync } from 'node:fs';
import path from 'node:path';

for (const target of process.argv.slice(2)) {
  const resolved = path.resolve(target);
  if (!resolved.startsWith(process.cwd() + path.sep)) {
    throw new Error(`拒绝删除当前目录之外的路径：${target}`);
  }
  rmSync(resolved, { recursive: true, force: true });
}
