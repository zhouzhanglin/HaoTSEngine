#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(appDir, '../..');
const tauriBin = resolve(appDir, 'node_modules/.bin', process.platform === 'win32' ? 'tauri.cmd' : 'tauri');

// 若外置交叉编译目录存在（如 /Volumes/zzl_mac/Rust/win-cross），自动注入 PATH 与 XWIN_CACHE_DIR
const winCrossRoot =
  process.env.HAOTS_WIN_CROSS_DIR ||
  process.env.HAO2D_WIN_CROSS_DIR ||
  resolve(repoRoot, '..', 'win-cross');
const extraBins = [
  resolve(winCrossRoot, 'tools/bin'),
  resolve(winCrossRoot, 'llvm/bin'),
].filter((dir) => existsSync(dir));
const pathSep = process.platform === 'win32' ? ';' : ':';
const currentPath = process.env.PATH || '';
const prependBins = extraBins.filter((dir) => !currentPath.split(pathSep).includes(dir));
if (prependBins.length > 0) {
  process.env.PATH = `${prependBins.join(pathSep)}${pathSep}${currentPath}`;
}
if (!process.env.XWIN_CACHE_DIR && existsSync(resolve(winCrossRoot, 'xwin-cache'))) {
  process.env.XWIN_CACHE_DIR = resolve(winCrossRoot, 'xwin-cache');
}

function run(command, args, extraEnv = {}) {
  const result = spawnSync(command, args, {
    cwd: appDir,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
  if (result.error) {
    console.error(`执行失败：${command} ${args.join(' ')}\n${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function commandExists(command) {
  const check = process.platform === 'win32' ? 'where' : 'which';
  return spawnSync(check, [command], { stdio: 'ignore' }).status === 0;
}

function hasRustTarget(target) {
  const result = spawnSync('rustup', ['target', 'list', '--installed'], { encoding: 'utf8' });
  if (result.status !== 0) return false;
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .includes(target);
}

function checkMacPrerequisites() {
  if (process.platform !== 'darwin') {
    console.error('错误：macOS 安装包（.app / .dmg）必须在 macOS 环境下构建。');
    process.exit(1);
  }
}

function checkWinPrerequisites() {
  if (process.platform === 'win32') return;
  const winTarget = 'x86_64-pc-windows-msvc';
  const missing = [];
  if (!hasRustTarget(winTarget)) missing.push(`Rust 目标 ${winTarget}（执行：rustup target add ${winTarget}）`);
  if (!commandExists('cargo-xwin')) missing.push('cargo-xwin（执行：cargo install cargo-xwin 或配置 win-cross PATH）');
  if (!commandExists('makensis')) {
    missing.push(
      process.platform === 'darwin'
        ? 'NSIS（执行：brew install nsis llvm）'
        : 'NSIS（请安装 makensis 与 lld / llvm）',
    );
  }
  if (missing.length > 0) {
    console.error('错误：在非 Windows 系统交叉打包 Windows 安装包缺少以下依赖：');
    for (const item of missing) console.error(`  - ${item}`);
    process.exit(1);
  }
}

function packageMac(extraArgs) {
  const hasBundles = extraArgs.some((arg) => arg === '--bundles' || arg === '-b');
  const args = ['build', ...(hasBundles ? [] : ['--bundles', 'app,dmg']), ...extraArgs];
  run(tauriBin, args, {
    HAOTS_TARGET_PLATFORM: 'darwin',
    HAOTS_TARGET_ARCH: process.arch,
  });
}

function packageWin(extraArgs) {
  const hasBundles = extraArgs.some((arg) => arg === '--bundles' || arg === '-b');
  const targetEnv = {
    HAOTS_TARGET_PLATFORM: 'win32',
    HAOTS_TARGET_ARCH: 'x64',
  };

  if (process.platform === 'win32') {
    const args = ['build', ...(hasBundles ? [] : ['--bundles', 'nsis,msi']), ...extraArgs];
    run(tauriBin, args, targetEnv);
    return;
  }

  const winTarget = 'x86_64-pc-windows-msvc';
  const hasTarget = extraArgs.some((arg) => arg === '--target' || arg === '-t');
  const hasRunner = extraArgs.some((arg) => arg === '--runner' || arg === '-r');
  const args = [
    'build',
    ...(hasRunner ? [] : ['--runner', 'cargo-xwin']),
    ...(hasTarget ? [] : ['--target', winTarget]),
    ...(hasBundles ? [] : ['--bundles', 'nsis']),
    ...extraArgs,
  ];
  run(tauriBin, args, targetEnv);
}

const [target, ...extraArgs] = process.argv.slice(2);
if (target !== 'mac' && target !== 'win' && target !== 'all') {
  console.error('用法：node scripts/package-app.mjs <all|mac|win> [tauri build 参数...]');
  process.exit(1);
}

if (target === 'mac' || target === 'all') checkMacPrerequisites();
if (target === 'win' || target === 'all') checkWinPrerequisites();

if (target === 'mac') {
  packageMac(extraArgs);
} else if (target === 'win') {
  packageWin(extraArgs);
} else {
  packageMac(extraArgs);
  packageWin(extraArgs);
}
