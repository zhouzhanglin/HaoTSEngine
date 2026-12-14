#!/usr/bin/env node
/**
 * 极速导出可直接用 Xcode 打开并真机签名运行的 iOS 工程（< 1 秒）。
 *
 * 使用预编译好的 `ios-template/`（内含合并后的 libHaoEngineIOS.a、Info.plist、
 * PrivacyInfo.xcprivacy、Assets.xcassets 与 HaoGame.xcodeproj），无需运行 CMake。
 *
 * 输出结构：
 *   <out>/
 *     HaoGame.xcodeproj      # 直接用 Xcode 打开，选 Team 后 ⌘R 秒编运行
 *     HaoGame/               # main.mm / Info.plist / PrivacyInfo.xcprivacy / Assets.xcassets
 *     Libs/libHaoEngineIOS.a # 预编译 iOS arm64 全量静态库（SDL2 + GLES3 + QuickJS + Jolt + FreeType2）
 *     bundle/                # game.js + assets/ + remote/（增量同步只更新这里）
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (flag, fallback = '') => {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};

const gameDirArg = argValue('--game-dir', '');
const outArg = argValue('--out', '');
const frameworkRoot = path.resolve(root, argValue('--framework', '.'));
const appName = argValue('--name', 'HaoGame').replace(/[^A-Za-z0-9_-]/g, '') || 'HaoGame';
const bundleId = argValue('--bundle-id', 'com.haots.game').trim() || 'com.haots.game';
const deploymentTarget = argValue('--deployment-target', '16.0').trim() || '16.0';
const codeOnly = args.includes('--code-only');
const assetsOnly = args.includes('--assets-only');
const cppEngineArg = argValue('--cpp-engine', '');

if (!gameDirArg || !outArg) {
  console.error(
    '用法: node tools/export-ios-project.mjs --game-dir <目录> --out <输出目录> [--name <App名>] [--bundle-id <id>]',
  );
  process.exit(2);
}

const gameDir = path.resolve(root, gameDirArg);
const outDir = path.resolve(root, outArg);
const bundleDir = path.join(outDir, 'bundle');

function findIosTemplate() {
  const candidates = [
    path.join(frameworkRoot, 'ios-template'),
    cppEngineArg ? path.join(path.resolve(cppEngineArg), 'platforms/ios/ios-template') : '',
    process.env.HAO_CPP_ENGINE_DIR
      ? path.join(path.resolve(process.env.HAO_CPP_ENGINE_DIR), 'platforms/ios/ios-template')
      : '',
  ];
  for (const base of [root, frameworkRoot, process.cwd()]) {
    let cur = path.resolve(base);
    for (let depth = 0; depth < 8; depth += 1) {
      candidates.push(path.join(cur, 'HaoEngineCpp/platforms/ios/ios-template'));
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return (
    candidates.find(
      (p) =>
        p &&
        existsSync(path.join(p, 'HaoGame.xcodeproj/project.pbxproj')) &&
        (existsSync(path.join(p, 'Libs/HaoEngineIOS.xcframework')) ||
          existsSync(path.join(p, 'Libs/libHaoEngineIOS.a'))),
    ) || ''
  );
}

const t0 = Date.now();
await mkdir(outDir, { recursive: true });

if (!codeOnly && !assetsOnly) {
  const templateDir = findIosTemplate();
  if (!templateDir) {
    console.error(
      '[ios] 找不到预编译 iOS 工程模板 ios-template（缺少 Libs/libHaoEngineIOS.a）。请先运行 prepare:framework 或编译 HaoEngineCpp iOS 静态库。',
    );
    process.exit(1);
  }
  console.log(`[ios] 复制预编译 iOS 模板：${templateDir}`);
  // 清理旧版 CMake 方式残留的 xcode/ 目录与旧单端 .a，避免目录内同时存在两个 .xcodeproj
  await rm(path.join(outDir, 'xcode'), { recursive: true, force: true });
  await rm(path.join(outDir, 'Libs/libHaoEngineIOS.a'), { force: true });
  await cp(templateDir, outDir, { recursive: true, force: true });

  // 替换占位符：App 名称、Bundle ID、iOS 最低版本
  const filesToPatch = [
    path.join(outDir, 'HaoGame.xcodeproj/project.pbxproj'),
    path.join(outDir, 'HaoGame.xcodeproj/xcshareddata/xcschemes/HaoGame.xcscheme'),
    path.join(outDir, 'HaoGame/Info.plist'),
  ];
  for (const file of filesToPatch) {
    if (!existsSync(file)) continue;
    const raw = await readFile(file, 'utf8');
    const patched = raw
      .replace(/__APP_NAME__/g, appName)
      .replace(/__BUNDLE_ID__/g, bundleId)
      .replace(/__DEPLOYMENT_TARGET__/g, deploymentTarget);
    await writeFile(file, patched, 'utf8');
  }
}

await mkdir(bundleDir, { recursive: true });

// 打包或增量更新原生游戏包 <out>/bundle
const buildNativeScript = path.join(frameworkRoot, 'tools/build-native.mjs');
const nativeArgs = [
  buildNativeScript,
  '--game-dir',
  gameDir,
  '--out',
  bundleDir,
  '--framework',
  frameworkRoot,
];
if (codeOnly) nativeArgs.push('--code-only');
if (assetsOnly) nativeArgs.push('--assets-only');

execFileSync(process.execPath, nativeArgs, { cwd: frameworkRoot, stdio: 'inherit' });

const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
if (codeOnly || assetsOnly) {
  console.log(`[ios] 增量同步完成（${elapsed}s）→ ${bundleDir}`);
} else {
  console.log(`[ios] 导出完成（${elapsed}s）→ ${path.join(outDir, 'HaoGame.xcodeproj')}`);
}
