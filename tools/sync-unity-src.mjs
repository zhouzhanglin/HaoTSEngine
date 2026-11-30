/**
 * 把源工程的 Assets/HaoTS 同步到其它 Unity 工程。
 *
 * 为什么是"复制一份"而不是 UPM 本地包：Unity 对包内场景/PanelSettings 的
 * 生成与保存限制较多，双工程各自保留 Assets/HaoTS 更省事。代价是要同步，
 * 所以这里把同步做成一条命令（npm run sync:unity）。
 *
 * 规则：
 *   - 源：UNITY_PROJECTS[0]（见 tools/unity-projects.mjs）
 *   - 目标：其余工程，只覆盖 Assets/HaoTS
 *   - 只复制"内容有变化"的文件（size + mtime 相同则跳过）
 *   - 目标里多出来的文件会被删掉，保证不会残留旧脚本
 *   - 忽略 .DS_Store
 *
 * 用法：
 *   npm run sync:unity                       # 源 → 所有其它工程
 *   node tools/sync-unity-src.mjs --check    # 只报告差异，不写入（CI 可用）
 *   node tools/sync-unity-src.mjs --project unity2022-bridge
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { SOURCE_PROJECT, UNITY_PROJECTS, resolveProjects, root } from './unity-projects.mjs';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const checkOnly = args.includes('--check');

const RELATIVE_SOURCE = path.join('Assets', 'HaoTS');

/**
 * 不参与同步的文件（各自工程保留自己的版本）：
 * 场景是 Unity 版本相关的序列化资产，Unity 6 存的场景在 2022 里未必能开，
 * 反过来也是。脚本/shader/PanelSettings/Resources 是版本无关的，照常同步。
 */
const EXCLUDE = new Set([path.join('Scenes', 'HaoTSDemo.unity')]);

/**
 * 各工程自己构建的产物，不能互相同步：
 * `Resources/haots/*.bytes` 是加密后的 JS 包，每次构建都用随机 IV，
 * 两个工程的密文本来就不一样 —— 同步过去只会产生无意义的差异（而且会覆盖对方刚构建的产物）。
 */
function isPerProjectArtifact(relative) {
  // 源模型暂存目录：由 npm run models:prefab 各自同步，互相同步没有意义
  if (relative.startsWith('ModelSources' + path.sep)) return true;

  const models = path.join('Resources', 'haots', 'models') + path.sep;
  // 模型产物（OBJ / MTL / Prefab / 贴图）由各自的构建生成：
  // unity2022 走 Prefab、其它工程可能还是 OBJ，互相同步会覆盖甚至删掉对方刚生成的资产
  if (relative.startsWith(models)) return true;

  // Hao2D：Resources/haots/hao2d/ 整个目录是各工程的本地产物 ——
  // 同步进去的是待转换的 ske/atlas/json + png，转换完成后 json 会被删掉；
  // 两边转换时序不同步时互拷会把「一边已删、一边还在」的状态搅乱，所以各管各的
  const hao2d = path.join('Resources', 'haots', 'hao2d') + path.sep;
  if (relative.startsWith(hao2d)) return true;

  // 加密 JS 包的 TextAsset 副本：每次构建随机 IV，密文天然不同
  return relative.startsWith(path.join('Resources', 'haots') + path.sep) && relative.endsWith('.bytes');
}

async function walk(dir, base = dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(full, base, out);
    } else if (entry.isFile()) {
      out.push(path.relative(base, full));
    }
  }
  return out;
}

/**
 * 内容指纹（不用 mtime：资产管线 copyFile 会刷新时间戳，
 * 导致「内容没变但时间变了」被误判成差异）。
 */
async function fingerprint(file) {
  try {
    return createHash('sha1').update(await readFile(file)).digest('hex');
  } catch {
    return null;
  }
}

async function existsDir(dir) {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

async function syncInto(project, files) {
  const from = path.join(root, SOURCE_PROJECT, RELATIVE_SOURCE);
  const to = path.join(root, project, RELATIVE_SOURCE);
  const label = `${SOURCE_PROJECT}/${RELATIVE_SOURCE} → ${project}/${RELATIVE_SOURCE}`;

  const changed = [];
  const added = [];

  for (const relative of files) {
    if (isPerProjectArtifact(relative)) continue;

    const src = path.join(from, relative);
    const dest = path.join(to, relative);
    const existing = await fingerprint(dest);
    if (existing === (await fingerprint(src))) continue;

    (existing === null ? added : changed).push(relative);
    if (checkOnly) continue;

    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(src, dest);
  }

  // 目标里多余的旧文件（排除项不算多余）
  // 两类永远不要清：
  //   - `.meta`：Unity 自己生成，删掉会重新分配 GUID，把 PanelSettings / 材质里的引用弄断；
  //   - `UI Toolkit/`：PanelSettings 资产与运行时主题由编辑器菜单在目标工程里生成，
  //     源工程本来就没有，删掉会直接导致 UIDocument 显示 "Missing (Panel Settings)"、UI 空白。
  const isProtected = (relative) => {
    const parts = relative.split(path.sep);
    // 元数据由 Unity 生成
    if (relative.endsWith('.meta')) return true;
    // PanelSettings / 运行时主题由编辑器菜单在目标工程生成
    if (parts[0] === 'UI Toolkit') return true;
    // FontAsset（SDF）同样由菜单生成，只在目标工程里
    if (parts[0] === 'Resources' && relative.includes('fonts') && relative.endsWith('.asset')) {
      return true;
    }
    return false;
  };

  const removed = [];
  if (await existsDir(to)) {
    const stale = (await walk(to)).filter(
      (relative) =>
        !files.includes(relative) &&
        !EXCLUDE.has(relative) &&
        !isPerProjectArtifact(relative) &&
        !isProtected(relative),
    );
    for (const relative of stale) {
      removed.push(relative);
      if (!checkOnly) await rm(path.join(to, relative), { force: true });
    }
  }

  const summary = [];
  if (added.length) summary.push(`新增 ${added.length}`);
  if (changed.length) summary.push(`更新 ${changed.length}`);
  if (removed.length) summary.push(`删除 ${removed.length}`);

  const prefix = checkOnly ? '[sync-unity] 差异' : '[sync-unity] 已同步';
  console.log(`${prefix} ${label}${summary.length ? `（${summary.join('，')}）` : '（无变化）'}`);
  for (const relative of [...added, ...changed, ...removed]) {
    console.log(`  ${removed.includes(relative) ? '-' : '+'} ${relative}`);
  }

  return added.length + changed.length + removed.length;
}

const targets = resolveProjects(argValue('--project', 'all')).filter(
  (project) => project !== SOURCE_PROJECT,
);

if (targets.length === 0) {
  console.log(`[sync-unity] 只选了源工程 ${SOURCE_PROJECT}，没有需要同步的目标`);
  process.exit(0);
}

const allFiles = await walk(path.join(root, SOURCE_PROJECT, RELATIVE_SOURCE));
const files = allFiles.filter((relative) => !EXCLUDE.has(relative));
if (files.length === 0) {
  throw new Error(`[sync-unity] 源目录为空：${SOURCE_PROJECT}/${RELATIVE_SOURCE}`);
}
if (allFiles.length !== files.length) {
  console.log(`[sync-unity] 跳过（各工程保留自己的一份）：${[...EXCLUDE].join('、')}`);
}

let total = 0;
for (const project of targets) total += await syncInto(project, files);

if (checkOnly && total > 0) {
  console.error(`[sync-unity] 发现 ${total} 处差异，请执行 npm run sync:unity`);
  process.exitCode = 1;
} else if (!checkOnly) {
  console.log(`[sync-unity] 完成，共 ${total} 个文件变动`);
}

// 提醒：场景是 Unity 版本相关的资产，跨版本同步后请在目标工程里确认能正常打开
if (targets.some((project) => project !== UNITY_PROJECTS[0])) {
  console.log('[sync-unity] 提示：HaoTSDemo.unity / PanelSettings 来自源工程版本，若目标工程打不开，用 HaoTSGame/创建 Demo 场景 重新生成');
}
