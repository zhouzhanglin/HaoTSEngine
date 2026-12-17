/**
 * 资产管线：一次导出，双端同名。
 *
 *   1. 校验 assets/manifest.json 中的源文件存在
 *   2. 复制到各游戏的 Web 静态目录 games/<name>/public/assets/
 *      · manifest 里设为「远程（CDN）」的目录（`remote.dirs`）不走这一步，
 *        而是输出到同级的 `games/<name>/public/remote/`（文件名带内容 hash），
 *        并汇总成 `public/assets/remote.json` 供运行时解析与按 tag 预加载
 *   3. 复制到 Unity Resources（原生可读格式，如 wav/png）
 *      · Unity 端暂不支持远程资源：远程目录的资产仍按本地导出，行为不变
 *   4. 模型类资产在 Unity 侧必须是 Prefab，做存在性校验（Unity 侧需人工导入）
 *
 * 任何缺失都会以非零退出码结束，防止"两端资产悄悄漂移"。
 */
import { access, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { UNITY_PROJECTS } from '../unity-projects.mjs';
import { buildSlices } from './slices.mjs';
import { buildAtlases } from './atlas.mjs';
import { optimizePngLossless } from './png.mjs';
import {
  REMOTE_MANIFEST_FILE,
  buildPersistentDirs,
  buildRemoteDirs,
  buildRemoteManifest,
  checkRemoteConsistency,
  hashedName,
  isPersistentDirMatch,
  isRemoteSource,
  kindOf,
  remoteBaseUrl,
  remoteTagsOf,
} from './remote.mjs';
import { reportStaleBundles } from '../bundle-freshness.mjs';
import { parseArgs } from '../lib/args.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * 参数化：客户端里的项目资源不在仓库 `assets/`，目标也不是仓库里的
 * `games/*` 与 `unity*-bridge`，所以把「源」与「目标」都做成显式参数。
 *
 *   --assets <dir>        源资源根（含 manifest.json），默认 <repo>/assets
 *   --web-public <dir>    可重复。public 目录：写 <dir>/assets 与 <dir>/remote
 *   --unity-res <dir>     可重复。Unity Resources 目录：写 <dir>/haots
 *
 * 不传 `--web-public` / `--unity-res` 时保持历史行为（自动扫描 games/* 与现有 Unity 工程），
 * 因此 `npm run assets` 与框架包内工作流完全不变。
 */
const cli = parseArgs(process.argv.slice(2));
const assetsRoot = path.resolve(root, cli.value('assets', 'assets'));
const manifestPath = path.join(assetsRoot, 'manifest.json');
if (!existsSync(manifestPath)) {
  console.error(`[asset-pipeline] 找不到资源清单：${manifestPath}`);
  process.exit(2);
}

const explicitWebPublics = cli.all('web-public').map((dir) => path.resolve(root, dir));
const explicitUnityResources = cli.all('unity-res').map((dir) => path.resolve(root, dir));
const compressPng = cli.has('compress-png');
const useDefaults = explicitWebPublics.length === 0 && explicitUnityResources.length === 0;

// Web 侧目标：自动发现 `games/` 下带 package.json 的游戏（不写死任何项目名），
// 把同一份源资产同步到各自的静态目录
const GAMES = useDefaults
  ? (await readdir(path.join(root, 'games'), { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory())
      .filter((entry) => existsSync(path.join(root, 'games', entry.name, 'package.json')))
      .map((entry) => entry.name)
  : [];

const webPublicDirs = useDefaults
  ? GAMES.map((name) => path.join(root, 'games', name, 'public'))
  : explicitWebPublics;
const webDirs = webPublicDirs.map((dir) => path.join(dir, 'assets'));
const remoteRoots = webPublicDirs.map((dir) => path.join(dir, 'remote'));

// Unity 侧目标：每个 Unity 工程各有一份 Resources（内容完全一致）
const unityResourcesDirs = useDefaults
  ? UNITY_PROJECTS.map((project) => path.join(root, project, 'Assets/HaoTS/Resources'))
  : explicitUnityResources;

/** 日志里的路径：仓库内用相对路径，项目目录用绝对路径 */
const displayPath = (target) => {
  const rel = path.relative(root, target);
  return rel && !rel.startsWith('..') ? rel : target;
};

/** Unity 能直接作为 Resources 使用的原始格式 */
const UNITY_RAW_FORMATS = new Set([
  '.wav', '.mp3', '.ogg',
  '.png', '.jpg', '.jpeg',
  '.hdr', '.exr', // 环境贴图（IBL）：Unity 侧按 Texture2D 导入，运行时转 Cubemap
  '.ttf', '.otf', // 字体：UI Toolkit 的 unityFont 用
  '.txt', '.json',
]);

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

const pngStats = { total: 0, optimized: 0, before: 0, after: 0 };

function maybeCompressPngBuffer(buf) {
  if (!compressPng) return buf;
  pngStats.total += 1;
  pngStats.before += buf.length;
  const out = optimizePngLossless(buf);
  pngStats.after += out.length;
  if (out.length < buf.length) pngStats.optimized += 1;
  return out;
}

/** 读取并处理导出文件（JSON 自动压缩，--compress-png 时 PNG 无损压缩，均不改写 assets/ 源文件） */
async function readExportBytes(filePath, ext, warnings, label) {
  const raw = await readFile(filePath);
  if (ext === '.json') {
    try {
      const minified = JSON.stringify(JSON.parse(raw.toString('utf8')));
      return Buffer.from(minified, 'utf8');
    } catch (err) {
      warnings.push(`JSON 压缩跳过（解析失败）${label}: ${err instanceof Error ? err.message : String(err)}`);
      return raw;
    }
  }
  if (ext === '.png' && compressPng) {
    return maybeCompressPngBuffer(raw);
  }
  return raw;
}

async function main() {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const assets = manifest.assets ?? [];

  // 资源可能被删除/改名：Web 目标整目录重建，避免旧文件被继续复制进导出产物
  for (const webDir of webDirs) await rm(webDir, { recursive: true, force: true });
  // Unity 资源目录只在客户端显式要求时清空（bundle 由随后的 build-unity 重建；
  // `npm run assets` 不传这个参数，避免把已有 bundle 删掉）
  if (process.argv.includes('--clean-unity-res')) {
    for (const resources of unityResourcesDirs) {
      await rm(path.join(resources, 'haots'), { recursive: true, force: true });
    }
  }

  const errors = [];
  const warnings = [];
  let copied = 0;

  // 远程资源（CDN）：目录级标记 + tag，语义与 atlas.groups 一致（含子目录）
  const remote = buildRemoteDirs(manifest);
  warnings.push(...remote.warnings);
  const remoteBase = remoteBaseUrl(manifest);
  const persistentCfg = buildPersistentDirs(manifest);
  warnings.push(...persistentCfg.warnings);
  const persistentResSet = new Set();
  for (const asset of assets) {
    if (asset.persistent === true || isPersistentDirMatch(persistentCfg.dirs, asset.source)) {
      persistentResSet.add(asset.path);
    }
  }
  // hash 会随内容变化产生新文件名，必须整目录重建，否则旧文件会一直堆着
  for (const remoteRoot of remoteRoots) await rm(remoteRoot, { recursive: true, force: true });
  const remoteEntries = [];
  const writtenRemote = new Set();
  let remoteBytes = 0;

  // 图集：先打包，拿到「哪些图片已进图集」，这些图不再单独复制到 Web / Unity
  const atlasResult = await buildAtlases(manifest, assetsRoot);
  warnings.push(...atlasResult.warnings);

  const exportAtlasImages = new Map();
  for (const [name, png] of atlasResult.images) {
    exportAtlasImages.set(name, maybeCompressPngBuffer(png));
  }

  const atlasRoot = path.join(assetsRoot, 'atlas');
  await rm(atlasRoot, { recursive: true, force: true });
  if (atlasResult.images.size > 0) await mkdir(atlasRoot, { recursive: true });
  for (const [name, png] of atlasResult.images) {
    await writeFile(path.join(atlasRoot, `${name}.png`), png);
  }

  // 清掉「上一轮还单独导出、这一轮已进图集」的单图，否则 Web / Unity 会残留旧文件，
  // 运行时按 res:// 路径还能读到单图，图集就白打了
  for (const asset of assets) {
    if (!atlasResult.packedSources.has(asset.source)) continue;
    for (const webDir of webDirs) {
      await rm(path.join(webDir, asset.source), { force: true });
    }
    for (const resources of unityResourcesDirs) {
      const target = path.join(resources, 'haots', asset.source);
      await rm(target, { force: true });
      await rm(`${target}.meta`, { force: true });
    }
  }

  // 图集若所在目录勾选了「不卸载」，打包生成的图集页也自动标记为不卸载
  for (const atlas of atlasResult.config.atlases) {
    if (isPersistentDirMatch(persistentCfg.dirs, atlas.dir)) {
      atlas.persistent = true;
      persistentResSet.add(`res://atlas/${atlas.name}.png`);
    }
  }

  const atlasJson = `${JSON.stringify(atlasResult.config, null, 2)}\n`;
  const atlasJsonMin = JSON.stringify(atlasResult.config);
  await writeFile(path.join(assetsRoot, 'atlas.json'), atlasJson, 'utf8');

  // 图集页的远程归属由「组目录」决定：组目录命中 remote.dirs → 该组所有页 PNG 走远程。
  // （本地 atlas/ 目录只保留非远程页；assets/atlas 与 Unity 侧仍保留全部页，供 Unity 本地使用）
  const remoteAtlasPages = [];
  const remoteAtlasNames = new Set();
  for (const atlas of atlasResult.config.atlases) {
    const png = exportAtlasImages.get(atlas.name);
    if (!png) continue;
    if (!isRemoteSource(remote.dirs, atlas.dir)) continue;
    const url = hashedName(`atlas/${atlas.name}.png`, png);
    remoteAtlasNames.add(atlas.name);
    remoteAtlasPages.push({
      res: `res://atlas/${atlas.name}.png`,
      url,
      kind: 'atlas',
      tags: remoteTagsOf(remote.dirs, atlas.dir),
      bytes: png,
    });
  }
  for (const page of remoteAtlasPages) {
    for (const remoteRoot of remoteRoots) {
      const target = path.join(remoteRoot, page.url);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, page.bytes);
    }
    writtenRemote.add(page.url);
    remoteBytes += page.bytes.length;
  }
  remoteEntries.push(...remoteAtlasPages.map(({ res, url, kind, tags }) => ({ res, url, kind, tags })));

  // 图集组目录是本地、但组内有资产被设为远程：页本身仍是本地，容易误解，明确提示
  const byPath = new Map(assets.map((asset) => [asset.path, asset]));
  for (const atlas of atlasResult.config.atlases) {
    if (remoteAtlasNames.has(atlas.name)) continue;
    const stragglers = atlas.sprites.filter((sprite) => {
      const asset = byPath.get(sprite.path);
      return asset ? isRemoteSource(remote.dirs, asset.source) : false;
    });
    if (stragglers.length > 0) {
      warnings.push(
        `图集 ${atlas.name} 仍是本地页，但组内有 ${stragglers.length} 个资产位于远程目录：` +
          '图集页的远程归属由 atlas.groups 的 dir 决定（把该组目录设为远程，页才会走 CDN）',
      );
    }
  }

  for (const webDir of webDirs) {
    await mkdir(webDir, { recursive: true });
    const target = path.join(webDir, 'atlas');
    await rm(target, { recursive: true, force: true });
    const localPages = [...exportAtlasImages].filter(([name]) => !remoteAtlasNames.has(name));
    if (localPages.length > 0) await mkdir(target, { recursive: true });
    for (const [name, png] of localPages) {
      await writeFile(path.join(target, `${name}.png`), png);
    }
    await writeFile(path.join(webDir, 'atlas.json'), atlasJsonMin, 'utf8');
  }

  for (const resources of unityResourcesDirs) {
    const dir = path.join(resources, 'haots');
    await mkdir(dir, { recursive: true });
    const target = path.join(dir, 'atlas');
    await rm(target, { recursive: true, force: true });
    if (exportAtlasImages.size > 0) await mkdir(target, { recursive: true });
    for (const [name, png] of exportAtlasImages) {
      await writeFile(path.join(target, `${name}.png`), png);
    }
    // Unity 侧统一用 .bytes，保证被导入为 TextAsset
    await writeFile(path.join(dir, 'atlas.bytes'), atlasJsonMin, 'utf8');
  }

  console.log(
    `[asset-pipeline] 图集：${atlasResult.config.atlases.length} 页 / ${atlasResult.packedSources.size} 个碎图` +
      `（单页上限 ${manifest.atlas?.maxSize ?? 2048}×${manifest.atlas?.maxSize ?? 2048}，超出自动分页）`,
  );
  for (const atlas of atlasResult.config.atlases) {
    console.log(
      `[asset-pipeline]   ${atlas.name}：${atlas.width}×${atlas.height}，${atlas.sprites.length} 张` +
        (atlas.pages > 1 ? `（第 ${atlas.page}/${atlas.pages} 页）` : ''),
    );
  }

  for (const asset of assets) {
    const sourcePath = path.join(assetsRoot, asset.source);
    if (!(await exists(sourcePath))) {
      errors.push(`缺少源文件: ${path.join(assetsRoot, asset.source)}（manifest 中声明为 ${asset.path}）`);
      continue;
    }

    // 已打进图集的图不再单独输出；渲染层会按 res:// 路径从图集取子图
    if (atlasResult.packedSources.has(asset.source)) continue;

    const ext = path.extname(asset.source).toLowerCase();
    const processedBytes =
      ext === '.json' || (ext === '.png' && compressPng)
        ? await readExportBytes(sourcePath, ext, warnings, asset.source)
        : null;

    if (isRemoteSource(remote.dirs, asset.source)) {
      // 远程：写进 public/remote/，文件名带内容 hash；本地包内不再保留（JSON 压缩 / 可选 PNG 无损压缩）
      const bytes = processedBytes ?? (await readFile(sourcePath));
      const url = hashedName(asset.source, bytes);
      for (const remoteRoot of remoteRoots) {
        const target = path.join(remoteRoot, url);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, bytes);
      }
      writtenRemote.add(url);
      remoteBytes += bytes.length;
      // hash 会改文件名：.gltf 里对 .bin / 贴图的相对引用会失效，单文件 .glb 才安全
      if (ext === '.gltf' || ext === '.bin') {
        warnings.push(
          `远程模型 ${asset.source}：hash 改名会破坏 ${ext} 里的相对引用，建议改导出 .glb 单文件`,
        );
      }
      remoteEntries.push({
        res: asset.path,
        url,
        kind: kindOf(asset.source),
        tags: remoteTagsOf(remote.dirs, asset.source),
      });
      for (const webDir of webDirs) {
        await rm(path.join(webDir, asset.source), { force: true });
      }
    } else {
      // Web：JSON 压缩 / 可选 PNG 无损压缩，其余原样复制，URL 结构与 res:// 一一对应
      for (const webDir of webDirs) {
        const webTarget = path.join(webDir, asset.source);
        await mkdir(path.dirname(webTarget), { recursive: true });
        if (processedBytes) await writeFile(webTarget, processedBytes);
        else await copyFile(sourcePath, webTarget);
      }
      copied++;
    }

    // Unity：原始格式可直接放 Resources；模型需 Prefab
    if (UNITY_RAW_FORMATS.has(ext)) {
      // Unity: .json 在个别工程会被导入成 DefaultAsset 导致 Resources.Load<TextAsset> 返回 null，
      // 因此统一改为 .bytes 后缀（ToResourcePath 去扩展名后路径完全一致，且 100% 导入为 TextAsset）
      const unityRel = ext === '.json' ? `${asset.source.slice(0, -5)}.bytes` : asset.source;
      for (const unityResourcesDir of unityResourcesDirs) {
        const target = path.join(unityResourcesDir, 'haots', unityRel);
        await mkdir(path.dirname(target), { recursive: true });
        if (processedBytes) await writeFile(target, processedBytes);
        else await copyFile(sourcePath, target);
        if (ext === '.json') {
          const staleJson = path.join(unityResourcesDir, 'haots', asset.source);
          await rm(staleJson, { force: true });
          await rm(`${staleJson}.meta`, { force: true });
        }
      }
    } else if (asset.unity) {
      const prefab = path.join(unityResourcesDirs[0], `${asset.unity}.prefab`);
      if (!(await exists(prefab))) {
        warnings.push(
          `Unity 侧缺少 Prefab: Assets/HaoTS/Resources/${asset.unity}.prefab（请在 Unity 中导入 ${asset.source} 并保存为同名 Prefab）`,
        );
      }
    }
  }

  // Hao2D：目录级远程同样生效（Hao2D 资源不在 manifest.assets 里，按文件路径判定）
  await syncHao2d({
    remoteDirs: remote.dirs,
    remoteRoots,
    entries: remoteEntries,
    written: writtenRemote,
    warnings,
    addBytes: (bytes) => {
      remoteBytes += bytes;
    },
  });

  // 远程清单：先自检「清单条目 ↔ 实际文件」一一对应，再写到各游戏 public/assets/remote.json
  // 同时写入 persistent 不卸载清单，供 Web / 微信 / Native 运行时按 res:// 查询
  const hasRemote = remoteEntries.length > 0;
  const persistentList = [...persistentResSet].sort();
  for (const problem of checkRemoteConsistency(remoteEntries, writtenRemote)) {
    errors.push(problem);
  }
  const remoteManifestObj = buildRemoteManifest({
    baseUrl: remoteBase,
    entries: remoteEntries,
    persistent: persistentList,
  });
  const remoteJsonMin = JSON.stringify(remoteManifestObj);
  for (const webDir of webDirs) {
    if (hasRemote || persistentList.length > 0) {
      await mkdir(webDir, { recursive: true });
      await writeFile(path.join(webDir, REMOTE_MANIFEST_FILE), remoteJsonMin, 'utf8');
    } else {
      // 上一轮有、这轮没有：清掉，避免运行时按旧清单去 CDN 拿不存在的文件
      await rm(path.join(webDir, REMOTE_MANIFEST_FILE), { force: true });
    }
  }
  // Unity 侧同步一份 persistent.json.bytes（位于 Resources/haots/ 下），供 Unity 端运行时读取
  for (const resources of unityResourcesDirs) {
    const persistentFile = path.join(resources, 'haots', 'persistent.json.bytes');
    if (persistentList.length > 0) {
      await mkdir(path.dirname(persistentFile), { recursive: true });
      await writeFile(
        persistentFile,
        JSON.stringify({ version: 1, persistent: persistentList }),
        'utf8',
      );
    } else {
      await rm(persistentFile, { force: true });
    }
  }

  if (hasRemote) {
    console.log(
      `[asset-pipeline] 远程资源：${remoteEntries.length} 个（${(remoteBytes / 1024 / 1024).toFixed(2)} MB）` +
        ` → ${remoteRoots.map(displayPath).join('、') || '（无 Web 游戏目录）'}` +
        `（清单 assets/${REMOTE_MANIFEST_FILE}，基址：${remoteBase || '同源相对路径'}）`,
    );
    if (!remoteBase) {
      warnings.push(
        'remote.baseUrl 为空：远程资源按同源相对路径加载；上线前请填 manifest 的 remote.baseUrl 或微信 config.json 的 remoteBase',
      );
    }
  } else if (remote.dirs.length > 0) {
    warnings.push('已配置 remote.dirs，但没有任何资产命中（检查目录名是否写错）');
  }

  // 九宫格：把 notes.nineSlice 导出成运行时切片表。编辑器里改了数值后重跑本命令即生效，
  // 两端都按 res:// 路径查同一份表，游戏代码不需要传任何额外参数。
  const sliceTable = await buildSlices(manifest, assetsRoot);
  const sliceObj = {
    version: sliceTable.version,
    generatedFrom: sliceTable.generatedFrom,
    slices: sliceTable.slices,
  };
  const slicesJson = `${JSON.stringify(sliceObj, null, 2)}\n`;
  const slicesJsonMin = JSON.stringify(sliceObj);
  await writeFile(path.join(assetsRoot, 'slices.json'), slicesJson, 'utf8');
  for (const webDir of webDirs) {
    await mkdir(webDir, { recursive: true });
    await writeFile(path.join(webDir, 'slices.json'), slicesJsonMin, 'utf8');
  }
  for (const resources of unityResourcesDirs) {
    const dir = path.join(resources, 'haots');
    await mkdir(dir, { recursive: true });
    // Unity 侧写 .bytes 而不是 .json：.bytes 一定被导入为 TextAsset，
    // 个别工程/导入设置下 .json 可能被当成 DefaultAsset，Resources.Load 就返回 null
    await writeFile(path.join(dir, 'slices.bytes'), slicesJsonMin, 'utf8');
    // 清掉早期版本留下的同名 .json 与它的 .meta，避免 Resources 里两个同名资源互相干扰
    await rm(path.join(dir, 'slices.json'), { force: true });
    await rm(path.join(dir, 'slices.json.meta'), { force: true });
  }
  warnings.push(...sliceTable.warnings);
  console.log(
    `[asset-pipeline] 九宫格切片表：${sliceTable.slices.length} 条 → ${displayPath(path.join(assetsRoot, 'slices.json'))}` +
      `（已同步到 ${webDirs.length} 个 Web 目标 / ${unityResourcesDirs.length} 个 Unity 工程）`,
  );

  console.log(
    `[asset-pipeline] 已同步 ${copied} 个本地资产` +
      (remoteEntries.length > 0 ? ` + ${remoteEntries.length} 个远程资源` : '') +
      `（共 ${assets.length} 条）` +
      (webDirs.length > 0
        ? `到 Web: ${webDirs.map(displayPath).join('、')}`
        : '（没有 Web 目标，只同步了 Unity Resources）'),
  );

  if (compressPng && pngStats.total > 0) {
    const saved = Math.max(0, pngStats.before - pngStats.after);
    const pct = pngStats.before > 0 ? ((saved / pngStats.before) * 100).toFixed(1) : '0.0';
    console.log(
      `[asset-pipeline] PNG 无损压缩：优化 ${pngStats.optimized}/${pngStats.total} 张，` +
        `节省 ${(saved / 1024).toFixed(1)} KB（${pct}%）`,
    );
  }

  for (const warning of warnings) console.warn('[asset-pipeline] 警告:', warning);
  for (const error of errors) console.error('[asset-pipeline] 错误:', error);

  // 资产同步完不等于 Unity 里的代码也是新的：只改了 TS 却只跑 assets 时，
  // Unity 会继续跑上一份 .bytes，界面看起来"资源没生效"。这里点出来。
  // 客户端项目目录不参与仓库的 games/ 与 Unity 工程，跳过这项检查避免噪音。
  if (useDefaults) await reportStaleBundles();

  if (errors.length > 0) {
    process.exitCode = 1;
  } else {
    console.log('[asset-pipeline] 完成，双端资产保持一致。');
  }
}

// ---------------------------------------------------------------- Hao2D：一份运行时数据，双端各取所需
//
// 源：assets/hao2d/<项目名>/，Hao2DEditor「导出运行时」（⌘E）的整套产物：
//   <骨架名>_ske.json + <项目名>_atlas.json + <项目名>_0.png…
// Web：原样镜像到 games/<name>/public/assets/hao2d/（hao2d-three.js 直接加载）。
// Unity：复制到各工程 Resources/haots/hao2d/<项目名>/，再由 `npm run hao2d:convert`
//   起 Unity batchmode 跑 Hao2DBatchConvert.ImportBatch —— 转成 .hao2d 并删掉中间 JSON
//   （Resources 只留 .hao2d + 图集页 png）。游戏两侧都用 res://hao2d/<项目名>/<骨架名> 引用。
//
// 同步规则（保持幂等、不误删转换产物）：
//   - 源里消失的整个项目目录 → 两端一起删；
//   - Unity 项目目录内部只复制/覆盖源文件 + 清理源里没有的 png/json，**保留 .hao2d / *_Hao2D.mat**；
//   - 中间 JSON（ske/atlas）由转换脚本负责删除，这里不动。
/**
 * @param {{ remoteDirs: Array<{dir: string, tags?: string[]}>, remoteRoots: string[],
 *   entries: Array<{res: string, url: string, kind: string, tags: string[]}>,
 *   written: Set<string>, addBytes: (bytes: number) => void }} remoteCtx
 *   远程上下文：Hao2D 不在 manifest.assets 里，按「文件级目录命中」判定是否走 CDN。
 */
async function syncHao2d(remoteCtx) {
  const hao2dRoot = path.join(assetsRoot, 'hao2d');
  if (!existsSync(hao2dRoot)) return;

  const projectNames = (await readdir(hao2dRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (projectNames.length === 0) return;

  async function listFiles(dir, base = dir, out = [], skipDSStore = false) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (skipDSStore && entry.name === '.DS_Store') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await listFiles(full, base, out, skipDSStore);
      else if (entry.isFile()) out.push(path.relative(base, full));
    }
    return out;
  }

  for (const name of projectNames) {
    const sourceDir = path.join(hao2dRoot, name);
    const files = await listFiles(sourceDir, sourceDir, [], true);
    const skeFiles = files.filter((file) => file.endsWith('_ske.json'));
    if (skeFiles.length === 0) {
      warnings.push(`assets/hao2d/${name}/ 里没有 *_ske.json（用 Hao2DEditor「导出运行时」导出后整个目录放进来），已跳过`);
      continue;
    }

    // 远程判定按**文件**粒度：目录 `hao2d`（或 `hao2d/<项目>`）被设为远程时，整个项目走 CDN
    const localFiles = [];
    let remoteCount = 0;
    for (const file of files) {
      const sourceRel = `hao2d/${name}/${file.split(path.sep).join('/')}`;
      if (!isRemoteSource(remoteCtx.remoteDirs, sourceRel)) {
        localFiles.push(file);
        continue;
      }
      const fileExt = path.extname(file).toLowerCase();
      const bytes = await readExportBytes(path.join(sourceDir, file), fileExt, remoteCtx.warnings, sourceRel);
      const url = hashedName(sourceRel, bytes);
      for (const remoteRoot of remoteCtx.remoteRoots) {
        const dest = path.join(remoteRoot, url);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, bytes);
      }
      remoteCtx.written.add(url);
      remoteCtx.addBytes(bytes.length);
      remoteCtx.entries.push({
        res: `res://${sourceRel}`,
        url,
        kind: kindOf(file),
        tags: remoteTagsOf(remoteCtx.remoteDirs, sourceRel),
      });
      remoteCount += 1;
    }

    // Web：整个目录镜像（Web 侧没有生成物，直接重建最干净）；远程文件不再落本地
    for (const webDir of webDirs) {
      const target = path.join(webDir, 'hao2d', name);
      await rm(target, { recursive: true, force: true });
      if (localFiles.length > 0) await mkdir(target, { recursive: true });
      for (const file of localFiles) {
        const dest = path.join(target, file);
        await mkdir(path.dirname(dest), { recursive: true });
        const fileExt = path.extname(file).toLowerCase();
        if (fileExt === '.json' || (fileExt === '.png' && compressPng)) {
          const bytes = await readExportBytes(path.join(sourceDir, file), fileExt, remoteCtx.warnings, `hao2d/${name}/${file}`);
          await writeFile(dest, bytes);
        } else {
          await copyFile(path.join(sourceDir, file), dest);
        }
      }
    }

    // Unity：覆盖复制源文件；清掉源里没有的 png/json（保留 .hao2d / *_Hao2D.mat 生成物）
    for (const resources of unityResourcesDirs) {
      const target = path.join(resources, 'haots', 'hao2d', name);
      await mkdir(target, { recursive: true });

      const existing = new Set(await listFiles(target, target, [], false));
      for (const file of files) {
        existing.delete(file);
        const dest = path.join(target, file);
        await mkdir(path.dirname(dest), { recursive: true });
        const fileExt = path.extname(file).toLowerCase();
        if (fileExt === '.png' && compressPng) {
          const bytes = await readExportBytes(path.join(sourceDir, file), fileExt, remoteCtx.warnings, `hao2d/${name}/${file}`);
          await writeFile(dest, bytes);
        } else {
          await copyFile(path.join(sourceDir, file), dest);
        }
      }
      for (const stale of existing) {
        // 生成物（.hao2d / 材质）不删；源里没有的 png/json 是旧同步残留，清掉
        if (stale.endsWith('.hao2d') || stale.endsWith('.mat')) continue;
        await rm(path.join(target, stale), { force: true });
        await rm(`${path.join(target, stale)}.meta`, { force: true });
      }
    }
    console.log(
      `[asset-pipeline] Hao2D：${name}（${skeFiles.length} 个骨架）→ ` +
        (remoteCount > 0
          ? `远程 ${remoteCount} 个文件 + Web 本地 ${localFiles.length} 个 + Unity Resources`
          : 'Web + Unity Resources'),
    );
  }

  // 源里消失的项目目录：两端一起删（含 .meta，避免 Unity 里留下孤立资源）
  const staleProject = (dir, keep) =>
    readdir(dir, { withFileTypes: true })
      .catch(() => [])
      .then((entries) =>
        entries.filter((entry) => entry.isDirectory() && !keep.includes(entry.name)).map((entry) => entry.name),
      );

  const unityHao2dRoots = unityResourcesDirs.map((resources) => path.join(resources, 'haots', 'hao2d'));
  for (const dir of [...webDirs.map((webDir) => path.join(webDir, 'hao2d')), ...unityHao2dRoots]) {
    for (const name of await staleProject(dir, projectNames)) {
      await rm(path.join(dir, name), { recursive: true, force: true });
      await rm(`${path.join(dir, name)}.meta`, { force: true });
      console.warn(`[asset-pipeline] 已删除两端不再存在的 Hao2D 项目：${displayPath(path.join(dir, name))}`);
    }
  }

  console.log('[asset-pipeline] Hao2D：同步完成。Unity 端生成 .hao2d 请运行 npm run hao2d:convert');
}

await main();
