import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { FrameworkInfo } from '../../shared/types';
import { frameworkRoot } from '../paths';

interface FrameworkManifest {
  name?: string;
  version?: string;
  builtAt?: string;
  platform?: string;
  arch?: string;
  nodeVersion?: string;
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

let infoCache: FrameworkInfo | null = null;

export async function getFrameworkInfo(force = false): Promise<FrameworkInfo> {
  if (infoCache && !force) return infoCache;
  const root = frameworkRoot();
  const manifest = (await readJson<FrameworkManifest>(path.join(root, 'framework.json'))) ?? {};

  const runnerPath = resolveNativeRunnerPath();

  infoCache = {
    version: manifest.version ?? '0.0.0',
    builtAt: manifest.builtAt ?? '',
    platform: manifest.platform ?? process.platform,
    arch: manifest.arch ?? process.arch,
    nodeVersion: manifest.nodeVersion ?? process.version,
    root,
    nodeModules: existsSync(path.join(root, 'node_modules/esbuild/package.json')),
    projectTemplate: existsSync(path.join(root, manifest.projectTemplate ?? 'tools/project-template', 'package.json')),
    nativeRunner: { exists: Boolean(runnerPath), path: runnerPath ?? undefined },
  };
  return infoCache;
}

export function invalidateFrameworkInfo(): void {
  infoCache = null;
}
