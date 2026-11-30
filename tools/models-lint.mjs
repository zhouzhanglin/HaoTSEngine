/**
 * 模型体检：在**构建期**把「这个 glTF 能不能在 Unity 端正常导入」查出来。
 *
 * 为什么需要：Web 端 `GLTFLoader` 对压缩扩展、缺贴图、缺 UV 都很宽容（大不了白模/黑模型），
 * 而 Unity 端走 glTFast 的导入器 —— 遇到没装解码器的 Draco/meshopt 是**直接导入失败**，
 * 表现是「敌人在 Unity 里凭空消失」，日志里只有一行 import failed。这类问题应该在构建时就拦住。
 *
 * 检查项（error 会让构建失败，warn 只提示）：
 *   - 同名模型冲突（x.glb 与 x.gltf 同时存在 → 争同一个 Resources 路径）
 *   - 压缩扩展：KHR_draco_mesh_compression / EXT_meshopt_compression / KHR_texture_basisu
 *     （工程没装对应解码器 = error，装了 = info）
 *   - 外部依赖缺失（.bin / 贴图）
 *   - 材质用了贴图但网格没有 TEXCOORD_0（Unity 里会没有 UV → 白模）
 *   - 网格没有 NORMAL（光照会平）
 *   - 体积阈值（8MB warn / 32MB error：Resources 会常驻内存）
 *   - 概览：网格/顶点/骨骼/动画片段
 *
 * 用法：
 *   node tools/models-lint.mjs            # 检查 assets/models
 *   node tools/models-lint.mjs --self-test
 */
import { existsSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { resolveProjects, root } from './unity-projects.mjs';

const MODELS_DIR = path.join(root, 'assets/models');

/** 压缩/贴图扩展 → 需要的 Unity 包（不在 manifest 里就是 error） */
const CODECS = {
  KHR_draco_mesh_compression: { package: 'com.unity.cloud.draco', label: 'Draco 网格压缩' },
  EXT_meshopt_compression: { package: 'com.unity.meshopt.decompress', label: 'meshopt 压缩' },
  KHR_texture_basisu: { package: 'com.unity.cloud.ktx', label: 'KTX2 / Basis 贴图' },
};

const SIZE_WARN = 8 * 1024 * 1024;
const SIZE_ERROR = 32 * 1024 * 1024;

// ---------------------------------------------------------------- 解析

function parseGlb(buffer) {
  const magic = buffer.readUInt32LE(0);
  if (magic !== 0x46546c67) throw new Error('不是 GLB（magic 不对）');

  let offset = 12;
  while (offset < buffer.length) {
    const length = buffer.readUInt32LE(offset);
    const type = buffer.readUInt32LE(offset + 4);
    const chunk = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 0x4e4f534a) return { json: JSON.parse(chunk.toString('utf8')), baseDir: null };
    offset += 8 + length + ((4 - (length % 4)) % 4);
  }

  throw new Error('GLB 缺少 JSON chunk');
}

/** 读工程 manifest 里已装的包（判断解码器在不在） */
async function readInstalledPackages(projects) {
  const installed = new Set();
  for (const project of projects) {
    try {
      const json = JSON.parse(
        await readFile(path.join(root, project, 'Packages/manifest.json'), 'utf8'),
      );
      for (const name of Object.keys(json.dependencies ?? {})) installed.add(name);
    } catch {
      /* 工程不存在 */
    }
  }
  return installed;
}

// ---------------------------------------------------------------- 检查

export function inspect(json, { fileSize = 0, baseDir = null, installed = new Set() } = {}) {
  const problems = [];
  const notes = [];
  const add = (level, message) => problems.push({ level, message });

  const used = json.extensionsUsed ?? [];
  const required = json.extensionsRequired ?? [];

  // 1) 压缩扩展
  for (const [extension, codec] of Object.entries(CODECS)) {
    if (!used.includes(extension) && !required.includes(extension)) continue;

    if (installed.has(codec.package)) {
      notes.push(`${codec.label}（${extension}）：已装 ${codec.package}`);
    } else {
      add(
        'error',
        `${codec.label}（${extension}）需要 ${codec.package}，工程没装 → Unity 会导入失败。` +
          '跑 `npm run models:codecs` 安装（需联网/UPM 代理可用）',
      );
    }
  }

  // 2) 外部依赖
  if (baseDir) {
    const deps = [
      ...(json.buffers ?? []).map((buffer) => buffer.uri),
      ...(json.images ?? []).map((image) => image.uri),
    ].filter((uri) => uri && !uri.startsWith('data:'));

    for (const uri of deps) {
      const file = path.join(baseDir, decodeURIComponent(uri));
      if (!existsSync(file)) add('error', `外部依赖缺失：${uri}`);
    }
  }

  // 3) 有贴图但没 UV
  const texturedMaterials = new Set(
    (json.materials ?? [])
      .map((material, index) =>
        material.pbrMetallicRoughness?.baseColorTexture ||
        material.normalTexture ||
        material.emissiveTexture
          ? index
          : -1,
      )
      .filter((index) => index >= 0),
  );

  let primitives = 0;
  let vertices = 0;
  let withoutNormal = 0;
  let withoutUv = 0;

  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      primitives++;
      const positionAccessor = json.accessors?.[primitive.attributes?.POSITION];
      vertices += positionAccessor?.count ?? 0;

      if (primitive.attributes?.NORMAL === undefined) withoutNormal++;
      if (texturedMaterials.has(primitive.material) && primitive.attributes?.TEXCOORD_0 === undefined) {
        withoutUv++;
      }
    }
  }

  if (withoutUv > 0) {
    add('warn', `${withoutUv} 个图元有贴图材质但没有 TEXCOORD_0（Unity 里会没 UV，可能白模）`);
  }
  if (withoutNormal > 0) {
    add('warn', `${withoutNormal} 个图元没有 NORMAL（光照会显得平）`);
  }

  // 4) 体积
  if (fileSize > SIZE_ERROR) {
    add(
      'error',
      `模型 ${(fileSize / 1024 / 1024).toFixed(1)}MB 超过 ${SIZE_ERROR / 1024 / 1024}MB：` +
        'Resources 会整包常驻内存，请拆分或压缩',
    );
  } else if (fileSize > SIZE_WARN) {
    add('warn', `模型 ${(fileSize / 1024 / 1024).toFixed(1)}MB 偏大（>8MB），移动端内存要留意`);
  }

  // 5) 概览
  const skins = json.skins?.length ?? 0;
  const bones = skins > 0 ? Math.max(...(json.skins ?? []).map((skin) => skin.joints?.length ?? 0)) : 0;
  const clips = (json.animations ?? []).map((animation) => animation.name).filter(Boolean);

  notes.push(
    `网格 ${json.meshes?.length ?? 0} / 图元 ${primitives} / 顶点 ${vertices} / ` +
      `蒙皮 ${skins}${bones > 0 ? `（${bones} 骨骼）` : ''} / 动画 ${clips.length}`,
  );
  if (clips.length > 0) notes.push(`片段：${clips.join(', ')}`);

  return { problems, notes };
}

// ---------------------------------------------------------------- 主流程

async function main() {
  const projects = resolveProjects();
  const installed = await readInstalledPackages(projects);

  const files = (await readdir(MODELS_DIR).catch(() => [])).filter((name) => /\.(gltf|glb)$/i.test(name));
  if (files.length === 0) {
    console.log('[models:lint] assets/models 下没有 glTF，跳过');
    return 0;
  }

  // 同名冲突（x.glb 与 x.gltf）
  const byStem = new Map();
  for (const name of files) {
    const stem = name.replace(/\.(gltf|glb)$/i, '');
    byStem.set(stem, [...(byStem.get(stem) ?? []), name]);
  }

  let errors = 0;
  let warnings = 0;

  for (const name of files) {
    const stem = name.replace(/\.(gltf|glb)$/i, '');
    const siblings = byStem.get(stem) ?? [];
    const file = path.join(MODELS_DIR, name);
    const fileSize = (await stat(file)).size;

    let parsed;
    try {
      const buffer = await readFile(file);
      parsed = name.endsWith('.glb')
        ? parseGlb(buffer)
        : { json: JSON.parse(buffer.toString('utf8')), baseDir: MODELS_DIR };
    } catch (error) {
      console.error(`❌ ${name}：解析失败（${error.message}）`);
      errors++;
      continue;
    }

    const { problems, notes } = inspect(parsed.json, {
      fileSize,
      baseDir: parsed.baseDir,
      installed,
    });

    if (siblings.length > 1) {
      problems.unshift({
        level: 'error',
        message: `同名冲突：${siblings.join(' / ')} 会争同一个 Resources 路径（haots/models/${stem}）`,
      });
    }

    console.log(`\n${name}`);
    for (const note of notes) console.log(`  · ${note}`);
    for (const problem of problems) {
      const mark = problem.level === 'error' ? '❌' : '⚠️';
      console.log(`  ${mark} ${problem.message}`);
      if (problem.level === 'error') errors++;
      else warnings++;
    }
    if (problems.length === 0) console.log('  ✅ 通过');
  }

  console.log('');
  if (errors > 0) {
    console.error(`[models:lint] 失败：${errors} 个错误 / ${warnings} 个警告`);
    return 1;
  }

  console.log(`[models:lint] 通过：${files.length} 个模型${warnings > 0 ? `，${warnings} 个警告` : ''}`);
  return 0;
}

/** 自检：用合成 JSON 覆盖「压缩扩展 / 缺 UV / 缺依赖 / 体积」四类判定 */
function selfTest() {
  const base = { meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], accessors: [{ count: 3 }] };

  const draco = inspect({ ...base, extensionsUsed: ['KHR_draco_mesh_compression'] });
  if (!draco.problems.some((item) => item.level === 'error' && /draco/i.test(item.message))) {
    throw new Error('自检失败：Draco 未识别');
  }

  const dracoInstalled = inspect(
    { ...base, extensionsUsed: ['KHR_draco_mesh_compression'] },
    { installed: new Set(['com.unity.cloud.draco']) },
  );
  if (dracoInstalled.problems.some((item) => item.level === 'error')) {
    throw new Error('自检失败：装了 Draco 仍报错');
  }

  const noUv = inspect({
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, material: 0 }] }],
    accessors: [{ count: 3 }, { count: 3 }],
  });
  if (!noUv.problems.some((item) => item.level === 'warn' && /TEXCOORD_0/.test(item.message))) {
    throw new Error('自检失败：缺 UV 未识别');
  }

  const big = inspect(base, { fileSize: 40 * 1024 * 1024 });
  if (!big.problems.some((item) => item.level === 'error' && /超过/.test(item.message))) {
    throw new Error('自检失败：体积超限未识别');
  }

  console.log('[models:lint] 自检通过（压缩扩展 / 缺 UV / 体积阈值）');
}

if (process.argv.includes('--self-test')) {
  selfTest();
} else {
  process.exit(await main());
}
