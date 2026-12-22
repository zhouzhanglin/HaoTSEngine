import { copyFile, cp, lstat, mkdir, readdir, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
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
import { getFrameworkInfo, requireFrameworkRoot } from './framework';

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** 项目模板版本：README/AGENTS 带同名标记，客户端升级时覆盖旧模板 */
const TEMPLATE_VERSION = 16;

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
  // 失败只告警，不阻塞读取（例如内置框架暂不完整）。
  await ensureProjectScaffold(id, record, project).catch((error) => {
    console.warn(`[projects] 补齐项目脚手架失败：${(error as Error).message}`);
  });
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
    await ensureProjectScaffold(id, record, project).catch((error) => {
      console.warn(`[projects] 补齐项目脚手架失败（${id}）：${(error as Error).message}`);
    });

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
 * 项目应该自带框架源码与工具（AI / 协作者需要读代码与规则）。
 * 这些内容只有约 2MB，已存在则跳过，保证旧项目打开时也能补齐。
 */
async function copyFrameworkScaffold(project: ProjectPaths): Promise<void> {
  const framework = requireFrameworkRoot();
  const info = await getFrameworkInfo();

  // 记录脚手架来源版本：客户端升级后，下次打开项目时覆盖更新 packages/tools
  const stampFile = path.join(project.dir, '.haots-scaffold');
  const stamp = await readFile(stampFile, 'utf8').catch(() => '');
  const refresh = stamp.trim() !== info.version;

  const packagesDir = path.join(project.dir, 'packages');
  if (refresh || !existsSync(path.join(packagesDir, 'core/package.json'))) {
    await cp(path.join(framework, 'packages'), packagesDir, { recursive: true, force: true });
  }

  const toolsDir = path.join(project.dir, 'tools');
  if (refresh || !existsSync(path.join(toolsDir, 'asset-pipeline/pipeline.mjs'))) {
    await cp(path.join(framework, 'tools'), toolsDir, { recursive: true, force: true });
  }

  // 完整框架文档（API 索引 / 双端差异 / 已知限制）
  const frameworkReadme = path.join(framework, 'README.md');
  if (existsSync(frameworkReadme)) {
    const docsDir = path.join(project.dir, 'docs');
    await mkdir(docsDir, { recursive: true });
    const docsTarget = path.join(docsDir, 'FRAMEWORK.md');
    const [source, current] = await Promise.all([
      readFile(frameworkReadme, 'utf8'),
      readFile(docsTarget, 'utf8').catch(() => ''),
    ]);
    if (source !== current) await writeFile(docsTarget, source, 'utf8');
  }

  for (const file of ['tsconfig.base.json', 'tsconfig.json']) {
    const target = path.join(project.dir, file);
    if (existsSync(target)) continue;
    await copyFile(path.join(framework, file), target).catch(() => {});
  }

  // Older projects keep their package.json. Add the encoder used by the updated asset tools.
  const packageFile = path.join(project.dir, 'package.json');
  if (refresh && existsSync(packageFile)) {
    const pkg = JSON.parse(await readFile(packageFile, 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    if (!pkg.dependencies?.['astc-encoder.js'] && !pkg.devDependencies?.['astc-encoder.js']) {
      pkg.dependencies = { ...pkg.dependencies, 'astc-encoder.js': '1.0.0' };
      await writeFile(packageFile, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
    }
  }

  const fontsDir = path.join(project.assetsDir, 'fonts');
  if (!existsSync(fontsDir)) {
    await cp(path.join(framework, 'assets/fonts'), fontsDir, { recursive: true }).catch(() => {});
  }

  // 共享 node_modules：让项目内的 `tsc` / `vite` / AI 工具能解析 three 等依赖。
  // 它是只读链接，客户端构建脚本不依赖它（用 --framework）；项目自己 npm install 时
  // 删掉即可，npm 会重建真实目录。
  const modulesSource = path.join(framework, 'node_modules');
  const modulesTarget = path.join(project.dir, 'node_modules');
  const modulesInfo = await lstat(modulesTarget).catch(() => null);
  if (existsSync(modulesSource)) {
    const needRelink =
      !modulesInfo ||
      (modulesInfo.isSymbolicLink() &&
        path.resolve(project.dir, await readlink(modulesTarget).catch(() => '')) !== path.resolve(modulesSource));
    if (needRelink) {
      try {
        if (modulesInfo) await rm(modulesTarget, { force: true });
        await symlink(modulesSource, modulesTarget, process.platform === 'win32' ? 'junction' : 'dir');
      } catch (error) {
        console.warn(`[projects] node_modules 共享链接失败（不影响客户端构建）：${(error as Error).message}`);
      }
    }
  }

  if (refresh) await writeFile(stampFile, info.version);
}

/**
 * 幂等补齐项目脚手架：
 * 1. 旧布局 `game/` → `games/<slug>/`（与框架仓库一致，`tools/*` 才认）
 * 2. 补 packages / tools / tsconfig / 字体
 * 3. 补 README.md / AGENTS.md / .gitignore / 根 package.json（已存在不覆盖）
 * 4. 游戏目录缺失时从模板复制
 */
export async function ensureProjectScaffold(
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
    const ignore = await readFile(ignoreFile, 'utf8');
    if (!ignore.split(/\r?\n/).some((line) => /^\/?library\/?$/.test(line.trim()))) {
      await writeFile(ignoreFile, `${ignore}${ignore && !ignore.endsWith('\n') ? '\n' : ''}library/\n`, 'utf8');
    }
  }

  const legacyGame = path.join(project.dir, 'game');
  const modernGame = path.join(project.dir, 'games', record.slug);
  if (existsSync(legacyGame) && !existsSync(modernGame)) {
    await mkdir(path.join(project.dir, 'games'), { recursive: true });
    await rename(legacyGame, modernGame);
    console.log(`[projects] 已迁移项目布局：game/ → games/${record.slug}/`);
  }

  await copyFrameworkScaffold(project);

  const documents: Array<{ source: string; values?: Record<string, string> }> = [
    { source: 'README.md', values: { __NAME__: record.name, __SLUG__: record.slug } },
    { source: 'AGENTS.md', values: { __NAME__: record.name, __SLUG__: record.slug } },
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

    if (document.values) {
      const text = await readFile(from, 'utf8');
      let next = text;
      for (const [key, value] of Object.entries(document.values)) next = next.split(key).join(value);
      await writeFile(target, next, 'utf8');
    } else {
      await copyFile(from, target);
    }
  }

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
