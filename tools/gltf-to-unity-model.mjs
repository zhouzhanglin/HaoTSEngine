/**
 * 构建期把 `assets/models/*.gltf|*.glb` 转成 Unity **原生可导入**的 OBJ + MTL，
 * 输出到两个工程的 `Assets/HaoTS/Resources/haots/models/`。
 *
 * 为什么不是直接写 `.prefab`：
 * Unity 的 Prefab 是带 fileID / GUID / shader 引用的 YAML，手写等于自己实现一遍 Unity 序列化，
 * 换一个 Unity 版本或 URP 版本就会失效。而 **OBJ 是 Unity 内置导入器支持的格式**：
 * 导入后同样能用 `Resources.Load<GameObject>("haots/models/<名字>")` 拿到带 MeshFilter/MeshRenderer 的对象，
 * 对 `HaoTSBridge.ApplyModel` 来说与 Prefab 没有区别 —— 这正是 `res://models/x.gltf` 需要的语义。
 *
 * 代价（必须知道）：
 * - 只有静态网格 + 基础颜色/贴图：**没有骨骼动画、没有 PBR 参数**；
 * - OBJ 不支持多 UV、实例化、节点动画；
 * - 需要动画/PBR 时，正确做法是「Unity batchmode + glTFast 导入成 Prefab」，那必须有 Unity 参与构建。
 *
 * 坐标：不做镜像。框架在实体层面把 JS 的 X 取反（右手 → 左手），Unity 导入 OBJ 时也会按自己的
 * 惯例做一次转换，两者叠加的结果是「整个场景呈镜像」—— 这是框架既有行为，模型保持一致即可。
 *
 * 用法：
 *   node tools/gltf-to-unity-model.mjs                 # 转换 assets/models 到两个工程
 *   node tools/gltf-to-unity-model.mjs --project unity6-bridge
 *   node tools/gltf-to-unity-model.mjs --self-test     # 用内置三角形跑一遍断言
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { root, resolveProjects } from './unity-projects.mjs';

const args = process.argv.slice(2);
const flags = new Set(args.filter((item) => item.startsWith('--')));
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const MODELS_DIR = path.join(root, 'assets/models');
const RESOURCE_SUBDIR = path.join('Assets/HaoTS/Resources/haots/models');

// ---------------------------------------------------------------- glTF 解析

const COMPONENT = {
  5120: { size: 1, read: (view, offset) => view.getInt8(offset) },
  5121: { size: 1, read: (view, offset) => view.getUint8(offset) },
  5122: { size: 2, read: (view, offset) => view.getInt16(offset, true) },
  5123: { size: 2, read: (view, offset) => view.getUint16(offset, true) },
  5125: { size: 4, read: (view, offset) => view.getUint32(offset, true) },
  5126: { size: 4, read: (view, offset) => view.getFloat32(offset, true) },
};

const TYPE_SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

/** 读 .gltf（JSON ± 外部 .bin / data URI）或 .glb（二进制容器） */
async function loadGltf(file) {
  const raw = await readFile(file);

  if (file.endsWith('.glb')) {
    const magic = raw.readUInt32LE(0);
    if (magic !== 0x46546c67) throw new Error(`${file} 不是 GLB（magic 不对）`);

    let offset = 12;
    let json = null;
    let bin = null;

    while (offset < raw.length) {
      const length = raw.readUInt32LE(offset);
      const type = raw.readUInt32LE(offset + 4);
      const chunk = raw.subarray(offset + 8, offset + 8 + length);
      if (type === 0x4e4f534a) json = JSON.parse(chunk.toString('utf8'));
      else if (type === 0x004e4942) bin = chunk;
      offset += 8 + length + ((4 - (length % 4)) % 4);
    }

    if (!json) throw new Error(`${file} 缺少 JSON chunk`);
    return { json, bin, baseDir: path.dirname(file) };
  }

  const json = JSON.parse(raw.toString('utf8'));
  const baseDir = path.dirname(file);

  // 只处理第一个 buffer 的外部文件（data URI 直接解）
  const buffers = [];
  for (const buffer of json.buffers ?? []) {
    if (!buffer.uri) {
      buffers.push(null);
      continue;
    }
    if (buffer.uri.startsWith('data:')) {
      buffers.push(Buffer.from(buffer.uri.split(',')[1], 'base64'));
    } else {
      buffers.push(await readFile(path.join(baseDir, decodeURIComponent(buffer.uri))));
    }
  }

  return { json, buffers, baseDir };
}

/** 读 accessor → 扁平数组（支持 interleaved 的 byteStride） */
function readAccessor(gltf, index) {
  const accessor = gltf.json.accessors[index];
  const view = gltf.json.bufferViews[accessor.bufferView];
  const components = TYPE_SIZE[accessor.type];
  const spec = COMPONENT[accessor.componentType];
  const buffer = view.buffer === 0 && gltf.bin ? gltf.bin : gltf.buffers?.[view.buffer];
  if (!buffer) throw new Error(`accessor ${index} 的 buffer 缺失`);

  const data = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const stride = view.byteStride ?? components * spec.size;
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const out = new Array(accessor.count * components);

  for (let i = 0; i < accessor.count; i++) {
    for (let c = 0; c < components; c++) {
      out[i * components + c] = spec.read(data, start + i * stride + c * spec.size);
    }
  }

  return { values: out, components };
}

/** 由 glTF 的 TRS / matrix 得到 4x4 世界矩阵（列主序） */
function nodeMatrix(node) {
  if (node.matrix) return node.matrix.slice();

  const t = node.translation ?? [0, 0, 0];
  const r = node.rotation ?? [0, 0, 0, 1];
  const s = node.scale ?? [1, 1, 1];

  const [x, y, z, w] = r;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  const m = [
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];

  return m;
}

function multiply(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = sum;
    }
  }
  return out;
}

function transformPoint(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function transformNormal(m, x, y, z) {
  // 法线用旋转部分即可（不处理非等比缩放的逆转置）
  const nx = m[0] * x + m[4] * y + m[8] * z;
  const ny = m[1] * x + m[5] * y + m[9] * z;
  const nz = m[2] * x + m[6] * y + m[10] * z;
  const length = Math.hypot(nx, ny, nz) || 1;
  return [nx / length, ny / length, nz / length];
}

// ---------------------------------------------------------------- OBJ 输出

/** glTF → { obj, mtl, textures } */
async function convert(file) {
  const gltf = await loadGltf(file);
  const json = gltf.json;

  const obj = [];
  const mtl = [];
  const textures = [];

  obj.push(`# 由 tools/gltf-to-unity-model.mjs 从 ${path.basename(file)} 生成`);
  obj.push(`mtllib ${path.basename(file).replace(/\.(gltf|glb)$/i, '')}.mtl`);

  // 材质
  const materialNames = [];
  (json.materials ?? []).forEach((material, index) => {
    const name = (material.name ?? `mat${index}`).replace(/\s+/g, '_');
    materialNames[index] = name;

    const pbr = material.pbrMetallicRoughness ?? {};
    const color = pbr.baseColorFactor ?? [0.8, 0.8, 0.8, 1];
    mtl.push(`newmtl ${name}`);
    mtl.push(`Kd ${fixed(color[0])} ${fixed(color[1])} ${fixed(color[2])}`);
    mtl.push('Ka 0 0 0');
    mtl.push('Ks 0.04 0.04 0.04');
    mtl.push(`d ${fixed(color[3] ?? 1)}`);

    const textureIndex = pbr.baseColorTexture?.index;
    if (textureIndex !== undefined) {
      const texture = json.textures?.[textureIndex];
      const image = texture ? json.images?.[texture.source] : null;
      if (image) {
        const name = `tex${textures.length}`;
        textures.push({ name, image, baseDir: gltf.baseDir });
        mtl.push(`map_Kd ${name}.png`);
      }
    }

    mtl.push('');
  });

  // 遍历场景
  let vertexBase = 1;
  let texcoordBase = 1;
  let normalBase = 1;

  const walk = (nodeIndex, parent) => {
    const node = json.nodes[nodeIndex];
    const local = nodeMatrix(node);
    const world = parent ? multiply(parent, local) : local;

    if (node.mesh !== undefined) {
      const mesh = json.meshes[node.mesh];
      mesh.primitives.forEach((primitive, primitiveIndex) => {
        const position = readAccessor(gltf, primitive.attributes.POSITION);
        const normal = primitive.attributes.NORMAL !== undefined ? readAccessor(gltf, primitive.attributes.NORMAL) : null;
        const uv = primitive.attributes.TEXCOORD_0 !== undefined ? readAccessor(gltf, primitive.attributes.TEXCOORD_0) : null;
        const indices = primitive.indices !== undefined ? readAccessor(gltf, primitive.indices).values : null;

        obj.push(`o ${mesh.name ?? `mesh${node.mesh}`}_${primitiveIndex}`);

        for (let i = 0; i < position.values.length / 3; i++) {
          const [x, y, z] = transformPoint(world, position.values[i * 3], position.values[i * 3 + 1], position.values[i * 3 + 2]);
          obj.push(`v ${fixed(x)} ${fixed(y)} ${fixed(z)}`);
        }

        if (uv) {
          for (let i = 0; i < uv.values.length / 2; i++) {
            obj.push(`vt ${fixed(uv.values[i * 2])} ${fixed(1 - uv.values[i * 2 + 1])}`);
          }
        }

        if (normal) {
          for (let i = 0; i < normal.values.length / 3; i++) {
            const [x, y, z] = transformNormal(world, normal.values[i * 3], normal.values[i * 3 + 1], normal.values[i * 3 + 2]);
            obj.push(`vn ${fixed(x)} ${fixed(y)} ${fixed(z)}`);
          }
        }

        if (primitive.material !== undefined) obj.push(`usemtl ${materialNames[primitive.material]}`);

        const count = indices ? indices.length : position.values.length / 3;
        const indexAt = (i) => (indices ? indices[i] : i);

        for (let i = 0; i + 2 < count; i += 3) {
          const a = indexAt(i) + vertexBase;
          const b = indexAt(i + 1) + vertexBase;
          const c = indexAt(i + 2) + vertexBase;

          const corner = (vi, offset) => {
            const parts = [String(vi)];
            if (uv) parts.push(String(indexAt(i + offset) + texcoordBase));
            if (normal) parts.push(String(indexAt(i + offset) + normalBase));
            return parts.join('/');
          };

          obj.push(`f ${corner(a, 0)} ${corner(b, 1)} ${corner(c, 2)}`);
        }

        vertexBase += position.values.length / 3;
        if (uv) texcoordBase += uv.values.length / 2;
        if (normal) normalBase += normal.values.length / 3;
      });
    }

    for (const child of node.children ?? []) walk(child, world);
  };

  const scene = json.scenes?.[json.scene ?? 0];
  for (const nodeIndex of scene?.nodes ?? []) walk(nodeIndex, null);

  if (obj.filter((line) => line.startsWith('v ')).length === 0) {
    throw new Error(`${file} 里没有可导出的网格`);
  }

  return { obj: obj.join('\n') + '\n', mtl: mtl.join('\n'), textures };
}

/**
 * 贴图落地：支持外部文件与 data URI。
 * bufferView 内嵌（GLB 常见）暂不支持 —— 需要的话后续按 mimetype 解出二进制再写。
 */
async function writeTexture(target, texture) {
  const { image, baseDir } = texture;

  if (image.uri?.startsWith('data:')) {
    await writeFile(target, Buffer.from(image.uri.split(',')[1], 'base64'));
    return;
  }

  if (image.uri) {
    await writeFile(target, await readFile(path.join(baseDir, decodeURIComponent(image.uri))));
    return;
  }

  throw new Error('GLB 内嵌贴图暂不支持：请把贴图导出成外部 PNG/JPG 再放回 glTF');
}

// ---------------------------------------------------------------- 主流程

function fixed(value) {
  return Number.isFinite(value) ? Number(value.toFixed(6)).toString() : '0';
}

async function convertAll(projects) {
  let files = [];
  try {
    files = (await readdir(MODELS_DIR)).filter((name) => /\.(gltf|glb)$/i.test(name));
  } catch {
    console.log('[models] 没有 assets/models 目录，跳过');
    return 0;
  }

  if (files.length === 0) {
    console.log('[models] assets/models 下没有 .gltf/.glb，跳过');
    return 0;
  }

  for (const project of projects) {
    const outDir = path.join(root, project, RESOURCE_SUBDIR);
    await mkdir(outDir, { recursive: true });
  }

  for (const name of files) {
    const base = name.replace(/\.(gltf|glb)$/i, '');
    const source = path.join(MODELS_DIR, name);
    const result = await convert(source);

    let written = 0;

    for (const project of projects) {
      const outDir = path.join(root, project, RESOURCE_SUBDIR);

      // 已经有更强的产物就不用 OBJ：同名的 glb/gltf（单份模式）或 prefab 会争同一个
      // Resources 路径（haots/models/<名字>），Resources.Load 拿到哪个不确定。
      const stronger = ['prefab', 'glb', 'gltf'].find((ext) => existsSync(path.join(outDir, `${base}.${ext}`)));
      if (stronger) {
        console.log(`[models] ${project}：${base}.${stronger} 已存在，跳过 OBJ 转换`);
        continue;
      }

      await writeFile(path.join(outDir, `${base}.obj`), result.obj);
      await writeFile(path.join(outDir, `${base}.mtl`), result.mtl);

      for (const texture of result.textures) {
        await writeTexture(path.join(outDir, `${texture.name}.png`), texture);
      }

      written++;
    }

    const vCount = result.obj.split('\n').filter((line) => line.startsWith('v ')).length;
    const fCount = result.obj.split('\n').filter((line) => line.startsWith('f ')).length;
    if (written === 0) continue;
    console.log(`[models] ${name} → ${base}.obj（${vCount} 顶点 / ${fCount} 三角面，${written} 个工程）`);
  }

  return files.length;
}

/** 自检：用内置三角形跑一遍，验证顶点/面数与坐标 */
async function selfTest() {
  const sample = path.join(root, 'assets/models/triangle.gltf');
  const result = await convert(sample);
  const vertices = result.obj.split('\n').filter((line) => line.startsWith('v '));
  const faces = result.obj.split('\n').filter((line) => line.startsWith('f '));

  if (vertices.length !== 3 || faces.length !== 1) {
    throw new Error(`自检失败：期望 3 顶点 / 1 面，实际 ${vertices.length} / ${faces.length}`);
  }
  if (!result.mtl.includes('Kd 0.3 0.64 1')) {
    throw new Error('自检失败：材质颜色没有正确导出');
  }

  console.log('[models] 自检通过（triangle.gltf → 3 顶点 / 1 面 / Kd 0.3 0.64 1）');
}

/** 给构建脚本调用：把 assets/models 转成 Unity 资源 */
export async function convertModels(projects) {
  const count = await convertAll(projects);
  if (count > 0) {
    console.log('[models] Unity 端用 `res://models/<名字>.gltf` 引用即可（会解析到 haots/models/<名字>）');
  }
  return count;
}

export { selfTest };

// 直接执行时才跑 CLI（被 build-unity.mjs import 时不应有副作用）
const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const projects = flags.has('--project') ? [argValue('--project', 'unity6-bridge')] : resolveProjects();

  if (flags.has('--self-test')) await selfTest();
  else await convertModels(projects);
}
