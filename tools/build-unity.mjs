/**
 * 把 games/<example>/src/unity/main.ts 打包成单文件 JS，
 * 输出到每个 Unity 工程的 `Assets/HaoTS/Resources/haots/<包名>.bytes`，
 * 运行时由 `Resources.Load<TextAsset>` 同步读取后交给 Puerts Eval。
 *
 * 同一份游戏代码（src/game.ts）与 Web 端完全一致，打包产物里
 * 也包含 Rapier WASM 的 base64 内核，保证双端物理同源。
 *
 * 默认会做两件事（都可以关掉，方便排查）：
 *   1. minify + 混淆标识符 + 去注释（`--no-minify` 关闭）
 *   2. AES-128-CBC + HMAC-SHA256 加密后原地覆盖 `.bytes`，明文不进工程（`--no-encrypt` 关闭）
 *      密钥的唯一真源是 unity6-bridge/Assets/HaoTS/Scripts/HaoTSBundleKey.cs
 *      明文副本会留在 .cache/unity-bundles/ 供 verify-unity.mjs 使用
 *
 * 用法（第一个位置参数就是 games/ 下的游戏名，与 `npm run dev -- <名字>` 一致）：
 *   node tools/build-unity.mjs my-game                  # 全部 Unity 工程
 *   node tools/build-unity.mjs rpg --project unity2022-bridge # 只出一个工程
 *   node tools/build-unity.mjs rpg --no-encrypt         # 出明文包（调试用）
 *   node tools/build-unity.mjs rpg --no-scene           # 只出包，不碰 Unity 场景
 *
 * 默认还会用 batchmode 调 Unity 准备同名场景（`Assets/HaoTS/Scenes/<游戏名>.unity`）：
 * 已有同名场景（例如 AirStrike.unity ↔ air-strike）就只校正 bundle 指向并加进 Build Settings，
 * 没有才新建。Unity 没开时走 batchmode；Unity 正开着时写 Library/HaoTSSceneRequest.txt，
 * 由编辑器自动消费；本机没装对应版本则留到下次打开工程。`--no-scene` 可完全跳过。
 */
import { build } from 'esbuild';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { encryptBundle } from './bundle-key.mjs';
import { EditorUnavailableError, runUnity } from './unity-batch.mjs';
import { resolveProjects, root } from './unity-projects.mjs';
import { reportStaleBundles } from './bundle-freshness.mjs';
import { makeFrameworkResolvePlugin } from './lib/esbuild-framework.mjs';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

/** 需要吃掉下一个值的 flag，不能把它的值误当成游戏名 */
const valueFlags = new Set([
  '--project',
  '--out',
  '--models',
  '--example',
  '--game-dir',
  '--framework',
  '--unity-project',
  '--resources-dir',
]);
const positionals = [];
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--') continue;
  if (valueFlags.has(arg)) {
    i++;
    continue;
  }
  if (!arg.startsWith('-')) positionals.push(arg);
}

/** 允许重复的参数（客户端可以一次更新多个导出工程） */
const allValuesOf = (name) => {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === name && i + 1 < args.length) out.push(args[i + 1]);
  }
  return out;
};

/** 打包哪个游戏：位置参数，或客户端传入的 --game-dir */
const gameDirArg = argValue('--game-dir', '');
const example = gameDirArg
  ? path.basename(path.resolve(root, gameDirArg))
  : positionals[0] || argValue('--example', '');
if (!example) {
  console.error(
    '用法：node tools/build-unity.mjs <游戏目录名|--game-dir <目录>> [--project all|…] ' +
      '[--unity-project <工程目录>] [--no-encrypt]',
  );
  console.error('例如：node tools/build-unity.mjs kungfu-stickman');
  process.exit(2);
}
const gameDir = gameDirArg ? path.resolve(root, gameDirArg) : path.join(root, 'games', example);
/** 框架根：默认就是脚本所在仓库 / 内置框架 */
const frameworkRoot = path.resolve(root, argValue('--framework', '.'));
const unityProjectDirs = allValuesOf('--unity-project').map((dir) => path.resolve(root, dir));
/** 直接指定 Resources 根（写入 <dir>/haots/<包名>.bytes），用于已导出的完整 Unity 工程 */
const resourcesDirs = allValuesOf('--resources-dir').map((dir) => path.resolve(root, dir));
/** 客户端模式：工程不在仓库 games/ 与 unity*-bridge 下，跳过依赖仓库布局的步骤 */
const clientMode = Boolean(gameDirArg) || unityProjectDirs.length > 0 || resourcesDirs.length > 0;

const defaultOut = `haots-${example}.js`;
const outName = argValue('--out', defaultOut);
/** 不带扩展名，用于 Resources 的 TextAsset 名 */
const baseName = outName.replace(/\.js$/, '');
const projects = unityProjectDirs.length > 0 ? unityProjectDirs : resolveProjects(argValue('--project', 'all'));
const projectDir = (project) => path.resolve(root, project);

// 构建期模型处理，四档（--models=asset|prefab|obj|skip，**默认 asset**）：
//   asset  —— 源 glb 直接进 Resources，Unity 用 glTFast 导入成 GameObject（**单份**，不需要启动 Unity）
//   prefab —— 调 Unity batchmode 另存真 Prefab（可自定义覆盖），代价是模型两份（Prefab + 源副本）
//   obj    —— 纯 Node 转 OBJ，只支持静态网格；没有 glTFast 的工程上当作回退
//   skip   —— 完全不处理（CI / 只改代码时用）
//
// 为什么默认 asset：`Resources.Load<GameObject>"haots/models/x"` 对「导入的 glb」和「另存的 Prefab」
// 完全等价，而 glb 还能顺带提供动画片段（子资产），不必额外复制一份源模型。
// 已有产物不比源文件旧时整段跳过，所以改代码时构建仍是秒级。
// 支持 `--models=prefab` 与 `--models prefab` 两种写法（npm run 传参时点等号最常见）
const inlineModels = args.find((arg) => arg.startsWith('--models='));
const explicitModels = inlineModels
  ? inlineModels.slice('--models='.length).trim()
  : args.includes('--models')
    ? argValue('--models', '').trim()
    : null;
/**
 * 客户端模式默认跳过模型处理：模型要在 Unity 里导入成 Prefab 才有意义，
 * 客户端只负责出代码包 + 资源；需要时仍可在仓库里显式指定 --models。
 */
const modelsMode =
  args.includes('--skip-models') || (clientMode && !explicitModels) ? 'skip' : explicitModels || 'asset';
if (clientMode && explicitModels && explicitModels !== 'skip') {
  console.warn('[models] 客户端模式不支持模型转换，已自动跳过（请在 Unity 内导入模型）');
}
const strictModels = explicitModels === 'prefab';

if (modelsMode !== 'skip') {
  // 模型体检：压缩扩展没解码器、缺贴图/UV、体积超限 —— 这些在 Unity 端会直接导入失败或白模
  const { spawnSync: lint } = await import('node:child_process');
  const result = lint(process.execPath, ['tools/models-lint.mjs'], { stdio: 'inherit', cwd: root });
  if (result.status !== 0) {
    console.error('[models] 体检未通过（见上），已中止构建；确认无误可加 --models=skip 跳过');
    process.exit(result.status ?? 1);
  }
}

if (modelsMode === 'obj') {
  const { convertModels } = await import('./gltf-to-unity-model.mjs');
  await convertModels(projects);
}

if (modelsMode === 'asset' || modelsMode === 'prefab') {
  const { spawnSync } = await import('node:child_process');
  const extra = [
    ...(modelsMode === 'prefab' ? ['--prefab'] : []),
    ...(strictModels ? ['--strict'] : []),
    ...projects.length === 1 ? ['--project', projects[0]] : [],
  ];

  const child = spawnSync(process.execPath, ['tools/models-prefab.mjs', ...extra], {
    stdio: 'inherit',
    cwd: root,
  });

  if (child.status !== 0) {
    console.error('[models] 模型处理失败；先确认工程装了 glTFast（npm run models:install）');
    process.exit(child.status ?? 1);
  }
}

/** 默认压缩 + 加密，关闭用 --no-minify / --no-encrypt */
const minify = !args.includes('--no-minify');
const encrypt = !args.includes('--no-encrypt');
/** 默认顺手准备游戏场景；--no-scene 关闭 */
const sceneCreation = !args.includes('--no-scene');

/** 明文副本（仅供冒烟测试，不进 Unity 工程）；客户端的内置框架可能只读，改放系统临时目录 */
const cacheDir = clientMode
  ? path.join(os.tmpdir(), 'haots-unity-bundles')
  : path.join(root, '.cache/unity-bundles');

/**
 * 准备游戏场景：同名场景已存在就复用（只校正 bundle 指向 / Build Settings），
 * 否则由 Unity 用 Demo 骨架新建。
 *
 * 先写 Library/HaoTSSceneRequest.txt 再尝试 batchmode：
 * - 工程正被 Unity 打开 → batchmode 会被锁挡住，但编辑器里的 HaoTSGameScene 会消费这个请求；
 * - 本机没装对应版本 → 下次打开工程时自动消费；
 * - batchmode 成功 → Node 删掉请求，避免编辑器重复执行。
 * 任何失败都只告警，不回滚已打好的包。
 */
async function ensureGameScene(project) {
  const requestDir = path.join(projectDir(project), 'Library');
  const requestFile = path.join(requestDir, 'HaoTSSceneRequest.txt');
  await mkdir(requestDir, { recursive: true });
  await writeFile(requestFile, `${example}\n${baseName}.js`, 'utf8');

  try {
    const result = await runUnity({
      project,
      method: 'HaoTS.Editor.HaoTSGameScene.EnsureBatch',
      extraArgs: ['-scene', example, '-bundle', `${baseName}.js`],
    });
    if (result.code === 0) {
      await rm(requestFile, { force: true });
      console.log(`[scene] ${project} 场景已就绪（${example} → ${baseName}.js）`);
      return;
    }
    console.warn(
      `[scene] ${project} 场景准备失败（Unity 退出码 ${result.code}）；JS 包不受影响。` +
        `请求已留在 Library/HaoTSSceneRequest.txt，Unity 打开时会自动重试。\n` +
        result.log.trim().split('\n').slice(-8).join('\n'),
    );
  } catch (error) {
    const reason = error instanceof EditorUnavailableError ? '本机没有匹配版本的 Unity' : error.message.split('\n')[0];
    console.warn(
      `[scene] ${project} 跳过 batchmode（${reason}）；` +
        '请求已写入 Library/HaoTSSceneRequest.txt，正在运行的 Unity（或下次打开）会自动建好场景。',
    );
  }
}

/** 目标：显式 --resources-dir 优先，否则按 Unity 工程目录推导 */
const targets =
  resourcesDirs.length > 0
    ? resourcesDirs.map((dir) => path.join(dir, 'haots', `${baseName}.bytes`))
    : projects.map((project) =>
        path.join(projectDir(project), 'Assets/HaoTS/Resources/haots', `${baseName}.bytes`),
      );

if (targets.length === 0) {
  console.error('[HaoTSGame] 没有输出目标：请检查 --project / --unity-project / --resources-dir');
  process.exit(2);
}

// 只打一次，写入所有目标；运行时只有 Resources.Load 这一条读取路径，不生成 StreamingAssets
const result = await build({
  entryPoints: [path.join(gameDir, 'src/unity/main.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  target: 'es2017',
  platform: 'neutral',
  // platform=neutral 时必须显式声明解析字段，否则 ESM 包的入口不会被正确选择
  mainFields: ['module', 'main'],
  logLevel: 'info',
  legalComments: 'none',
  charset: 'utf8',
  minify,
  keepNames: false,
  sourcemap: false,
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  metafile: true,
  absWorkingDir: gameDir,
  resolveExtensions: ['.ts', '.tsx', '.mjs', '.js', '.json'],
  nodePaths: [path.join(gameDir, 'node_modules'), path.join(frameworkRoot, 'node_modules')],
  plugins: [makeFrameworkResolvePlugin(frameworkRoot)],
});

const code = result.outputFiles?.[0]?.contents;
if (!code) {
  console.error('[HaoTSGame] esbuild 没有产出文件');
  process.exit(1);
}
const moduleCount = Object.keys(result.metafile.inputs).length;
const external = Object.values(result.metafile.outputs)[0]?.imports ?? [];

for (const target of targets) {
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, code);
}

console.log(`\n[HaoTSGame] ${example} 包已生成（${targets.length} 个目标）`);
for (const target of targets) console.log(`  - ${target}`);
console.log(
  `[HaoTSGame] 体积: ${(code.length / 1024 / 1024).toFixed(2)} MB` +
    `${minify ? '（已压缩）' : '（未压缩）'}，模块数: ${moduleCount}`,
);
if (external.length > 0) {
  console.log('[HaoTSGame] 外部依赖:', external.map((i) => i.path).join(', '));
}

// 明文副本给冒烟测试用；缓存目录在客户端模式下位于系统临时目录
const plain = Buffer.from(code);
await mkdir(cacheDir, { recursive: true });
await writeFile(path.join(cacheDir, outName), plain);

const sealed = encrypt ? await encryptBundle(plain) : null;
if (sealed) {
  for (const target of targets) await writeFile(target, sealed);
}

console.log(
  `[HaoTSGame] ${sealed ? `已加密（${(sealed.length / 1024 / 1024).toFixed(2)} MB）` : '明文'}：` +
    `Resources.Load<TextAsset>("haots/${baseName}")`,
);

// 场景准备依赖 Unity 编辑器与仓库布局，客户端模式下由用户在 Unity 里自行创建
if (sceneCreation && !clientMode) {
  for (const project of projects) await ensureGameScene(project);
} else if (sceneCreation && clientMode) {
  console.log('[HaoTSGame] 客户端模式：跳过 Unity 场景准备（在 Unity 里用 HaoTSGame 菜单创建）');
}

if (!clientMode) {
  // 用 --project 只打一个工程时，另一个工程里的 .bytes 会落后，这里补一句提示
  await reportStaleBundles({ onlyGames: [example] });
}
