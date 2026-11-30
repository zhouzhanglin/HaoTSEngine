/**
 * 安装 Puerts 到 unity6-bridge/Packages（官方 release 包，含原生插件）。
 *
 * 说明：puerts 的 GitHub 源码仓库不包含编译好的原生库
 * （Plugins 目录里只有 .meta 占位），必须使用 release 的 tar.gz。
 *
 * 用法：
 *   node tools/install-puerts.mjs                    # 安装 core + v8（全平台，默认）
 *   node tools/install-puerts.mjs --backend v8      # 同上（显式写法）
 *   node tools/install-puerts.mjs --backend ios     # v8 的语义化别名，装的是同一个包
 *   node tools/install-puerts.mjs --force           # 强制重装
 *   node tools/install-puerts.mjs --version 3.0.3
 *
 * 本项目全平台统一 V8 后端，不使用 QuickJS / Node.js：
 * - iOS 禁的是「运行时生成可执行代码」（W^X），不是 V8 本身。V8 7.4+ 支持 --jitless，
 *   Puerts 官方 V8 release 带 Plugins/iOS，其原生库在 unity/native_src/Src/JSEngine.cpp
 *   用 #if PLATFORM_IOS 关闭 JIT（jitless：Ignition 解释执行，不分配可执行内存）。
 *   因此 iOS 与 Android 装同一个 v8 包即可，JIT 的有无由原生库按平台决定，C# 侧无需开关。
 * - Puerts 3.0.3 的官方 V8 构建未启用 WebAssembly；但 Unity 端物理一律用自带 PhysX，
 *   与 JS 后端无关，游戏代码也不依赖 WASM。
 *
 * 装完会同步改 `Packages/manifest.json`：只保留 V8 后端（多个后端同时启用会重复链接原生库），
 * 并顺手删掉遗留的 `Packages/nodejs`、`Packages/quickjs` 目录及其 manifest / lock 条目；
 * 另外会把官方包里非法的 .meta GUID（OpenHarmony 的 libPapiV8.so）修成 Unity 认识的 32 位十六进制。
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolveProjects } from './unity-projects.mjs';

const run = promisify(execFile);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = path.join(root, '.cache/puerts');

const args = process.argv.slice(2);
const force = args.includes('--force');
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

/** 要安装到哪些 Unity 工程（--project 可指定单个） */
const projects = resolveProjects(argValue('--project', 'all'));
/** 当前正在处理的工程的 Packages 目录（由外层循环赋值） */
let packagesDir = path.join(root, projects[0], 'Packages');

const version = argValue('--version', '3.0.3');
/** 全平台统一 V8；ios 是历史命令的别名，装的仍是同一个 v8 包 */
const backend = argValue('--backend', 'v8');
if (backend !== 'v8' && backend !== 'ios') {
  throw new Error(`未知后端: ${backend}（本项目只使用 V8；可选 v8 / ios，两者等价）`);
}

/** release 包名与目录名的映射（只保留 V8） */
const BACKENDS = {
  v8: { dir: 'v8', archive: `PuerTS_V8_${version}.tar.gz` },
};

/** Packages/manifest.json 里的包名 ↔ 本地目录 */
const MANIFEST_NAMES = {
  'com.tencent.puerts.v8': 'v8',
};

/** 已淘汰的后端：目录、manifest 键、lock 键都要清掉（本项目只用 V8） */
const LEGACY_BACKENDS = [
  { dir: 'nodejs', pkg: 'com.tencent.puerts.nodejs' },
  { dir: 'quickjs', pkg: 'com.tencent.puerts.quickjs' },
];

function resolvePackages() {
  return [BACKENDS.v8];
}

const PACKAGES = [{ dir: 'core', archive: `PuerTS_Core_${version}.tar.gz` }, ...resolvePackages()];

/** 各平台原生插件目录（用于安装后自检） */
const NATIVE_DIRS = {
  darwin: 'macOS',
  win32: 'x86_64',
  linux: 'x86_64',
};

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function download(url, target) {
  console.log(`[puerts] 下载 ${path.basename(target)} ...`);
  await run('curl', ['-sL', '--max-time', '900', '-o', target, url], {
    maxBuffer: 1024 * 1024 * 16,
  });
}

async function installPackage({ dir, archive }) {
  const target = path.join(packagesDir, dir);

  if (!force && (await exists(path.join(target, 'package.json')))) {
    console.log(`[puerts] ${dir} 已安装，跳过（--force 可重装）`);
    return;
  }

  await mkdir(cacheDir, { recursive: true });
  const archivePath = path.join(cacheDir, archive);
  if (!(await exists(archivePath))) {
    await download(
      `https://github.com/Tencent/puerts/releases/download/Unity_v${version}/${archive}`,
      archivePath,
    );
  }

  const workDir = path.join(cacheDir, 'extract');
  await rm(workDir, { recursive: true, force: true });
  await mkdir(workDir, { recursive: true });
  await run('tar', ['-xzf', archivePath, '-C', workDir]);

  const extracted = path.join(workDir, dir);
  if (!(await exists(path.join(extracted, 'package.json')))) {
    throw new Error(`[puerts] ${archive} 结构异常，未找到 ${dir}/package.json`);
  }

  await rm(target, { recursive: true, force: true });
  await mkdir(packagesDir, { recursive: true });
  await cp(extracted, target, { recursive: true });
  console.log(`[puerts] 已安装 ${dir} → ${path.relative(root, target)}`);
}

/**
 * 对官方包做最小化补丁（幂等）：
 * 1. asmdef 开启 suppressCommonWarnings，减少 CS0168/CS0414 这类噪声
 * 2. 同目录写 csc.rsp，抑制 Unity 6 的 UAC0005/UAC0007 分析器告警
 * 3. 修复官方 v8 包 asmdef 里重复的 references 键（会把 core 引用覆盖成空）
 */
const SUPPRESS_NOWARN = '-nowarn:UAC0005,UAC0007,CS0168,CS0414';

async function findFiles(rootDir, suffix) {
  const found = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith(suffix)) found.push(full);
    }
  }
  await walk(rootDir);
  return found;
}

const findAsmdefs = (rootDir) => findFiles(rootDir, '.asmdef');

async function patchPackages() {
  let patched = 0;

  for (const pkg of PACKAGES) {
    const pkgRoot = path.join(packagesDir, pkg.dir);
    if (!(await exists(pkgRoot))) continue;

    for (const asmdefPath of await findAsmdefs(pkgRoot)) {
      const raw = await readFile(asmdefPath, 'utf8');
      const data = JSON.parse(raw);

      // 官方 v8 包存在 "references" 重复键，JSON.parse 只保留最后一个（空数组）
      if (
        Array.isArray(data.references) &&
        data.references.length === 0 &&
        /"references"\s*:\s*\[\s*"com\.tencent\.puerts\.core"/.test(raw)
      ) {
        data.references = ['com.tencent.puerts.core'];
      }

      data.suppressCommonWarnings = true;
      await writeFile(asmdefPath, `${JSON.stringify(data, null, 4)}\n`);

      const cscPath = path.join(path.dirname(asmdefPath), 'csc.rsp');
      if (!(await exists(cscPath))) await writeFile(cscPath, `${SUPPRESS_NOWARN}\n`);
      patched++;
    }
  }

  if (patched > 0) {
    console.log(`[puerts] 已对 ${patched} 个 asmdef 应用告警抑制补丁`);
  }
}

/** Unity 认的 GUID：32 位小写十六进制 */
const VALID_GUID = /^[0-9a-f]{32}$/;

/**
 * 修正官方包里非法的 .meta GUID（幂等）。
 *
 * v8 3.0.3 的 Plugins/OpenHarmony/libs/<arch>/libPapiV8.so.meta 里 GUID 是 44 字符 base64，
 * Unity 只认 32 位十六进制，打开工程会报
 *   "The .meta file ... does not have a valid GUID and its corresponding Asset file will be ignored"
 * 并直接忽略这两个 .so。
 *
 * 用「包内相对路径的 md5」重新生成：同一个文件每次安装都得到同一个 GUID，
 * 重装不会让 Library 里的导入结果来回抖动。
 */
async function fixMetaGuids() {
  let fixed = 0;

  for (const pkg of PACKAGES) {
    const pkgRoot = path.join(packagesDir, pkg.dir);
    if (!(await exists(pkgRoot))) continue;

    const metas = await findFiles(pkgRoot, '.meta');
    const contents = new Map();
    // 先收集已有的合法 GUID，避免新生成的和它撞车
    const used = new Set();
    for (const metaPath of metas) {
      const raw = await readFile(metaPath, 'utf8');
      contents.set(metaPath, raw);
      const guid = /^guid: (.*)$/m.exec(raw)?.[1]?.trim();
      if (guid && VALID_GUID.test(guid)) used.add(guid);
    }

    for (const metaPath of metas) {
      const raw = contents.get(metaPath);
      const match = /^guid: (.*)$/m.exec(raw);
      const guid = match?.[1]?.trim();
      if (guid && VALID_GUID.test(guid)) continue;

      const rel = path.relative(pkgRoot, metaPath).split(path.sep).join('/');
      let next = createHash('md5').update(`${pkg.dir}/${rel}`).digest('hex');
      for (let i = 1; used.has(next); i++) {
        next = createHash('md5').update(`${pkg.dir}/${rel}#${i}`).digest('hex');
      }
      used.add(next);

      const updated = match
        ? raw.replace(/^guid: .*$/m, `guid: ${next}`)
        : raw.replace(/^fileFormatVersion: \d+$/m, (line) => `${line}\nguid: ${next}`);
      await writeFile(metaPath, updated);
      console.log(`[puerts] 修正非法 GUID: ${path.relative(root, metaPath)}`);
      fixed++;
    }
  }

  if (fixed > 0) console.log(`[puerts] 共修正 ${fixed} 个 .meta GUID（Unity 只认 32 位十六进制）`);
}

async function verify() {
  const platformDir = NATIVE_DIRS[process.platform];
  if (!platformDir) return;

  const missing = [];
  for (const pkg of PACKAGES) {
    const dir = path.join(packagesDir, pkg.dir, 'Plugins', platformDir);
    if (!(await exists(dir))) {
      missing.push(`${pkg.dir}/Plugins/${platformDir}`);
      continue;
    }
    const files = await readdir(dir);
    const binaries = files.filter((f) => !f.endsWith('.meta'));
    if (binaries.length === 0) missing.push(`${pkg.dir}/Plugins/${platformDir}（只有 .meta）`);
  }

  if (missing.length > 0) {
    console.warn('[puerts] 警告：当前平台原生插件缺失：');
    for (const item of missing) console.warn('  -', item);
  } else {
    console.log(`[puerts] 原生插件自检通过（${process.platform}）`);
  }
}

/**
 * 扫描已安装包里的 JS 后端类型，和 `HaoTSBackendFactory` 的候选表对照。
 *
 * 为什么要在安装时就报：运行时靠反射创建 `Puerts.BackendV8`，
 * 一旦该版本的类名不同（BackendV8 / V8Backend …），反射拿不到类型，真机直接起不来。
 * 这里装完就把真实类名打出来，名字对不上会明确提示补候选表；
 * 同时打印 Plugins/iOS 是否存在 —— 它是 iOS 上 jitless V8 能运行的前提。
 */
async function reportBackends(pkg) {
  const dir = path.join(packagesDir, pkg.dir);
  const classes = new Set();

  const walk = async (current) => {
    let entries = [];
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!entry.name.endsWith('.cs')) continue;

      const text = await readFile(full, 'utf8');
      // 跳过抽象基类（Puerts.BackendJs），它不是可实例化的后端
      for (const match of text.matchAll(/\b(abstract\s+)?class\s+(Backend[A-Za-z0-9_]+)\b/g)) {
        if (match[1]) continue;
        classes.add(`Puerts.${match[2]}`);
      }
    }
  };

  await walk(dir);

  if (classes.size === 0) {
    console.log(`[puerts] ${pkg.dir}: 未扫描到 Backend* 类（该版本结构可能不同，手动确认一下）`);
    return;
  }

  // 候选表以 C# 工厂为准，避免两边各写一份
  let known = [];
  try {
    const factory = await readFile(
      path.join(root, 'unity6-bridge/Assets/HaoTS/Scripts/HaoTSBackendFactory.cs'),
      'utf8',
    );
    known = [...factory.matchAll(/"(Puerts\.[A-Za-z0-9_]+)"/g)].map((match) => match[1]);
  } catch {
    /* 工厂文件不存在时跳过对照 */
  }

  for (const name of classes) {
    const status = known.length === 0 ? '' : known.includes(name) ? '（已登记 ✓）' : '（⚠ 不在候选表，请补进 HaoTSBackendFactory）';
    console.log(`[puerts] ${pkg.dir}: 后端类 ${name} ${status}`);
  }

  for (const platform of ['Android', 'iOS']) {
    const has = await exists(path.join(dir, 'Plugins', platform));
    console.log(`[puerts] ${pkg.dir}: Plugins/${platform} ${has ? '有 ✓' : '无 ⚠'}`);
  }
}

/**
 * 清理已淘汰的后端（QuickJS / Node.js）：
 * 删干净目录 + manifest 依赖 + packages-lock 条目。
 * 只清 manifest 不删目录，Unity 会留下没有引用的原生库；只删目录不改 manifest，
 * 工程打开就报「找不到 file:nodejs」。
 */
async function removeLegacyBackends() {
  const manifestPath = path.join(packagesDir, 'manifest.json');
  const lockPath = path.join(packagesDir, 'packages-lock.json');

  const manifest = (await exists(manifestPath))
    ? JSON.parse(await readFile(manifestPath, 'utf8'))
    : null;
  const lock = (await exists(lockPath)) ? JSON.parse(await readFile(lockPath, 'utf8')) : null;

  let manifestChanged = false;
  let lockChanged = false;

  for (const { dir, pkg } of LEGACY_BACKENDS) {
    if (await exists(path.join(packagesDir, dir))) {
      await rm(path.join(packagesDir, dir), { recursive: true, force: true });
      console.log(`[puerts] 已移除旧后端目录 Packages/${dir}`);
    }
    if (manifest?.dependencies?.[pkg] !== undefined) {
      delete manifest.dependencies[pkg];
      manifestChanged = true;
    }
    if (lock?.dependencies?.[pkg] !== undefined) {
      delete lock.dependencies[pkg];
      lockChanged = true;
    }
  }

  if (manifestChanged) {
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log('[puerts] manifest.json 已删除旧后端依赖');
  }
  if (lockChanged) {
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    console.log('[puerts] packages-lock.json 已删除旧后端条目');
  }
}

/**
 * 幂等同步 `Packages/manifest.json`：
 * 只保留本次安装的 Puerts 后端（同时启用多个后端会重复链接各自的原生库）。
 */
async function syncManifest(project, backendDirs) {
  const manifestPath = path.join(root, project, 'Packages', 'manifest.json');
  if (!(await exists(manifestPath))) {
    console.warn(`[puerts] 跳过 manifest（不存在）：${path.relative(root, manifestPath)}`);
    return;
  }

  const data = JSON.parse(await readFile(manifestPath, 'utf8'));
  const dependencies = data.dependencies ?? (data.dependencies = {});

  dependencies['com.tencent.puerts.core'] = 'file:core';

  for (const [name, dir] of Object.entries(MANIFEST_NAMES)) {
    if (backendDirs.includes(dir)) dependencies[name] = `file:${dir}`;
    else delete dependencies[name];
  }

  await writeFile(manifestPath, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`[puerts] manifest.json → ${backendDirs.map((dir) => `file:${dir}`).join(' + ')}`);
}

for (const project of projects) {
  packagesDir = path.join(root, project, 'Packages');
  console.log(`\n[puerts] ===== ${project} =====`);
  await mkdir(packagesDir, { recursive: true });
  for (const pkg of PACKAGES) await installPackage(pkg);
  await patchPackages();
  await fixMetaGuids();
  for (const pkg of PACKAGES) await reportBackends(pkg);
  await removeLegacyBackends();
  await syncManifest(
    project,
    PACKAGES.filter((pkg) => pkg.dir !== 'core').map((pkg) => pkg.dir),
  );
  await verify();
}

console.log(`\n[puerts] 完成。版本 ${version}，后端 ${backend}，工程 ${projects.join(' / ')}`);
console.log('[puerts] 下一步：npm run build:unity，然后用对应版本的 Unity 打开各工程');
console.log('[puerts] 后端: V8（全平台）；iOS 由 Puerts 原生库 PLATFORM_IOS 分支关闭 JIT（jitless）');
console.log('[puerts] V8 官方构建未启用 WebAssembly；Unity 端物理固定 PhysX，不依赖 WASM');
