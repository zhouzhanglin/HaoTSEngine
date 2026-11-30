/**
 * `npm run help`：列出手上的全部命令（npm 脚本 + 常用参数 + Unity 菜单）。
 *
 * 用法：
 *   npm run help                 # 全部分组
 *   npm run help -- weixin       # 只显示匹配关键字的条目
 *   npm run help -- --all        # 含未收录说明的脚本
 *
 * 说明文本维护在本文件；脚本清单来自 package.json —— 新增脚本但没写说明时，
 * 结尾会提示「未收录说明」，避免文档悄悄漂移。
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

/** 命令行参数：第一个非 `--` 开头的是过滤关键字 */
const args = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
const keyword = args[0]?.toLowerCase() ?? '';
const showAll = process.argv.includes('--all') || process.argv.includes('-a');

const GROUPS = [
  {
    title: '框架通用（不需要游戏目录）',
    entries: [
      { script: 'help', desc: '显示本清单（npm run help -- <关键字> 过滤，--all 含未收录项）' },
      { script: 'build', desc: '按 workspaces 构建全部包（npm run build --workspaces --if-present）' },
      { script: 'assets', desc: '按 assets/manifest.json 同步资产到两端，导出 slices.json / atlas.json' },
      { script: 'edit:assets', desc: '启动资源说明编辑器（描述 / 标签 / 九宫格），Ctrl+C 退出' },
      { script: 'hao2d:convert', desc: '把工程里的 *_ske.json 转成 .hao2d 并删中间 JSON' },
      { script: 'gen:bridge', desc: '从 C# 桥接源码生成 packages/backend-unity/src/bridge.generated.ts', flags: '--check 只校验不写' },
      { script: 'gen:bridge:check', desc: '= gen:bridge --check（CI 用，生成物与 C# 不一致即失败）' },
      { script: 'sync:unity', desc: '把 unity6-bridge/Assets/HaoTS 同步到其它 Unity 工程', flags: '--check 只报告差异' },
      { script: 'sync:unity:check', desc: '= sync:unity --check（只报告差异，不改文件）' },
      { script: 'test', desc: '单测（框架 packages/*/tests，游戏自己的 tests 一起跑）' },
      { script: 'test:tools', desc: '工具链单测（资产管线的远程资源纯函数：hash / 清单 / tag 并集）' },
      { script: 'typecheck', desc: '全量类型检查（tsc --noEmit）' },
      { script: 'lint', desc: 'ESLint + 架构隔离规则' },
      { script: 'check', desc: 'typecheck + check:urls + gen:bridge:check + models:lint + test（提交前跑这个）' },
      { script: 'check:urls', desc: '资源 URL 守卫：禁止绕过 resolveAssetUrl 直接拼 ${base}/…（带 hash / CDN 部署会 404）' },
      { script: 'models:lint', desc: '模型体检：解码器缺失 / 缺外部依赖 / 缺 UV·NORMAL / 体积超限' },
      { script: 'models:install', desc: 'Unity batchmode 安装 glTFast（两个工程各一次）' },
      { script: 'models:install:6', desc: '只给 unity6-bridge 装 glTFast' },
      { script: 'models:install:2022', desc: '只给 unity2022-bridge 装 glTFast' },
      { script: 'models:codecs', desc: 'Unity batchmode 安装 Draco / meshopt / KTX2 解码器' },
      { script: 'install:puerts', desc: '安装 Puerts core + v8（含 iOS jitless）；框架包已内置，仅在升级时需要' },
      { script: 'install:puerts:ios', desc: 'install:puerts 的等价别名（iOS 不需要换后端）' },
      { script: 'clean:games', desc: '清空游戏资源回到纯框架状态', flags: '--dry-run 只预演' },
    ],
  },
  {
    title: '需要游戏名（games/<name>/）',
    entries: [
      { script: 'dev', desc: '启动游戏的浏览器端；自动发现 games/* 的 dev 脚本', flags: '-- <name> | --list 只列清单 | --all 全启' },
      { script: 'dev:list', desc: '只列出 games/ 下的游戏清单' },
      { script: 'build:unity', desc: '打包 Unity 用 JS（压缩 + AES 加密）并准备同名场景', flags: '-- <name> | --project <工程> | --no-encrypt | --no-minify | --no-scene' },
      { script: 'verify:unity', desc: 'Mock 桥接跑产物冒烟（不需要 Unity）', flags: '-- --bundle haots-<name>.js' },
      { script: 'build:web', desc: '打包 Web 静态站点到 dist/web/<游戏>/（资源全部带 hash，可直接部署 CDN/静态托管）', flags: '-- <name> | --out <目录> | --base <基址> | --no-minify | --no-assets' },
      { script: 'build:weixin', desc: '打包微信小游戏到 weixin/（主包 + 物理分包 + 资源分包 + 包体校验）', flags: '-- <name> | --split | --cdn <url> | --remote-base <url> | --appid <id> | --lib <ver>' },
      { script: 'verify:weixin', desc: 'Mock wx 冒烟（平台 / 存储 / 输入 / 音频 / WASM / 物理懒加载）' },
      { script: 'models:prefab', desc: '把 glb 生成 Unity Prefab（需要工程内可编辑覆盖时才用）' },
      { script: 'setup:unity', desc: '首次安装 Puerts（install:puerts 的别名）' },
      { script: 'pack:framework', desc: '把框架打包成 zip（含 weixin/ 模板，不含游戏）', flags: '--target unity6|unity2022 | --out <path> | --no-verify' },
      { script: 'pack:framework:unity6', desc: '只出 Unity 6 那个包' },
      { script: 'pack:framework:unity2022', desc: '只出 Unity 2022 那个包' },
    ],
  },
];

/** Unity 编辑器菜单（C# 侧，不进 npm scripts） */
const UNITY_MENUS = [
  ['HaoTSGame/场景/创建 Demo 场景', '生成/复用场景并指向当前包，首次打开工程跑这个'],
  ['HaoTSGame/场景/修复 UIDocument（生成 PanelSettings）', '场景里的 UIDocument 丢了 PanelSettings 时补回来'],
  ['HaoTSGame/场景/切换包为 Demo、切换 JS 包…', '在 Resources/haots/*.bytes 之间切换'],
  ['HaoTSGame/资源/生成 UI 字体资产（FontAsset SDF）', '由 OTF 生成持久化 SDF FontAsset'],
  ['HaoTSGame/资产/Hao2D 转换运行时数据', '= npm run hao2d:convert'],
  ['HaoTSGame/资产/配置贴图导入设置 / 重导图集纹理（关闭 Mipmap）', '按命名约定批量修正导入设置'],
  ['HaoTSGame/资产/安装 glTFast / 解码器 / 导入为 Prefab / 检查模型导入', '= models:install / models:codecs / models:prefab'],
  ['HaoTSGame/UI/应用标准设计分辨率（1080×1920 Expand）', '把现有 PanelSettings 改到标准分辨率'],
  ['HaoTSGame/自检/运行双端自检', '不进 Play 也能验证 Puerts + 物理 + UI + 存档'],
];

const matches = (haystack) => !keyword || haystack.toLowerCase().includes(keyword);

/** 终端显示宽度：CJK / 全角字符占两列，否则表格会错位 */
const displayWidth = (text) =>
  [...text].reduce((sum, char) => sum + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6a\uff00-\uff60\uffe0-\uffe6]/.test(char) ? 2 : 1), 0);

const pad = (text, width) => text + ' '.repeat(Math.max(1, width - displayWidth(text)));

const described = new Set();
const scriptWidth =
  Math.max(...GROUPS.flatMap((group) => group.entries.map((entry) => displayWidth(`npm run ${entry.script}`)))) + 2;

console.log(`HaoTSGame ${pkg.version} —— 命令清单${keyword ? `（过滤：${keyword}）` : ''}`);
console.log(`用法：npm run help -- <关键字>，例如 npm run help -- weixin；npm run <命令> 执行`);

let printed = 0;
for (const group of GROUPS) {
  const visible = group.entries.filter((entry) => {
    described.add(entry.script);
    return matches(`${entry.script} ${entry.desc} ${entry.flags ?? ''}`);
  });
  if (visible.length === 0) continue;

  console.log(`\n${group.title}`);
  for (const entry of visible) {
    const scriptName = pkg.scripts[entry.script] ? `npm run ${entry.script}` : `npm run ${entry.script}（package.json 里没有）`;
    console.log(`  ${pad(scriptName, scriptWidth + 4)}${entry.desc}`);
    if (entry.flags) console.log(`  ${' '.repeat(scriptWidth + 4)}参数：${entry.flags}`);
    printed += 1;
  }
}

const menus = UNITY_MENUS.filter(([menu, desc]) => matches(`${menu} ${desc}`));
if (menus.length > 0) {
  console.log('\nUnity 编辑器菜单（C# 侧）');
  const menuWidth = Math.max(...menus.map(([menu]) => displayWidth(menu))) + 2;
  for (const [menu, desc] of menus) console.log(`  ${pad(menu, menuWidth)}${desc}`);
  printed += menus.length;
}

if (printed === 0) {
  console.log(`\n没有匹配「${keyword}」的命令。`);
}

const undescribed = Object.keys(pkg.scripts).filter((script) => !described.has(script));
if (undescribed.length > 0 && (showAll || !keyword)) {
  console.log(`\n未收录说明：${undescribed.join(', ')}`);
}

console.log('\n详细约定见 README「常用命令」：框架通用命令 / 需要游戏目录的命令');
