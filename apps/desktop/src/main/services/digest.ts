import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { DigestMode } from '../../shared/types';

/** 管线生成物不参与摘要：否则每次导出都会得到新摘要，「资源未变」永远不成立 */
const GENERATED = new Set(['slices.json', 'atlas.json']);
const GENERATED_DIRS = new Set(['atlas']);

async function collect(dir: string, base: string = dir, out: string[] = []): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      if (rel.split('/').length === 1 && GENERATED_DIRS.has(entry.name)) continue;
      await collect(full, base, out);
    } else if (entry.isFile()) {
      if (!rel.includes('/') && GENERATED.has(entry.name)) continue;
      out.push(rel);
    }
  }
  return out;
}

/**
 * 项目资源摘要。
 * - fast：路径 + 大小 + mtime（不读内容，万级文件也很快）
 * - sha1：文件内容（用于确认跨机器 / 拷贝后资源确实一致）
 */
export async function digestDirectory(dir: string, mode: DigestMode = 'fast'): Promise<string> {
  const hash = createHash('sha1');
  const files = (await collect(dir)).sort();
  for (const rel of files) {
    const full = path.join(dir, rel.split('/').join(path.sep));
    if (mode === 'sha1') {
      const bytes = await readFile(full).catch(() => null);
      if (!bytes) continue;
      hash.update(rel);
      hash.update(bytes);
      continue;
    }
    const info = await stat(full).catch(() => null);
    if (!info) continue;
    hash.update(`${rel}:${info.size}:${Math.floor(info.mtimeMs)}`);
  }
  return hash.digest('hex').slice(0, 16);
}
