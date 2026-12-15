#!/usr/bin/env node
/**
 * 导出 Android Studio 工程（基于 HaoEngineCpp C++20 + SDL2 + GLES3 + QuickJS-NG + Jolt）
 * 并可选直接调用 Gradle 生成 APK。
 *
 * 输出结构：
 *   <out>/
 *     settings.gradle / build.gradle / gradle.properties / local.properties
 *     gradlew / gradlew.bat / gradle/wrapper/
 *     app/
 *       build.gradle
 *       src/main/AndroidManifest.xml
 *       src/main/java/org/libsdl/app/*.java
 *       src/main/java/com/haoengine/HaoGameActivity.java
 *       src/main/cpp/CMakeLists.txt
 *       src/main/assets/bundle/{game.js,assets,remote}
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, chmodSync } from 'node:fs';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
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
const packageId = argValue('--package-id', 'com.haots.game').trim() || 'com.haots.game';
const minSdk = Number.parseInt(argValue('--min-sdk', '24'), 10) || 24;
const targetSdk = Number.parseInt(argValue('--target-sdk', '34'), 10) || 34;
const compileSdk = Math.max(targetSdk, 34);
const codeOnly = args.includes('--code-only');
const assetsOnly = args.includes('--assets-only');
const buildApk = args.includes('--build-apk') || args.includes('--build-apk-only');
const buildApkOnly = args.includes('--build-apk-only');
const isRelease = args.includes('--release');

const cppEngineArg = argValue('--cpp-engine', '');
const jdkArg = argValue('--jdk-dir', '');
const ndkArg = argValue('--ndk-dir', '');
const sdkArg = argValue('--sdk-dir', '');

if ((!gameDirArg && !buildApkOnly) || !outArg) {
  console.error(
    '用法: node tools/export-android-project.mjs --game-dir <目录> --out <输出目录> [--name <App名>] [--package-id <包名>] [--min-sdk 24] [--target-sdk 34] [--jdk-dir <JDK路径>] [--ndk-dir <NDK路径>] [--sdk-dir <SDK路径>] [--build-apk] [--build-apk-only]',
  );
  process.exit(2);
}

const gameDir = gameDirArg ? path.resolve(root, gameDirArg) : '';
const outDir = path.resolve(root, outArg);
const bundleDir = path.join(outDir, 'app/src/main/assets/bundle');

function findCppEngineRoot() {
  const candidates = [
    cppEngineArg ? path.resolve(cppEngineArg) : '',
    process.env.HAO_CPP_ENGINE_DIR ? path.resolve(process.env.HAO_CPP_ENGINE_DIR) : '',
  ];
  for (const base of [root, frameworkRoot, process.cwd()]) {
    let cur = path.resolve(base);
    for (let depth = 0; depth < 8; depth += 1) {
      candidates.push(path.join(cur, 'HaoEngineCpp'));
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return candidates.find((p) => p && existsSync(path.join(p, 'CMakeLists.txt')) && existsSync(path.join(p, 'apps/hao_runner/main.cpp'))) || '';
}

function findAndroidTemplate(cppEngineRoot) {
  const candidates = [
    path.join(frameworkRoot, 'android-template'),
    cppEngineRoot ? path.join(cppEngineRoot, 'platforms/android/android-template') : '',
  ];
  return (
    candidates.find(
      (p) =>
        p &&
        existsSync(path.join(p, 'settings.gradle')) &&
        existsSync(path.join(p, 'app/build.gradle')) &&
        existsSync(path.join(p, 'app/src/main/jniLibs/arm64-v8a/libmain.so')),
    ) ||
    candidates.find(
      (p) =>
        p &&
        existsSync(path.join(p, 'settings.gradle')) &&
        existsSync(path.join(p, 'app/build.gradle')),
    ) ||
    ''
  );
}

function findAndroidSdk() {
  const candidates = [
    sdkArg ? path.resolve(sdkArg) : '',
    process.env.ANDROID_HOME || '',
    process.env.ANDROID_SDK_ROOT || '',
    path.join(os.homedir(), 'Library/Android/sdk'),
    path.join(os.homedir(), 'Android/Sdk'),
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Android/Sdk') : '',
  ];
  return candidates.find((p) => p && existsSync(path.join(p, 'platforms'))) || '';
}

function findAndroidNdk(sdkDir) {
  const candidates = [
    ndkArg ? path.resolve(ndkArg) : '',
    process.env.ANDROID_NDK_HOME || '',
    process.env.ANDROID_NDK_ROOT || '',
  ];
  if (sdkDir) {
    const ndkParent = path.join(sdkDir, 'ndk');
    if (existsSync(ndkParent)) {
      const versions = readdirSync(ndkParent)
        .filter((name) => !name.startsWith('.'))
        .sort()
        .reverse();
      for (const ver of versions) {
        candidates.push(path.join(ndkParent, ver));
      }
    }
    candidates.push(path.join(sdkDir, 'ndk-bundle'));
  }
  // Unity Hub AndroidPlayer NDK 回退探测
  const unityEditorsDir = '/Applications/Unity/Hub/Editor';
  if (process.platform === 'darwin' && existsSync(unityEditorsDir)) {
    const editors = readdirSync(unityEditorsDir).sort().reverse();
    for (const ed of editors) {
      candidates.push(path.join(unityEditorsDir, ed, 'PlaybackEngines/AndroidPlayer/NDK'));
    }
  }
  return (
    candidates.find(
      (p) => p && (existsSync(path.join(p, 'source.properties')) || existsSync(path.join(p, 'ndk-build'))),
    ) || ''
  );
}

function findJdk() {
  const candidates = [];
  if (jdkArg) {
    const resolved = path.resolve(jdkArg);
    candidates.push(resolved);
    candidates.push(path.join(resolved, 'Contents/Home'));
  }
  if (process.platform === 'darwin') {
    candidates.push('/Library/Java/JavaVirtualMachines/jdk-17.jdk/Contents/Home');
    candidates.push('/Library/Java/JavaVirtualMachines/jdk-21.jdk/Contents/Home');
    candidates.push('/Applications/Android Studio.app/Contents/jbr/Contents/Home');
    const jvmDir = '/Library/Java/JavaVirtualMachines';
    if (existsSync(jvmDir)) {
      const jvms = readdirSync(jvmDir)
        .filter((d) => /17|21/i.test(d))
        .sort();
      for (const j of jvms) {
        candidates.push(path.join(jvmDir, j, 'Contents/Home'));
      }
    }
  }
  if (process.env.JAVA_HOME) {
    candidates.push(process.env.JAVA_HOME);
  }
  const javaBin = process.platform === 'win32' ? 'bin/java.exe' : 'bin/java';
  return candidates.find((p) => p && existsSync(path.join(p, javaBin))) || '';
}

function findCmakeDir(sdkDir) {
  if (sdkDir && existsSync(path.join(sdkDir, 'cmake'))) {
    const vers = readdirSync(path.join(sdkDir, 'cmake')).filter((v) => !v.startsWith('.'));
    if (vers.length > 0) return ''; // AGP 会自动发现 sdk/cmake
  }
  if (process.platform === 'darwin' && existsSync('/Applications/CMake.app/Contents/bin/cmake')) {
    return '/Applications/CMake.app/Contents';
  }
  return '';
}

function escapeGradlePropPath(p) {
  return p.replace(/\\/g, '\\\\').replace(/:/g, '\\:');
}

function escapeGroovyPath(p) {
  return p.replace(/\\/g, '/').replace(/'/g, "\\'");
}

function readNdkRevision(dir) {
  if (!dir) return '';
  const propFile = path.join(dir, 'source.properties');
  if (!existsSync(propFile)) return '';
  try {
    const content = readFileSync(propFile, 'utf8');
    const match = content.match(/^\s*Pkg\.Revision\s*=\s*(.+)\s*$/m);
    return match ? match[1].trim() : '';
  } catch {
    return '';
  }
}

function formatNdkConfigLines(dir) {
  if (!dir) return '';
  const lines = [`    ndkPath "${escapeGroovyPath(dir)}"`];
  const rev = readNdkRevision(dir);
  if (rev) lines.push(`    ndkVersion "${rev}"`);
  return lines.join('\n');
}

const t0 = Date.now();
await mkdir(outDir, { recursive: true });

const cppEngineRoot = findCppEngineRoot();
const sdkDir = findAndroidSdk();
const ndkDir = findAndroidNdk(sdkDir);
const jdkDir = findJdk();
const cmakeDir = findCmakeDir(sdkDir);

async function writeLocalProperties() {
  const lines = ['# Generated by HaoTS Studio'];
  if (sdkDir) lines.push(`sdk.dir=${escapeGradlePropPath(sdkDir)}`);
  if (cmakeDir && existsSync(path.join(outDir, 'app/src/main/cpp/CMakeLists.txt'))) {
    lines.push(`cmake.dir=${escapeGradlePropPath(cmakeDir)}`);
  }
  await writeFile(path.join(outDir, 'local.properties'), `${lines.join('\n')}\n`, 'utf8');
}

if (!buildApkOnly && !codeOnly && !assetsOnly) {
  const templateDir = findAndroidTemplate(cppEngineRoot);
  if (!templateDir) {
    console.error(
      '[android] 找不到 Android Studio 工程模板 android-template。请先运行 prepare:framework 或确认 HaoEngineCpp/platforms/android/android-template 存在。',
    );
    process.exit(1);
  }
  const hasPrebuiltSo = existsSync(path.join(templateDir, 'app/src/main/jniLibs/arm64-v8a/libmain.so'));
  if (!hasPrebuiltSo && !cppEngineRoot) {
    console.error(
      '[android] 模板缺少预编译 libmain.so，且找不到 HaoEngineCpp 源码目录。请先运行 build_android_libs.sh 或在设置页指定 HaoEngineCpp 路径。',
    );
    process.exit(1);
  }

  console.log(`[android] 复制${hasPrebuiltSo ? '预编译（免 NDK）' : ''} Android Studio 模板：${templateDir}`);
  await cp(templateDir, outDir, { recursive: true, force: true });

  const gradlewPath = path.join(outDir, 'gradlew');
  if (existsSync(gradlewPath) && process.platform !== 'win32') {
    chmodSync(gradlewPath, 0o755);
  }

  const depsCacheDir =
    cppEngineRoot && existsSync(path.join(cppEngineRoot, 'build/_deps'))
      ? path.join(cppEngineRoot, 'build/_deps')
      : '';
  const ndkConfigLine = hasPrebuiltSo ? '' : formatNdkConfigLines(ndkDir);

  const filesToPatch = [
    path.join(outDir, 'settings.gradle'),
    path.join(outDir, 'app/build.gradle'),
    path.join(outDir, 'app/src/main/res/values/strings.xml'),
  ];
  for (const file of filesToPatch) {
    if (!existsSync(file)) continue;
    const raw = await readFile(file, 'utf8');
    const patched = raw
      .replace(/__APP_NAME__/g, appName)
      .replace(/__APPLICATION_ID__/g, packageId)
      .replace(/__MIN_SDK__/g, String(minSdk))
      .replace(/__TARGET_SDK__/g, String(targetSdk))
      .replace(/__COMPILE_SDK__/g, String(compileSdk))
      .replace(/__CPP_ENGINE_DIR__/g, escapeGroovyPath(cppEngineRoot))
      .replace(/__CPP_DEPS_DIR__/g, escapeGroovyPath(depsCacheDir))
      .replace(/__NDK_CONFIG_LINE__/g, ndkConfigLine);
    await writeFile(file, patched, 'utf8');
  }

  await writeLocalProperties();
  console.log(
    `[android] 配置路径：SDK=${sdkDir || '(未配置)'} | JDK=${jdkDir || '(未配置)'}${hasPrebuiltSo ? ' | 模式=预编译 libmain.so（无需 NDK）' : ` | NDK=${ndkDir || '(未配置)'}`}`,
  );
}

if (!buildApkOnly) {
  await mkdir(bundleDir, { recursive: true });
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
}

if (buildApk) {
  const usesCmake = existsSync(path.join(outDir, 'app/src/main/cpp/CMakeLists.txt'));
  if (!jdkDir) {
    console.error('[android] 未找到可用的 JDK（推荐 JDK 17）。请在设置页配置「JDK 路径」。');
    process.exit(1);
  }
  if (!sdkDir) {
    console.error('[android] 未找到 Android SDK。请安装 Android SDK 或在设置页配置「Android SDK 路径」。');
    process.exit(1);
  }
  if (usesCmake && !ndkDir) {
    console.error('[android] 当前工程为 CMake 源码模式，未找到 Android NDK。请在设置页配置「Android NDK 路径」。');
    process.exit(1);
  }

  // 构建 APK 前确保 local.properties 为最新 SDK 路径
  await writeLocalProperties();
  if (usesCmake && ndkDir) {
    const appGradlePath = path.join(outDir, 'app/build.gradle');
    if (existsSync(appGradlePath)) {
      const curGradle = await readFile(appGradlePath, 'utf8');
      const desiredBlock = formatNdkConfigLines(ndkDir);
      const cleaned = curGradle
        .replace(/^\s*ndkPath\s+["'].*["']\s*\n?/gm, '')
        .replace(/^\s*ndkVersion\s+["'].*["']\s*\n?/gm, '');
      const nextGradle = cleaned.replace(/(compileSdk\s+\d+)/, `$1\n${desiredBlock}`);
      if (nextGradle !== curGradle) {
        await writeFile(appGradlePath, nextGradle, 'utf8');
      }
    }
  }

  const gradlew = process.platform === 'win32' ? path.join(outDir, 'gradlew.bat') : path.join(outDir, 'gradlew');
  if (!existsSync(gradlew)) {
    console.error(`[android] 找不到 Gradle Wrapper：${gradlew}`);
    process.exit(1);
  }
  if (process.platform !== 'win32') {
    chmodSync(gradlew, 0o755);
  }

  const task = isRelease ? 'assembleRelease' : 'assembleDebug';
  console.log(`[android] 开始编译 APK（${task}）...`);
  console.log(`[android] JAVA_HOME=${jdkDir}`);
  console.log(`[android] ANDROID_HOME=${sdkDir}`);
  console.log(`[android] ANDROID_NDK_HOME=${ndkDir}`);

  const env = {
    ...process.env,
    JAVA_HOME: jdkDir,
    ANDROID_HOME: sdkDir,
    ANDROID_SDK_ROOT: sdkDir,
    ANDROID_NDK_HOME: ndkDir,
    PATH: [
      path.join(jdkDir, 'bin'),
      cmakeDir ? path.join(cmakeDir, 'bin') : '',
      process.platform === 'darwin' ? '/opt/homebrew/bin' : '',
      process.platform === 'darwin' ? '/usr/local/bin' : '',
      process.env.PATH || '',
    ]
      .filter(Boolean)
      .join(path.delimiter),
  };

  execFileSync(gradlew, [task, '--no-daemon'], {
    cwd: outDir,
    env,
    stdio: 'inherit',
  });

  const builtApk = isRelease
    ? path.join(outDir, 'app/build/outputs/apk/release/app-release-unsigned.apk')
    : path.join(outDir, 'app/build/outputs/apk/debug/app-debug.apk');

  if (!existsSync(builtApk)) {
    console.error(`[android] Gradle 构建完成但未找到 APK 文件：${builtApk}`);
    process.exit(1);
  }

  const outApkName = isRelease ? `${appName}-release-unsigned.apk` : `${appName}-debug.apk`;
  const copiedApk = path.join(outDir, outApkName);
  await cp(builtApk, copiedApk, { force: true });
  console.log(`[android] APK_PATH=${copiedApk}`);
}

const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
if (buildApkOnly) {
  console.log(`[android] APK 编译完成（${elapsed}s）`);
} else if (codeOnly || assetsOnly) {
  console.log(`[android] 增量同步完成（${elapsed}s）→ ${bundleDir}`);
} else {
  console.log(`[android] Android Studio 工程导出完成（${elapsed}s）→ ${outDir}`);
}
