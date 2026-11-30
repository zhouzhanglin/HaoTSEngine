/**
 * 把 `assets/models/*.gltf|*.glb` 放进 Unity 工程，让 `res://models/<名字>.gltf` 两端语义一致。
 *
 * 三种模式（默认 `asset`，**单份模型**）：
 *
 * | 模式 | 产物 | Unity 依赖 | 份数 |
 * | --- | --- | --- | --- |
 * | `asset`（默认） | `Resources/haots/models/<名字>.glb` | 只需工程装了 glTFast（导入器） | **1 份** |
 * | `prefab` | `Resources/haots/models/<名字>.prefab` + `src/<名字>.glb`（取动画片段用） | 需要 Unity batchmode | 2 份（hierarchy + 源模型） |
 * | `obj` | `Resources/haots/models/<名字>.obj` | 无（内置导入器） | 1 份，但丢蒙皮/动画 |
 *
 * 为什么默认是 `asset`：glTFast 的 ScriptedImporter 会把 `.glb` 直接导入成一个 **GameObject 资产**，
 * `Resources.Load<GameObject>("haots/models/<名字>")` 拿到的就是它，动画片段则是同一资产的子资产
 * —— 既不需要另存 Prefab，也不需要为片段再复制一份源模型。
 *
 * 用法：
 *   node tools/models-prefab.mjs                 # asset 模式（默认，不启动 Unity）
 *   node tools/models-prefab.mjs --prefab        # 生成真 Prefab（需要 Unity batchmode）
 *   node tools/models-prefab.mjs --project unity2022-bridge
 *   node tools/models-prefab.mjs --unity /path/to/Unity
 */
import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { resolveProjects, root } from './unity-projects.mjs';
import { EditorUnavailableError, runUnity } from './unity-batch.mjs';

const SOURCE_DIR = path.join(root, 'assets/models');
const RESOURCES = path.join('Assets/HaoTS/Resources/haots/models');

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const projects = argValue('--project', '') ? [argValue('--project')] : resolveProjects();
const unity = argValue('--unity', undefined);
const prefabMode = args.includes('--prefab');
/** 显式要求 prefab 时严格模式：装不了/被占用直接失败 */
const strict = args.includes('--strict') && prefabMode;

let failed = 0;
let skipped = 0;
let deferred = 0;
let upToDate = 0;

async function listSources() {
  return (await readdir(SOURCE_DIR).catch(() => [])).filter((name) => /\.(gltf|glb)$/i.test(name));
}

async function newerThan(target, source) {
  try {
    const [a, b] = await Promise.all([stat(target), stat(source)]);
    return a.mtimeMs >= b.mtimeMs;
  } catch {
    return false;
  }
}

/** 清掉与 <名字> 同 stem 的其它产物（同名会争同一个 Resources 路径） */
async function removeConflicts(outDir, base, keep) {
  for (const ext of ['glb', 'gltf', 'prefab', 'obj', 'mtl']) {
    if (ext === keep) continue;
    for (const suffix of ['', '.meta']) {
      await rm(path.join(outDir, `${base}.${ext}${suffix}`), { force: true });
    }
  }
}

/** 模型自带的外部依赖（.gltf 的 .bin/贴图），一并复制 */
async function copyWithDeps(sourceName, outDir) {
  await cp(path.join(SOURCE_DIR, sourceName), path.join(outDir, sourceName));

  if (!sourceName.endsWith('.gltf')) return;

  const { readFile } = await import('node:fs/promises');
  const json = JSON.parse(await readFile(path.join(SOURCE_DIR, sourceName), 'utf8'));
  const deps = new Set();

  for (const buffer of json.buffers ?? []) {
    if (buffer.uri && !buffer.uri.startsWith('data:')) deps.add(decodeURIComponent(buffer.uri));
  }
  for (const image of json.images ?? []) {
    if (image.uri && !image.uri.startsWith('data:')) deps.add(decodeURIComponent(image.uri));
  }

  for (const dep of deps) {
    await cp(path.join(SOURCE_DIR, dep), path.join(outDir, dep)).catch(() => {
      console.warn(`[models] ${sourceName}：依赖 ${dep} 复制失败（模型可能不完整）`);
    });
  }
}

// ---------------------------------------------------------------- asset 模式

async function syncAssetMode(project, sources) {
  const outDir = path.join(root, project, RESOURCES);
  await mkdir(outDir, { recursive: true });

  const pending = [];
  for (const name of sources) {
    const base = name.replace(/\.(gltf|glb)$/i, '');
    const target = path.join(outDir, name);
    const fresh =
      (await newerThan(target, path.join(SOURCE_DIR, name))) &&
      // 已有旧产物（Prefab / OBJ）时也要重建，否则同名冲突
      !(await stat(path.join(outDir, `${base}.prefab`)).catch(() => null)) &&
      !(await stat(path.join(outDir, `${base}.obj`)).catch(() => null));

    if (!fresh) pending.push(name);
  }

  if (pending.length === 0) {
    console.log(`[models] ${project}：${sources.length} 个模型已是最新（单份 glb），跳过`);
    upToDate++;
    return true;
  }

  for (const name of pending) {
    const base = name.replace(/\.(gltf|glb)$/i, '');
    await removeConflicts(outDir, base, name.endsWith('.glb') ? 'glb' : 'gltf');
    await copyWithDeps(name, outDir);
    console.log(`[models] ${project}：${name} → Resources/haots/models/${name}（单份，Unity 直接导入成 GameObject）`);
  }

  // 老路线的残留：src/ 副本、ModelSources 暂存目录（都在 Assets 里，会一起打进包）
  await rm(path.join(outDir, 'src'), { recursive: true, force: true });
  await rm(path.join(outDir, 'src.meta'), { force: true });
  await rm(path.join(root, project, 'Assets/HaoTS/ModelSources'), { recursive: true, force: true });
  await rm(path.join(root, project, 'Assets/HaoTS/ModelSources.meta'), { force: true });

  console.log(`[models] ${project}：完成（无需启动 Unity，下次打开工程时 glTFast 会导入）`);
  return true;
}

// ---------------------------------------------------------------- prefab 模式

async function syncPrefabMode(project, sources) {
  const outDir = path.join(root, project, RESOURCES);
  const sourceDir = path.join(root, project, 'Assets/HaoTS/ModelSources');
  await mkdir(outDir, { recursive: true });
  await mkdir(sourceDir, { recursive: true });

  for (const name of sources) {
    await cp(path.join(SOURCE_DIR, name), path.join(sourceDir, name));
  }

  console.log(`[models] ${project}：${sources.length} 个源模型 → 调起 Unity 生成 Prefab…`);

  let result;
  try {
    result = await runUnity({ project, method: 'HaoTS.Editor.HaoTSGltfImport.ImportBatch', unity });
  } catch (error) {
    if (error instanceof EditorUnavailableError) {
      if (strict) {
        console.error(`[models] ${project}：${error.message.split('\n')[0]}`);
        failed++;
      } else {
        console.warn(`[models] 跳过 ${project}：${error.message.split('\n')[0]}`);
        skipped++;
      }
      return false;
    }

    if (/UnityLockfile|正被 Unity 编辑器打开/.test(error.message)) {
      const hint = '关掉该工程的 Unity 窗口后重跑';
      if (strict) {
        console.error(`[models] ${project}：工程正被 Unity 打开。${hint}`);
        failed++;
      } else {
        console.warn(`[models] 跳过 ${project}：Unity 正打开着（旧产物继续可用）。${hint}`);
        deferred++;
      }
      return false;
    }

    throw error;
  }

  for (const line of result.log.split('\n').filter((line) => /\[HaoTS\]|✅|❌/.test(line)).slice(-20)) {
    console.log(`  ${line.trim()}`);
  }

  if (result.code !== 0) {
    failed++;
    console.error(`[models] ${project}：失败（退出码 ${result.code}）`);
    return false;
  }

  for (const name of sources) {
    const base = name.replace(/\.(gltf|glb)$/i, '');
    // Prefab 优先：同 stem 的 glb/obj 必须删掉，否则 Resources.Load 拿到哪个不确定
    await removeConflicts(outDir, base, 'prefab');
  }

  // 片段副本（HaoTSAnimation 从这取 clip）；只有 .glb 能保证自包含
  const srcOut = path.join(outDir, 'src');
  await mkdir(srcOut, { recursive: true });
  for (const name of sources) {
    if (!/\.glb$/i.test(name)) {
      console.warn(`[models] ${name}：.gltf 可能带外部 .bin，未复制到 Resources（动画片段不可用）`);
      continue;
    }
    await cp(path.join(SOURCE_DIR, name), path.join(srcOut, name));
  }

  console.log(`[models] ${project}：完成（Prefab + 源模型副本）`);
  return true;
}

// ---------------------------------------------------------------- 主流程

const sources = await listSources();
if (sources.length === 0) {
  console.log('[models] assets/models 下没有 .gltf/.glb，跳过');
  process.exit(0);
}

for (const project of projects) {
  const ok = prefabMode
    ? await syncPrefabMode(project, sources)
    : await syncAssetMode(project, sources);

  if (!ok) continue;
  console.log(`[models] ${project}：游戏里继续用 res://models/<名字>.gltf 引用`);
}

if (upToDate > 0) console.log(`[models] ${upToDate} 个工程无需重建`);
if (skipped > 0) {
  console.warn(`[models] ${skipped} 个工程被跳过（本机没有对应版本的 Unity）；asset 模式不需要 Unity，用默认模式即可`);
}
if (deferred > 0) console.warn(`[models] ${deferred} 个工程因为是打开状态被延后`);

process.exit(failed === 0 ? 0 : 1);
