/**
 * 自动检测游戏源码是否使用了可选运行库（Rapier 物理 / Hao2D 2D 骨骼 / glTF 3D 模型加载器）。
 *
 * - 物理：只看实际物理能力调用（createBody / createCharacter / raycast / setGravity / physics.init
 *   或显式导入 @haots/physics-rapier / @dimforge/rapier3d 或 physics: 'eager'）；
 *   单纯读取 `engine.physics.kind`（诊断快照）不算使用物理，NullPhysicsWorld 即可满足。
 * - Hao2D：检测 `Hao2dAnimation`、`res://hao2d/` 或 `hao2d-three`。
 * - glTF：检测 `loadModel(`、`GLTFLoader`、`.gltf`/`.glb` 或 `MeshRenderer` 的 `model:` 字段。
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);

const FEATURE_PATTERNS = {
  physics: [
    /\bphysics\s*\.\s*(?:createBody|createCharacter|raycast|setGravity|init)\s*\(/,
    /\bcreateRapierPhysics\b/,
    /['"]@haots\/physics-rapier(?:\/[^'"]*)?['"]/,
    /['"]@dimforge\/rapier3d[^'"]*['"]/,
    /\bphysics\s*:\s*['"]eager['"]/,
  ],
  hao2d: [
    /\b(?:Hao2dAnimation|createHao2dVatView)\b/,
    /res:\/\/hao2d\//,
    /\bhao2d-three\b/,
  ],
  gltf: [
    /\bloadModel\s*\(/,
    /\bGLTFLoader\b/,
    /\.gl(?:tf|b)\b/i,
    /\bmodel\s*:\s*['"`]res:\/\//,
  ],
};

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
 * 扫描 `<gameDir>/src` 是否使用了物理、Hao2D、glTF 可选运行库。
 */
export async function detectOptionalFeatures(gameDir) {
  const srcDir = path.join(gameDir, 'src');
  const files = await collectSourceFiles(srcDir);
  const hits = { physics: [], hao2d: [], gltf: [] };

  for (const file of files) {
    let raw;
    try {
      raw = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    const cleaned = stripComments(raw);
    const rel = path.relative(gameDir, file).split(path.sep).join('/');
    for (const [feature, patterns] of Object.entries(FEATURE_PATTERNS)) {
      for (const pattern of patterns) {
        const m = cleaned.match(pattern);
        if (m) {
          hits[feature].push({ file: rel, match: m[0].trim() });
          break;
        }
      }
    }
  }

  return {
    physics: { used: hits.physics.length > 0, hits: hits.physics },
    hao2d: { used: hits.hao2d.length > 0, hits: hits.hao2d },
    gltf: { used: hits.gltf.length > 0, hits: hits.gltf },
  };
}

/** 兼容入口：只返回物理检测结果 */
export async function detectPhysicsUsage(gameDir) {
  return (await detectOptionalFeatures(gameDir)).physics;
}
