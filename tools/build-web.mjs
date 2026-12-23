/**
 * Web（WebGL 网页）生产构建：一次性打成可直接部署的静态站点。
 *
 * 与另外两端的关键差异：
 * - **网页端不区分「本地 / 远程」**：所有资源都带内容 hash 输出到同一个 `assets/` 目录，
 *   由 CDN/浏览器缓存直接复用（`public/assets` 与 `public/remote` 在这里合并）；
 * - 清单 `assets/remote.json` 仍然生成 —— 它就是「res:// → 带 hash 的 URL」映射表，
 *   运行时 `resolveAssetUrl()` 照旧，游戏代码一个字都不用改。
 *
 * 用法：
 *   node tools/build-web.mjs                 # 构建 games/ 下所有带 src/web/main.ts 的游戏
 *   node tools/build-web.mjs ugui-demo       # 只构建一个
 *   node tools/build-web.mjs --out <目录>    # 换输出根目录（默认 dist/web/<游戏>）
 *   node tools/build-web.mjs --base https://cdn.xxx/web/   # 资源换绝对基址（默认 /assets）
 *   node tools/build-web.mjs --no-minify     # 排查用：不压缩
 *   node tools/build-web.mjs --no-assets     # 只出代码与页面
 *
 * 客户端（轻量项目目录）用法：
 *   node tools/build-web.mjs --game-dir <项目>/game --out <项目>/exports/web/<工程名> \
 *     --framework <内置框架目录>
 *   node tools/build-web.mjs --game-dir … --out … --assets-only   # 只更新资源，代码包不动
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { kindOf } from './asset-pipeline/remote.mjs';
import { makeFrameworkResolvePlugin } from './lib/esbuild-framework.mjs';
import { detectOptionalFeatures } from './lib/detect-physics.mjs';
import { encryptResourceTree } from './lib/resource-offset-encryption.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gamesRoot = path.join(root, 'games');
const defaultOutRoot = path.join(root, 'dist/web');

/**
 * 三份元数据（atlas / slices / remote）同样带内容 hash 输出，
 * 具体文件名通过页面里的 `__HAOTS_ASSET_MANIFEST__` 注入给运行时。
 */
const META_FILES = ['atlas.json', 'slices.json'];
/** 由构建重新生成的清单（原名，输出时会加 hash） */
const MANIFEST = 'remote.json';

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith('--')));

/** 带值的开关：解析位置参数时要把它们的值一起跳过 */
const VALUE_FLAGS = new Set(['--out', '--base', '--game-dir', '--framework', '--assets-from']);
const positional = (() => {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      if (VALUE_FLAGS.has(arg)) i += 1;
      continue;
    }
    out.push(arg);
  }
  return out;
})();

function valueOf(flag, fallback = '') {
  const index = args.indexOf(flag);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
}

/** 客户端模式：直接指定游戏目录，`--out` 就是最终输出目录（不再拼游戏名） */
const gameDirArg = valueOf('--game-dir', '');
const frameworkArg = valueOf('--framework', '');
const frameworkDir = frameworkArg ? path.resolve(root, frameworkArg) : '';
const assetsFromArg = valueOf('--assets-from', '');
const assetsOnly = flags.has('--assets-only');
/** 只重打代码包：不动资源、不重建导出目录（客户端「同步代码」用） */
const codeOnly = flags.has('--code-only');
const explicitOut = valueOf('--out', '');
const outRoot = path.resolve(
  root,
  explicitOut ||
    (gameDirArg ? path.join('dist/web', path.basename(path.resolve(gameDirArg))) : path.relative(root, defaultOutRoot)),
);
const minify = !flags.has('--no-minify');
const withAssets = !flags.has('--no-assets') || assetsOnly;
/**
 * 资源基址。
 *
 * 默认用**相对基址** `./assets`：把产物整个丢到任意子路径（Tomcat 的
 * `webapps/<context>/`、nginx 的 alias、S3 子目录）都能直接用，不用重新构建。
 * `--base <url|路径>` 可换成绝对地址（CDN）或站点根路径（`/game/`）。
 */
const baseFlag = valueOf('--base', '');
const resourceDirectory = 'assets/haores01';
const assetBase = baseFlag
  ? `${baseFlag.replace(/\/+$/, '')}/${resourceDirectory}`
  : `./${resourceDirectory}`;

const hash8 = (bytes) => createHash('sha1').update(bytes).digest('hex').slice(0, 8);
const mib = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
const kib = (bytes) => `${(bytes / 1024).toFixed(0)} KB`;

async function listFiles(dir, base = dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await listFiles(full, base, out);
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

async function discoverGames() {
  const entries = await readdir(gamesRoot, { withFileTypes: true });
  const games = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const gameDir = path.join(gamesRoot, entry.name);
    if (!existsSync(path.join(gameDir, 'src/web/main.ts'))) continue;
    if (!existsSync(path.join(gameDir, 'index.html'))) continue;
    games.push(entry.name);
  }
  return games.sort();
}

/** 读已生成的清单（`public/assets/remote.json`）：拿 url → res 反查表与 tags */
async function readExistingManifest(publicDir) {
  const file = path.join(publicDir, 'assets', MANIFEST);
  if (!existsSync(file)) return { byUrl: new Map(), byRes: new Map() };
  try {
    const data = JSON.parse(await readFile(file, 'utf8'));
    const byUrl = new Map();
    const byRes = new Map();
    for (const [res, entry] of Object.entries(data.entries ?? {})) {
      if (!entry?.url) continue;
      byUrl.set(entry.url, res);
      byRes.set(res, entry);
    }
    return { byUrl, byRes };
  } catch {
    return { byUrl: new Map(), byRes: new Map() };
  }
}

/**
 * 把 `public/assets` + `public/remote` 合并成一份「全 hash」资源目录。
 *
 * 远程文件在管线里已经带 hash（`ui/Btn_3f2a1b9c.png`），原样保留；
 * 本地文件补一次 hash。清单 key 优先用管线给的 `res://`（去掉 hash 也能对上原名）。
 */
async function buildWebAssets(publicDir, outDir) {
  const existing = await readExistingManifest(publicDir);
  const sources = [
    { dir: path.join(publicDir, 'assets'), from: 'assets' },
    { dir: path.join(publicDir, 'remote'), from: 'remote' },
  ];

  // Separate the encrypted namespace from older plaintext CDN URLs.
  const targetDir = path.join(outDir, resourceDirectory);
  await rm(path.join(outDir, 'assets'), { recursive: true, force: true });
  await mkdir(targetDir, { recursive: true });

  const entries = {};
  const meta = { atlas: 'atlas.json', slices: 'slices.json', remote: 'remote.json' };
  const fonts = {};
  let hashed = 0;
  let totalBytes = 0;
  const missingMeta = [];

  for (const source of sources) {
    const files = await listFiles(source.dir);
    for (const rel of files) {
      const from = path.join(source.dir, rel);
      const bytes = await readFile(from);

      // 根级元数据（atlas.json / slices.json）：也带 hash，名字由构建注入
      if (source.from === 'assets' && !rel.includes('/') && META_FILES.includes(rel)) {
        const kind = rel.replace(/\.json$/, '');
        // hash 统一用下划线分隔（点会被当成「又一个扩展名」，也便于 CDN 规则匹配）
        const metaName = `${kind}_${hash8(bytes)}.json`;
        await writeFile(path.join(targetDir, metaName), bytes);
        meta[kind] = metaName;
        totalBytes += bytes.length;
        continue;
      }
      if (source.from === 'assets' && rel === MANIFEST) continue; // 稍后统一重写

      // 字体也带 hash：@font-face 是同步注入的，文件名随 `__HAOTS_ASSET_MANIFEST__.fonts`
      // 一起注入页面，所以不存在「先按旧名 404」的问题
      if (rel.startsWith('fonts/')) {
        const fontExt = path.posix.extname(rel);
        const fontStem = fontExt ? rel.slice(0, -fontExt.length) : rel;
        const fontUrl = `${fontStem}_${hash8(bytes)}${fontExt}`;
        const target = path.join(targetDir, fontUrl);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, bytes);
        totalBytes += bytes.length;
        if (rel.endsWith('NotoSansSC-Regular.otf')) fonts.regular = fontUrl;
        else if (rel.endsWith('NotoSansSC-Bold.otf')) fonts.bold = fontUrl;
        continue;
      }

      const ext = path.posix.extname(rel);
      const stem = ext ? rel.slice(0, -ext.length) : rel;
      const alreadyHashed = /_[0-9a-f]{8}$/.test(stem);
      const url = alreadyHashed || /\.gltf_[0-9a-f]{8}\.astc$/.test(rel) ? rel : `${stem}_${hash8(bytes)}${ext}`;

      const target = path.join(targetDir, url);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
      totalBytes += bytes.length;

      // res:// 原名：优先用管线清单反查（远程文件带 hash，原名要靠它）
      const res = existing.byUrl.get(rel) ?? `res://${rel.endsWith('.png.astc') ? rel.slice(0, -5) : rel}`;
      if (alreadyHashed && !existing.byUrl.has(rel) && !/\.gltf_[0-9a-f]{8}\.astc$/.test(rel)) missingMeta.push(rel);
      const listed = existing.byRes.get(res);
      entries[res] = { url, kind: listed?.kind ?? kindOf(rel), tags: listed?.tags ?? [] };
      hashed += 1;
    }
  }

  if (missingMeta.length > 0) {
    console.warn(
      `[web] ${publicDir}: ${missingMeta.length} 个已带 hash 的远程文件在 remote.json 里找不到原名映射，` +
        '先用 npm run assets 重新生成清单（否则运行时 res:// 对不上）',
    );
  }

  const manifestObject = { version: 1, baseUrl: assetBase, entries };
  const manifestBytes = JSON.stringify(manifestObject);
  meta.remote = `remote_${hash8(manifestBytes)}.json`;
  await writeFile(path.join(targetDir, meta.remote), manifestBytes, 'utf8');
  totalBytes += Buffer.byteLength(manifestBytes);

  // public/ 下其它静态文件（favicon 等）原样带过去
  for (const rel of await listFiles(publicDir)) {
    if (rel === 'assets' || rel.startsWith('assets/') || rel === 'remote' || rel.startsWith('remote/')) {
      continue;
    }
    const target = path.join(outDir, rel);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(path.join(publicDir, rel), target);
  }

  // Hashes and metadata describe the original bytes. Encrypt only after writing them.
  await encryptResourceTree(targetDir);
  return { hashed, totalBytes, meta, fonts, manifest: manifestObject };
}

const INJECT_BEGIN = '<!-- HAOTS:INJECT:BEGIN -->';
const INJECT_END = '<!-- HAOTS:INJECT:END -->';
const INJECT_PATTERN = /<!-- HAOTS:INJECT:BEGIN -->[\s\S]*?<!-- HAOTS:INJECT:END -->/;

/**
 * 启动 shell 必须早于游戏 bundle：代码包下载期间也要有 loading。
 *
 * 页面源码里已有同名标记时保留用户样式；没有时自动注入，保证旧项目重新导出也有首屏 loading。
 */
const STARTUP_BEGIN = '<!-- HAOTS:STARTUP:BEGIN -->';
const STARTUP_END = '<!-- HAOTS:STARTUP:END -->';
const STARTUP_PATTERN = /<!-- HAOTS:STARTUP:BEGIN -->[\s\S]*?<!-- HAOTS:STARTUP:END -->/;
const STARTUP_SHELL = `${STARTUP_BEGIN}
    <style>
      #haots-startup {
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #121622;
        transition: opacity 240ms ease;
      }
      /* 手机 WebView 在 WebGL 合成前可能透出默认白底，用同一底色兜底 */
      html, body { background: #121622 !important; }
      #app canvas { background-color: #121622; }
      #haots-startup[data-done="1"] { opacity: 0; pointer-events: none; }
      #haots-startup[data-failed="1"] { background: #2a1116; }
      #haots-startup__bar {
        width: min(50vw, 360px);
        height: 6px;
        border-radius: 999px;
        background: #2f3542;
        overflow: hidden;
      }
      #haots-startup__fill {
        display: block;
        width: 100%;
        height: 100%;
        background: #4a9eff;
        transform: scaleX(0.04);
        transform-origin: left center;
        transition: transform 0.2s ease;
      }
      #haots-startup__error {
        position: absolute;
        bottom: 28%;
        left: 0;
        right: 0;
        padding: 0 24px;
        color: #ffb4b4;
        font: 14px/1.6 sans-serif;
        text-align: center;
        display: none;
      }
      #haots-startup[data-failed="1"] #haots-startup__error { display: block; }
    </style>
    <div id="haots-startup" role="status" aria-live="polite">
      <div id="haots-startup__bar"><span id="haots-startup__fill"></span></div>
      <div id="haots-startup__error"></div>
    </div>
    <script>
      (() => {
        const root = document.getElementById('haots-startup');
        const fill = root?.querySelector('#haots-startup__fill');
        const error = root?.querySelector('#haots-startup__error');
        if (!root || !fill) return;
        let done = false;
        let timer = 0;
        // 手机 WebView 的 WebGL 合成比 rAF 慢；就绪后再保持一小段全屏不透明，
        // 让底层 canvas 真正出图。可用 __HAOTS_STARTUP_HOLD_MS__ 覆盖。
        const coarsePointer =
          (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
          (typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0);
        const configuredHold = Number(globalThis.__HAOTS_STARTUP_HOLD_MS__);
        let holdMs =
          Number.isFinite(configuredHold) && configuredHold >= 0 ? configuredHold : coarsePointer ? 400 : 120;
        const setHoldMs = (value) => {
          const next = Number(value);
          if (Number.isFinite(next) && next >= 0) holdMs = next;
        };
        const configuredFade = Number(globalThis.__HAOTS_STARTUP_FADE_MS__);
        let fadeMs = Number.isFinite(configuredFade) && configuredFade >= 0 ? configuredFade : 240;
        const setFadeMs = (value) => {
          const next = Number(value);
          if (Number.isFinite(next) && next >= 0) fadeMs = next;
        };
        const setProgress = (value) => {
          if (done || root.getAttribute('data-failed') === '1') return;
          const n = Number(value);
          const clamped = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
          fill.style.transform = 'scaleX(' + Math.max(0.04, clamped) + ')';
        };
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          // 先保持全屏不透明 holdMs，等 WebGL 合成稳定；再渐隐 fadeMs，最后移除。
          setTimeout(() => {
            root.style.transitionDuration = fadeMs + 'ms';
            root.setAttribute('data-done', '1');
            setTimeout(() => {
              if (root.parentNode) root.parentNode.removeChild(root);
            }, fadeMs + 30);
          }, holdMs);
        };
        const fail = (message) => {
          if (done) return;
          clearTimeout(timer);
          root.setAttribute('data-failed', '1');
          if (error) error.textContent = message || '游戏加载失败，请刷新重试';
          fill.style.transform = 'scaleX(1)';
          fill.style.background = '#ff6b6b';
        };
        globalThis.__HAOTS_STARTUP__ = { setProgress, finish, fail, setHoldMs, setFadeMs };
        window.addEventListener('error', (event) => {
          if (event.target?.tagName === 'SCRIPT') fail('代码加载失败，请检查网络后刷新');
        }, true);
        timer = setTimeout(() => {
          if (done) return;
          console.warn('[HaoTSGame] Web 启动 loading 等待超过 20s，自动关闭（入口是否调用了 finish？）');
          finish();
        }, 20000);
      })();
    </script>
    ${STARTUP_END}`;

function ensureStartupShell(html, label) {
  if (STARTUP_PATTERN.test(html)) return html;
  if (!html.includes('<body>')) throw new Error(`[web] ${label}/index.html 缺少 <body>，无法注入启动 loading`);
  return html.replace('<body>', `<body>\n    ${STARTUP_SHELL}`);
}

/** 资源注入块：基址 + 元数据文件名 + 内联清单；用注释锚点包住，供 --assets-only 替换 */
function renderInjectBlock(assets) {
  const baseTag = `<script>globalThis.__HAOTS_ASSET_BASE__ = "${assetBase}";</script>\n    `;
  const metaTag = assets
    ? `<script>globalThis.__HAOTS_ASSET_MANIFEST__ = ${JSON.stringify({
        ...assets.meta,
        ...(Object.keys(assets.fonts).length > 0 ? { fonts: assets.fonts } : {}),
      })};</script>\n    ` +
      // 整份资源清单内联：游戏模块顶层就会发请求（音频 / Hao2D），来不及异步读文件
      `<script>globalThis.__HAOTS_REMOTE_MANIFEST__ = ${JSON.stringify(assets.manifest).replace(
        /</g,
        '\\u003c',
      )};</script>\n    `
    : '';
  return `${INJECT_BEGIN}\n    ${baseTag}${metaTag}${INJECT_END}`;
}

function applyInjectBlock(html, block, label) {
  if (INJECT_PATTERN.test(html)) return html.replace(INJECT_PATTERN, block);
  if (!html.includes('</head>')) throw new Error(`[web] ${label}/index.html 缺少 </head>`);
  return html.replace('</head>', `  ${block}\n  </head>`);
}

async function buildGame(game, gameDir, outDir) {
  const entry = path.join(gameDir, 'src/web/main.ts');
  const publicDir = assetsFromArg ? path.resolve(root, assetsFromArg) : path.join(gameDir, 'public');
  const startedAt = Date.now();

  // --assets-only：代码包与页面骨架都不动，只重建 assets/ 并替换注入锚点
  if (assetsOnly) {
    const htmlPath = path.join(outDir, 'index.html');
    if (!existsSync(htmlPath)) {
      throw new Error(`[web] ${outDir} 里没有 index.html：请先做一次完整导出，再用「仅更新资源」`);
    }
    const html = await readFile(htmlPath, 'utf8');
    const bundle = /<script\s+type="module"\s+src="\.\/(game_[A-Za-z0-9]+\.js)"\s*><\/script>/.exec(html)?.[1];
    if (!bundle || !(await readFile(path.join(outDir, bundle), 'utf8')).includes('__HAOTS_OFFSET_RESOURCES__')) {
      throw new Error('[web] 现有代码包不支持资源偏移格式，请先同步代码或完整导出');
    }
    const assets = await buildWebAssets(publicDir, outDir);
    const withShell = ensureStartupShell(html, game);
    await writeFile(htmlPath, applyInjectBlock(withShell, renderInjectBlock(assets), game), 'utf8');
    console.log(
      `[web] ${game} 资源更新完成 → ${outDir}（${assets.hashed} 个 / ${mib(assets.totalBytes)}，代码包未改动）`,
    );
    return;
  }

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

  const buildPlugins = () => {
    const plugins = [];
    if (!withPhysics || !withHao2d || !withGltf) {
      plugins.push({
        name: 'haots-optional-stubs',
        setup(b) {
          if (!withPhysics) {
            b.onResolve({ filter: /^@haots\/physics-rapier(?:\/.*)?$/ }, () => ({
              path: 'haots-null-physics',
              namespace: 'haots-null-physics',
            }));
            b.onLoad({ filter: /.*/, namespace: 'haots-null-physics' }, () => ({
              contents:
                "import { NullPhysicsWorld } from '@haots/core';\n" +
                'export function createRapierPhysics() { return new NullPhysicsWorld(); }\n' +
                'export { NullPhysicsWorld as RapierPhysicsWorld };\n',
              loader: 'js',
              resolveDir: frameworkDir || root,
            }));
          }
          if (!withHao2d) {
            b.onResolve({ filter: /vendor[\\/]hao2d-three\.js$/ }, () => ({
              path: 'haots-null-hao2d',
              namespace: 'haots-null-hao2d',
            }));
            b.onLoad({ filter: /.*/, namespace: 'haots-null-hao2d' }, () => ({
              contents: 'export const Hao2dThreeRuntime = undefined;\n',
              loader: 'js',
            }));
          }
          if (!withGltf) {
            b.onResolve({ filter: /loaders[\\/]GLTFLoader\.js$/ }, () => ({
              path: 'haots-null-gltf',
              namespace: 'haots-null-gltf',
            }));
            b.onLoad({ filter: /.*/, namespace: 'haots-null-gltf' }, () => ({
              contents: 'export const GLTFLoader = undefined;\n',
              loader: 'js',
            }));
          }
        },
      });
    }
    plugins.push(makeFrameworkResolvePlugin(frameworkDir || root, gameDir));
    return plugins;
  };

  const skipped = [];
  if (!withPhysics && !forceNoPhysics) skipped.push('Rapier 物理');
  if (!withHao2d && !forceNoHao2d) skipped.push('Hao2D');
  if (!withGltf && !forceNoGltf) skipped.push('GLTFLoader');
  if (skipped.length > 0) {
    console.log(`[web] ${game} 未检测到 ${skipped.join(' / ')} 调用，已自动剔除`);
  }

  // --code-only：只重打代码包并替换页面里的 script 引用，资源目录与注入块原样保留
  if (codeOnly) {
    const htmlPath = path.join(outDir, 'index.html');
    if (!existsSync(htmlPath)) {
      throw new Error(`[web] ${outDir} 里没有 index.html：请先做一次完整导出，再用「同步代码」`);
    }
    const result = await build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      target: ['es2020'],
      minify,
      sourcemap: false,
      legalComments: 'none',
      define: { 'process.env.NODE_ENV': '"production"' },
      banner: { js: 'globalThis.__HAOTS_OFFSET_RESOURCES__=true;' },
      logLevel: 'warning',
      metafile: true,
      absWorkingDir: gameDir,
      resolveExtensions: ['.ts', '.tsx', '.mjs', '.js', '.json'],
      nodePaths: frameworkDir
        ? [path.join(gameDir, 'node_modules'), path.join(frameworkDir, 'node_modules')]
        : undefined,
      plugins: buildPlugins(),
    });
    const code = result.outputFiles[0].contents;
    const codeName = `game_${hash8(code)}.js`;
    await writeFile(path.join(outDir, codeName), code);

    let html = ensureStartupShell(await readFile(htmlPath, 'utf8'), game);
    const codePattern = /<script\s+type="module"\s+src="\.\/game_[A-Za-z0-9]+\.js"\s*><\/script>/;
    if (!codePattern.test(html)) {
      throw new Error(`[web] ${outDir}/index.html 里没有代码包引用，请先重新完整导出一次`);
    }
    html = html.replace(codePattern, `<script type="module" src="./${codeName}"></script>`);
    await writeFile(htmlPath, html, 'utf8');

    for (const entryName of await readdir(outDir)) {
      if (/^game_[A-Za-z0-9]+\.js$/.test(entryName) && entryName !== codeName) {
        await rm(path.join(outDir, entryName), { force: true });
      }
    }
    console.log(`[web] ${game} 代码更新完成 → ${outDir}（${codeName}，资源未改动）`);
    return;
  }

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  // 1) 代码：esbuild 打包成单文件 ESM（文件名带 hash，便于长缓存）
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: ['es2020'],
    minify,
    sourcemap: false,
    legalComments: 'none',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'globalThis.__HAOTS_OFFSET_RESOURCES__=true;' },
    logLevel: 'warning',
    metafile: true,
    absWorkingDir: gameDir,
    resolveExtensions: ['.ts', '.tsx', '.mjs', '.js', '.json'],
    nodePaths: frameworkDir
      ? [path.join(gameDir, 'node_modules'), path.join(frameworkDir, 'node_modules')]
      : undefined,
    plugins: buildPlugins(),
  });
  const code = result.outputFiles[0].contents;
  const codeName = `game_${hash8(code)}.js`;
  await writeFile(path.join(outDir, codeName), code);

  // 2) 资源：全部带 hash，本地/远程合并成一份（先出资源，页面才知道元数据文件名）
  let assets = null;
  if (withAssets) assets = await buildWebAssets(publicDir, outDir);

  // 3) 页面：把 vite 的开发入口换成打包产物，并注入基址 + 元数据文件名
  const htmlSource = await readFile(path.join(gameDir, 'index.html'), 'utf8');
  let html = htmlSource.replace(
    /<script\s+type="module"\s+src="\/src\/web\/main\.ts"\s*><\/script>/,
    `<script type="module" src="./${codeName}"></script>`,
  );
  if (html === htmlSource) {
    throw new Error(`[web] ${game}/index.html 里没找到 <script type="module" src="/src/web/main.ts">`);
  }
  html = ensureStartupShell(html, game);
  await writeFile(
    path.join(outDir, 'index.html'),
    applyInjectBlock(html, renderInjectBlock(assets), game),
    'utf8',
  );

  console.log(
    `[web] ${game} → ${outDir}` +
      `（game.js ${kib(code.length)}${minify ? '' : '，未压缩'}）` +
      (assets ? `，资源 ${assets.hashed} 个 / ${mib(assets.totalBytes)}（全 hash）` : '，跳过资源') +
      `，用时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
  );
}

async function main() {
  // 客户端模式：单项目、单输出目录（--out 即最终目录）
  if (gameDirArg) {
    const gameDir = path.resolve(root, gameDirArg);
    if (!existsSync(path.join(gameDir, 'src/web/main.ts'))) {
      throw new Error(`[web] ${gameDir}/src/web/main.ts 不存在`);
    }
    await buildGame(path.basename(gameDir), gameDir, outRoot);
    console.log(`[web] 产物目录 ${outRoot}，可直接用静态服务器托管`);
    return;
  }

  const all = await discoverGames();
  const targets = positional.length > 0 ? positional : all;
  for (const game of targets) {
    if (!all.includes(game)) {
      throw new Error(`[web] 找不到游戏 ${game}（需要 games/${game}/src/web/main.ts 与 index.html）`);
    }
  }
  if (targets.length === 0) {
    console.warn('[web] games/ 下没有可构建的 web 游戏');
    return;
  }

  for (const game of targets) await buildGame(game, path.join(gamesRoot, game), path.join(outRoot, game));

  console.log('');
  console.log(`[web] 完成：${targets.join('、')}`);
  console.log(`[web] 产物目录 ${path.relative(root, outRoot)}/，直接用静态服务器托管即可，例如：`);
  console.log(`      npx serve ${path.relative(root, outRoot)}/${targets[0]}`);
  console.log(
    `[web] 资源基址：${assetBase}` +
      (!baseFlag ? '（相对页面，放在任意子目录/上下文都能用）' : '（--base 指定的绝对/根路径）'),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
