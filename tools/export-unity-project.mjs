#!/usr/bin/env node
/**
 * 导出一个**完整可打开**的 Unity 工程（客户端「导出 Unity 工程」的后端）。
 *
 *   node tools/export-unity-project.mjs \
 *     --variant unity6 \
 *     --out <输出目录>/MyGame6 \
 *     --resources <项目导出的 Resources> \
 *     --bundle <haots-game.bytes> \
 *     --framework <内置框架目录>
 *
 * 内容 = 框架里的 Unity 模板 + 共享 Puerts（Packages/core + Packages/v8）+ 项目资源。
 * 模板本身已排除 Library/Temp/Scenes/Resources 等生成物（见 tools/lib/framework-files.mjs）。
 *
 * 默认不覆盖已存在的输出目录；客户端会在确认后传 `--force`。
 */
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyTree, makeProgressPrinter } from './lib/copy-tree.mjs';
import { makeUnityTemplateFilter } from './lib/framework-files.mjs';
import { installDefaultUnityScene } from './lib/unity-scene.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const valueOf = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const flags = new Set(args.filter((arg) => arg.startsWith('--')));

const framework = path.resolve(root, valueOf('--framework', '.'));
const variant = valueOf('--variant', 'unity6');
const outDir = valueOf('--out', '');
const resourcesDir = valueOf('--resources', '');
const bundleFile = valueOf('--bundle', '');
const bundleName = valueOf('--bundle-name', 'haots-game.js');
const sceneName = valueOf('--scene-name', 'HaoTSGame');
const projectName = valueOf('--name', '');
const force = flags.has('--force');

function fail(message) {
  console.error(`[unity-export] ${message}`);
  process.exit(1);
}

function expand(dir) {
  return path.resolve(framework, dir);
}

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

/** 修改 ProjectSettings 里的 productName（Unity 工程显示名） */
async function renameProduct(projectDir, name) {
  if (!name) return;
  const file = path.join(projectDir, 'ProjectSettings/ProjectSettings.asset');
  if (!existsSync(file)) return;
  const text = await readFile(file, 'utf8');
  const next = text.replace(/^(\s*productName:\s*).*$/m, `$1${name}`);
  if (next !== text) {
    await writeFile(file, next, 'utf8');
    console.log(`[unity-export] projectName → ${name}`);
  }
}

async function main() {
  if (!outDir) fail('缺少 --out <输出目录>');
  if (!['unity2022', 'unity6'].includes(variant)) fail(`--variant 只能是 unity2022 或 unity6，收到：${variant}`);

  const templateDir = expand(`unity-templates/${variant}`);
  if (!existsSync(path.join(templateDir, 'ProjectSettings/ProjectVersion.txt'))) {
    fail(`找不到 Unity ${variant} 模板：${templateDir}（内置框架不完整）`);
  }
  const puertsCore = expand('puerts-shared/core');
  const puertsV8 = expand('puerts-shared/v8');
  for (const dir of [puertsCore, puertsV8]) {
    if (!existsSync(path.join(dir, 'package.json'))) {
      fail(`缺少共享 Puerts：${dir}（内置框架不完整）`);
    }
  }

  const out = path.resolve(outDir);
  if (await exists(out)) {
    if (!force) fail(`输出目录已存在：${out}（加 --force 覆盖）`);
    await rm(out, { recursive: true, force: true });
  }
  await mkdir(out, { recursive: true });

  console.log(`[unity-export] 复制 Unity ${variant} 工程模板 → ${out}`);
  await copyTree(templateDir, out, {
    filter: makeUnityTemplateFilter(),
    concurrency: 24,
    onProgress: makeProgressPrinter('unity', 2000),
  });

  console.log('[unity-export] 补齐共享 Puerts（core + v8）');
  for (const [name, source] of [
    ['core', puertsCore],
    ['v8', puertsV8],
  ]) {
    await copyTree(source, path.join(out, 'Packages', name), {
      concurrency: 24,
      onProgress: makeProgressPrinter(`puerts/${name}`, 500),
    });
  }

  // 默认场景 + PanelSettings + Build Settings：打开工程直接能 Play
  const scenePath = await installDefaultUnityScene(out, {
    framework,
    bundleName,
    sceneName,
  });
  console.log(
    scenePath
      ? `[unity-export] 默认场景 → ${scenePath}（bundle: ${bundleName}）`
      : '[unity-export] 未找到默认场景模板，跳过场景生成',
  );

  if (resourcesDir) {
    const resources = path.resolve(resourcesDir);
    const target = path.join(out, 'Assets/HaoTS/Resources');
    if (path.resolve(resources) !== path.resolve(target)) {
      if (existsSync(path.join(resources, 'haots'))) {
        console.log('[unity-export] 写入项目资源 → Assets/HaoTS/Resources/haots');
        await copyTree(path.join(resources, 'haots'), path.join(target, 'haots'), {
          concurrency: 16,
          onProgress: makeProgressPrinter('assets', 500),
        });
      } else if (existsSync(resources)) {
        await copyTree(resources, target, { concurrency: 16 });
      }
    }
  }

  if (bundleFile) {
    const bundle = path.resolve(bundleFile);
    if (!existsSync(bundle)) fail(`JS 包不存在：${bundle}`);
    const target = path.join(out, 'Assets/HaoTS/Resources/haots', path.basename(bundle));
    await mkdir(path.dirname(target), { recursive: true });
    if (path.resolve(target) !== bundle) {
      await copyFile(bundle, target);
      console.log(`[unity-export] JS 包 → ${path.relative(out, target)}`);
    }
  }

  await renameProduct(out, projectName || path.basename(out));

  console.log(`[unity-export] 完成：${out}`);
  console.log('[unity-export] 用 Unity 打开该目录即可（首次导入会生成 Library）');
}

main().catch((error) => {
  console.error(`[unity-export] 失败：${error?.stack ?? error}`);
  process.exit(1);
});
