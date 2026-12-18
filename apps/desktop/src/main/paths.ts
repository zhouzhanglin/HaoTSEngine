import { app } from '../bridge/native-host';
import path from 'node:path';

/**
 * dev：apps/desktop/resources/framework
 * prod：<app>/Contents/Resources/framework（extraResources）
 */
export function frameworkRoot(): string {
  if (process.env.HAOTS_FRAMEWORK_ROOT) return process.env.HAOTS_FRAMEWORK_ROOT;
  return path.join(app.getAppPath(), 'resources', 'framework');
}

export function userDataPath(...segments: string[]): string {
  return path.join(app.getPath('userData'), ...segments);
}

export function settingsFilePath(): string {
  return userDataPath('settings.json');
}

export function defaultProjectsRoot(): string {
  return userDataPath('projects');
}

export function defaultExportRoot(projectsRoot: string): string {
  return path.join(projectsRoot, '..', 'exports');
}

/** 路径必须在 base 内（防止 renderer 传 ../ 逃逸） */
export function assertWithin(base: string, target: string): string {
  const resolvedBase = path.resolve(base);
  const resolved = path.resolve(target);
  const rel = path.relative(resolvedBase, resolved);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`路径越界：${target} 不在 ${base} 内`);
  }
  return resolved;
}

export function isWithin(base: string, target: string): boolean {
  try {
    assertWithin(base, target);
    return true;
  } catch {
    return false;
  }
}

/** 统一成 `/` 分隔的相对路径，写进 project.json */
export function toRelPath(base: string, target: string): string {
  return path.relative(base, target).split(path.sep).join('/');
}

export function fromRelPath(base: string, rel: string): string {
  return path.resolve(base, rel.split('/').join(path.sep));
}
