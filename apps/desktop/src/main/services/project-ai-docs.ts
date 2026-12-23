import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { snapshot } from './legacy-framework-migration';

async function json(file: string): Promise<Record<string, any> | null> {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
}
async function text(file: string): Promise<string> {
  return readFile(file, 'utf8').catch(() => '');
}

async function listFiles(dir: string, base: string, result: string[] = []): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (['node_modules', 'public', 'dist', '.git', '.cache'].includes(entry.name)) continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) await listFiles(file, base, result);
    else if (entry.isFile() && /\.(?:ts|tsx|mjs|json)$/.test(entry.name)) {
      result.push(path.relative(base, file).split(path.sep).join('/'));
    }
  }
  return result;
}

/** Back up previously generated documents before removing them from the project. */
async function removeGenerated(project: string, relative: string, backupRoot: string): Promise<void> {
  const source = path.join(project, relative);
  const backup = path.join(backupRoot, 'ai-docs-' + randomUUID(), relative);
  await mkdir(path.dirname(backup), { recursive: true });
  await cp(source, backup, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  if (await snapshot(source) !== await snapshot(backup)) throw new Error('文档备份校验失败：' + source);
  await rm(source, { recursive: true, force: true });
  await mkdir(path.join(project, '.haots'), { recursive: true });
  await writeFile(path.join(project, '.haots', 'ai-docs-backup.jsonl'),
    JSON.stringify({ source: relative, backup, at: new Date().toISOString() }) + '\n', { flag: 'a' });
  console.info('[projects] 旧文档已备份：' + backup);
}

/** Keep project context local. Shared framework documentation is copied only in offline mode. */
export async function syncProjectAiDocs(project: string, framework: string, backupRoot: string): Promise<void> {
  const apiSource = path.join(framework, 'docs/haots-api');
  const aiSource = path.join(framework, 'docs/ai');
  const manifest = await json(path.join(apiSource, 'manifest.json'));
  if (manifest?.generator !== 'haots-ai-api-v1' || !existsSync(aiSource)) return;
  const docs = path.join(project, 'docs');
  await mkdir(docs, { recursive: true });
  const record = await json(path.join(project, 'project.json'));
  const offline = record?.aiDocsMode === 'offline';

  // Recognize only the generated files from the previous Studio layout.
  const oldApi = path.join(docs, 'haots-api');
  if ((await json(path.join(oldApi, 'manifest.json')))?.generator === 'haots-ai-api-v1') {
    await removeGenerated(project, 'docs/haots-api', backupRoot);
  }
  if ((await text(path.join(docs, 'AI-RECIPES.md'))).startsWith('<!-- haots-ai-recipes:')) {
    await removeGenerated(project, 'docs/AI-RECIPES.md', backupRoot);
  }
  if (/^<!-- haots-doc-version: \d+ -->/.test(await text(path.join(docs, 'FRAMEWORK.md')))) {
    await removeGenerated(project, 'docs/FRAMEWORK.md', backupRoot);
  }

  const bundle = path.join(docs, 'haots-shared');
  const bundleManifest = await json(path.join(bundle, 'manifest.json'));
  if (offline) {
    const hash = createHash('sha256').update(String(manifest.hash));
    for (const file of ['AGENTS.md', 'FRAMEWORK.md', 'AI-RECIPES.md']) {
      hash.update(await readFile(path.join(aiSource, file)));
    }
    const digest = hash.digest('hex');
    if (bundleManifest?.generator !== 'haots-shared-docs-v1' || bundleManifest.hash !== digest) {
      if (existsSync(bundle) && bundleManifest?.generator !== 'haots-shared-docs-v1') {
        throw new Error('docs/haots-shared 已存在且不属于 Studio 生成资料，请先移走该目录。');
      }
      const staging = path.join(project, '.haots', 'docs-staging-' + randomUUID());
      await mkdir(staging, { recursive: true });
      await cp(aiSource, path.join(staging, 'ai'), { recursive: true });
      await cp(apiSource, path.join(staging, 'haots-api'), { recursive: true });
      await writeFile(path.join(staging, 'manifest.json'), JSON.stringify({
        generator: 'haots-shared-docs-v1', version: manifest.version, hash: digest,
      }, null, 2) + '\n');
      if (existsSync(bundle)) await removeGenerated(project, 'docs/haots-shared', backupRoot);
      await cp(staging, bundle, { recursive: true });
      await rm(staging, { recursive: true, force: true });
    }
  } else if (bundleManifest?.generator === 'haots-shared-docs-v1') {
    await removeGenerated(project, 'docs/haots-shared', backupRoot);
  }

  const gameFiles = await listFiles(path.join(project, 'games'), project);
  const extensions = await listFiles(path.join(project, 'extensions/src'), project);
  const configs = gameFiles.filter(f => /(?:^|\/)(?:[^/]*config[^/]*|package)\.(?:json|mjs)$/.test(f));
  const entries = gameFiles.filter(f => /\/src\/(?:game\.ts|[^/]+\/main\.ts)$/.test(f));
  const marker = '<!-- haots-project-context: 1 -->';
  const guide = [
    marker, '# 项目上下文', '',
    '项目名称：' + (record?.name || path.basename(project)),
    '当前共享框架版本：' + manifest.version, '',
    '## 阅读框架资料', '',
    '项目规则见 [AGENTS.md](../AGENTS.md)。读取 `.haots/framework.json` 的 `path`，在共享目录的 `docs/ai/` 查阅规范、框架说明和示例，在 `docs/haots-api/` 查阅 API。',
    offline ? '离线资料位于 [docs/haots-shared/](haots-shared/ai/AGENTS.md)。' :
      '无法访问 Studio 目录时，可在项目概览启用离线资料。', '',
    '## 游戏入口', '',
    ...(entries.length ? entries.map(f => '- `' + f + '`') : ['- 尚未发现标准入口。']), '',
    '## 项目配置', '',
    '- `project.json` 保存项目元数据和导出记录。',
    '- `assets/manifest.json` 登记资源。',
    '- `tsconfig.json` 保存项目类型检查设置。',
    '- `package.json` 保存项目命令和独立依赖。',
    ...configs.map(f => '- `' + f + '`'), '',
    '## 项目扩展', '',
    ...(extensions.length ? extensions.map(f => '- `' + f + '`') : ['- 当前没有项目扩展。']),
    '', '从 `extensions/src/` 通过 `@project/<模块名>` 导入扩展。', '',
    '## 验证', '',
    '`npm run typecheck`、`npm test`、`npm run assets`。平台行为需要对应预览或导出验证。', '',
    '项目特有的设计说明请另建文档，并在 AGENTS.md 中添加链接。', '',
  ].join('\n');
  const guideFile = path.join(docs, 'PROJECT-CONTEXT.md');
  const old = await text(guideFile);
  if (!old || old.startsWith(marker)) {
    if (old !== guide) await writeFile(guideFile, guide);
  }
}
