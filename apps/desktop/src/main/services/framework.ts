import { readdir, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { FrameworkInfo, UnityVariant } from '../../shared/types';
import { frameworkRoot } from '../paths';

interface FrameworkManifest {
  name?: string;
  version?: string;
  builtAt?: string;
  platform?: string;
  arch?: string;
  nodeVersion?: string;
  unityTemplates?: Record<string, string>;
  puertsShared?: string;
  projectTemplate?: string;
  nativeRunner?: string;
}

export function resolveNativeRunnerPath(customPath?: string): string | null {
  const exe = process.platform === 'win32' ? 'hao_runner.exe' : 'hao_runner';
  const root = frameworkRoot();
  const candidates = [
    customPath?.trim() || '',
    process.env.HAO_RUNNER_BIN || '',
    path.join(root, 'native-runner', exe),
    path.resolve(root, '../../../../HaoEngineCpp/build', exe),
    path.resolve(root, '../../../HaoEngineCpp/build', exe),
    path.resolve(process.cwd(), '../HaoEngineCpp/build', exe),
    path.resolve(process.cwd(), '../../HaoEngineCpp/build', exe),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

export function requireFrameworkRoot(): string {
  const root = frameworkRoot();
  if (!existsSync(path.join(root, 'framework.json'))) {
    throw new Error(
      `内置框架未准备：${root}\n请先执行 npm run prepare:framework（开发）或重新安装客户端。`,
    );
  }
  return root;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function unityEditorVersion(projectDir: string): Promise<string | undefined> {
  const text = await readFile(path.join(projectDir, 'ProjectSettings/ProjectVersion.txt'), 'utf8').catch(
    () => '',
  );
  const line = text.split('\n').find((item) => item.startsWith('m_EditorVersion:'));
  return line?.split(':')[1]?.trim() || undefined;
}

/** 共享 Puerts 的体积（MB，保留一位小数），只统计文件名数量与大小，跳过符号链接 */
async function directorySizeMb(dir: string): Promise<number> {
  if (!existsSync(dir)) return 0;
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) {
        const info = await stat(full).catch(() => null);
        if (info) total += info.size;
      }
    }
  }
  return Math.round((total / 1024 / 1024) * 10) / 10;
}

let infoCache: FrameworkInfo | null = null;

export async function getFrameworkInfo(force = false): Promise<FrameworkInfo> {
  if (infoCache && !force) return infoCache;
  const root = frameworkRoot();
  const manifest = (await readJson<FrameworkManifest>(path.join(root, 'framework.json'))) ?? {};

  const variants: UnityVariant[] = ['unity2022', 'unity6'];
  const templates = await Promise.all(
    variants.map(async (variant) => {
      const rel = manifest.unityTemplates?.[variant] ?? `unity-templates/${variant}`;
      const dir = path.join(root, rel);
      const exists = existsSync(path.join(dir, 'ProjectSettings/ProjectVersion.txt'));
      return { variant, exists, version: exists ? await unityEditorVersion(dir) : undefined };
    }),
  );

  const puertsDir = path.join(root, manifest.puertsShared ?? 'puerts-shared');
  const core = existsSync(path.join(puertsDir, 'core/package.json'));
  const v8 = existsSync(path.join(puertsDir, 'v8/package.json'));

  const runnerPath = resolveNativeRunnerPath();

  infoCache = {
    version: manifest.version ?? '0.0.0',
    builtAt: manifest.builtAt ?? '',
    platform: manifest.platform ?? process.platform,
    arch: manifest.arch ?? process.arch,
    nodeVersion: manifest.nodeVersion ?? process.version,
    root,
    templates,
    puerts: { core, v8, sizeMb: core || v8 ? await directorySizeMb(puertsDir) : 0 },
    nodeModules: existsSync(path.join(root, 'node_modules/esbuild/package.json')),
    projectTemplate: existsSync(path.join(root, manifest.projectTemplate ?? 'tools/project-template', 'package.json')),
    nativeRunner: { exists: Boolean(runnerPath), path: runnerPath ?? undefined },
  };
  return infoCache;
}

export function invalidateFrameworkInfo(): void {
  infoCache = null;
}
