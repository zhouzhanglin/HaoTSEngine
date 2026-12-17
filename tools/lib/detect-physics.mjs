/**
 * 自动检测游戏源码是否真正使用了物理引擎（Rapier）。
 *
 * 只看实际物理能力调用（createBody / createCharacter / raycast / setGravity / physics.init
 * 或显式导入 @haots/physics-rapier / @dimforge/rapier3d 或 physics: 'eager'）；
 * 单纯读取 `engine.physics.kind`（诊断快照）不算使用物理，NullPhysicsWorld 即可满足。
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);

const PHYSICS_PATTERNS = [
  /\bphysics\s*\.\s*(?:createBody|createCharacter|raycast|setGravity|init)\s*\(/,
  /\bcreateRapierPhysics\b/,
  /['"]@haots\/physics-rapier(?:\/[^'"]*)?['"]/,
  /['"]@dimforge\/rapier3d[^'"]*['"]/,
  /\bphysics\s*:\s*['"]eager['"]/,
];

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

async function collectSourceFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'tests') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectSourceFiles(full, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (CODE_EXTS.has(ext) && !/\.test\.[^.]+$/i.test(entry.name)) {
        out.push(full);
      }
    }
  }
  return out;
}

/**
 * 扫描 `<gameDir>/src` 是否调用了物理引擎。
 * @returns {Promise<{ used: boolean, hits: Array<{ file: string, match: string }> }>}
 */
export async function detectPhysicsUsage(gameDir) {
  const srcDir = path.join(gameDir, 'src');
  const files = await collectSourceFiles(srcDir);
  const hits = [];

  for (const file of files) {
    let raw;
    try {
      raw = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    const cleaned = stripComments(raw);
    for (const pattern of PHYSICS_PATTERNS) {
      const m = cleaned.match(pattern);
      if (m) {
        hits.push({
          file: path.relative(gameDir, file).split(path.sep).join('/'),
          match: m[0].trim(),
        });
        break;
      }
    }
  }

  return { used: hits.length > 0, hits };
}
