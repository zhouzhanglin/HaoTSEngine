/**
 * 资产管线：一次导出，双端同名。
 *
 *   1. 校验 assets/manifest.json 中的源文件存在
 *   2. 复制到各游戏的 Web 静态目录 games/<name>/public/assets/
 *      · manifest 里设为「远程（CDN）」的目录（`remote.dirs`）不走这一步，
 *        而是输出到同级的 `games/<name>/public/remote/`（文件名带内容 hash），
 *        并汇总成 `public/assets/remote.json` 供运行时解析与按 tag 预加载
 */
import { access, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { buildSlices } from './slices.mjs';
import { buildAtlases } from './atlas.mjs';
import { createAstcCache } from './astc-cache.mjs';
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
import { parseArgs } from '../lib/args.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * 参数化：客户端里的项目资源不在仓库 `assets/`，目标也不是仓库里的
 * 游戏目录，所以把「源」与「目标」都做成显式参数。
 *
 *   --assets <dir>        源资源根（含 manifest.json），默认 <repo>/assets
 *   --web-public <dir>    可重复。public 目录：写 <dir>/assets 与 <dir>/remote
 *
 * 不传 `--web-public` 时自动扫描 games/*。
 * 因此 `npm run assets` 与框架包内工作流完全不变。
 */
const cli = parseArgs(process.argv.slice(2));
const assetsRoot = path.resolve(root, cli.value('assets', 'assets'));
const libraryDir = path.resolve(root, cli.value('library', path.join(path.dirname(assetsRoot), 'library')));
const manifestPath = path.join(assetsRoot, 'manifest.json');
if (!existsSync(manifestPath)) {
  console.error(`[asset-pipeline] 找不到资源清单：${manifestPath}`);
  process.exit(2);
}

const explicitWebPublics = cli.all('web-public').map((dir) => path.resolve(root, dir));
const useDefaults = explicitWebPublics.length === 0;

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

/** 日志里的路径：仓库内用相对路径，项目目录用绝对路径 */
const displayPath = (target) => {
  const rel = path.relative(root, target);
  return rel && !rel.startsWith('..') ? rel : target;
};

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/** Read export bytes, minifying JSON without changing source files. */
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
  return raw;
}

const astcCache = createAstcCache(libraryDir, (message) => console.warn('[asset-pipeline] 警告:', message));
async function astcVariant(png, label, flipY = true) {
  try {
    return await astcCache.get(png, flipY);
  } catch (error) {
    throw new Error(`ASTC 转换失败 ${label}：${error.message}`);
  }
}

async function main() {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const assets = manifest.assets ?? [];

  // 资源可能被删除/改名：Web 目标整目录重建，避免旧文件被继续复制进导出产物
  for (const webDir of webDirs) await rm(webDir, { recursive: true, force: true });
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

  const atlasResult = await buildAtlases({
    ...manifest,
    assets: assets.filter((asset) => !isHao2dVatSource(asset.source)),
  }, assetsRoot);
  warnings.push(...atlasResult.warnings);

  const atlasAstc = new Map();
  for (const [name, png] of atlasResult.images) {
    atlasAstc.set(name, await astcVariant(png, `atlas/${name}.png`));
  }

  const atlasRoot = path.join(assetsRoot, 'atlas');
  await rm(atlasRoot, { recursive: true, force: true });
  if (atlasResult.images.size > 0) await mkdir(atlasRoot, { recursive: true });
  for (const [name, png] of atlasResult.images) {
    await writeFile(path.join(atlasRoot, `${name}.png`), png);
  }

  // 运行时按 res:// 路径还能读到单图，图集就白打了
  for (const asset of assets) {
    if (!atlasResult.packedSources.has(asset.source)) continue;
    for (const webDir of webDirs) {
      await rm(path.join(webDir, asset.source), { force: true });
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

  // 图集页使用原 PNG 逻辑路径，实际导出 ASTC。
  const remoteAtlasNames = new Set();
  for (const atlas of atlasResult.config.atlases) {
    if (!isRemoteSource(remote.dirs, atlas.dir)) continue;
    const bytes = atlasAstc.get(atlas.name);
    if (!bytes) continue;
    remoteAtlasNames.add(atlas.name);
    const url = hashedName(`atlas/${atlas.name}.png.astc`, bytes);
    for (const root of remoteRoots) {
      const target = path.join(root, url);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    writtenRemote.add(url);
    remoteBytes += bytes.length;
    remoteEntries.push({ res: `res://atlas/${atlas.name}.png`, url, kind: 'binary', tags: remoteTagsOf(remote.dirs, atlas.dir) });
  }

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
    const localPages = [...atlasAstc].filter(([name]) => !remoteAtlasNames.has(name));
    if (localPages.length > 0) await mkdir(target, { recursive: true });
    for (const [name, bytes] of localPages) {
      await writeFile(path.join(target, `${name}.png.astc`), bytes);
    }
    await writeFile(path.join(webDir, 'atlas.json'), atlasJsonMin, 'utf8');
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

  // glTF uses unflipped image rows. Export separate ASTC files for external
  // glTF images and update only the exported JSON.
  const gltfOverrides = new Map();
  const gltfImages = new Map();
  for (const asset of assets) {
    if (path.extname(asset.source).toLowerCase() !== '.gltf') continue;
    const source = await readFile(path.join(assetsRoot, asset.source), 'utf8');
    let json;
    try { json = JSON.parse(source); } catch { continue; }
    let changed = false;
    for (const image of json.images ?? []) {
      if (typeof image.uri !== 'string' || !/\.png$/i.test(image.uri) || /^(?:[a-z]+:|\/)/i.test(image.uri)) continue;
      const uri = decodeURIComponent(image.uri);
      const sourceRel = path.posix.normalize(path.posix.join(path.posix.dirname(asset.source), uri));
      if (sourceRel.startsWith('../')) throw new Error(`glTF 图片路径越界：${image.uri}`);
      const bytes = await astcVariant(await readFile(path.join(assetsRoot, sourceRel)), sourceRel, false);
      const output = hashedName(`${sourceRel}.gltf.astc`, bytes);
      const remoteModel = isRemoteSource(remote.dirs, asset.source);
      gltfImages.set(`${remoteModel ? 'remote' : 'local'}:${output}`, { output, bytes, remoteModel, sourceRel });
      image.uri = path.posix.relative(path.posix.dirname(asset.source), output);
      image.mimeType = 'image/astc';
      changed = true;
    }
    if (changed) gltfOverrides.set(asset.source, Buffer.from(JSON.stringify(json)));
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
    const useAstc = ext === '.png' && !isHao2dVatSource(asset.source);
    const bytes = useAstc
      ? await astcVariant(await readFile(sourcePath), asset.source)
      : gltfOverrides.get(asset.source) ?? await readExportBytes(sourcePath, ext, warnings, asset.source);
    const outputSource = useAstc ? `${asset.source}.astc` : asset.source;

    if (isRemoteSource(remote.dirs, asset.source)) {
      const url = hashedName(outputSource, bytes);
      for (const root of remoteRoots) {
        const target = path.join(root, url);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, bytes);
      }
      writtenRemote.add(url);
      remoteBytes += bytes.length;
      if (ext === '.gltf' || ext === '.bin') {
        warnings.push(`远程模型 ${asset.source}：hash 改名可能破坏相对引用，建议导出 .glb`);
      }
      remoteEntries.push({
        res: asset.path, url, kind: ext === '.png' ? 'binary' : kindOf(asset.source),
        tags: remoteTagsOf(remote.dirs, asset.source),
      });
    } else {
      for (const webDir of webDirs) {
        const target = path.join(webDir, outputSource);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, bytes);
      }
      copied++;
    }


  }

  for (const { output, bytes, remoteModel, sourceRel } of gltfImages.values()) {
    if (remoteModel) {
      const url = output;
      for (const root of remoteRoots) {
        const target = path.join(root, url);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, bytes);
      }
      writtenRemote.add(url);
      remoteBytes += bytes.length;
      remoteEntries.push({ res: `res://${output}`, url, kind: 'binary', tags: remoteTagsOf(remote.dirs, sourceRel) });
    } else {
      for (const root of webDirs) {
        const target = path.join(root, output);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, bytes);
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
  if (hasRemote) {
    console.log(`[asset-pipeline] 远程资源：${remoteEntries.length} 个，${(remoteBytes / 1024 / 1024).toFixed(2)} MB`);
  }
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

  warnings.push(...sliceTable.warnings);
  console.log(
    `[asset-pipeline] 九宫格切片表：${sliceTable.slices.length} 条 → ${displayPath(path.join(assetsRoot, 'slices.json'))}` +
      `（已同步到 ${webDirs.length} 个 Web 目标）`,
  );

  console.log(
    `[asset-pipeline] 已同步 ${copied} 个本地资产` +
      (remoteEntries.length > 0 ? ` + ${remoteEntries.length} 个远程资源` : '') +
      `（共 ${assets.length} 条）` +
      (webDirs.length > 0
        ? `到 Web: ${webDirs.map(displayPath).join('、')}`
        : ''),
  );

  console.log(`[asset-pipeline] ASTC：缓存命中 ${astcCache.stats.hits}，新编码 ${astcCache.stats.encoded}`);

  for (const warning of warnings) console.warn('[asset-pipeline] 警告:', warning);
  for (const error of errors) console.error('[asset-pipeline] 错误:', error);

  if (errors.length > 0) {
    process.exitCode = 1;
  } else {
    console.log('[asset-pipeline] 完成，资源同步完成。');
  }
}

// ---------------------------------------------------------------- Hao2D：一份运行时数据，双端各取所需
//
// 源：assets/hao2d/<项目名>/，Hao2DEditor「导出运行时」（⌘E）的整套产物：
//   <骨架名>_ske.json + <项目名>_atlas.json + <项目名>_0.png…
// Web：原样镜像到 games/<name>/public/assets/hao2d/（hao2d-three.js 直接加载）。
// 同步规则（保持幂等、不误删转换产物）：
//   - 源里消失的整个项目目录 → 两端一起删；
//   - 中间 JSON（ske/atlas）由转换脚本负责删除，这里不动。
function isHao2dVatTexture(file) {
  return /_vat_(pos|color)\.png$/i.test(file);
}

function isHao2dVatSource(source) {
  return typeof source === 'string' && source.startsWith('hao2d/') && isHao2dVatTexture(source);
}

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
    if (skeFiles.length === 0 && !files.some((file) => file.endsWith('.vat.json'))) {
      warnings.push(`assets/hao2d/${name}/ 里没有 *_ske.json 或 *.vat.json，已跳过`);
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
      const useAstc = fileExt === '.png' && !isHao2dVatTexture(file);
      const bytes = useAstc
        ? await astcVariant(await readFile(path.join(sourceDir, file)), sourceRel, false)
        : await readExportBytes(path.join(sourceDir, file), fileExt, remoteCtx.warnings, sourceRel);
      const url = hashedName(useAstc ? `${sourceRel}.astc` : sourceRel, bytes);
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
        kind: useAstc || isHao2dVatTexture(file) ? 'binary' : kindOf(file),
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
        const fileExt = path.extname(file).toLowerCase();
        const useAstc = fileExt === '.png' && !isHao2dVatTexture(file);
        const dest = path.join(target, useAstc ? `${file}.astc` : file);
        await mkdir(path.dirname(dest), { recursive: true });
        if (useAstc) {
          await writeFile(dest, await astcVariant(await readFile(path.join(sourceDir, file)), file, false));
        } else if (fileExt === '.json') {
          const bytes = await readExportBytes(path.join(sourceDir, file), fileExt, remoteCtx.warnings, `hao2d/${name}/${file}`);
          await writeFile(dest, bytes);
        } else {
          await copyFile(path.join(sourceDir, file), dest);
        }
      }
    }

    console.log(
      `[asset-pipeline] Hao2D：${name}（${skeFiles.length} 个骨架）→ ` +
        (remoteCount > 0
          ? `远程 ${remoteCount} 个文件 + Web 本地 ${localFiles.length} 个`
          : 'Web'),
    );
  }

  const staleProject = (dir, keep) =>
    readdir(dir, { withFileTypes: true })
      .catch(() => [])
      .then((entries) =>
        entries.filter((entry) => entry.isDirectory() && !keep.includes(entry.name)).map((entry) => entry.name),
      );

  for (const dir of webDirs.map((webDir) => path.join(webDir, 'hao2d'))) {
    for (const name of await staleProject(dir, projectNames)) {
      await rm(path.join(dir, name), { recursive: true, force: true });
      await rm(`${path.join(dir, name)}.meta`, { force: true });
      console.warn(`[asset-pipeline] 已删除两端不再存在的 Hao2D 项目：${displayPath(path.join(dir, name))}`);
    }
  }


}

await main();
