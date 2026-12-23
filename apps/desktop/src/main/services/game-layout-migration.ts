import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Move a game while keeping relative imports outside its directory valid. */
export async function relocateGameDirectory(source: string, target: string, backupRoot: string): Promise<void> {
  const edits: Array<{ relative: string; before: string; after: string }> = [];
  async function visit(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (['node_modules', 'public', 'dist', '.git', '.cache'].includes(entry.name)) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { await visit(file); continue; }
      if (!entry.isFile() || !/\.(?:ts|tsx|js|jsx|mjs)$/.test(entry.name)) continue;
      const relative = path.relative(source, file);
      const before = await readFile(file, 'utf8');
      const after = before.replace(/(\b(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s*))(['"])(\.[^'"]+)\2/g,
        (whole, prefix: string, quote: string, specifier: string) => {
          const resolved = path.resolve(path.dirname(file), specifier);
          const inside = path.relative(source, resolved);
          if (inside === '' || (!inside.startsWith('..' + path.sep) && inside !== '..' && !path.isAbsolute(inside))) return whole;
          let next = path.relative(path.dirname(path.join(target, relative)), resolved).split(path.sep).join('/');
          if (!next.startsWith('.')) next = './' + next;
          return prefix + quote + next + quote;
        });
      if (after !== before) edits.push({ relative, before, after });
    }
  }
  await visit(source);
  if (edits.length) {
    const backup = path.join(backupRoot, 'game-layout-' + randomUUID());
    for (const edit of edits) {
      const file = path.join(backup, edit.relative);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, edit.before);
    }
    console.info('[projects] 游戏目录迁移前的文件备份：' + backup);
  }
  await mkdir(path.dirname(target), { recursive: true });
  await rename(source, target);
  for (const edit of edits) await writeFile(path.join(target, edit.relative), edit.after);
}
