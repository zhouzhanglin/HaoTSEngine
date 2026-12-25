#!/usr/bin/env node
/**
 * 组装 Tauri 客户端内置的框架目录（`apps/desktop/resources/framework`）。
 *
 * 输出布局：
 *
 *   framework/
 *     framework.json              # 版本、平台、模板与共享库位置
 *     packages/                   # @haots/core 等源码
 *     tools/                      # 全部构建 / 资产脚本（含 project-template）
 *     node_modules/               # 构建与预览依赖（esbuild / vite / three …）
 *     assets/fonts + manifest.json
 *
 * 用法：
 *   node apps/desktop/scripts/prepare-framework.mjs
 *   node apps/desktop/scripts/prepare-framework.mjs --skip-node-modules   # 依赖由外部提供
 *   node apps/desktop/scripts/prepare-framework.mjs --out /tmp/framework
 */
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyTree, makeProgressPrinter } from '../../../tools/lib/copy-tree.mjs';
import {
  makeFrameworkFilter,
} from '../../../tools/lib/framework-files.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, '..');
const root = path.resolve(appDir, '../..');

const args = process.argv.slice(2);
const valueOf = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const outDir = path.resolve(valueOf('--out', path.join(appDir, 'resources/framework')));
const skipNodeModules = args.includes('--skip-node-modules');
const targetPlatform = valueOf('--target-platform', process.env.HAOTS_TARGET_PLATFORM || process.platform);
const targetArch = valueOf('--target-arch', process.env.HAOTS_TARGET_ARCH || process.arch);
const isTargetWin = targetPlatform === 'win32' || targetPlatform === 'win';
const nativeRunnerArg = valueOf('--native-runner', '');
const defaultRunnerName = isTargetWin ? 'hao_runner.exe' : 'hao_runner';
const nativeRunnerCandidates = isTargetWin
  ? [
      path.join(appDir, 'resources/native-runners', `win-${targetArch}`, 'hao_runner.exe'),
      ...['build-win', 'build-windows', 'build-astc', 'build'].map((dir) =>
        path.resolve(root, '../HaoEngineCpp', dir, 'hao_runner.exe')),
    ]
  : ['build-astc', 'build'].map((dir) =>
      path.resolve(root, '../HaoEngineCpp', dir, defaultRunnerName));
const hasAstcSupport = async (file) =>
  existsSync(file) && (await readFile(file)).includes(Buffer.from('Cannot read ASTC texture'));
/**
 * 默认**覆盖更新**：不清空目标目录，避免一次删除数万文件（也兼容只读/回收站受限的环境）。
 * 需要完全重建时加 `--fresh`。
 */
const fresh = args.includes('--fresh');



async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

function fail(message) {
  console.error(`[prepare-framework] ${message}`);
  process.exit(1);
}

async function copyFrameworkCore() {
  const filter = makeFrameworkFilter();
  // packages / tools / assets 逐个复制：它们各自有排除规则（assets 只留字体）
  for (const dir of ['packages', 'tools', 'assets']) {
    const from = path.join(root, dir);
    if (!existsSync(from)) fail(`缺少 ${dir}/`);
    await copyTree(from, path.join(outDir, dir), {
      filter: (rel) => filter(`${dir}/${rel}`),
      onProgress: makeProgressPrinter(dir),
    });
  }
  // packages/*/tsconfig.json 都 extends ../../tsconfig.base.json；
  // 缺了它 Vite 预览会报 "failed to resolve extends" 并整页 overlay
  for (const file of ['tsconfig.base.json', 'tsconfig.json']) {
    const from = path.join(root, file);
    if (existsSync(from)) await copyFile(from, path.join(outDir, file));
  }

  // 完整框架文档：创建项目时复制为 docs/FRAMEWORK.md（API 索引、双端差异、已知限制）
  const readme = path.join(root, 'README.md');
  if (existsSync(readme)) await copyFile(readme, path.join(outDir, 'README.md'));
}

async function copyNodeModules() {
  const from = path.join(root, 'node_modules');
  if (!existsSync(from)) fail('缺少 node_modules/，请先在仓库根执行 npm install');
  await copyTree(from, path.join(outDir, 'node_modules'), {
    filter: (rel) => {
      if (rel.startsWith('.cache') || rel.startsWith('.bin/.cache')) return false;
      if (isTargetWin) {
        if (rel.startsWith('@esbuild/darwin-') || rel.startsWith('@esbuild/.darwin-')) return false;
        if (rel.startsWith('@rollup/rollup-darwin-') || rel.startsWith('@rollup/.rollup-darwin-')) return false;
        if (rel === 'fsevents' || rel.startsWith('fsevents/')) return false;
      }
      return true;
    },
    concurrency: 24,
    onProgress: makeProgressPrinter('node_modules', 2000),
  });
  if (isTargetWin) {
    await ensureWindowsNativeModules(path.join(outDir, 'node_modules'));
  }
}

async function installNpmPackageFromCache(spec, destDir, cacheDir) {
  if (existsSync(path.join(destDir, 'package.json'))) return;
  await mkdir(cacheDir, { recursive: true });
  const safeKey = spec.replace(/[@/]/g, '_');
  const cachedDir = path.join(cacheDir, safeKey);
  if (!existsSync(path.join(cachedDir, 'package.json'))) {
    const temp = await mkdtemp(path.join(os.tmpdir(), 'haots-win-pkg-'));
    try {
      const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const packed = execFileSync(npmCmd, ['pack', spec, '--pack-destination', temp], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'inherit'],
      }).trim().split(/\r?\n/).pop();
      if (!packed) throw new Error(`npm pack 未返回压缩包文件名：${spec}`);
      await rm(cachedDir, { recursive: true, force: true });
      await mkdir(cachedDir, { recursive: true });
      execFileSync('tar', ['-xzf', path.join(temp, packed), '--strip-components=1', '-C', cachedDir], { stdio: 'inherit' });
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  await rm(destDir, { recursive: true, force: true });
  await mkdir(destDir, { recursive: true });
  await copyTree(cachedDir, destDir, { concurrency: 8 });
}

async function ensureWindowsNativeModules(targetNodeModules) {
  const cacheDir = path.join(appDir, 'resources/win-native-modules-cache');
  const esbuildPkg = JSON.parse(await readFile(path.join(root, 'node_modules/esbuild/package.json'), 'utf8'));
  const rollupPkg = JSON.parse(await readFile(path.join(root, 'node_modules/rollup/package.json'), 'utf8'));
  const packages = [
    {
      spec: `@esbuild/win32-${targetArch}@${esbuildPkg.version}`,
      dest: path.join(targetNodeModules, `@esbuild/win32-${targetArch}`),
    },
    {
      spec: `@rollup/rollup-win32-${targetArch}-msvc@${rollupPkg.version}`,
      dest: path.join(targetNodeModules, `@rollup/rollup-win32-${targetArch}-msvc`),
    },
  ];
  for (const pkg of packages) {
    console.log(`[prepare-framework] 补齐 Windows 原生依赖：${pkg.spec}`);
    await installNpmPackageFromCache(pkg.spec, pkg.dest, cacheDir);
  }
}

async function copyNativeRunner() {
  const destDir = path.join(outDir, 'native-runner');
  // 切换目标平台时清理旧平台残留运行器（避免把 macOS hao_runner 打进 Windows 包）
  await rm(path.join(destDir, isTargetWin ? 'hao_runner' : 'hao_runner.exe'), { force: true });
  const candidates = nativeRunnerArg ? [path.resolve(nativeRunnerArg)] : nativeRunnerCandidates;
  let src = '';
  for (const candidate of candidates) {
    if (await hasAstcSupport(candidate)) { src = candidate; break; }
  }
  if (!src) {
    if (nativeRunnerArg) fail('指定的 native runner 缺少 ASTC 支持，请重新编译 HaoEngineCpp');
    console.warn(`[prepare-framework] 未找到支持 ASTC 的 ${defaultRunnerName}（${targetPlatform}/${targetArch}），已跳过内置`);
    return '';
  }
  await mkdir(destDir, { recursive: true });
  const dest = path.join(destDir, path.basename(src));
  await copyFile(src, dest);
  console.log(`[prepare-framework] 已内置 native runner：${dest}`);
  return `native-runner/${path.basename(src)}`;
}

async function copyPortableRunners() {
  const srcRoot = path.join(appDir, 'resources/native-runners');
  if (!existsSync(srcRoot)) return;
  const targets = [
    ['mac-arm64', 'hao_runner'],
    ['mac-x64', 'hao_runner'],
    ['win-x64', 'hao_runner.exe'],
  ];
  let count = 0;
  for (const [key, exeName] of targets) {
    const src = path.join(srcRoot, key, exeName);
    if (!existsSync(src)) continue;
    const destDir = path.join(outDir, 'native-runners', key);
    await mkdir(destDir, { recursive: true });
    await copyFile(src, path.join(destDir, exeName));
    count += 1;
  }
  if (count > 0) {
    console.log(`[prepare-framework] 已内置桌面绿色版运行器（${count} 份）：${path.join(outDir, 'native-runners')}`);
  }
}

async function copyIosTemplate() {
  const src = path.resolve(root, '../HaoEngineCpp/platforms/ios/ios-template');
  if (
    !existsSync(path.join(src, 'Libs/HaoEngineIOS.xcframework')) &&
    !existsSync(path.join(src, 'Libs/libHaoEngineIOS.a'))
  ) {
    return '';
  }
  const dest = path.join(outDir, 'ios-template');
  await rm(dest, { recursive: true, force: true });
  await copyTree(src, dest, { concurrency: 8 });
  console.log(`[prepare-framework] 已内置 iOS 模板：${dest}`);
  return 'ios-template';
}

async function copyAndroidTemplate() {
  const src = path.resolve(root, '../HaoEngineCpp/platforms/android/android-template');
  if (!existsSync(path.join(src, 'settings.gradle')) || !existsSync(path.join(src, 'app/build.gradle'))) {
    return '';
  }
  const dest = path.join(outDir, 'android-template');
  await rm(dest, { recursive: true, force: true });
  await copyTree(src, dest, { concurrency: 8 });
  console.log(`[prepare-framework] 已内置 Android 模板：${dest}`);
  return 'android-template';
}

async function writeManifest(nativeRunnerRel = '') {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const manifest = {
    name: 'haots-framework',
    version: pkg.version ?? '0.0.0',
    builtAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: targetPlatform,
    arch: targetArch,
    projectTemplate: 'tools/project-template',
    nativeRunner: nativeRunnerRel || undefined,
    entrypoints: {
      pipeline: 'tools/asset-pipeline/pipeline.mjs',
      assetEditor: 'tools/asset-editor/server.mjs',
      buildWeb: 'tools/build-web.mjs',
      buildWeixin: 'tools/build-weixin.mjs',
      buildNative: 'tools/build-native.mjs',
      exportDesktopPortable: 'tools/export-desktop-portable.mjs',
      exportIos: 'tools/export-ios-project.mjs',
      exportAndroid: 'tools/export-android-project.mjs',
      exportWorkspace: 'tools/export-workspace.mjs',
      dev: 'tools/dev.mjs',
    },
  };
  await writeFile(path.join(outDir, 'framework.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

async function verify(manifest) {
  const required = [
    'packages/core/src/index.ts',
    'packages/backend-native/src/index.ts',
    'tools/build-native.mjs',
    'tools/asset-editor/server.mjs',
    'tools/asset-pipeline/pipeline.mjs',
    'tools/project-template/package.json',
    'assets/manifest.json',
    'tsconfig.base.json',
    'README.md',
  ];
  if (!skipNodeModules) required.push('node_modules/esbuild/package.json');

  const missing = required.filter((item) => !existsSync(path.join(outDir, item)));
  if (missing.length > 0) fail(`产物不完整，缺少：\n  - ${missing.join('\n  - ')}`);
  console.log(
    `[prepare-framework] 完成：${outDir}（框架 ${manifest.version}，平台 ${manifest.platform}/${manifest.arch}）`,
  );
}

async function main() {
  if (outDir === root || root.startsWith(`${outDir}${path.sep}`)) {
    fail(`输出目录不能是仓库根或其父目录：${outDir}`);
  }
  console.log(`[prepare-framework] 源：${root}`);
  console.log(`[prepare-framework] 目标：${outDir}`);
  if (fresh && existsSync(outDir)) {
    console.log('[prepare-framework] --fresh：清空目标目录');
    await rm(outDir, { recursive: true, force: true });
  }
  await mkdir(outDir, { recursive: true });

  await copyFrameworkCore();
  const aiDir = path.join(outDir, 'docs/ai');
  await rm(aiDir, { recursive: true, force: true });
  await mkdir(aiDir, { recursive: true });
  await copyTree(path.join(root, 'docs/ai'), aiDir);
  await copyFile(path.join(root, 'README.md'), path.join(aiDir, 'FRAMEWORK.md'));
  const apiDir = path.join(outDir, 'docs/haots-api');
  await rm(apiDir, { recursive: true, force: true });
  execFileSync(process.execPath, [path.join(root, 'tools/generate-ai-api.mjs'), apiDir], { stdio: 'inherit' });
  if (!skipNodeModules) await copyNodeModules();
  const nativeRunnerRel = await copyNativeRunner();
  await copyPortableRunners();
  await copyIosTemplate();
  await copyAndroidTemplate();

  const manifest = await writeManifest(nativeRunnerRel);
  await verify(manifest);

  // node_modules 里 @haots/* 是指向仓库 packages/* 的符号链接，
  // 在 framework 根下相对层级一致，复制后仍然可用；这里只做一次存在性提醒。
  const link = path.join(outDir, 'node_modules/@haots/core');
  if (!existsSync(link)) {
    console.warn('[prepare-framework] 提示：node_modules/@haots/core 不存在，构建脚本将用 --framework alias 兜底');
  }
}

main().catch((error) => {
  console.error(`[prepare-framework] 失败：${error?.stack ?? error}`);
  process.exit(1);
});
