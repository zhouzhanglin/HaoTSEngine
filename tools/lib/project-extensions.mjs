import { existsSync } from 'node:fs';
import path from 'node:path';

// Project extensions are imported as @project/<module> from extensions/src.
export function projectExtensionRoot(gameDir) {
  const root = path.resolve(gameDir, '../..');
  return existsSync(path.join(root, 'project.json')) ? path.join(root, 'extensions/src') : '';
}

export function resolveProjectExtension(root, specifier) {
  if (!root || !specifier.startsWith('@project/')) return null;
  const relative = specifier.slice('@project/'.length);
  const target = path.resolve(root, relative);
  if (!relative || path.relative(root, target).startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Invalid project extension: ' + specifier);
  }
  return target;
}
