#!/usr/bin/env node
/**
 * 把「内置框架 + 当前项目」导出成一个可以独立运行的完整工作区。
 *
 *   node tools/export-workspace.mjs \
 *     --project <项目目录> \
 *     --out <输出目录> \
 *     --framework <内置框架目录> \
 *     [--skip-node-modules] [--force]
 *
 * 产物结构（与框架仓库一致，解压即可 npm install / npm run dev）：
 *
 *   <out>/
 *     packages/ tools/ node_modules/
 *     assets/                 # 框架字体 + 项目独立资源（项目 manifest 覆盖）
 *     weixin/
 *     games/<slug>/           # 项目的 game 目录
 *     unity6-bridge/          # 由 unity-templates/unity6 改名而来 + 共享 Puerts
 *     unity2022-bridge/
 *     package.json            # 生成的最小脚本集
 */
import { existsSync } from 'node:fs';
import { copyFile, mkdir, rm, stat, writeFile } from 'node:fs/promises';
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
const projectDir = valueOf('--project', '');
const outArg = valueOf('--out', '');
const force = flags.has('--force');
const skipNodeModules = flags.has('--skip-node-modules');

function fail(message) {
  console.error(`[workspace-export] ${message}`);
  process.exit(1);
}

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

const WORKSPACE_PACKAGE = {
  name: 'haots-workspace',
  version: '0.1.0',
  private: true,
  type: 'module',
  description: 'HaoTSGame 工作区（由 HaoTS Studio 导出）',
  workspaces: ['packages/*', 'games/*'],
  scripts: {
    assets: 'node tools/asset-pipeline/pipeline.mjs',
    'edit:assets': 'node tools/asset-editor/server.mjs',
    dev: 'node tools/dev.mjs',
    'build:web': 'node tools/build-web.mjs',
    'build:weixin': 'node tools/build-weixin.mjs',
    'build:unity': 'node tools/build-unity.mjs',
    typecheck: 'tsc -p tsconfig.json --noEmit',
  },
  devDependencies: {
    esbuild: '^0.24.0',
    typescript: '^5.6.3',
    vite: '^5.4.0',
    vitest: '^2.1.4',
  },
};

async function main() {
  if (!projectDir) fail('缺少 --project <项目目录>');
  if (!outArg) fail('缺少 --out <输出目录>');
  const project = path.resolve(projectDir);
  if (!existsSync(path.join(project, 'game'))) fail(`${project} 不是有效项目（缺少 game/）`);

  const out = path.resolve(outArg);
  if (await exists(out)) {
    if (!force) fail(`输出目录已存在：${out}（加 --force 覆盖）`);
    await rm(out, { recursive: true, force: true });
  }
  await mkdir(out, { recursive: true });

  for (const dir of ['packages', 'tools', 'assets', 'weixin']) {
    const from = path.join(framework, dir);
    if (!existsSync(from)) fail(`内置框架缺少 ${dir}/`);
    console.log(`[workspace-export] ${dir}/`);
    await copyTree(from, path.join(out, dir), {
      onProgress: makeProgressPrinter(dir, 2000),
    });
  }

  if (!skipNodeModules) {
    const modules = path.join(framework, 'node_modules');
    if (existsSync(modules)) {
      console.log('[workspace-export] node_modules/（保留符号链接）');
      await copyTree(modules, path.join(out, 'node_modules'), {
        concurrency: 24,
        onProgress: makeProgressPrinter('node_modules', 2000),
      });
    }
  }

  // packages/*/tsconfig.json extends ../../tsconfig.base.json：Vite 预览与 typecheck 都需要
  for (const file of ['tsconfig.base.json', 'tsconfig.json']) {
    const from = path.join(framework, file);
    if (existsSync(from)) await copyFile(from, path.join(out, file));
  }

  // 项目根文档与配置覆盖框架生成的版本（README/AGENTS/根 package.json 是项目自己的）
  for (const file of ['README.md', 'AGENTS.md', '.gitignore', 'package.json']) {
    const from = path.join(project, file);
    if (existsSync(from)) await copyFile(from, path.join(out, file));
  }

  // 项目独立资源覆盖框架 fonts/manifest
  console.log('[workspace-export] 项目资源');
  await copyTree(path.join(project, 'assets'), path.join(out, 'assets'), {
    onProgress: makeProgressPrinter('assets', 500),
  });

  // 游戏代码 → games/<slug>（兼容早期项目布局 game/）
  const slug = path.basename(project);
  const sourceGame = existsSync(path.join(project, 'games', slug))
    ? path.join(project, 'games', slug)
    : path.join(project, 'game');
  if (!existsSync(sourceGame)) fail(`${project} 缺少 games/${slug}/ 或 game/`);
  console.log(`[workspace-export] games/${slug}`);
  await copyTree(sourceGame, path.join(out, 'games', slug), {
    onProgress: makeProgressPrinter(`games/${slug}`, 500),
  });

  // Unity 模板 → 仓库约定的 unity*-bridge，并补共享 Puerts
  const unityFilter = makeUnityTemplateFilter();
  for (const variant of ['unity6', 'unity2022']) {
    const from = path.join(framework, 'unity-templates', variant);
    const to = path.join(out, `${variant}-bridge`);
    if (!existsSync(path.join(from, 'ProjectSettings/ProjectVersion.txt'))) {
      console.warn(`[workspace-export] 跳过 ${variant}：模板不存在`);
      continue;
    }
    console.log(`[workspace-export] ${variant}-bridge/`);
    await copyTree(from, to, {
      filter: unityFilter,
      concurrency: 24,
      onProgress: makeProgressPrinter(variant, 2000),
    });
    for (const pkg of ['core', 'v8']) {
      const source = path.join(framework, 'puerts-shared', pkg);
      if (!existsSync(source)) {
        console.warn(`[workspace-export] 缺少 puerts-shared/${pkg}，${variant}-bridge 需要手动补 Puerts`);
        continue;
      }
      await copyTree(source, path.join(to, 'Packages', pkg), {
        concurrency: 24,
        onProgress: makeProgressPrinter(`${variant}/${pkg}`, 500),
      });
    }

    // 默认场景：工作区里 build:unity 生成的包名是 haots-<slug>.js，场景名同样是 slug
    await installDefaultUnityScene(to, {
      framework,
      bundleName: `haots-${slug}.js`,
      sceneName: slug,
    });
  }

  await writeFile(path.join(out, 'package.json'), `${JSON.stringify(WORKSPACE_PACKAGE, null, 2)}\n`, 'utf8');
  const readme = [
    '# HaoTSGame 工作区',
    '',
    '由 HaoTS Studio「导出完整工作区」生成。',
    '',
    '```bash',
    'npm install        # 安装框架依赖（node_modules 已随包复制时可跳过）',
    'npm run dev        # 启动 games/ 下的游戏',
    'npm run edit:assets',
    '```',
    '',
    `游戏：games/${slug}/`,
  ].join('\n');
  await writeFile(path.join(out, 'README.md'), `${readme}\n`, 'utf8');

  console.log(`[workspace-export] 完成：${out}`);
}

main().catch((error) => {
  console.error(`[workspace-export] 失败：${error?.stack ?? error}`);
  process.exit(1);
});
