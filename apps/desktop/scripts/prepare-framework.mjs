#!/usr/bin/env node
/**
 * 组装 Electron 客户端内置的框架目录（`apps/desktop/resources/framework`）。
 *
 * 输出布局：
 *
 *   framework/
 *     framework.json              # 版本、平台、模板与共享库位置
 *     packages/                   # @haots/core 等源码
 *     tools/                      # 全部构建 / 资产脚本（含 project-template）
 *     node_modules/               # 构建与预览依赖（esbuild / vite / three …）
 *     assets/fonts + manifest.json
 *     weixin/                     # 微信工程模板（不含构建产物）
 *     unity-templates/unity2022/  # Unity 工程（不含 Packages/core、Packages/v8）
 *     unity-templates/unity6/
 *     puerts-shared/core/         # 两个 Unity 工程共用的 Puerts 核心包
 *     puerts-shared/v8/           # V8 后端（iOS jitless / Android / 桌面）
 *
 * 用法：
 *   node apps/desktop/scripts/prepare-framework.mjs
 *   node apps/desktop/scripts/prepare-framework.mjs --skip-unity          # 调试：只复制代码与工具
 *   node apps/desktop/scripts/prepare-framework.mjs --skip-node-modules   # 依赖由外部提供
 *   node apps/desktop/scripts/prepare-framework.mjs --out /tmp/framework
 */
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyTree, makeProgressPrinter } from '../../../tools/lib/copy-tree.mjs';
import {
  makeFrameworkFilter,
  makeUnityTemplateFilter,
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
const skipUnity = args.includes('--skip-unity');
const skipNodeModules = args.includes('--skip-node-modules');
const nativeRunnerArg = valueOf('--native-runner', '');
const defaultRunnerName = process.platform === 'win32' ? 'hao_runner.exe' : 'hao_runner';
const defaultNativeRunner = path.resolve(root, '../HaoEngineCpp/build', defaultRunnerName);
/**
 * 默认**覆盖更新**：不清空目标目录，避免一次删除数万文件（也兼容只读/回收站受限的环境）。
 * 需要完全重建时加 `--fresh`。
 */
const fresh = args.includes('--fresh');

const UNITY_TEMPLATES = [
  { variant: 'unity6', project: 'unity6-bridge' },
  { variant: 'unity2022', project: 'unity2022-bridge' },
];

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
  for (const dir of ['packages', 'tools', 'assets', 'weixin']) {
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
    filter: (rel) => !rel.startsWith('.cache') && !rel.startsWith('.bin/.cache'),
    concurrency: 24,
    onProgress: makeProgressPrinter('node_modules', 2000),
  });
}

async function copyUnityTemplates() {
  const unityFilter = makeUnityTemplateFilter();
  for (const { variant, project } of UNITY_TEMPLATES) {
    const from = path.join(root, project);
    if (!existsSync(from)) fail(`缺少 ${project}/（Unity ${variant} 模板）`);
    const dest = path.join(outDir, 'unity-templates', variant);
    await copyTree(from, dest, {
      filter: unityFilter,
      concurrency: 24,
      onProgress: makeProgressPrinter(`unity/${variant}`, 2000),
    });
  }
  // 共享 Puerts：两个工程内容一致，只从源工程取一份
  const source = path.join(root, 'unity6-bridge', 'Packages');
  for (const pkg of ['core', 'v8']) {
    const from = path.join(source, pkg);
    if (!existsSync(from)) {
      fail(`缺少 unity6-bridge/Packages/${pkg}/，请先执行 npm run install:puerts`);
    }
    await copyTree(from, path.join(outDir, 'puerts-shared', pkg), {
      concurrency: 24,
      onProgress: makeProgressPrinter(`puerts/${pkg}`, 500),
    });
  }
}

async function copyNativeRunner() {
  const src = nativeRunnerArg ? path.resolve(nativeRunnerArg) : defaultNativeRunner;
  if (!existsSync(src)) return '';
  const destDir = path.join(outDir, 'native-runner');
  await mkdir(destDir, { recursive: true });
  const dest = path.join(destDir, path.basename(src));
  await copyFile(src, dest);
  console.log(`[prepare-framework] 已内置 native runner：${dest}`);
  return `native-runner/${path.basename(src)}`;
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
    platform: process.platform,
    arch: process.arch,
    unityTemplates: Object.fromEntries(
      UNITY_TEMPLATES.map(({ variant }) => [variant, `unity-templates/${variant}`]),
    ),
    puertsShared: 'puerts-shared',
    projectTemplate: 'tools/project-template',
    nativeRunner: nativeRunnerRel || undefined,
    entrypoints: {
      pipeline: 'tools/asset-pipeline/pipeline.mjs',
      assetEditor: 'tools/asset-editor/server.mjs',
      buildWeb: 'tools/build-web.mjs',
      buildWeixin: 'tools/build-weixin.mjs',
      buildUnity: 'tools/build-unity.mjs',
      buildNative: 'tools/build-native.mjs',
      exportIos: 'tools/export-ios-project.mjs',
      exportAndroid: 'tools/export-android-project.mjs',
      exportUnity: 'tools/export-unity-project.mjs',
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
  if (!skipUnity) {
    required.push('puerts-shared/core/package.json', 'puerts-shared/v8/package.json');
    for (const { variant } of UNITY_TEMPLATES) {
      required.push(`unity-templates/${variant}/ProjectSettings/ProjectVersion.txt`);
    }
  }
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
  if (!skipNodeModules) await copyNodeModules();
  if (!skipUnity) await copyUnityTemplates();
  const nativeRunnerRel = await copyNativeRunner();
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
