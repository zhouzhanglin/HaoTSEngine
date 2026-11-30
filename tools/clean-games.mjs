/**
 * 清理游戏资源，把仓库还原成「纯框架」状态。
 *
 * 删：`games/<每个游戏>/`、`assets/{audio,models,textures,env}`、
 *     各 Unity 工程 `Assets/HaoTS/Resources/haots/*`（保留 `fonts`）、`Assets/HaoTS/Scenes/`、
 *     `.cache/{unity-bundles,physics}`，并顺手清掉 `package-lock.json` 里的 `games/*` 工作区条目。
 *
 * 保留：`games/README.md` 占位、`assets/fonts`、`assets/manifest.json`（过滤成只剩字体条目）、
 *       Unity 的 `Generated/` 与 `UI Toolkit/`（框架资产，新工程要用）。
 *
 * 为什么 manifest 也要改：里面登记着 `res://audio/*`、`res://textures/*` 这些源文件，
 * 源文件删了还留着条目，`npm run assets` 会直接报「缺少源文件」。
 *
 * 用法：
 *   npm run clean:games               # 直接清理
 *   npm run clean:games -- --dry-run   # 只打印将要删除的内容，不动文件
 */
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { UNITY_PROJECTS, root } from './unity-projects.mjs';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');

/** 框架自己用的资产目录（不能删） */
const FRAMEWORK_ASSET_DIRS = new Set(['fonts']);
/** 游戏素材目录（默认全删；目录不存在也算正常） */
// atlas 是 npm run assets 生成的图集产物，源图都删了它也该一起清掉；
// hao2d 是 Hao2DEditor 导出的骨骼动画源数据（games 专属内容），连同 Unity 里
// 已转换的 Resources/haots/hao2d 一起由 cleanUnity 的保留名单机制清掉
const GAME_ASSET_DIRS = ['audio', 'models', 'textures', 'env', 'atlas', 'hao2d'];
/** Unity 里框架自带的资源（Resources/haots 下只留它） */
// slices.bytes 是 npm run assets 生成的框架级切片表（Unity 侧用 .bytes 保证是 TextAsset），
// 清游戏资源时不要删；slices.json 是早期版本残留，一并保留不主动删
const FRAMEWORK_RESOURCES = new Set([
  'fonts',
  'fonts.meta',
  'slices.bytes',
  'slices.bytes.meta',
  'slices.json',
  'slices.json.meta',
  'atlas',
  'atlas.meta',
  'atlas.bytes',
  'atlas.bytes.meta',
]);

const removed = [];
const skipped = [];

/**
 * 统计目录体积（同时用来判断「存不存在」，省一次 stat）。
 * 返回 null 表示路径不存在。
 */
async function measure(target) {
  const info = await stat(target).catch(() => null);
  if (!info) return null;
  if (info.isFile()) return { files: 1, bytes: info.size };

  let files = 0;
  let bytes = 0;
  for (const entry of await readdir(target, { withFileTypes: true })) {
    const sub = await measure(path.join(target, entry.name));
    if (!sub) continue;
    files += sub.files;
    bytes += sub.bytes;
  }
  return { files, bytes };
}

function human(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)}KB`;
  return `${bytes}B`;
}

/** 删一个文件/目录；不存在就跳过。返回是否命中。 */
async function remove(target) {
  const relative = path.relative(root, target) || '.';
  const info = await measure(target);
  if (!info) return false;

  if (dryRun) {
    console.log(`  [dry-run] 将删除 ${relative}（${info.files} 个文件，${human(info.bytes)}）`);
    removed.push(relative);
    return true;
  }

  await rm(target, { recursive: true, force: true });
  console.log(`  已删除 ${relative}（${info.files} 个文件，${human(info.bytes)}）`);
  removed.push(relative);
  return true;
}

/** 扫一个目录，删掉除 keep 之外的所有条目 */
async function cleanDir(dir, keep) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) return;
  for (const entry of entries) {
    if (keep.has(entry.name)) continue;
    await remove(path.join(dir, entry.name));
  }
}

/** 1. games/：只留 README.md */
async function cleanGames(gamesDir) {
  const names = [];
  const entries = await readdir(gamesDir, { withFileTypes: true }).catch(() => null);
  if (!entries || entries.length === 0) {
    skipped.push('games/（已经没有任何游戏目录）');
    return names;
  }

  for (const entry of entries) {
    if (entry.name === 'README.md') continue;
    if (entry.isDirectory()) names.push(entry.name);
    await remove(path.join(gamesDir, entry.name));
  }
  return names;
}

/** 2. assets/：删游戏素材目录，manifest 过滤成只剩字体 */
async function cleanAssets(assetsDir) {
  for (const dir of GAME_ASSET_DIRS) {
    const target = path.join(assetsDir, dir);
    if (!(await remove(target))) skipped.push(`assets/${dir}/（不存在）`);
  }

  const manifestPath = path.join(assetsDir, 'manifest.json');
  const raw = await readFile(manifestPath, 'utf8').catch(() => null);
  if (raw === null) {
    skipped.push('assets/manifest.json（不存在）');
    return;
  }

  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (error) {
    console.warn(`  ! assets/manifest.json 解析失败，跳过改写：${error.message}`);
    return;
  }

  const assets = Array.isArray(manifest.assets) ? manifest.assets : [];
  const kept = assets.filter((asset) => {
    const dir = String(asset.source ?? '').split('/')[0];
    return FRAMEWORK_ASSET_DIRS.has(dir);
  });
  const dropped = assets.length - kept.length;

  if (dropped === 0) {
    console.log('  assets/manifest.json 只含框架字体，未改动');
    return;
  }

  if (dryRun) {
    console.log(`  [dry-run] 将从 assets/manifest.json 移除 ${dropped} 条游戏资产登记`);
    return;
  }

  await writeFile(manifestPath, `${JSON.stringify({ ...manifest, assets: kept }, null, 2)}\n`);
  console.log(`  assets/manifest.json 已移除 ${dropped} 条游戏资产登记（保留 ${kept.length} 条字体）`);
}

/** 3. Unity 工程：Resources 里的游戏资源 + 场景 */
async function cleanUnity() {
  if (UNITY_PROJECTS.length === 0) {
    skipped.push('Unity 工程（一个都没找到）');
    return;
  }

  for (const project of UNITY_PROJECTS) {
    const assetsRoot = path.join(root, project, 'Assets', 'HaoTS');
    const resources = path.join(assetsRoot, 'Resources', 'haots');
    if (await measure(resources)) {
      await cleanDir(resources, FRAMEWORK_RESOURCES);
    } else {
      skipped.push(`${project}/Assets/HaoTS/Resources/haots（不存在）`);
    }

    // 场景是「按游戏重建」的：包名写死在 HaoTSDriver 上，留着也跑不起来
    await remove(path.join(assetsRoot, 'Scenes'));
    await remove(path.join(assetsRoot, 'Scenes.meta'));
  }
}

/** 4. 构建缓存 */
async function cleanCache() {
  for (const dir of ['unity-bundles', 'physics']) {
    if (!(await remove(path.join(root, '.cache', dir)))) {
      skipped.push(`.cache/${dir}/（不存在）`);
    }
  }
}

/** 5. package-lock.json：去掉已删游戏的 workspaces 条目 */
async function cleanLockfile() {
  const target = path.join(root, 'package-lock.json');
  const raw = await readFile(target, 'utf8').catch(() => null);
  if (raw === null) {
    skipped.push('package-lock.json（不存在）');
    return;
  }

  let lock;
  try {
    lock = JSON.parse(raw);
  } catch (error) {
    console.warn(`  ! package-lock.json 解析失败，跳过：${error.message}`);
    return;
  }

  const packages = lock.packages ?? {};
  const stale = Object.keys(packages).filter((key) => key.startsWith('games/'));
  if (stale.length === 0) {
    console.log('  package-lock.json 没有残留的 games/* 条目');
    return;
  }

  if (dryRun) {
    console.log(`  [dry-run] 将从 package-lock.json 移除 ${stale.length} 个 games/* 条目`);
    return;
  }

  for (const key of stale) delete packages[key];
  await writeFile(target, `${JSON.stringify(lock, null, 2)}\n`);
  console.log(`  package-lock.json 已移除 ${stale.length} 个 games/* 工作区条目`);
}

/** 清完之后，根 package.json 里指向这些游戏的脚本就会失效 —— 只提示，不擅自改 */
async function warnStaleScripts(gameNames) {
  if (gameNames.length === 0) return;

  const raw = await readFile(path.join(root, 'package.json'), 'utf8').catch(() => null);
  if (raw === null) return;

  let scripts = {};
  try {
    scripts = JSON.parse(raw).scripts ?? {};
  } catch {
    return;
  }

  const hits = Object.entries(scripts).filter(([, command]) =>
    gameNames.some(
      (name) =>
        command.includes(`example-${name}`) ||
        command.includes(`build-unity.mjs ${name}`) ||
        command.includes(`--example ${name}`) ||
        command.includes(`dev.mjs ${name}`),
    ),
  );
  if (hits.length === 0) return;

  console.warn('\n提示：根 package.json 里这些脚本仍指向已删掉的游戏，记得一起删掉：');
  for (const [name, command] of hits) console.warn(`  - ${name}: ${command}`);
}

async function main() {
  console.log(dryRun ? '[clean:games] 预演（不会改动文件）' : '[clean:games] 开始清理游戏资源');

  const gameNames = await cleanGames(path.join(root, 'games'));
  await cleanAssets(path.join(root, 'assets'));
  await cleanUnity();
  await cleanCache();
  await cleanLockfile();

  if (removed.length === 0) {
    console.log('\n[clean:games] 已经是纯框架状态，没有需要清理的内容。');
    return;
  }

  console.log(
    `\n[clean:games] ${dryRun ? '将要清理' : '已清理'} ${removed.length} 项` +
      (dryRun ? '；去掉 --dry-run 才会真正删除' : ''),
  );
  if (skipped.length > 0) console.log(`  （另有 ${skipped.length} 个路径本来就不存在，已跳过）`);
  console.log('  保留：assets/fonts、assets/manifest.json（字体）、games/README.md、Unity 的 UI Toolkit/Generated');
  await warnStaleScripts(gameNames);
}

await main();
