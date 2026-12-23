import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { cp, lstat, mkdir, readdir, readlink, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function snapshot(root: string): Promise<string> {
  const hash = createHash('sha256');
  async function visit(file: string, relative: string): Promise<void> {
    const info = await lstat(file);
    hash.update(JSON.stringify([relative, info.isDirectory() ? 'dir' : info.isSymbolicLink() ? 'link' : 'file']));
    if (info.isSymbolicLink()) {
      hash.update(await readlink(file));
    } else if (info.isDirectory()) {
      for (const name of (await readdir(file)).sort()) await visit(path.join(file, name), path.join(relative, name));
    } else if (info.isFile()) {
      for await (const chunk of createReadStream(file)) hash.update(chunk);
    } else {
      throw new Error('无法备份特殊文件：' + file);
    }
  }
  await visit(root, '');
  return hash.digest('hex');
}

/**
 * Move legacy framework copies out of the project after verifying a backup.
 * Project code remains in place. Standard relative imports are converted to shared package imports.
 */
const migrations = new Map<string, Promise<void>>();

export async function migrateLegacyFramework(project: string, framework: string, backupRoot: string): Promise<void> {
  const key = path.resolve(project);
  const existing = migrations.get(key);
  if (existing) return existing;
  const task = migrateLegacyFrameworkOnce(project, framework, backupRoot);
  migrations.set(key, task);
  try { await task; }
  finally { migrations.delete(key); }
}

async function migrateLegacyFrameworkOnce(
  project: string, framework: string, backupRoot: string,
): Promise<void> {
  const names = ['packages', 'tools'].filter(name => existsSync(path.join(project, name)));
  if (!names.length) return;
  for (const name of names) {
    const source = path.resolve(project, name);
    const shared = path.resolve(framework, name);
    if (!existsSync(shared) || source === shared || shared.startsWith(source + path.sep)) {
      throw new Error('无法迁移共享目录：' + source);
    }
  }
  const backup = path.join(backupRoot, new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID());
  await mkdir(backup, { recursive: true });
  // Finish and verify every backup before removing any original directory.
  for (const name of names) {
    const source = path.join(project, name);
    const copy = path.join(backup, name);
    await cp(source, copy, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    if (await snapshot(source) !== await snapshot(copy)) throw new Error('备份校验失败，原目录已保留：' + source);
  }
  await writeFile(path.join(backup, 'migration.json'), JSON.stringify({
    project, framework, directories: names, createdAt: new Date().toISOString(),
  }, null, 2) + '\n');

  const changes: string[] = [];
  const warnings: string[] = [];
  async function migrateFile(file: string): Promise<void> {
    const original = await readFile(file, 'utf8');
    const next = original.replace(/(\b(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s*))(['"])([^'"]+)\2/g,
      (whole, prefix: string, quote: string, specifier: string) => {
        if (specifier.startsWith('@haots/')) {
          const pkg = specifier.slice('@haots/'.length).split('/')[0];
          if (!existsSync(path.join(framework, 'packages', pkg))) warnings.push(path.relative(project, file) + ' → ' + specifier);
          return whole;
        }
        if (!specifier.startsWith('.')) return whole;
        const target = path.resolve(path.dirname(file), specifier);
        const rel = path.relative(path.join(project, 'packages'), target).split(path.sep).join('/');
        const match = rel.match(/^([^/]+)\/src(?:\/(.*))?$/);
        if (!match || rel.startsWith('..')) {
          if (target === path.join(project, 'tools') || target.startsWith(path.join(project, 'tools') + path.sep)) {
            warnings.push(path.relative(project, file) + ' → ' + specifier);
          }
          return whole;
        }
        const [, pkg, sub = ''] = match;
        const clean = sub.replace(/\.(?:ts|tsx|js|mjs)$/, '');
        const base = path.join(framework, 'packages', pkg, 'src');
        const candidate = path.join(base, clean || 'index');
        if (!['.ts', '.tsx', '.js', '/index.ts', '/index.js', ''].some(ext => existsSync(candidate + ext))) {
          warnings.push(path.relative(project, file) + ' → ' + specifier);
          return whole;
        }
        const name = '@haots/' + pkg + (clean && clean !== 'index' ? '/' + clean : '');
        changes.push(path.relative(project, file) + ': ' + specifier + ' → ' + name);
        return prefix + quote + name + quote;
      });
    if (next !== original) {
      const saved = path.join(backup, 'project-files', path.relative(project, file));
      await mkdir(path.dirname(saved), { recursive: true });
      await writeFile(saved, original);
      await writeFile(file, next);
    }
  }
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (['node_modules', 'public', 'dist', '.git', '.cache'].includes(entry.name)) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile() && /\.(?:ts|tsx|js|mjs|jsx)$/.test(entry.name)) await migrateFile(file);
    }
  }
  if (names.includes('packages')) {
    await walk(path.join(project, 'games'));
    await walk(path.join(project, 'extensions'));
  }
  const changedFiles: string[] = [];
  async function compareCopies(dir: string, shared: string, relative: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (['node_modules', 'dist', '.git', '.cache'].includes(entry.name)) continue;
      const oldFile = path.join(dir, entry.name);
      const newFile = path.join(shared, entry.name);
      const rel = path.join(relative, entry.name);
      if (!existsSync(newFile)) { changedFiles.push(rel); continue; }
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        if (!(await lstat(newFile)).isDirectory()) { changedFiles.push(rel); continue; }
        await compareCopies(oldFile, newFile, rel);
      } else if (entry.isFile()) {
        if (!(await lstat(newFile)).isFile() || await snapshot(oldFile) !== await snapshot(newFile)) changedFiles.push(rel);
      }
    }
  }
  for (const name of names) {
    if ((await lstat(path.join(project, name))).isDirectory()) {
      await compareCopies(path.join(project, name), path.join(framework, name), name);
    }
  }
  try {
    const pkg = JSON.parse(await readFile(path.join(project, 'package.json'), 'utf8'));
    for (const [name, script] of Object.entries(pkg.scripts ?? {})) {
      if (typeof script === 'string' && /(?:^|[ /])(?:tools|packages)\//.test(script)) {
        warnings.push('package.json scripts.' + name + ': ' + script);
      }
    }
  } catch { /* No project package manifest. */ }
  const report = [
    '# 框架迁移报告',
    '',
    '共享框架：' + framework,
    '已校验备份：' + backup,
    '',
    '已移除项目目录：' + names.join(', '),
    '',
    '## 已更新的导入',
    ...(changes.length ? changes.map(x => '- ' + x) : ['- 无']),
    '',
    '## 与共享框架不同的文件',
    ...(changedFiles.length ? changedFiles.map(x => '- ' + x) : ['- 未发现']),
    '',
    '## 需要检查的引用',
    ...(warnings.length ? [...new Set(warnings)].map(x => '- ' + x) : ['- 未发现']),
    '',
    '旧框架的自定义改动保存在备份中。请将仍需使用的代码迁入 extensions/src，并通过 @project/ 引用。',
    '',
  ].join('\n');
  const reportFile = path.join(backup, 'migration.md');
  await writeFile(reportFile, report);
  const projectReport = path.join(project, 'docs', 'migrations', path.basename(backup) + '.md');
  await mkdir(path.dirname(projectReport), { recursive: true });
  await writeFile(projectReport, report);
  for (const name of names) await rm(path.join(project, name), { recursive: true, force: true });
  await mkdir(path.join(project, '.haots'), { recursive: true });
  await writeFile(path.join(project, '.haots', 'migration-report.json'), JSON.stringify({ backup, reportFile, warnings: [...new Set(warnings)] }, null, 2) + '\n');
  console.info('[projects] Shared framework migration completed. Backup: ' + backup);
}
