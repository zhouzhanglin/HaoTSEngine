#!/usr/bin/env node
/**
 * 导出桌面绿色版（免安装、双击即可直接运行）：
 * - Windows 绿色版：<out>/<AppName>.exe + <out>/bundle/{game.js, assets/...}
 * - macOS 绿色版：<out>/<AppName>.app（Contents/MacOS/<AppName> + Contents/Resources/bundle/...）
 *
 * hao_runner 无参数启动时会通过 SDL_GetBasePath() 自动查找相邻（或 .app/Contents/Resources）的 bundle/game.js。
 *
 * 用法：
 *   node tools/export-desktop-portable.mjs --platform windows --game-dir <dir> --out <out> [--name MyGame]
 *   node tools/export-desktop-portable.mjs --platform macos --game-dir <dir> --out <out> [--name MyGame] [--arch universal|arm64|x64] [--bundle-id com.haots.game]
 *   node tools/export-desktop-portable.mjs --platform windows|macos --game-dir <dir> --out <out> --assets-only|--code-only
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultFramework = path.resolve(scriptDir, '..');

const args = process.argv.slice(2);
const valueOf = (flag, fallback = '') => {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const platform = valueOf('--platform', '').toLowerCase();
const gameDirArg = valueOf('--game-dir', '');
const outArg = valueOf('--out', '');
const framework = path.resolve(valueOf('--framework', defaultFramework));
const rawName = valueOf('--name', '') || (outArg ? path.basename(outArg) : 'HaoGame');
const archArg = valueOf('--arch', platform === 'macos' ? 'universal' : 'x64').toLowerCase();
const bundleIdArg = valueOf('--bundle-id', '');
const cppEngineArg = valueOf('--cpp-engine', '');
const assetsOnly = args.includes('--assets-only');
const codeOnly = args.includes('--code-only');

function fail(message) {
  console.error(`[export-desktop-portable] ${message}`);
  process.exit(1);
}

if (platform !== 'windows' && platform !== 'macos') {
  fail('缺少或非法的 --platform（支持 windows | macos）');
}
if (!gameDirArg) fail('缺少 --game-dir');
if (!outArg) fail('缺少 --out');

const gameDir = path.resolve(gameDirArg);
const outDir = path.resolve(outArg);
const appName = rawName.trim().replace(/[\\/:*?"<>|]/g, '_') || 'HaoGame';
const bundleId =
  bundleIdArg.trim() ||
  `com.haots.${appName.toLowerCase().replace(/[^a-z0-9-]/g, '') || 'game'}`;

function runNode(scriptPath, scriptArgs) {
  const result = spawnSync(process.execPath, [scriptPath, ...scriptArgs], {
    cwd: framework,
    stdio: 'inherit',
  });
  if (result.error) fail(`执行 ${path.basename(scriptPath)} 失败：${result.error.message}`);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function commandExists(cmd) {
  const check = process.platform === 'win32' ? 'where' : 'which';
  return spawnSync(check, [cmd], { stdio: 'ignore' }).status === 0;
}

function candidateCppDirs() {
  const list = [];
  if (cppEngineArg) list.push(path.resolve(cppEngineArg));
  list.push(
    path.resolve(framework, '../HaoEngineCpp'),
    path.resolve(framework, '../../HaoEngineCpp'),
    path.resolve(framework, '../../../../HaoEngineCpp'),
    path.resolve(defaultFramework, '../HaoEngineCpp'),
  );
  return [...new Set(list)];
}

function findRunner(key, exeName) {
  const candidates = [
    path.join(framework, 'native-runners', key, exeName),
    path.resolve(framework, '../native-runners', key, exeName),
    path.join(defaultFramework, 'apps/desktop/resources/native-runners', key, exeName),
  ];

  // 单平台内置 runner 兜底（仅当平台匹配时）
  const hostKey =
    process.platform === 'darwin'
      ? `mac-${process.arch}`
      : process.platform === 'win32'
        ? `win-${process.arch}`
        : `linux-${process.arch}`;
  if (key === hostKey) {
    candidates.push(path.join(framework, 'native-runner', exeName));
  }

  for (const cppDir of candidateCppDirs()) {
    if (key === 'win-x64') {
      candidates.push(
        path.join(cppDir, 'build-win-x64', exeName),
        path.join(cppDir, 'build-win-x64/Release', exeName),
        path.join(cppDir, 'build-win', exeName),
        path.join(cppDir, 'build/Release', exeName),
      );
    } else if (key === 'mac-arm64') {
      candidates.push(
        path.join(cppDir, 'build-astc', exeName),
        path.join(cppDir, 'build-mac-arm64', exeName),
        ...(process.platform === 'darwin' && process.arch === 'arm64' ? [path.join(cppDir, 'build', exeName)] : []),
      );
    } else if (key === 'mac-x64') {
      candidates.push(
        path.join(cppDir, 'build-mac-x64', exeName),
        ...(process.platform === 'darwin' && process.arch === 'x64' ? [path.join(cppDir, 'build', exeName)] : []),
      );
    }
  }

  for (const file of candidates) {
    if (existsSync(file)) return file;
  }
  return '';
}

async function resolveExistingMacAppDir() {
  const preferred = path.join(outDir, `${appName}.app`);
  if (existsSync(preferred)) return preferred;
  if (existsSync(outDir)) {
    const entries = await readdir(outDir);
    const appEntry = entries.find((entry) => entry.endsWith('.app'));
    if (appEntry) return path.join(outDir, appEntry);
  }
  return preferred;
}

async function resolveExistingBundleDir() {
  if (platform === 'windows') {
    return path.join(outDir, 'bundle');
  }
  return path.join(await resolveExistingMacAppDir(), 'Contents/Resources/bundle');
}

function adHocSignMacApp(appDir) {
  if (process.platform !== 'darwin' || !commandExists('codesign') || !existsSync(appDir)) return;
  const sign = spawnSync('codesign', ['--force', '--deep', '--sign', '-', appDir], { stdio: 'inherit' });
  if (sign.status !== 0) {
    console.warn('[export-macos] 提示：ad-hoc codesign 未成功，若 Apple Silicon 提示签名问题可手动执行 codesign -s -');
  }
}

function buildNativeBundle(bundleDir) {
  const buildNativeScript = path.join(framework, 'tools/build-native.mjs');
  const buildArgs = ['--game-dir', gameDir, '--out', bundleDir, '--framework', framework];
  if (assetsOnly) buildArgs.push('--assets-only');
  if (codeOnly) buildArgs.push('--code-only');
  runNode(buildNativeScript, buildArgs);
}

function escapeXml(value) {
  return String(value).replace(/[<>&"']/g, (ch) => ({
    '<': '&lt;',
    '>': '&gt;',
    '&': '&amp;',
    '"': '&quot;',
    "'": '&apos;',
  }[ch]));
}

function createInfoPlist(displayName, execName, identifier) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>${escapeXml(displayName)}</string>
  <key>CFBundleExecutable</key>
  <string>${escapeXml(execName)}</string>
  <key>CFBundleIdentifier</key>
  <string>${escapeXml(identifier)}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${escapeXml(displayName)}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
}

async function exportWindows() {
  const runner = findRunner('win-x64', 'hao_runner.exe');
  if (!runner) {
    fail(
      '找不到 Windows 原生运行器 hao_runner.exe。\n' +
        '请在 HaoEngineCpp 中执行 `node tools/build-win-x64.mjs --sync` 生成并同步 win-x64/hao_runner.exe。',
    );
  }
  await mkdir(outDir, { recursive: true });
  const exePath = path.join(outDir, `${appName}.exe`);
  const bundleDir = path.join(outDir, 'bundle');

  console.log(`[export-windows] 使用运行器：${runner}`);
  await copyFile(runner, exePath);
  buildNativeBundle(bundleDir);
  console.log(`[export-windows] Windows 绿色版导出完成：${exePath}`);
}

async function exportMacos() {
  const arm64Runner = findRunner('mac-arm64', 'hao_runner');
  const x64Runner = findRunner('mac-x64', 'hao_runner');

  let mode = archArg;
  if (mode !== 'arm64' && mode !== 'x64' && mode !== 'universal') mode = 'universal';

  const appDir = path.join(outDir, `${appName}.app`);
  const contentsDir = path.join(appDir, 'Contents');
  const macosDir = path.join(contentsDir, 'MacOS');
  const resourcesDir = path.join(contentsDir, 'Resources');
  const bundleDir = path.join(resourcesDir, 'bundle');
  const execPath = path.join(macosDir, appName);

  await mkdir(macosDir, { recursive: true });
  await mkdir(resourcesDir, { recursive: true });

  let actualArch = mode;
  if (mode === 'universal') {
    if (arm64Runner && x64Runner && commandExists('lipo')) {
      console.log(`[export-macos] 合并 Universal 二进制：arm64 + x64`);
      const lipo = spawnSync('lipo', ['-create', arm64Runner, x64Runner, '-output', execPath], { stdio: 'inherit' });
      if (lipo.status !== 0) fail('lipo 合并 Universal 二进制失败');
    } else if (arm64Runner) {
      actualArch = 'arm64';
      console.log(`[export-macos] 仅找到 arm64 运行器（${arm64Runner}），导出 arm64 版本`);
      await copyFile(arm64Runner, execPath);
    } else if (x64Runner) {
      actualArch = 'x64';
      console.log(`[export-macos] 仅找到 x64 运行器（${x64Runner}），导出 x64 版本`);
      await copyFile(x64Runner, execPath);
    } else {
      fail('找不到 macOS 原生运行器 hao_runner，请先编译 HaoEngineCpp 并同步到 apps/desktop/resources/native-runners/');
    }
  } else if (mode === 'arm64') {
    if (!arm64Runner) fail('找不到 mac-arm64 原生运行器 hao_runner');
    console.log(`[export-macos] 使用 arm64 运行器：${arm64Runner}`);
    await copyFile(arm64Runner, execPath);
  } else {
    if (!x64Runner) fail('找不到 mac-x64 原生运行器 hao_runner');
    console.log(`[export-macos] 使用 x64 运行器：${x64Runner}`);
    await copyFile(x64Runner, execPath);
  }

  await chmod(execPath, 0o755);
  await writeFile(path.join(contentsDir, 'Info.plist'), createInfoPlist(appName, appName, bundleId), 'utf8');

  buildNativeBundle(bundleDir);
  adHocSignMacApp(appDir);

  console.log(`[export-macos] macOS 绿色版导出完成（${actualArch}）：${appDir}`);
}

async function main() {
  if (assetsOnly || codeOnly) {
    const bundleDir = await resolveExistingBundleDir();
    if (!existsSync(bundleDir)) {
      await mkdir(bundleDir, { recursive: true });
    }
    buildNativeBundle(bundleDir);
    if (platform === 'macos') {
      adHocSignMacApp(await resolveExistingMacAppDir());
    }
    return;
  }

  if (platform === 'windows') {
    await exportWindows();
  } else {
    await exportMacos();
  }
}

main().catch((error) => {
  console.error(`[export-desktop-portable] 失败：${error?.stack ?? error}`);
  process.exit(1);
});
