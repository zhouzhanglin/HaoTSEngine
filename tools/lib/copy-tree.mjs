/**
 * 递归复制目录：排除规则 + 符号链接保留 + 写时复制（FICLONE）+ 并发。
 *
 * 为什么不用 `fs.cp`：
 * - 需要按「相对路径 + dirent」自定义排除（Unity 工程的 Library/Temp 等生成物）；
 * - 需要在 APFS 上用 `COPYFILE_FICLONE` 做写时复制（240MB 的 Puerts 目录能秒级复制）；
 * - 需要进度回调（客户端导出 Unity 工程要显示进度）。
 *
 * 用法：
 *   await copyTree(src, dest, {
 *     filter: (rel, entry) => !rel.startsWith('Library/'),
 *     onProgress: ({ done, total, rel }) => …,
 *     concurrency: 16,
 *   });
 */
import { constants } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, readdir, readlink, rm, stat, symlink, unlink } from 'node:fs/promises';
import path from 'node:path';

/**
 * 确保目标是一个真实目录。
 * 如果目标本身是指向别处的符号链接（例如开发时把 node_modules 链到仓库根），
 * 必须先 unlink 再 mkdir，否则 copyFile 会顺着链接写回源目录。
 */
async function ensureDir(target) {
  const info = await lstat(target).catch(() => null);
  if (info?.isSymbolicLink()) await unlink(target);
  await mkdir(target, { recursive: true });
}

/** 把相对路径统一成 `/` 分隔，跨平台比较用 */
const toPosix = (value) => value.split(path.sep).join('/');

/**
 * @param {string} src 源目录
 * @param {string} dest 目标目录（不存在会创建）
 * @param {{
 *   filter?: (rel: string, entry: import('node:fs').Dirent) => boolean,
 *   clone?: boolean,
 *   concurrency?: number,
 *   onProgress?: (info: { done: number, total: number, rel: string }) => void,
 * }} [options]
 */
export async function copyTree(src, dest, options = {}) {
  const { filter = () => true, clone = true, concurrency = 16, onProgress } = options;
  const flags = clone ? constants.COPYFILE_FICLONE : 0;

  /** @type {Array<{ rel: string, from: string, to: string, kind: 'file' | 'link' }>} */
  const files = [];
  const pending = [{ rel: '', from: src, to: dest }];

  while (pending.length > 0) {
    const dir = pending.pop();
    await ensureDir(dir.to);
    const entries = await readdir(dir.from, { withFileTypes: true });
    for (const entry of entries) {
      const rel = dir.rel ? `${dir.rel}/${entry.name}` : entry.name;
      if (!filter(rel, entry)) continue;
      const from = path.join(dir.from, entry.name);
      const to = path.join(dir.to, entry.name);
      if (entry.isDirectory()) {
        pending.push({ rel, from, to });
      } else if (entry.isSymbolicLink()) {
        files.push({ rel, from, to, kind: 'link' });
      } else if (entry.isFile()) {
        files.push({ rel, from, to, kind: 'file' });
      }
    }
  }

  let done = 0;
  const total = files.length;
  let cursor = 0;

  async function worker() {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const task = files[index];
      if (!task) return;
      if (task.kind === 'link') {
        const target = await readlink(task.from);
        await rm(task.to, { force: true });
        await symlink(target, task.to);
      } else {
        const info = await stat(task.from);
        await copyFile(task.from, task.to, flags);
        // 可执行文件（esbuild / .bin / 原生库）：复制后显式 chmod，
        // 一是保证可执行位，二是刷新 macOS 的 exec 缓存（FICLONE 复制后偶发被执行器忽略）
        if ((info.mode & 0o111) !== 0) await chmod(task.to, info.mode & 0o777);
      }
      done += 1;
      onProgress?.({ done, total, rel: toPosix(task.rel) });
    }
  }

  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, total || 1)) }, () => worker());
  await Promise.all(workers);

  return { files: total, src, dest };
}

/** 流式进度显示：同一行覆盖，客户端里由 onProgress 转发到前端 */
export function makeProgressPrinter(label, every = 500) {
  let last = 0;
  return ({ done, total }) => {
    if (done !== total && done - last < every) return;
    last = done;
    const percent = total === 0 ? 100 : Math.round((done / total) * 100);
    process.stdout.write(`\r[${label}] ${done}/${total} (${percent}%)`);
    if (done === total) process.stdout.write('\n');
  };
}
