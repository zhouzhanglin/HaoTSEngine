/**
 * 把框架打包成可复用的 zip（不含任何具体游戏内容）。
 *
 * 用途：开新项目时解压即用——packages / tools / 字体资产 / 说明文档，
 * 外加**一个** Unity 桥接工程（带它自己的 `Packages/core` 与 `Packages/v8`）。
 *
 * 为什么按 Unity 版本分开出包：两个工程的 Unity 版本、URP、ProjectSettings 互不通用，
 * `Packages/v8` 的原生库也是各自安装的（约 240MB/工程），合在一起既打不动也容易串版本。
 *
 * 用法：
 *   npm run pack:framework                        # 两个版本各出一个 zip
 *   npm run pack:framework -- --target unity6     # 只出 Unity 6 那个
 *   npm run pack:framework -- --target unity2022  # 只出 2022 那个
 *   npm run pack:framework -- --out /tmp/x.zip    # 指定输出（多目标时自动加 -unity6/-unity2022 后缀）
 *   npm run pack:framework -- --no-verify         # 跳过包内自检
 *
 * 含 `weixin/`（微信小游戏工程模板：README / config.json / loading.png / game.json /
 * project.config.json），只排除 `build:weixin` 的产物与本机私有配置（见 EXCLUDED_PREFIXES）。
 *
 * 明确排除：games（具体游戏）、node_modules、.git、各 Unity 工程的生成目录
 *          （Library/Temp/_Temp/Logs/…，包括构建产生的 APK）、编译产物（Resources/haots 里的 JS 包）、
 *          **另一个** Unity 工程、nodejs 后端残留，以及 assets/ 下除字体与清单外的所有内容。
 *
 * **保留** `Packages/core`（Puerts 核心包，含各平台原生库，约 17MB/工程）与
 * `Packages/v8`（V8 后端，含 Android/iOS/桌面原生库，约 240MB/工程）：
 * 解压即可打开 Unity 工程，不需要先跑 `npm run install:puerts`。
 *
 * 也保留 Unity 工程里的 `Assets/TextMesh Pro/`（TMP Essential Resources：TMP Settings、
 * 默认字体与着色器）：UGUI 文本依赖它，带进包后解压即可显示文字，
 * 不用在 Unity 里手动 Import TMP Essential Resources（缺了真机上会空引用）。
 * 注意它属于 Unity 工程内部路径，不受下面 `assets/` 白名单影响。
 */
import { access, mkdir, open, readFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { root } from './unity-projects.mjs';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version ?? '0.0.0';
const verify = !args.includes('--no-verify');
const outArg = argValue('--out', null);

/** 每个 zip 只装一个 Unity 工程；suffix 用于输出文件名 */
const VARIANTS = [
  { project: 'unity6-bridge', suffix: 'unity6' },
  { project: 'unity2022-bridge', suffix: 'unity2022' },
];

/** --target：all（默认）/ unity6 / unity2022，也接受完整工程名 */
function selectVariants(value) {
  const raw = (value ?? 'all').trim().replace(/\/+$/, '');
  if (raw === '' || raw === 'all') return VARIANTS;

  const hit =
    VARIANTS.find((variant) => variant.suffix === raw) ??
    VARIANTS.find((variant) => variant.project === raw) ??
    VARIANTS.find((variant) => variant.project.endsWith(raw));

  if (!hit) {
    throw new Error(
      `未知目标: ${raw}（可选 ${VARIANTS.map((variant) => variant.suffix).join(' / ')} / all）`,
    );
  }
  return [hit];
}

const variants = selectVariants(argValue('--target', 'all'));

/** 输出路径：默认 dist/haotsgame-framework-<version>-<suffix>.zip */
function outPathFor(variant) {
  if (!outArg) {
    return path.resolve(root, `dist/haotsgame-framework-${version}-${variant.suffix}.zip`);
  }

  const resolved = path.resolve(root, outArg);
  // 单目标时尊重 --out 原值；多目标时在扩展名前插版本后缀，避免互相覆盖
  if (variants.length === 1) return resolved;

  const parsed = path.parse(resolved);
  return path.join(parsed.dir, `${parsed.name}-${variant.suffix}${parsed.ext || '.zip'}`);
}

/** 整段排除的目录 / 文件（相对仓库根，前缀匹配） */
const EXCLUDED_PREFIXES = [
  'games/',
  'node_modules/',
  '.git/',
  '.cache/',
  '.codebuddy/',
  'dist/',
  'puerts-master/',
  // `tools/asset-editor/` 要随框架包分发：新工程也需要 `npm run edit:assets` 来维护资产说明。
  // assets/ 下的游戏素材与管线产物统一由 isPackedAsset 白名单排除，不再逐个列目录。
  //
  // Unity 生成物（体积大、可重新生成）按 `*-bridge` 通配排除，见 UNITY_GENERATED_DIRS。
  // 注意 `Assets/HaoTS/UI Toolkit/` **不**整体排除：运行时主题是 UI 必需资产。
  // 但 `HaoTSPanelSettings.asset` 要排除 —— 现有工程的这份资产还停在历史设计稿 390×844，
  // 带上它会让新工程继承旧分辨率；让新工程跑一次菜单生成，拿到的才是标准
  // （1080×1920 + Expand，见 `HaoTSBridge.DesignWidth`）。
  //
  // `Packages/v8/` **不**排除：框架包要自带 V8 后端（Android/iOS/桌面原生库），
  // 否则解压后还得联网跑 install:puerts 才能启动。
  // 只装 v8；nodejs 列出来，防止本机残留的旧后端目录被误打包
  'unity6-bridge/Packages/nodejs/',
  'unity6-bridge/Assets/HaoTS/Scenes/',
  'unity6-bridge/Assets/HaoTS/Resources/',
  'unity6-bridge/Assets/HaoTS/Generated/',
  'unity6-bridge/Assets/HaoTS/UI Toolkit/HaoTSPanelSettings.asset',
  'unity5-bridge/',
  'unity2022-bridge/Packages/nodejs/',
  'unity2022-bridge/Assets/HaoTS/Scenes/',
  'unity2022-bridge/Assets/HaoTS/Resources/',
  'unity2022-bridge/Assets/HaoTS/Generated/',
  'unity2022-bridge/Assets/HaoTS/UI Toolkit/HaoTSPanelSettings.asset',
  // 微信小游戏：`weixin/` 整个目录随框架包分发（README / config.json / loading.png /
  // game.json / project.config.json 都是通用模板），只排除 `npm run build:weixin` 的产物
  // 与本机私有的开发者工具配置 —— 与 `.gitignore` 保持一致。
  'weixin/game.js',
  'weixin/assets/',
  'weixin/physics/',
  'weixin/libs/',
  'weixin/bundle/',
  'weixin/project.private.config.json',
  'weixin/remote/',
];

/** 单文件排除（后缀 / 名字） */
const EXCLUDED_NAMES = new Set(['.DS_Store']);

/** 打包进 zip 的根级条目 */
const ROOT_ENTRIES = [
  'README.md',
  'package.json',
  'tsconfig.json',
  'tsconfig.base.json',
  'eslint.config.js',
  '.gitignore',
  '.eslintrc.cjs',
];

/** 每个版本共用的目录（weixin/ 只带 README，产物由 build:weixin 生成） */
const SHARED_DIRECTORIES = ['packages', 'tools', 'assets', 'weixin'];

/**
 * 任意 `*-bridge` 工程下的 Unity / 构建生成目录。
 * 按目录名通配（与 .gitignore 一致），新增 Unity 版本时不会漏掉 `_Temp`（APK、Burst 调试信息等）。
 */
const UNITY_GENERATED_DIRS = new Set([
  'Library', 'Temp', '_Temp', 'Obj', 'obj', 'Logs', 'UserSettings',
  'MemoryCaptures', 'Recordings', 'Build', 'Builds',
]);

/** 框架包里 assets/ 只带字体与清单；其余都是具体游戏的资源或 npm run assets 的产物 */
const isPackedAsset = (relative) =>
  relative === 'assets/fonts' ||
  relative.startsWith('assets/fonts/') ||
  relative === 'assets/manifest.json';

const isExcluded = (relative) => {
  const name = path.basename(relative);
  if (EXCLUDED_NAMES.has(name)) return true;
  if (relative.endsWith('.csproj') || relative.endsWith('.sln')) return true;

  const [project, second] = relative.split('/');
  if (project.endsWith('-bridge') && UNITY_GENERATED_DIRS.has(second)) return true;
  if (relative.startsWith('assets/') && !isPackedAsset(relative)) return true;

  // 以 '/' 结尾的按目录前缀匹配；否则按**完整路径**精确匹配。
  // 否则 'weixin/game.js' 会把 'weixin/game.json' 一起排掉（.js 是 .json 的前缀）
  return EXCLUDED_PREFIXES.some((prefix) =>
    prefix.endsWith('/')
      ? relative === prefix.slice(0, -1) || relative.startsWith(prefix)
      : relative === prefix,
  );
};

async function walk(relativeDir, out) {
  const absolute = path.join(root, relativeDir);
  let entries;
  try {
    entries = await readdir(absolute, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const relative = path.posix.join(relativeDir, entry.name);
    if (isExcluded(relative)) continue;

    if (entry.isDirectory()) {
      await walk(relative, out);
    } else if (entry.isFile()) {
      out.push(relative);
    }
  }
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

/** 收集某个版本要打包的文件：共享目录 + 它自己的 Unity 工程 */
async function collectFiles(project) {
  const listed = [];

  for (const entry of ROOT_ENTRIES) {
    try {
      const info = await stat(path.join(root, entry));
      if (info.isFile()) listed.push(entry);
    } catch {
      /* 可选文件，不存在就跳过 */
    }
  }

  for (const directory of SHARED_DIRECTORIES) await walk(directory, listed);
  // 只走自己的工程，另一个自然进不来
  await walk(project, listed);

  listed.sort();

  // 目录的 `.meta` 只有在其内部确实有文件时才带上。
  // 被排除的目录（Scenes/、Resources/…）或只装了 .DS_Store 的空目录，
  // 留一个孤立的 meta 会让 Unity 导入时报警告，没有任何价值。
  const names = new Set(listed);
  return listed.filter((file) => {
    if (!file.endsWith('.meta')) return true;

    const target = file.slice(0, -'.meta'.length);
    if (names.has(target)) return true;
    return listed.some((other) => other.startsWith(`${target}/`));
  });
}

/**
 * 具体示例项目的名字（自检用）：框架包是通用模板，
 * 「我们有个 fps-arena 示例」这类案例说明属于 games/ 仓库，不进框架包。
 */
const PROJECT_NAME_PATTERN =
  /(fps-arena|skeleton-cave|physics-lab|games_fps|haots-rpg|haots-physics-lab|训练场|骸骨)/i;

/** 框架包里不该出现的路径（自检用）。v8 是**要**的，nodejs 不要 */
const FORBIDDEN = [
  /^node_modules\//,
  /^\.git\//,
  /\/Library\//,
  /\/(?:Temp|_Temp)\//,
  /Packages\/nodejs\//,
  /\.js\.bin$/,
];

// ---------------------------------------------------------------- 内容改写

/** 根 package.json：去掉 games 工作区与依赖具体游戏的脚本 */
async function packedPackageJson() {
  const source = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

  const scripts = {
    typecheck: source.scripts.typecheck,
    lint: source.scripts.lint,
    test: source.scripts.test,
    'install:puerts': 'node tools/install-puerts.mjs',
    'install:puerts:ios': 'node tools/install-puerts.mjs --backend v8',
    'sync:unity': source.scripts['sync:unity'],
    'sync:unity:check': source.scripts['sync:unity:check'],
    'gen:bridge': source.scripts['gen:bridge'],
    'gen:bridge:check': source.scripts['gen:bridge:check'],
    'models:lint': source.scripts['models:lint'],
    'models:codecs': source.scripts['models:codecs'],
    'models:install': source.scripts['models:install'],
    assets: source.scripts.assets,
    'hao2d:convert': source.scripts['hao2d:convert'],
    'edit:assets': source.scripts['edit:assets'],
    'clean:games': source.scripts['clean:games'],
    // 微信小游戏：`weixin/` 模板随包分发，这两条脚本要能直接用
    'build:web': source.scripts['build:web'],
    'build:weixin': source.scripts['build:weixin'],
    'verify:weixin': source.scripts['verify:weixin'],
    help: source.scripts.help,
    'check:urls': source.scripts['check:urls'],
    'test:tools': source.scripts['test:tools'],
    'pack:framework': source.scripts['pack:framework'],
  };

  return JSON.stringify(
    {
      name: 'haotsgame-framework',
      version,
      private: true,
      type: 'module',
      description: 'HaoTSEngine 框架包（不含具体游戏）：一份 TypeScript 代码同时跑 Three.js 与 Unity',
      workspaces: ['packages/*'],
      scripts: Object.fromEntries(Object.entries(scripts).filter(([, value]) => Boolean(value))),
      devDependencies: source.devDependencies,
      engines: source.engines,
    },
    null,
    2,
  );
}

/** README：去掉「示例工程」一节，并在开头标注这是框架发布包 */
async function packedReadme(variant) {
  const source = await readFile(path.join(root, 'README.md'), 'utf8');

  // 按二级标题切块，丢掉「示例工程」
  const blocks = source.split(/\n(?=## )/);
  const kept = blocks.filter((block) => !/^## 示例工程/.test(block));

  let text = kept.join('\n');
  text = text.replace(
    /> 上面的 `dev` \/ `build:web` \/ `build:unity` \/ `verify:unity`[\s\S]*?`"build:unity:mine": "node tools\/build-unity\.mjs <name>"`。/,
    '> 需要游戏名的命令（`dev` / `build:web` / `build:unity` / `verify:unity` / `setup:unity`）要有游戏目录。\n' +
      '> 本包不含游戏，添加 `games/<name>/` 并按同样方式补脚本后再执行，例如\n' +
      '> `"build:unity:mine": "node tools/build-unity.mjs <name>"`。',
  );

  // 显式标记的「示例仓库专有内容」整段删掉。
  // 为什么用标记而不是正则匹配表格：示例清单会增删，正则一改就失效，
  // 而且漏删的表现是「自检失败」，很容易被当成打包脚本坏了。
  text = text.replace(/<!-- pack:strip-start[\s\S]*?<!-- pack:strip-end -->\n?/g, '');

  const banner =
    `> **本包是框架发布包**（v${version}，${new Date().toISOString().slice(0, 10)} 导出），不含任何具体游戏。\n` +
    '> 把游戏放到 `games/<name>/`（见「新建一个游戏」），Unity 工程用菜单 `HaoTSGame/场景/创建 Demo 场景` 初始化。\n' +
    '>\n' +
    `> **本包只带一个 Unity 工程**：\`${variant.project}\`。\n` +
    '> 它已内置 `Packages/core`（Puerts 核心包）与 `Packages/v8`（V8 后端，含 Android/iOS/桌面原生库），\n' +
    '> 解压即可打开 Unity，**不需要**先跑 `npm run install:puerts`。\n' +
    '>\n' +
    '> 工程里也已内置 `Assets/TextMesh Pro/`（TMP Essential Resources），UGUI 文本开箱可用，\n' +
    '> **不需要**再执行 `Window > TextMeshPro > Import TMP Essential Resources`。\n';

  return text.replace(/^(# .+\n)/, `$1\n${banner}`);
}

/**
 * assets/manifest.json：只保留字体条目的资源数据。
 * 顶层只重建 version / description / assets，避免把 atlas.groups（指向游戏 ui/ 目录）
 * 这类游戏侧配置一起带进框架包；缺 atlas 配置时资产管线与编辑器都按空配置处理。
 */
async function packedManifest() {
  const source = JSON.parse(await readFile(path.join(root, 'assets/manifest.json'), 'utf8'));
  const assets = (source.assets ?? []).filter(
    (asset) => String(asset.source ?? '').split('/')[0] === 'fonts',
  );
  return `${JSON.stringify(
    {
      version: source.version ?? 1,
      description: '框架资产清单：只含 UI 字体。添加自己的资源后运行 npm run assets。',
      assets,
    },
    null,
    2,
  )}\n`;
}

/**
 * weixin/project.config.json：抹掉具体游戏的工程名。
 *
 * 这份文件随包分发（解压后开发者工具能直接识别工程类型），但 `projectname` 是
 * `haots-<游戏名>`，属于「某个游戏」的内容；框架包统一写成 `haots-framework`，
 * 首次 `build:weixin` 时会按实际游戏重新生成。
 */
async function packedWeixinProjectConfig() {
  const file = path.join(root, 'weixin/project.config.json');
  if (!(await exists(file))) return null;
  const source = JSON.parse(await readFile(file, 'utf8'));
  return `${JSON.stringify({ ...source, projectname: 'haots-framework' }, null, 2)}\n`;
}

function gamesReadme() {
  return [
    '# games/',
    '',
    '把你的游戏放在这里，一个游戏一个目录（目录名就是 `build:unity` 后面跟的名字）：',
    '',
    '```',
    'games/<name>/',
    '  package.json      name: @haots/example-<name>，依赖 @haots/core + 两个 backend',
    '  index.html        vite 入口',
    '  src/web/main.ts   new ThreeEngine(...) + 你的 game',
    '  src/unity/main.ts new UnityEngine(...)，导出 HaoTSMainStart / HaoTSFrame / HaoTSDispose',
    '  src/...           游戏代码（只 import @haots/core）',
    '  tests/            单测（npm test 会一起跑）',
    '  README.md         玩法 / 操作 / 进度',
    '```',
    '',
    '然后在根 `package.json` 里加对应脚本，例如：',
    '',
    '```json',
    '"dev:mine": "npm run dev -w @haots/example-<name>",',
    '"build:unity:mine": "node tools/build-unity.mjs <name>"',
    '```',
    '',
    '详细约定见根 `README.md` 的「新建一个游戏」。',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- zip 写入

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** 超过这个大小的文件按低压缩级别处理（原生库压缩比本来就一般，level 9 太慢） */
const BIG_FILE = 4 * 1024 * 1024;

/**
 * 逐条自检（写入前调用，此时 data 还在手里）。
 * 具体示例项目的名字不允许出现在包内任何文本里（案例属于 games/，框架包是通用模板）。
 */
function collectProblems(name, data, { otherProject }, problems) {
  if (FORBIDDEN.some((rule) => rule.test(name))) problems.push(`不该包含：${name}`);
  if (name.startsWith(`${otherProject}/`)) problems.push(`不该包含另一个 Unity 工程：${name}`);
  if (name.startsWith('assets/') && !isPackedAsset(name)) {
    problems.push(`不该包含非字体资产：${name}`);
  }
  // games/ 只允许放说明占位，不能有真正的游戏代码
  if (name.startsWith('games/') && name !== 'games/README.md') {
    problems.push(`不该包含游戏内容：${name}`);
  }

  // pack-framework.mjs 自身豁免 —— 它的模式串就是这份名单（元数据，不是案例）
  if (name === 'tools/pack-framework.mjs') return;
  if (!/\.(md|json|mjs|js|ts|cs|txt|asmdef|html|yml|yaml)$/i.test(name)) return;

  const match = PROJECT_NAME_PATTERN.exec(data.toString('utf8'));
  if (match) problems.push(`文本包含具体项目名 "${match[1]}"：${name}`);
}

/** 把一个版本打成 zip：边读边写，避免几百 MB 全部驻留内存 */
async function buildVariant(variant) {
  const project = variant.project;
  const otherProject = VARIANTS.find((item) => item.project !== project).project;
  const outFile = outPathFor(variant);

  if (!(await exists(path.join(root, project, 'Packages/v8/package.json')))) {
    throw new Error(
      `${project}/Packages/v8 未安装：先执行 npm run install:puerts（框架包必须内置 V8 后端）`,
    );
  }

  // 打包前就要确认 TMP 基础资源在工程里：缺了自检要等到整个 zip 写完才失败，太浪费。
  if (!(await exists(path.join(root, project, 'Assets/TextMesh Pro/Resources/TMP Settings.asset')))) {
    throw new Error(
      `${project}/Assets/TextMesh Pro 缺失（TextMesh Pro Essential Resources）：` +
        '先在 Unity 里执行 Window > TextMeshPro > Import TMP Essential Resources（或菜单 ' +
        'HaoTSGame/资源/生成 UI 字体资产（FontAsset SDF）），再重新打包',
    );
  }

  const files = await collectFiles(project);
  const overrides = new Map([
    ['package.json', await packedPackageJson()],
    ['README.md', await packedReadme(variant)],
    ['assets/manifest.json', await packedManifest()],
    ['games/README.md', gamesReadme()],
  ]);
  const weixinProjectConfig = await packedWeixinProjectConfig();
  if (weixinProjectConfig !== null) overrides.set('weixin/project.config.json', weixinProjectConfig);

  const present = new Set(files);
  // 只有 ZIP 里才存在的占位文件（例如 games/README.md）
  const names = [...files, ...[...overrides.keys()].filter((name) => !present.has(name))];

  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

  const problems = [];
  const written = new Set();
  const centralParts = [];
  let offset = 0;
  let totalBytes = 0;

  await mkdir(path.dirname(outFile), { recursive: true });
  const handle = await open(outFile, 'w');

  try {
    for (const name of names) {
      const override = overrides.get(name);
      const data = override !== undefined
        ? Buffer.from(override, 'utf8')
        : await readFile(path.join(root, name));

      if (verify) collectProblems(name, data, { otherProject }, problems);

      const nameBytes = Buffer.from(name, 'utf8');
      const crc = crc32(data);
      const deflated = deflateRawSync(data, { level: data.length > BIG_FILE ? 1 : 9 });
      const useDeflate = deflated.length < data.length;
      const payload = useDeflate ? deflated : data;
      const method = useDeflate ? 8 : 0;

      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4); // version needed
      local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(dosTime, 10);
      local.writeUInt16LE(dosDate, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(payload.length, 18);
      local.writeUInt32LE(data.length, 22);
      local.writeUInt16LE(nameBytes.length, 26);
      local.writeUInt16LE(0, 28);

      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4); // version made by
      central.writeUInt16LE(20, 6); // version needed
      central.writeUInt16LE(0x0800, 8);
      central.writeUInt16LE(method, 10);
      central.writeUInt16LE(dosTime, 12);
      central.writeUInt16LE(dosDate, 14);
      central.writeUInt32LE(crc, 16);
      central.writeUInt32LE(payload.length, 20);
      central.writeUInt32LE(data.length, 24);
      central.writeUInt16LE(nameBytes.length, 28);
      central.writeUInt16LE(0, 30); // extra
      central.writeUInt16LE(0, 32); // comment
      central.writeUInt16LE(0, 34); // disk
      central.writeUInt16LE(0, 36); // internal attrs
      central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external attrs: -rw-r--r--（>>> 0 转无符号）
      central.writeUInt32LE(offset, 42);

      await handle.write(local);
      await handle.write(nameBytes);
      await handle.write(payload);

      centralParts.push(central, nameBytes);
      offset += local.length + nameBytes.length + payload.length;
      totalBytes += data.length;
      written.add(name);
    }

    const centralBuffer = Buffer.concat(centralParts);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(written.size, 8);
    end.writeUInt16LE(written.size, 10);
    end.writeUInt32LE(centralBuffer.length, 12);
    end.writeUInt32LE(offset, 16);
    end.writeUInt16LE(0, 20);

    await handle.write(centralBuffer);
    await handle.write(end);
  } finally {
    await handle.close();
  }

  // 必备产物检查：少了任何一项，解压后都打不开工程
  if (verify) {
    const required = [
      'README.md',
      'assets/manifest.json',
      'packages/core/src/index.ts',
      'tools/pack-framework.mjs',
      `${project}/ProjectSettings/ProjectVersion.txt`,
      `${project}/Packages/core/package.json`,
      `${project}/Packages/v8/package.json`,
    ];
    for (const name of required) {
      if (!written.has(name)) problems.push(`缺少 ${name}`);
    }

    const fonts = [...written].filter((name) => name.startsWith('assets/fonts/'));
    if (fonts.length === 0) problems.push('缺少 assets/fonts/（框架 UI 字体）');

    const v8Plugins = [...written].filter((name) => name.startsWith(`${project}/Packages/v8/Plugins/`));
    if (v8Plugins.length === 0) problems.push(`缺少 ${project}/Packages/v8/Plugins/（V8 原生库）`);

    // TextMesh Pro 基础资源（TMP Settings 决定默认字体/着色器，SDF shader 负责实际渲染）：
    // 缺了它解压后 UGUI 文本在编辑器里不显示、真机上 LoadDefaultSettings 空引用。
    const tmpRequired = [
      `${project}/Assets/TextMesh Pro/Resources/TMP Settings.asset`,
      `${project}/Assets/TextMesh Pro/Shaders/TMP_SDF-Mobile.shader`,
    ];
    for (const name of tmpRequired) {
      if (!written.has(name)) problems.push(`缺少 ${name}（TextMesh Pro 必需资源）`);
    }

    const strayBridge = [...written].filter((name) => name.startsWith(`${otherProject}/`));
    if (strayBridge.length > 0) problems.push(`混入了 ${otherProject}/：${strayBridge[0]}`);
  }

  if (problems.length > 0) {
    await rm(outFile, { force: true });
    console.error(`[pack:framework] ${variant.suffix} 自检失败：`);
    for (const problem of problems.slice(0, 20)) console.error('  - ' + problem);
    process.exit(1);
  }

  const zipInfo = await stat(outFile);
  console.log(
    `[pack:framework] ${variant.suffix} → ${path.relative(root, outFile)}：` +
      `文件 ${written.size} 个，原始 ${(totalBytes / 1024 / 1024).toFixed(2)} MB，` +
      `压缩后 ${(zipInfo.size / 1024 / 1024).toFixed(2)} MB`,
  );

  // PanelSettings 是各工程跑编辑器菜单时生成的：缺了不影响打包，但解压后要补一次
  if (!written.has(`${project}/Assets/HaoTS/UI Toolkit/HaoTSPanelSettings.asset`)) {
    console.log(
      `[pack:framework] 提示：${project} 里还没有 PanelSettings（UI 必需资产），` +
        '解压后在 Unity 里执行 `HaoTSGame/场景/创建 Demo 场景` 会自动生成。',
    );
  }

  return { variant, outFile, zipInfo, count: written.size };
}

// 框架发布包里只带一个 Unity 工程，另一个目录天然不存在 —— 默认模式跳过它即可，
// 显式 --target 指定的那个缺失才算错。
const runnable = [];
for (const variant of variants) {
  if (await exists(path.join(root, variant.project))) {
    runnable.push(variant);
  } else if (variants.length === 1) {
    throw new Error(`工程不存在：${variant.project}`);
  } else {
    console.log(`[pack:framework] 跳过 ${variant.project}（目录不存在）`);
  }
}

if (runnable.length === 0) {
  console.log('[pack:framework] 没有可打包的 Unity 工程，什么都没做。');
  process.exit(0);
}

for (const variant of runnable) await buildVariant(variant);

if (verify) {
  console.log('[pack:framework] 自检通过：无 games / node_modules / Library / Temp / _Temp / nodejs 后端，assets 只含 fonts + manifest.json');
}

console.log(
  '[pack:framework] 每个包只带对应的 Unity 工程，并已内置 Packages/core + Packages/v8（V8 后端，iOS 为 jitless）；' +
    '换 Unity 版本或升级 Puerts 时才需要重跑 `npm run install:puerts`。',
);

// 清理上一次遗留的临时目录（历史版本，现在直接在内存/流里打包）
await rm(path.join(root, '.cache/framework-pack'), { recursive: true, force: true });
