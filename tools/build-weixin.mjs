/**
 * 把 `games/<游戏>/src/weixin/main.ts` 打包成微信小游戏工程（对标 `build-unity.mjs`）。
 *
 * 产物布局（默认 `dist/weixin/<游戏>/`，可直接用微信开发者工具「导入项目」打开）：
 *
 *   dist/weixin/<游戏>/
 *     game.js             主包：游戏 + three 渲染件（**不含 Rapier**）
 *     game.json           生成物：竖屏、分包声明
 *     project.config.json 生成物：appid / compileType=game
 *     physics/rapier.js   物理分包：Rapier + wasm（约 2.6MB，用到物理才下载）
 *     assets/**           资源分包：games/<游戏>/public/assets 的镜像
 *
 * 用法：
 *   node tools/build-weixin.mjs air-strike
 *   node tools/build-weixin.mjs air-strike --cdn https://cdn.example.com/air-strike
 *   node tools/build-weixin.mjs air-strike --remote-base https://cdn.example.com/haots
 *     （只把 manifest 里标为远程的目录复制到输出目录的 remote/，本地资源仍在 assets 分包）
 *   node tools/build-weixin.mjs air-strike --no-physics     # 确定不用物理
 *   node tools/build-weixin.mjs air-strike --out /tmp/wx    # 换个输出目录
 *
 * 资源策略：默认全部打进 `assets` 分包；只有主包 > 4MB 或总包 > 30MB 时才应该用 `--cdn`
 * （此时本地不复制资源，`__HAOTS_WEIXIN__.assetBase` 指向 CDN）。
 */
import { build } from 'esbuild';
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeFrameworkResolvePlugin } from './lib/esbuild-framework.mjs';
import { detectOptionalFeatures } from './lib/detect-physics.mjs';
import { encryptResourceTree } from './lib/resource-offset-encryption.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/**
 * 构建中间产物（three 全局垫片等）。
 * 放系统临时目录：客户端的内置框架可能位于只读的 app 资源目录，
 * 不能假设 `root/.cache` 一定可写。
 */
const cacheDir = path.join(os.tmpdir(), 'haots-weixin-build');

/** 微信小游戏的代码包上限（官方文档：主包 4MB，主包 + 分包 30MB） */
const MAIN_PACKAGE_LIMIT = 4 * 1024 * 1024;
const TOTAL_LIMIT = 30 * 1024 * 1024;

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const valueFlags = new Set([
  '--out',
  '--cdn',
  '--appid',
  '--lib',
  '--remote-base',
  '--game-dir',
  '--framework',
  '--assets-from',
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

/** 客户端模式：直接指定项目 game 目录；框架根默认是脚本自身所在仓库/框架 */
const gameDirArg = argValue('--game-dir', '');
const frameworkRoot = path.resolve(root, argValue('--framework', '.'));

const game = gameDirArg ? path.basename(path.resolve(root, gameDirArg)) : positionals[0];
if (!game) {
  console.error(
    '用法：node tools/build-weixin.mjs <游戏目录名|--game-dir <目录>> [--cdn <资源地址>] ' +
      '[--remote-base <CDN 基址>] [--no-physics] [--no-assets] [--no-minify] [--out <目录>] [--assets-only]',
  );
  console.error('例如：node tools/build-weixin.mjs air-strike');
  process.exit(2);
}

const gameDir = gameDirArg ? path.resolve(root, gameDirArg) : path.join(root, 'games', game);
if (!existsSync(path.join(gameDir, 'src/weixin/main.ts'))) {
  console.error(`[weixin] ${gameDir}/src/weixin/main.ts 不存在。`);
  console.error('[weixin] 微信入口与 Web / Unity 入口同构，按 games/README.md 补一个再打包。');
  process.exit(2);
}

/** 资源来源（默认项目 game/public）；客户端只更新资源时也用它 */
const publicDir = path.resolve(root, argValue('--assets-from', path.join(gameDir, 'public')));
/** 只更新资源分包：不重新打 game.js / 不改 config.json / project.config.json */
const assetsOnly = args.includes('--assets-only');
/** 只重打 game.js：资源分包 / 工程配置 / 其它分包都不动（客户端「同步代码」用） */
const codeOnly = args.includes('--code-only');

const outDir = path.resolve(root, argValue('--out', path.join('dist', 'weixin', game)));
const cdn = argValue('--cdn', '');
/** 远程资源（manifest 里 remote.dirs 标记的目录）的 CDN 基址；等价于 config.json 的 remoteBase */
const remoteBaseFlag = argValue('--remote-base', '');
/** 命令行显式指定的 appid / 基础库版本（空 = 交给 config.json / 已有工程配置） */
const appidFlag = argValue('--appid', '');
const libFlag = argValue('--lib', '');
const minify = !args.includes('--no-minify');
const forceNoPhysics = args.includes('--no-physics');
const forceWithPhysics = args.includes('--with-physics');
const forceNoHao2d = args.includes('--no-hao2d');
const forceWithHao2d = args.includes('--with-hao2d');
const forceNoGltf = args.includes('--no-gltf');
const forceWithGltf = args.includes('--with-gltf');
const features = await detectOptionalFeatures(gameDir);

const withPhysics = forceWithPhysics ? true : forceNoPhysics ? false : features.physics.used;
const withHao2d = forceWithHao2d ? true : forceNoHao2d ? false : features.hao2d.used;
const withGltf = forceWithGltf ? true : forceNoGltf ? false : features.gltf.used;

if (!withPhysics && !forceNoPhysics) {
  console.log('[weixin] 未检测到物理引擎调用，已自动跳过 physics/rapier.js（如需强制包含请传 --with-physics）');
} else if (features.physics.used) {
  console.log(
    `[weixin] 检测到物理引擎调用（${features.physics.hits[0].file}: ${features.physics.hits[0].match}），将打包 physics/rapier.js`,
  );
}
if (!withHao2d && !forceNoHao2d) {
  console.log('[weixin] 未检测到 Hao2D 调用，已自动跳过 libs/hao2d.js（如需强制包含请传 --with-hao2d）');
}
if (!withGltf && !forceNoGltf) {
  console.log('[weixin] 未检测到 glTF 模型调用，已自动跳过 libs/gltf.js（如需强制包含请传 --with-gltf）');
}

/** `--no-libs`：不生成 libs 分包；若 hao2d 与 gltf 均未使用也自动跳过整个 libs 分包 */
const withLibs = !args.includes('--no-libs') && (withHao2d || withGltf);
/**
 * `--split`：`game.js` 退化成几百字节的引导脚本，真正的代码在 `bundle/main.js`。
 *
 * 注意：这只是「入口文件变小」，主包总量不变（引擎 + 游戏仍在一起）。
 * 想进一步拆成「引擎包 + 业务包」，需要共享同一份 `@haots/core` 实例（模块注册表），
 * 目前不做 —— 拆开会导致两份 core，`instanceof` 判定会失效。
 */
const split = args.includes('--split');

// 用户配置（入库、可手改）：appid / retina / 引擎默认项 / 启动 loading。
await mkdir(outDir, { recursive: true });
const templateDir = path.join(frameworkRoot, 'tools/project-template/weixin');
for (const file of ['loading.png', 'README.md']) {
  const source = path.join(templateDir, file);
  const target = path.join(outDir, file);
  if (!existsSync(target) && existsSync(source)) await cp(source, target);
}
const userConfig = await readUserConfig();

// `--remote-base <url>`：写进输出目录的 config.json（配置只有一处来源，不往 game.js 里塞域名）
if (remoteBaseFlag) {
  const configFile = path.join(outDir, 'config.json');
  const next = { ...userConfig, remoteBase: remoteBaseFlag.replace(/\/+$/, '') };
  await writeFile(configFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  userConfig.remoteBase = next.remoteBase;
  console.log(`[weixin] 已写入 ${configFile}：remoteBase=${next.remoteBase}`);
}

/**
 * 工程配置（appid / libVersion）的取值顺序：
 * `--appid` > `config.json` 的 `appid` > 上次 `project.config.json` 里的值 > `touristappid`。
 *
 * 以前的实现每次构建都写死 `touristappid`，把开发者工具里改过 / 手改过的 appid 冲掉了。
 */
const existingProjectConfig = await readExistingProjectConfig();
const configAppid = typeof userConfig.appid === 'string' ? userConfig.appid.trim() : '';
/** config.json 里留空 / 写成 touristappid 都算「没配」，交给已有工程配置 */
const configAppidUsable = configAppid && configAppid !== 'touristappid';
const appid =
  appidFlag ||
  (configAppidUsable ? configAppid : '') ||
  (typeof existingProjectConfig.appid === 'string' ? existingProjectConfig.appid : '') ||
  'touristappid';
const libVersion = libFlag || existingProjectConfig.libVersion || '3.8.0';
const appidSource = appidFlag
  ? '--appid'
  : configAppidUsable
    ? 'config.json'
    : typeof existingProjectConfig.appid === 'string' && existingProjectConfig.appid
      ? 'project.config.json'
      : '默认';

// appid 属于工程配置，不注入 game.js（避免出现在游戏包里）。
// remoteBase 同理：**只**从输出目录的 config.json 读（改了重新编译即可），
// 写死在 game.js 里既容易和线上 CDN 不一致，也把域名带进了代码包。
const runtimeConfigFile = { ...userConfig };
delete runtimeConfigFile.appid;
delete runtimeConfigFile.remoteBase;

/** config.json 里写成 CDN 地址等价于 `--cdn` */
const configAssetBase = typeof userConfig.assetBase === 'string' ? userConfig.assetBase.trim() : '';
const remoteAssetBase = cdn || (/^https?:\/\//i.test(configAssetBase) ? configAssetBase : '');
const withAssets = !args.includes('--no-assets') && !remoteAssetBase;
/**
 * 字体：两个 NotoSansSC OTF 合计约 16MB，而微信端 UI 统一用系统字体
 * （`platform.ts` 的 fontFamily = sans-serif），所以默认**不复制** `assets/fonts/`。
 * 确实要在 canvas 里用项目字体时加 `--with-fonts`（同时要自己 `wx.loadFont`）。
 */
const withFonts = args.includes('--with-fonts');

const KIB = 1024;
const mib = (bytes) => `${(bytes / 1024 / KIB).toFixed(2)} MB`;

/**
 * 读取（或生成）`<out>/config.json`。
 *
 * 这个文件是「game.js 顶部的参数」的唯一真源：构建时整份注入成
 * `globalThis.__HAOTS_WEIXIN__`，运行时由引擎 / 平台读取。
 * 生成后不再覆盖，手改即生效（重新构建一次）。
 */
async function readUserConfig() {
  // 默认配置放在函数内：调用点在文件顶部，顶层 const 会命中 TDZ（首次构建新目录时必现）
  const DEFAULT_USER_CONFIG = {
    // 小游戏 appid：填自己的 wx 开头 ID；留空则沿用上次 project.config.json，最后才回退 touristappid
    appid: '',
    // false = 2x 标准档（不是 1x；1x 需显式 pixelRatio: 1），需要设备 dpr 清晰度改 true
    retina: false,
    antialias: false,
    shadows: false,
    fontWeight: 'auto',
    // 底图放在输出目录的 loading.png（主包内）；没有这张图时只会显示纯色背景 + 进度条
    loading: { image: 'loading.png', minDurationMs: 800, fadeMs: 300 },
  };

  const file = path.join(outDir, 'config.json');
  const template = path.join(templateDir, 'config.json');
  if (!existsSync(file) && existsSync(template)) await cp(template, file);
  if (!existsSync(file)) {
    await writeFile(file, `${JSON.stringify(DEFAULT_USER_CONFIG, null, 2)}\n`, 'utf8');
    console.log(`[weixin] 已生成 ${file}（retina 默认关闭；改这里后重新构建生效）`);
    return { ...DEFAULT_USER_CONFIG };
  }
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    console.error(`[weixin] ${path.relative(root, file)} 解析失败：${error.message}`);
    process.exit(1);
  }
}

/**
 * 读已有的 `project.config.json`（没有就返回空对象）。
 *
 * appid / libVersion / setting 这些是「开发者工具里的工程设置」：
 * 用户手改过、或在工具里换过 appid 之后，重新构建要保持原样，不能每次重置。
 */
async function readExistingProjectConfig() {
  const file = path.join(outDir, 'project.config.json');
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * 按真实上传口径统计：主包 = 除分包目录外的全部文件
 * （`game.js` / `game.json` / `config.json` / `loading.png` …），
 * 开发者工具配置与文档不算进包体。
 */
async function packageSize() {
  const SUBPACKAGES = new Set(['physics', 'assets', 'libs']);
  // remote/ 不进代码包：整体上传 CDN，只在构建日志里单独统计
  const NOT_PACKED = new Set(['remote']);
  let main = 0;
  let sub = 0;
  const entries = await readdir(outDir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(outDir, entry.name);
    if (entry.isDirectory()) {
      if (NOT_PACKED.has(entry.name)) continue;
      if (SUBPACKAGES.has(entry.name)) sub += await sizeOf(full);
      else main += await sizeOf(full);
      continue;
    }
    if (entry.name.endsWith('.md') || entry.name.startsWith('project.')) continue;
    main += (await stat(full)).size;
  }
  return { main, sub };
}

/**
 * 主包构建时把两个「重」模块换成占位：
 * - Hao2D 运行库（84KB）→ 真实产物在 `libs/hao2d.js`
 * - GLTFLoader（43KB）→ 真实产物在 `libs/gltf.js`
 * 由 `platform.loadModule()` 按需 require，主包因此少 127KB。
 */
function onDemandStubs() {
  const hao2dStub = path.join(frameworkRoot, 'tools/weixin-stubs/hao2d-three.js');
  const gltfStub = path.join(frameworkRoot, 'tools/weixin-stubs/gltf-loader.js');
  return {
    name: 'weixin-on-demand-stubs',
    setup(build) {
      build.onResolve({ filter: /vendor[\\/]hao2d-three\.js$/ }, () => ({ path: hao2dStub }));
      build.onResolve({ filter: /loaders[\\/]GLTFLoader\.js$/ }, () => ({ path: gltfStub }));
    },
  };
}

/**
 * 生成 `three` 的「全局命名空间」垫片：把 GLTFLoader 实际用到的具名导出
 * 从 `globalThis.THREE` 上取下来，这样 GLTFLoader 的产物里不含 three。
 *
 * 名字直接从源码的 `import { ... } from 'three'` 解析，保证不漏。
 */
async function generateThreeGlobalShim() {
  const sources = [
    'node_modules/three/examples/jsm/loaders/GLTFLoader.js',
    'node_modules/three/examples/jsm/utils/BufferGeometryUtils.js',
  ];
  const names = new Set();
  for (const file of sources) {
    const text = await readFile(path.join(root, file), 'utf8');
    const re = /import\s*\{([\s\S]*?)\}\s*from\s*['"]three['"]/g;
    let match;
    while ((match = re.exec(text))) {
      for (const raw of match[1].split(',')) {
        const name = raw.trim().split(/\s+as\s+/)[0].trim();
        if (name) names.add(name);
      }
    }
  }
  const list = [...names].sort();
  if (list.length === 0) throw new Error('没能从 GLTFLoader 解析出 three 的导入名');
  return `// 由 build-weixin.mjs 生成：按需模块从全局共享宿主 three\nconst THREE = globalThis.THREE;\nexport const { ${list.join(', ')} } = THREE;\n`;
}

/** 递归统计目录体积（字节） */
async function sizeOf(dir) {
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await sizeOf(full);
    else if (entry.isFile()) total += (await stat(full)).size;
  }
  return total;
}

/**
 * 把模块作用域里的 `require` 暴露到全局。
 *
 * 小游戏的 `require` 是**模块包装器里的局部变量**，不在 `globalThis` 上；
 * 而物理分包（physics/）与按需模块（libs/）是在别的模块里动态 require 的，
 * 拿不到这个局部变量。game.js 本身是模块，这里把它挂到全局即可。
 */
const REQUIRE_BOOTSTRAP =
  'try{if(typeof require==="function"&&typeof globalThis.require!=="function")globalThis.require=require;}catch(e){}';

/** `--split` 时的入口：几百字节，只做 require */
const SPLIT_BOOTSTRAP = `/**
 * 微信小游戏入口（--split 生成）—— 真正的代码在 bundle/main.js。
 * 与 Cocos / Unity 的引导脚本对齐：这个文件只负责把代码包跑起来。
 */
${REQUIRE_BOOTSTRAP}
require('./bundle/main.js');
`;

async function buildMain() {
  const outfile = path.join(outDir, split ? 'bundle/main.js' : 'game.js');
  const result = await build({
    entryPoints: [path.join(gameDir, 'src/weixin/main.ts')],
    outfile,
    bundle: true,
    format: 'iife',
    target: 'es2017',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    legalComments: 'none',
    charset: 'utf8',
    minify,
    keepNames: false,
    sourcemap: false,
    logLevel: 'warning',
    define: { 'process.env.NODE_ENV': '"production"' },
    // Hao2D / GLTFLoader 换成占位（有用到时放 libs 分包按需 require，未用到时彻底不打进包）；
    // 仅显式传 --no-libs 时保留原实现进主包用于排查
    plugins: [...(!args.includes('--no-libs') ? [onDemandStubs()] : []), makeFrameworkResolvePlugin(frameworkRoot, gameDir)],
    absWorkingDir: gameDir,
    resolveExtensions: ['.ts', '.tsx', '.mjs', '.js', '.json'],
    nodePaths: [path.join(gameDir, 'node_modules'), path.join(frameworkRoot, 'node_modules')],
    // 构建期配置：`<out>/config.json`（retina / loading / 引擎默认项）+ 构建参数（资产基址 / 分包名）。
    // 必须在所有模块之前执行，用 banner 最稳 —— 这就是「game.js 顶部的配置」。
    banner: {
      js:
        `globalThis.__HAOTS_WEIXIN__ = ${JSON.stringify({
          ...runtimeConfigFile,
          assetBase: remoteAssetBase || 'assets',
          assetSubpackage: withAssets ? 'assets' : null,
          physicsSubpackage: withPhysics ? 'physics' : undefined,
          physicsEntry: withPhysics ? 'physics/rapier.js' : undefined,
          libsSubpackage: withLibs ? 'libs' : undefined,
        })};globalThis.__HAOTS_OFFSET_RESOURCES__=true;${REQUIRE_BOOTSTRAP}`,
    },
    metafile: true,
  });

  // WASM magic is shared by ASTC and Rapier. Check emitted Rapier modules instead.
  const rapierInputs = Object.values(result.metafile?.outputs ?? {}).flatMap((output) =>
    Object.entries(output.inputs)
      .filter(([name, input]) => input.bytesInOutput > 0 &&
        /(?:^|\/)@dimforge\/rapier[^/]*\//.test(name.replaceAll('\\', '/')))
      .map(([name]) => name),
  );
  if (rapierInputs.length) {
    console.error(`[weixin] 主包 ${path.relative(outDir, outfile)} 包含 Rapier 模块，物理分包没有分离成功。`);
    console.error('[weixin] 检查 backend-weixin 是否直接 import 了 @haots/physics-rapier。');
    console.error(rapierInputs.join('\n'));
    process.exit(1);
  }

  const info = await stat(outfile);
  const moduleCount = Object.keys(result.metafile?.inputs ?? {}).length;
  console.log(
    `[weixin] 主包 ${path.relative(outDir, outfile)}：${mib(info.size)}` +
      `（${moduleCount} 个模块${minify ? '，已压缩' : '，未压缩'}）`,
  );

  if (split) {
    await writeFile(path.join(outDir, 'game.js'), SPLIT_BOOTSTRAP, 'utf8');
    console.log('[weixin] game.js：引导脚本（require ./bundle/main.js）');
  }
  return info.size;
}

/**
 * 按需模块分包 `libs/`：Hao2D 运行库 + GLTFLoader。
 *
 * 两者都从全局 `THREE` 取引擎实例（`installWeixinPlatform()` 挂上），
 * 所以产物里不含 three，合计只有约 127KB，且只有真正用到时才下载 + require。
 */
async function buildLibs() {
  const libsDir = path.join(outDir, 'libs');
  await mkdir(libsDir, { recursive: true });
  await mkdir(cacheDir, { recursive: true });

  const common = {
    bundle: true,
    // 小游戏支持 CommonJS：platform.loadModule() 用 require 引入
    format: 'cjs',
    target: 'es2017',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    legalComments: 'none',
    charset: 'utf8',
    minify,
    sourcemap: false,
    logLevel: 'warning',
    define: { 'process.env.NODE_ENV': '"production"' },
  };

  let hao2dSize = 0;
  let gltfSize = 0;
  const parts = [];

  const hao2dOut = path.join(libsDir, 'hao2d.js');
  if (withHao2d) {
    await build({
      ...common,
      entryPoints: [path.join(frameworkRoot, 'tools/weixin-libs/hao2d-entry.ts')],
      outfile: hao2dOut,
    });
    hao2dSize = (await stat(hao2dOut)).size;
    parts.push(`Hao2D ${mib(hao2dSize)}`);
  } else {
    await rm(hao2dOut, { force: true });
  }

  const gltfOut = path.join(libsDir, 'gltf.js');
  if (withGltf) {
    // GLTFLoader 依赖 three 的具名导出：别名到「从 globalThis.THREE 取」的垫片
    const threeShim = path.join(cacheDir, 'three-global.js');
    await writeFile(threeShim, await generateThreeGlobalShim(), 'utf8');
    await build({
      ...common,
      entryPoints: [path.join(frameworkRoot, 'tools/weixin-libs/gltf-entry.ts')],
      outfile: gltfOut,
      // 只替换精确的 `three` 说明符（alias 会把 three/xxx 也一起改写）
      plugins: [
        {
          name: 'weixin-three-global',
          setup(pluginBuild) {
            pluginBuild.onResolve({ filter: /^three$/ }, () => ({ path: threeShim }));
          },
        },
      ],
    });
    gltfSize = (await stat(gltfOut)).size;
    parts.push(`GLTFLoader ${mib(gltfSize)}`);
  } else {
    await rm(gltfOut, { force: true });
  }

  await writeSubpackageEntry('libs');
  console.log(
    `[weixin] 按需分包 libs/：${mib(hao2dSize + gltfSize)}（${parts.join(' + ')}，用到才下载）`,
  );
  return hao2dSize + gltfSize;
}

async function buildPhysics() {
  const outfile = path.join(outDir, 'physics/rapier.js');
  await build({
    entryPoints: [path.join(frameworkRoot, 'packages/backend-weixin/src/rapier-entry.ts')],
    outfile,
    bundle: true,
    // 小游戏支持 CommonJS：主包用 require('physics/rapier.js') 引入
    format: 'cjs',
    target: 'es2017',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    legalComments: 'none',
    charset: 'utf8',
    minify,
    sourcemap: false,
    logLevel: 'warning',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  await writeSubpackageEntry('physics');
  const info = await stat(outfile);
  console.log(`[weixin] 物理分包 physics/rapier.js：${mib(info.size)}（用到物理时才下载）`);
  return info.size;
}

/** 统计目录里的文件数（远程资源汇总用） */
async function countFiles(dir) {
  let count = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    count += entry.isDirectory() ? await countFiles(path.join(dir, entry.name)) : 1;
  }
  return count;
}

/** 读 public/assets/remote.json 的 baseUrl（没有清单时返回空串） */
async function readRemoteBaseFromManifest() {
  const file = path.join(publicDir, 'assets/remote.json');
  if (!existsSync(file)) return '';
  try {
    const data = JSON.parse(await readFile(file, 'utf8'));
    return typeof data.baseUrl === 'string' ? data.baseUrl.trim() : '';
  } catch {
    return '';
  }
}

/**
 * 远程资源（manifest 里 `remote.dirs` 标记的目录）：`public/remote` → 输出目录的 `remote`。
 *
 * 这些文件**不进 game.json 分包、也不计入包体**，需要整体上传 CDN；
 * 运行时通过 `assets/remote.json` 的映射 + `remoteBase` 基址访问。
 */
async function copyRemoteAssets() {
  const source = path.join(publicDir, 'remote');
  const target = path.join(outDir, 'remote');
  await rm(target, { recursive: true, force: true });
  if (!existsSync(source)) return;

  await copyTree(source, target);
  await encryptResourceTree(target);
  const count = await countFiles(target);
  const size = await sizeOf(target);
  console.log(
    `[weixin] 远程资源 remote/：${count} 个文件 / ${mib(size)}（不进代码包，请整体上传 CDN）`,
  );

  // 注意：readRemoteBaseFromManifest() 是 async，必须 await，否则 Promise 恒为真值（告警永不触发）
  const configured =
    String(userConfig.remoteBase ?? '').trim() || (await readRemoteBaseFromManifest());
  if (!configured) {
    console.warn(
      '[weixin] 远程资源缺少 CDN 基址：请在输出目录的 config.json 填 remoteBase，' +
        '或构建时加 --remote-base <url>；否则运行时会按同源 remote/ 取，真机上会 404',
    );
  }
}

/** 递归复制（可跳过顶层子目录，用于剔除 fonts） */
async function copyTree(source, target, skipTopLevel = new Set()) {
  const entries = await readdir(source, { withFileTypes: true });
  await mkdir(target, { recursive: true });
  for (const entry of entries) {
    if (skipTopLevel.has(entry.name)) continue;
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) await copyTree(from, to);
    else if (entry.isFile()) await cp(from, to);
  }
}

/**
 * 分包根目录必须有 `game.js`。
 *
 * 微信开发者工具校验 game.json 时会去找 `<root>/game.js`，缺了直接报
 * 「未找到 ["subpackages"][0]["root"] 对应的 /physics/game.js 文件」。
 * 我们的分包是纯资源/纯模块（不是独立分包入口），所以放一个空壳占位。
 */
const SUBPACKAGE_ENTRY = `/* HaoTSGame 分包占位入口（微信要求每个分包根目录有 game.js）：本分包由 require / res:// 路径访问，不作为入口执行 */\n`;

async function writeSubpackageEntry(root) {
  const file = path.join(outDir, root, 'game.js');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, SUBPACKAGE_ENTRY, 'utf8');
}

async function copyAssets() {
  const source = path.join(publicDir, 'assets');
  const target = path.join(outDir, 'assets');
  await rm(target, { recursive: true, force: true });
  if (!existsSync(source)) {
    await writeSubpackageEntry('assets');
    console.warn(`[weixin] ${source} 不存在：先跑一次资源管线（npm run assets）`);
    return 0;
  }
  await copyTree(source, target, withFonts ? new Set() : new Set(['fonts']));
  await encryptResourceTree(target);
  await writeSubpackageEntry('assets');
  const size = await sizeOf(target);
  console.log(
    `[weixin] 资源分包 assets/：${mib(size)}（res:// 路径与 Web / Unity 一致` +
      `${withFonts ? '，含项目字体' : '，已剔除 fonts/（微信端用系统字体）'}）`,
  );
  return size;
}

// CDN assets are outside the WeChat project so they never enter the code package.
async function copyCdnAssets() {
  if (!remoteAssetBase || args.includes('--no-assets')) return;
  const target = path.join(outDir + '-cdn', 'assets');
  await rm(target, { recursive: true, force: true });
  const source = path.join(publicDir, 'assets');
  if (!existsSync(source)) return;
  await copyTree(source, target, withFonts ? new Set() : new Set(['fonts']));
  await encryptResourceTree(target);
  console.log(`[weixin] 请将 ${target} 的内容上传至 ${remoteAssetBase}`);
}

async function requireOffsetBundle() {
  const bundle = existsSync(path.join(outDir, 'bundle/main.js')) ? 'bundle/main.js' : 'game.js';
  if (!(await readFile(path.join(outDir, bundle), 'utf8')).includes('__HAOTS_OFFSET_RESOURCES__')) {
    throw new Error('[weixin] 现有代码包不支持资源偏移格式，请先同步代码或完整导出');
  }
}

async function writeGameJson() {
  const subpackages = [];
  if (withPhysics) subpackages.push({ name: 'physics', root: 'physics/' });
  if (withAssets) subpackages.push({ name: 'assets', root: 'assets/' });
  if (withLibs) subpackages.push({ name: 'libs', root: 'libs/' });

  const gameJson = {
    deviceOrientation: 'portrait',
    showStatusBar: false,
    // three r163+ 只支持 WebGL2；iOS 上需要高性能模式才能拿到稳定的 WebGL2 上下文
    iOSHighPerformance: true,
    networkTimeout: { request: 10000, downloadFile: 20000 },
    ...(subpackages.length > 0 ? { subpackages } : {}),
  };
  await writeFile(path.join(outDir, 'game.json'), `${JSON.stringify(gameJson, null, 2)}\n`, 'utf8');

  // 合并已有配置：保留用户在工具里改过的 setting / condition / packOptions 等，只覆盖构建管理项
  const projectConfig = {
    ...existingProjectConfig,
    appid,
    compileType: 'game',
    projectname: `haots-${game}`,
    libVersion,
    setting: {
      es6: true,
      minified: true,
      urlCheck: false,
      postcss: false,
      ...(existingProjectConfig.setting ?? {}),
    },
    condition: existingProjectConfig.condition ?? {},
  };
  await writeFile(
    path.join(outDir, 'project.config.json'),
    `${JSON.stringify(projectConfig, null, 2)}\n`,
    'utf8',
  );

  console.log(
    `[weixin] 工程配置：竖屏 / 分包 ${subpackages.map((s) => s.name).join('、') || '（无）'}` +
      ` / appid=${appid}（来源：${appidSource}）/ libVersion=${libVersion}`,
  );
  return subpackages;
}

async function main() {
  await mkdir(outDir, { recursive: true });

  // 客户端「仅更新资源」：只重建资源分包与远程目录，代码包与工程配置一律不动
  if (assetsOnly) {
    const hasBundle = existsSync(path.join(outDir, 'game.js')) || existsSync(path.join(outDir, 'bundle/main.js'));
    if (!hasBundle) {
      throw new Error(`[weixin] ${outDir} 里还没有微信工程：请先做一次完整导出，再用「仅更新资源」`);
    }
    await requireOffsetBundle();
    const startedAt = Date.now();
    if (withAssets) await copyAssets();
    await copyCdnAssets();
    await copyRemoteAssets();
    console.log(
      `[weixin] 资源更新完成 → ${outDir}` +
        '（game.js / config.json / project.config.json 未改动）' +
        `，用时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
    );
    return;
  }

  // 客户端「同步代码」：只重打 game.js，资源分包 / 工程配置 / 其它分包都不动
  if (codeOnly) {
    const hasBundle = existsSync(path.join(outDir, 'game.js')) || existsSync(path.join(outDir, 'bundle/main.js'));
    if (!hasBundle) {
      throw new Error(`[weixin] ${outDir} 里还没有微信工程：请先做一次完整导出，再用「同步代码」`);
    }
    const startedAt = Date.now();
    await buildMain();
    console.log(
      `[weixin] 代码更新完成 → ${outDir}` +
        '（game.js 已重打，资源分包 / config.json / project.config.json 未改动）' +
        `，用时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
    );
    return;
  }

  // 清掉上一次的产物（分包入口可能已经改名 / 关掉物理 / 切回非 split）
  await rm(path.join(outDir, 'game.js'), { force: true });
  if (!withPhysics) await rm(path.join(outDir, 'physics'), { recursive: true, force: true });
  if (!withAssets) await rm(path.join(outDir, 'assets'), { recursive: true, force: true });
  if (!withLibs) await rm(path.join(outDir, 'libs'), { recursive: true, force: true });
  if (!split) await rm(path.join(outDir, 'bundle'), { recursive: true, force: true });

  const startedAt = Date.now();
  await buildMain();
  if (withPhysics) await buildPhysics();
  if (withAssets) await copyAssets();
  await copyCdnAssets();
  await copyRemoteAssets();
  if (withLibs) await buildLibs();
  await writeGameJson();

  const { main: mainPackage, sub: subPackage } = await packageSize();
  const total = mainPackage + subPackage;

  console.log('');
  console.log(`[weixin] 主包 ${mib(mainPackage)} / 上限 ${mib(MAIN_PACKAGE_LIMIT)}`);
  console.log(
    `[weixin] 总包 ${mib(total)} / 上限 ${mib(TOTAL_LIMIT)}` +
      (remoteAssetBase ? `（资源走 CDN：${remoteAssetBase}）` : ''),
  );
  console.log(
    `[weixin] 运行配置：retina=${userConfig.retina ? 'on' : 'off'}` +
      `，loading=${userConfig.loading === false ? 'off' : 'on'}`,
  );
  console.log(`[weixin] 用时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);

  if (mainPackage > MAIN_PACKAGE_LIMIT) {
    console.error(
      `[weixin] 主包超限（${mib(mainPackage)} > ${mib(MAIN_PACKAGE_LIMIT)}）：` +
        '把大资源放进分包（默认已如此），或改用 --cdn <地址> 走远程资源。',
    );
    process.exitCode = 1;
  } else if (total > TOTAL_LIMIT) {
    console.error(
      `[weixin] 总包超限（${mib(total)} > ${mib(TOTAL_LIMIT)}）：` +
        '用 --cdn <地址> 把 resources 放到 CDN（支持 CDN 资源域名白名单）。',
    );
    process.exitCode = 1;
  } else {
    console.log(`[weixin] 完成：用微信开发者工具导入 ${path.relative(root, outDir) || '.'}/ 即可预览`);
  }
}

await main();
