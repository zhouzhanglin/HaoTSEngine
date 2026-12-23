import { copyFile, cp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { shell } from '../../bridge/native-host';
import type {
  CreateProjectReq,
  ExportRecord,
  ProjectRecord,
  ProjectSummary,
} from '../../shared/types';
import { assertWithin, toRelPath, userDataPath } from '../paths';
import { loadSettings } from '../settings';
import { digestDirectory } from './digest';
import { configureSharedFramework } from './shared-framework';
import { migrateLegacyFramework } from './legacy-framework-migration';
import { syncProjectAiDocs } from './project-ai-docs';
import { regenerateProjectAgents } from './project-agents';
import { relocateGameDirectory } from './game-layout-migration';
import { getFrameworkInfo, requireFrameworkRoot } from './framework';

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** 项目模板版本：README/AGENTS 带同名标记，客户端升级时覆盖旧模板 */
const TEMPLATE_VERSION = 21;

/**
 * 项目注册表：记录「项目 ID → 绝对路径」。
 *
 * 为什么需要：项目可以创建在任意目录，也可以整体搬移/复制。仅靠扫描
 * `settings.projectsRoot` 会漏掉自定义位置的项目（预览/导出会错指到同名项目）。
 */
interface RegistryEntry {
  id: string;
  dir: string;
  name: string;
  lastOpenedAt: string;
}

interface Registry {
  version: 1;
  projects: RegistryEntry[];
}

function registryFile(): string {
  return userDataPath('projects.json');
}

async function readRegistry(): Promise<Registry> {
  try {
    const data = JSON.parse(await readFile(registryFile(), 'utf8')) as Registry;
    if (data && Array.isArray(data.projects)) return { version: 1, projects: data.projects };
  } catch {
    // 首次运行 / 文件损坏都按空注册表处理
  }
  return { version: 1, projects: [] };
}

async function writeRegistry(registry: Registry): Promise<void> {
  const file = registryFile();
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
}

async function registerProject(entry: Omit<RegistryEntry, 'lastOpenedAt'>): Promise<void> {
  const registry = await readRegistry();
  const dir = path.resolve(entry.dir);
  const projects = registry.projects.filter(
    (item) => item.id !== entry.id && path.resolve(item.dir) !== dir,
  );
  projects.push({ ...entry, dir, lastOpenedAt: new Date().toISOString() });
  await writeRegistry({ version: 1, projects });
}

async function unregisterProject(id: string, dir?: string): Promise<void> {
  const registry = await readRegistry();
  const projects = registry.projects.filter(
    (item) => item.id !== id && (!dir || path.resolve(item.dir) !== path.resolve(dir)),
  );
  await writeRegistry({ version: 1, projects });
}

/**
 * 游戏目录不一定与项目 ID 同名（外部项目 / 复制来的项目）。
 * 优先 `games/<id>`，否则取唯一的 `games/<name>`，再兼容早期的 `game/`。
 */
function resolveGameDir(dir: string, id: string): string {
  const preferred = path.join(dir, 'games', id);
  if (existsSync(preferred)) return preferred;

  const legacy = path.join(dir, 'game');
  if (existsSync(legacy)) return legacy;

  const gamesRoot = path.join(dir, 'games');
  if (existsSync(gamesRoot)) {
    const candidates = readdirSync(gamesRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(gamesRoot, entry.name))
      .filter((game) => existsSync(path.join(game, 'package.json')));
    if (candidates.length === 1) return candidates[0];
  }
  return preferred;
}

function pathsFor(dir: string, id: string): ProjectPaths {
  return {
    dir,
    gameDir: resolveGameDir(dir, id),
    assetsDir: path.join(dir, 'assets'),
    exportsDir: path.join(dir, 'exports'),
    recordFile: path.join(dir, 'project.json'),
  };
}

export interface ProjectPaths {
  dir: string;
  gameDir: string;
  assetsDir: string;
  exportsDir: string;
  recordFile: string;
}

export function slugify(input: string): string {
  const ascii = input
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (ascii.length >= 2) return ascii.slice(0, 48);
  return `project-${Date.now().toString(36)}`;
}

export function isValidId(id: string): boolean {
  return ID_PATTERN.test(id);
}

async function projectsRoot(): Promise<string> {
  const settings = await loadSettings();
  return path.resolve(settings.projectsRoot);
}

export async function projectPaths(id: string): Promise<ProjectPaths> {
  if (!isValidId(id)) throw new Error(`非法项目 ID：${id}`);

  // 注册表优先：项目可以位于任意目录（自定义位置 / 整体搬移过）
  const registry = await readRegistry();
  const entry = registry.projects.find((item) => item.id === id);
  if (entry) {
    const dir = path.resolve(entry.dir);
    if (!existsSync(path.join(dir, 'project.json'))) {
      throw new Error(`项目目录已不存在或缺少 project.json：${dir}`);
    }
    return pathsFor(dir, id);
  }

  // 兼容注册表之前创建的项目：默认根目录 + ID
  const root = await projectsRoot();
  return pathsFor(assertWithin(root, path.join(root, id)), id);
}

export async function readProject(id: string): Promise<ProjectRecord> {
  const project = await projectPaths(id);
  const text = await readFile(project.recordFile, 'utf8').catch(() => '');
  if (!text) throw new Error(`项目不存在或缺少 project.json：${id}`);
  const record = JSON.parse(text) as ProjectRecord;
  // 旧项目（或早期版本创建的项目）在这里自动迁移布局、补齐框架源码/文档；
  await ensureProjectScaffold(id, record, project);
  return record;
}

/** 在已知目录写 project.json（创建 / 打开外部项目时用，不依赖注册表） */
async function writeRecordAt(dir: string, record: ProjectRecord): Promise<ProjectRecord> {
  const next = { ...record, updatedAt: new Date().toISOString() };
  const file = path.join(dir, 'project.json');
  await mkdir(dir, { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
  return next;
}

export async function setProjectAiDocsMode(id: string, mode: 'shared' | 'offline'): Promise<ProjectRecord> {
  if (mode !== 'shared' && mode !== 'offline') throw new Error('无效的 AI 文档模式');
  const record = await readProject(id);
  const updated = await writeProject({ ...record, aiDocsMode: mode });
  const project = await projectPaths(id);
  try {
    await syncProjectAiDocs(project.dir, requireFrameworkRoot(), userDataPath('migration-backups'));
  } catch (error) {
    await writeProject(record);
    throw error;
  }
  return updated;
}

export async function writeProject(record: ProjectRecord): Promise<ProjectRecord> {
  const { dir } = await projectPaths(record.id);
  return writeRecordAt(dir, record);
}

/** 生成不与现有项目冲突的 ID（复制来的项目常与源项目同名） */
function uniqueId(base: string, used: Set<string>): string {
  const trimmed = (base || 'project').slice(0, 44);
  if (!used.has(trimmed)) return trimmed;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${trimmed}-${index}`;
    if (!used.has(candidate)) return candidate;
  }
  throw new Error('无法分配唯一的项目 ID');
}

async function assetStats(project: ProjectPaths): Promise<{ assetCount: number; atlasPages: number }> {
  const count = await readFile(path.join(project.assetsDir, 'manifest.json'), 'utf8')
    .then((text) => (JSON.parse(text).assets ?? []).length)
    .catch(() => 0);
  const pages = await readFile(path.join(project.assetsDir, 'atlas.json'), 'utf8')
    .then((text) => (JSON.parse(text).atlases ?? []).length)
    .catch(() => 0);
  return { assetCount: count, atlasPages: pages };
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const settings = await loadSettings();
  const registry = await readRegistry();

  /** dir → id；注册表优先，其次扫描默认项目根 */
  const candidates = new Map<string, string>();
  for (const entry of registry.projects) {
    const dir = path.resolve(entry.dir);
    if (existsSync(path.join(dir, 'project.json'))) candidates.set(dir, entry.id);
  }

  const root = path.resolve(settings.projectsRoot);
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidId(entry.name)) continue;
    const dir = path.join(root, entry.name);
    if (existsSync(path.join(dir, 'project.json')) && !candidates.has(dir)) {
      candidates.set(dir, entry.name);
    }
  }

  const out: ProjectSummary[] = [];
  const used = new Set<string>();
  const valid: RegistryEntry[] = [];

  for (const [dir, candidateId] of candidates) {
    const text = await readFile(path.join(dir, 'project.json'), 'utf8').catch(() => '');
    if (!text) continue;
    let record: ProjectRecord;
    try {
      record = JSON.parse(text) as ProjectRecord;
    } catch {
      continue;
    }

    let id = isValidId(record.id) ? record.id : slugify(record.name || path.basename(dir) || candidateId);
    if (used.has(id)) {
      // 复制来的项目会与源项目同 ID：自动分配后缀并写回，保证预览/导出指向正确目录
      id = uniqueId(id, used);
      record = { ...record, id, slug: id };
      await writeRecordAt(dir, record).catch(() => {});
    }
    used.add(id);

    const project = pathsFor(dir, id);

    const stats = await assetStats(project);
    const exports = record.exports ?? [];
    out.push({
      id,
      name: record.name,
      slug: id,
      dir,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      assetCount: stats.assetCount,
      atlasPages: stats.atlasPages,
      exportCount: exports.length,
      lastExportAt: exports.map((item) => item.createdAt).sort().pop(),
      digest: record.assets?.digest ?? '',
    });
    valid.push({ id, dir, name: record.name, lastOpenedAt: new Date().toISOString() });
  }

  // 注册表只保留仍存在的项目；项目被删/移走会自动从列表消失
  const previous = new Map(registry.projects.map((item) => [path.resolve(item.dir), item.lastOpenedAt]));
  const nextProjects = valid.map((item) => ({
    ...item,
    lastOpenedAt: previous.get(path.resolve(item.dir)) ?? item.lastOpenedAt,
  }));
  if (JSON.stringify(nextProjects) !== JSON.stringify(registry.projects)) {
    await writeRegistry({ version: 1, projects: nextProjects });
  }

  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function replacePlaceholders(file: string, values: Record<string, string>): Promise<void> {
  const text = await readFile(file, 'utf8').catch(() => null);
  if (text === null) return;
  let next = text;
  for (const [key, value] of Object.entries(values)) next = next.split(key).join(value);
  if (next !== text) await writeFile(file, next, 'utf8');
}

/**
 * 项目通过本机配置引用客户端共享框架。
 * 旧项目的 packages/tools 备份校验后移除。
 */
async function copyFrameworkScaffold(project: ProjectPaths): Promise<void> {
  const framework = requireFrameworkRoot();
  const info = await getFrameworkInfo();

  await configureSharedFramework(project.dir, framework);
  await migrateLegacyFramework(project.dir, framework, userDataPath('migration-backups'));

  await syncProjectAiDocs(project.dir, framework, userDataPath('migration-backups'));

  const fontsDir = path.join(project.assetsDir, 'fonts');
  if (!existsSync(fontsDir)) {
    await cp(path.join(framework, 'assets/fonts'), fontsDir, { recursive: true }).catch(() => {});
  }

  // 项目可自行安装扩展依赖，避免将 npm 写入共享框架的 node_modules。
  // 保留项目自己安装的依赖。

  await writeFile(path.join(project.dir, '.haots-scaffold'), info.version);
}

/**
 * 幂等补齐项目脚手架：
 * 1. 旧布局 `game/` → `games/<slug>/`（与框架仓库一致，`tools/*` 才认）
 * 2. 迁移共享框架路径，备份并移除旧框架副本，补类型配置和字体
 * 3. 补项目配置和 README，每次重建 AGENTS.md 并保留项目规则
 * 4. 游戏目录缺失时从模板复制
 */
const scaffoldTasks = new Map<string, Promise<void>>();

export async function ensureProjectScaffold(
  projectId: string, record: ProjectRecord, existing?: ProjectPaths,
): Promise<void> {
  const project = existing ?? (await projectPaths(projectId));
  const key = path.resolve(project.dir);
  const running = scaffoldTasks.get(key);
  if (running) return running;
  const task = ensureProjectScaffoldOnce(projectId, record, project);
  scaffoldTasks.set(key, task);
  try { await task; }
  finally { scaffoldTasks.delete(key); }
}

async function ensureProjectScaffoldOnce(
  projectId: string,
  record: ProjectRecord,
  existing?: ProjectPaths,
): Promise<void> {
  const project = existing ?? (await projectPaths(projectId));
  const framework = requireFrameworkRoot();
  const template = path.join(framework, 'tools/project-template');

  await mkdir(path.join(project.dir, 'library'), { recursive: true });
  const ignoreFile = path.join(project.dir, '.gitignore');
  if (existsSync(ignoreFile)) {
    let ignore = await readFile(ignoreFile, 'utf8');
    for (const entry of ['library/', '.haots/']) {
      if (!ignore.split(/\r?\n/).some(line => line.trim().replace(/^\//, '').replace(/\/$/, '') === entry.slice(0, -1))) {
        ignore += (ignore && !ignore.endsWith('\n') ? '\n' : '') + entry + '\n';
      }
    }
    await writeFile(ignoreFile, ignore, 'utf8');
  }

  const legacyGame = path.join(project.dir, 'game');
  const modernGame = path.join(project.dir, 'games', record.slug);
  if (existsSync(legacyGame) && !existsSync(modernGame)) {
    await mkdir(path.join(project.dir, 'games'), { recursive: true });
    await relocateGameDirectory(legacyGame, modernGame, userDataPath('migration-backups'));
    console.log(`[projects] 已迁移项目布局：game/ → games/${record.slug}/`);
    project.gameDir = modernGame;
  }

  // Copied projects can retain the previous game directory name.
  const resolvedGame = resolveGameDir(project.dir, record.slug);
  if (!existsSync(modernGame) && existsSync(resolvedGame) && resolvedGame !== modernGame) {
    await mkdir(path.dirname(modernGame), { recursive: true });
    await relocateGameDirectory(resolvedGame, modernGame, userDataPath('migration-backups'));
  }
  project.gameDir = modernGame;

  await copyFrameworkScaffold(project);

  const documents: Array<{ source: string; values?: Record<string, string> }> = [
    { source: 'README.md', values: { __NAME__: record.name, __SLUG__: record.slug } },
    { source: '.gitignore' },
    { source: 'package.json', values: { __SLUG__: record.slug, __NAME__: record.name } },
  ];
  for (const document of documents) {
    const target = path.join(project.dir, document.source);
    const from = path.join(template, document.source);
    if (!existsSync(from)) continue;

    if (existsSync(target)) {
      // 只有带模板标记的文档才会随客户端升级；没有标记视为用户已改写，保持原样
      const current = await readFile(target, 'utf8').catch(() => '');
      const marker = current.match(/<!--\s*haots-template:\s*(\d+)\s*-->/);
      if (!marker || Number(marker[1]) >= TEMPLATE_VERSION) continue;
    }

    if (document.source === 'README.md' && existsSync(target)) {
      // Preserve project-specific descriptions while redirecting obsolete generated links.
      const previous = await readFile(target, 'utf8');
      const updated = previous.replace(/haots-template:\s*\d+/, 'haots-template: ' + TEMPLATE_VERSION)
        .replace(/\(docs\/FRAMEWORK\.md\)/g, '(AGENTS.md)')
        .replace(/\(docs\/haots-api\/README\.md\)/g, '(AGENTS.md)')
        .replace(/\(docs\/AI-RECIPES\.md\)/g, '(AGENTS.md)');
      await writeFile(target, updated + '\n框架文档由 Studio 共享提供，阅读入口见 [AGENTS.md](AGENTS.md)。\n');
      continue;
    }
    if (document.values) {
      const text = await readFile(from, 'utf8');
      let next = text;
      for (const [key, value] of Object.entries(document.values)) next = next.split(key).join(value);
      await writeFile(target, next, 'utf8');
    } else {
      await copyFile(from, target);
    }
  }

  await regenerateProjectAgents(project.dir, framework, record.name, record.slug);

  if (!existsSync(project.gameDir)) {
    await cp(path.join(template, 'game'), project.gameDir, { recursive: true });
    await replacePlaceholders(path.join(project.gameDir, 'package.json'), { __SLUG__: record.slug });
    await replacePlaceholders(path.join(project.gameDir, 'index.html'), { __NAME__: record.name });
  }
}

export async function createProject(req: CreateProjectReq): Promise<ProjectRecord> {
  const name = req.name?.trim();
  if (!name) throw new Error('项目名称不能为空');
  const settings = await loadSettings();
  const framework = requireFrameworkRoot();
  const info = await getFrameworkInfo();

  const slug = req.slug?.trim() ? req.slug.trim() : slugify(name);
  if (!isValidId(slug)) throw new Error(`项目标识只能包含小写字母、数字与连字符：${slug}`);

  const baseRoot = req.rootDir ? path.resolve(req.rootDir) : path.resolve(settings.projectsRoot);
  const dir = path.join(baseRoot, slug);
  if (existsSync(dir)) throw new Error(`项目目录已存在：${dir}`);

  const template = path.join(framework, 'tools/project-template');
  if (!existsSync(path.join(template, 'game/package.json'))) {
    throw new Error(`项目模板缺失：${template}（内置框架不完整）`);
  }

  const project: ProjectPaths = {
    dir,
    gameDir: path.join(dir, 'games', slug),
    assetsDir: path.join(dir, 'assets'),
    exportsDir: path.join(dir, 'exports'),
    recordFile: path.join(dir, 'project.json'),
  };

  await mkdir(dir, { recursive: true });
  await cp(path.join(template, 'game'), project.gameDir, { recursive: true });
  await mkdir(project.assetsDir, { recursive: true });
  await mkdir(path.join(project.dir, 'library'), { recursive: true });
  await cp(path.join(template, 'assets/manifest.json'), path.join(project.assetsDir, 'manifest.json'));
  await mkdir(project.exportsDir, { recursive: true });

  await replacePlaceholders(path.join(project.gameDir, 'package.json'), { __SLUG__: slug });
  await replacePlaceholders(path.join(project.gameDir, 'index.html'), { __NAME__: name });

  const digest = await digestDirectory(project.assetsDir, settings.digestMode);
  const now = new Date().toISOString();
  const record: ProjectRecord = {
    schemaVersion: 1,
    id: slug,
    name,
    slug,
    createdAt: now,
    updatedAt: now,
    frameworkVersion: info.version,
    assets: { digest, digestAt: now, mode: settings.digestMode },
    exports: [],
  };
  // 直接写到目标目录（项目可能位于自定义 rootDir，不能按 ID 反推）
  const written = await writeRecordAt(dir, record);
  await registerProject({ id: slug, dir, name });

  // 补齐框架源码、工具链、README/AGENTS、tsconfig 与字体
  await ensureProjectScaffold(slug, written, project);
  return written;
}

/**
 * 打开已有项目目录（自定义位置 / 从别处复制来的项目）。
 * 缺少 project.json 时按目录结构生成一份，并登记到注册表。
 */
export async function openProject(targetDir: string): Promise<ProjectRecord> {
  const dir = path.resolve(targetDir);
  if (!existsSync(dir)) throw new Error(`目录不存在：${dir}`);

  const settings = await loadSettings();
  const registry = await readRegistry();
  const recordFile = path.join(dir, 'project.json');

  let record: ProjectRecord | null = null;
  if (existsSync(recordFile)) {
    const text = await readFile(recordFile, 'utf8').catch(() => '');
    if (text) {
      try {
        record = JSON.parse(text) as ProjectRecord;
      } catch {
        record = null;
      }
    }
  }

  const used = new Set(
    registry.projects.filter((item) => path.resolve(item.dir) !== dir).map((item) => item.id),
  );

  if (!record) {
    const name = path.basename(dir) || 'project';
    let id = slugify(name);
    if (used.has(id)) id = uniqueId(id, used);
    const info = await getFrameworkInfo();
    const digest = await digestDirectory(path.join(dir, 'assets'), settings.digestMode);
    const now = new Date().toISOString();
    record = {
      schemaVersion: 1,
      id,
      name,
      slug: id,
      createdAt: now,
      updatedAt: now,
      frameworkVersion: info.version,
      assets: { digest, digestAt: now, mode: settings.digestMode },
      exports: [],
    };
  } else {
    if (!isValidId(record.id)) record.id = slugify(record.name || path.basename(dir));
    if (used.has(record.id)) record.id = uniqueId(record.id, used);
    record.slug = record.id;
  }

  const written = await writeRecordAt(dir, record);
  await registerProject({ id: written.id, dir, name: written.name });
  await ensureProjectScaffold(written.id, written, pathsFor(dir, written.id));
  return written;
}

export async function removeProject(id: string): Promise<void> {
  const project = await projectPaths(id);
  try {
    await shell.trashItem(project.dir);
  } catch {
    await rm(project.dir, { recursive: true, force: true });
  }
  await unregisterProject(id, project.dir);
}

export async function revealProject(id: string, sub?: string): Promise<void> {
  const project = await projectPaths(id);
  const target = sub ? assertWithin(project.dir, path.join(project.dir, sub)) : project.dir;
  if (!existsSync(target)) throw new Error(`路径不存在：${target}`);
  if (sub) await shell.openPath(target);
  else shell.showItemInFolder(project.recordFile);
}

export async function addExport(id: string, record: ExportRecord): Promise<ProjectRecord> {
  const project = await readProject(id);
  return writeProject({ ...project, exports: [...project.exports, record] });
}

export async function updateExport(
  id: string,
  exportId: string,
  patch: Partial<ExportRecord>,
): Promise<ProjectRecord> {
  const project = await readProject(id);
  return writeProject({
    ...project,
    exports: project.exports.map((item) => (item.id === exportId ? { ...item, ...patch } : item)),
  });
}

export async function removeExport(id: string, exportId: string): Promise<ProjectRecord> {
  const project = await readProject(id);
  return writeProject({
    ...project,
    exports: project.exports.filter((item) => item.id !== exportId),
  });
}

/** 导出目录允许位于项目外（用户选择任意输出目录），relPath 仍相对项目根记录 */
export function exportDirOf(project: ProjectPaths, record: ExportRecord): string {
  return path.resolve(project.dir, record.relPath);
}

export function relOf(project: ProjectPaths, target: string): string {
  return toRelPath(project.dir, target);
}

export async function touchAssets(id: string, digest: string, mode: 'fast' | 'sha1'): Promise<ProjectRecord> {
  const project = await readProject(id);
  return writeProject({
    ...project,
    assets: { digest, digestAt: new Date().toISOString(), mode },
  });
}

export async function ensureExportsDir(project: ProjectPaths): Promise<void> {
  await mkdir(project.exportsDir, { recursive: true });
}
