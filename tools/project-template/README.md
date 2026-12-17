<!-- haots-template: 7 -->
# __NAME__

> 本文是**当前项目文档**；框架通用文档见 `docs/FRAMEWORK.md`。不要在这里维护框架 API / 双端差异。

由 **HaoTS Studio** 创建的项目：一份 TypeScript 游戏代码，同时运行在
**Web（Three.js）**、**微信小游戏**、**Unity（Puerts）** 与 **Native（HaoEngineCpp / SDL2）** 四端。

本项目是一份**完整可运行的轻量工作区**：带框架源码（`packages/`）、工具链（`tools/`）、
完整框架文档（`docs/FRAMEWORK.md`）、独立资源（`assets/`）与游戏代码（`games/__SLUG__/`）。
Unity 工程与 node_modules 由客户端按需生成/共享。

> `docs/FRAMEWORK.md` 是框架仓库的完整 README（API 索引、双端差异、已知限制、性能建议）。
> 本文件只列**这个项目必须遵守的规则**；遇到细节以 `docs/FRAMEWORK.md` 与
> `packages/core/src/index.ts` 为准。

## 目录

```
packages/                 框架源码（core / backend-three / backend-unity / backend-weixin / backend-native / physics-rapier）
tools/                    构建与资源工具（asset-pipeline / asset-editor / build-web / build-weixin / build-unity / build-native / export-ios-project / export-android-project / dev）
docs/FRAMEWORK.md         框架完整文档（随客户端内置框架更新）
games/__SLUG__/           游戏代码
  src/game.ts             玩法逻辑，三端共用（主要工作区）
  src/web/main.ts         浏览器入口
  src/unity/main.ts       Unity 入口（C# 只认 HaoTSMainStart / HaoTSFrame / HaoTSDispose）
  src/weixin/main.ts      微信小游戏入口
  unity/Shaders/          Unity shader 源文件（导出后复制到 Unity 工程）
  index.html              Vite 入口（含启动 loading 壳，可整块替换样式）
  vite.config.mjs         读 HAOTS_FRAMEWORK，把 @haots/* 指回框架源码
  public/                 资源管线输出（生成物，不要手改）
assets/                   本项目独立资源
  manifest.json           资源清单（path / source / notes / atlas / remote / persistent）
  fonts/                  UI 字体（NotoSansSC Regular/Bold，OFL）
exports/                  导出的 Web / 微信 / Unity / Native / iOS / Android 工程
project.json              项目元数据与导出记录（相对路径）
AGENTS.md                 给 AI / 协作者的硬性规则
```

## 快速开始

```bash
npm run dev                 # 启动 games/ 下的游戏（交互式选择）
npm run dev -- __SLUG__     # 直接启动本项目
npm run assets              # 按 manifest 生成 games/__SLUG__/public/assets
npm run edit:assets         # 资源说明编辑器（客户端「资源」页是同一个）
npm run typecheck
npm test
```

> 项目根的 `node_modules` 是指向客户端内置依赖的**只读链接**，
> 所以 `npx tsc -p tsconfig.json --noEmit`、Vite 与 AI 工具可以直接解析 `three` 等依赖。
> 要脱离客户端独立开发时，删掉这个链接再 `npm install`（npm 会建真实目录）。

## 框架规则（必须遵守）

1. **游戏逻辑只允许 `import '@haots/core'`**。
   `three`、`@haots/backend-*`、`@haots/physics-rapier` 只能出现在
   `src/web/main.ts`、`src/unity/main.ts`、`src/weixin/main.ts` 三个入口里。
2. **不要使用 three 的数学类型**：用框架自带的 `Vec3` / `Quat` / `Mat4`。
3. **资源一律写 `res://` 虚拟路径**，源文件登记到 `assets/manifest.json`；
   实际 URL 由后端计算，不要自己拼 `/assets/...`、`${base}/...`。
4. **设计分辨率 1080×1920 + Expand**：UI 数值按 1080 宽的设计稿写。
5. **UI 默认用 UGUI（`engine.ugui`）且采用「配置优先」工作流**：每个界面先在 `assets/ui/<Name>.ugui.json` 生成标准配置文件（`"format": "haots-ugui"`）并登记到 `assets/manifest.json`，运行时优先用 `await engine.ugui.loadPrefab(engine.assets, 'res://ui/<Name>.ugui.json')` 加载，再按 `key` 绑定事件与更新动态数据；在客户端「资源」页选中 `.ugui.json` 可直接可视化预览并编辑节点属性。声明式 UI（`engine.ui`）只在纯 Web 文本面板场景使用，同一块界面不要混写两套。
6. **坐标约定：前方为 `-Z`**（three / OpenGL 约定）；Unity 端由桥接层自动补偿 180° 偏航。
7. **`packages/` 与 `tools/` 是框架只读副本**：不要在里面改；升级由客户端负责。
8. **物理各端实现不同**：Web / 微信用 Rapier、Native 用 Jolt Physics、Unity 用自带 PhysX，接口一致但数值不同；
   用 `engine.physics.kind` 区分（`'rapier' | 'native-physics' | 'unity-physx'`），不要假设各端逐帧一致。
9. **新增视觉样式必须使用独立 shader**：不要修改框架自带的 `HaoTS/Standard` / `HaoTS/Unlit`，
   也不要往里面加游戏专属分支。新样式必须同时实现 Three / 微信与 Unity 两版，并保持同一风格名；
   Unity `.shader` 放在 `games/__SLUG__/unity/Shaders/`，导出后复制到 Unity 工程。
   详见 `docs/FRAMEWORK.md` 的「自定义 Shader / 材质策略」。
10. **启动 loading 只用于首场景**：首场景 tag 写在 `src/game.ts` 的 `FIRST_SCENE_TAGS`，
    Web / 微信入口用 `bootGame()` 推进进度；`bootGame()` 会等贴图 / 模型 / UGUI 图片就绪并渲染两帧后才关闭 loading。
    后续切场景必须自己做游戏内 loading。

## 设计分辨率与 UI 适配

设计分辨率固定 **1080×1920 + Expand**（短边撑满、长边补空间，设计稿整块永远完整可见）。

| 项 | 约定 |
| --- | --- |
| 参考分辨率 | Web 默认 1080×1920；Unity 的 `PanelSettings` 同样是 1080×1920 + Expand |
| 输入坐标 | `input.pointer` / `input.viewport` 已经是**设计稿像素**（左上原点），不要再自己换算屏幕像素 |
| 数值 | 字号 / 间距 / 圆角 / 定宽全部按 1080 宽的设计稿写，不要照抄 390×844 的历史数值 |

**Game 视图比例会变**（例如 100:216、3:4），所以布局不能写死绝对像素：

- 底部左右按钮：用 `bottom` 锚定，或按 `input.viewport.height` 动态计算位置；
- 顶部居中元素：`x = viewport.width / 2 - width / 2`，不要写死 x；
- 左右贴边元素：用左右锚点 + `sizeDelta`，不要用固定 x。

**文本测量两端不同**（Web 用 canvas 真实测量，Unity 用兜底估算：CJK 按全宽、拉丁按 0.55em）。
会被文本撑开的节点（按钮、标签、列表项）请**写死 `sizeDelta`**，不要依赖内容撑开。

**输入跟着画布走**：`input.pointer` 与 `input.viewport` 都是设计稿/面板像素，
不要再用 `container.clientWidth` 之类的屏幕值做拖动归一化，否则两端灵敏度会差好几倍。

## UI 动静分离与性能

「分 Canvas 就是分 batcher」：静止的 Canvas 不参与脏更新。渲染件这边语义相同 ——
**重新分段、顶点重烘都是按画布（`canvasRootId`）划分的**，所以把频繁变化的一层单独开一个画布，
就能把滚动/交互产生的重建隔离在那一层里。

`ugui-demo` 已经这么做了：

```ts
// 内容画布：滚动列表（ScreenSpaceCamera，由 UI 相机渲染）
const canvas = root.createCanvas('UGUI Demo Canvas');
canvas.getComponent(Canvas)!.renderMode = 'ScreenSpaceCamera';

// HUD 画布：固定顶栏（Overlay + sortOrder 10，永远压在内容之上，不依赖相机）
const hud = root.createCanvas('UGUI HUD Canvas');
const hudCanvas = hud.getComponent(Canvas)!;
hudCanvas.renderMode = 'Overlay';
hudCanvas.sortOrder = 10;
hud.addComponent(new CanvasScaler());   // 参考分辨率要与主画布一致，坐标才对得上

const header = solid(root, hud, 'header', 0, 0, 1080, 160, COLOR.bar);
```

建议的分层：

| 层 | 内容 | 特点 |
| --- | --- | --- |
| 内容画布（`sortOrder 0`） | 滚动列表、卡片、动效元素 | 变化频繁，重建留在这层 |
| HUD 画布（`sortOrder 10`） | 顶栏、状态、FPS、常驻按钮 | 几乎不动，通常只改几段文本 |

多画布每帧会多一次 `clearDepth` + pass 切换（几个微秒级），**层数控制在 2~3 层**。

引擎侧同样按画布分区（Unity 的 `CanvasUpdateRegistry` 语义）：

| 脏标记 | 作用域 |
| --- | --- |
| `hierarchyDirtyCanvases` | 位置重算只遍历**发生变化的画布**下的节点（`canvasMembers` 索引），静止画布不参与 |
| `batchGeometryAllDirtyCanvases` | 顶点重烘只遍历**这些画布的批次**，静止画布的批次连 hash 都不算 |
| `batchGeometryDirty`（逐节点集合） | 单个节点变化 → 只重烘包含它的批次 |

结构变化（节点增删 / `moveNode` 换父）会退化为整树重算，这是刻意保留的安全路径，
运行期的滚动/动画/改色都不会触发它。

Web 端的 UGUI 是逐节点绘制，性能预算按**节点数**算：

1. 图集 + 九宫格：同一张 `atlas/ui.png`，`Image.sprite` 写 `res://` 即可；
2. 连续同贴图元素尽量同父、紧挨着创建（合批）；
3. 少挂 `Shadow` / `Outline`（每个效果一次额外绘制，且不参与合批）；
4. 文本只在变化时改；动态数字给固定盒子 + 脏检查（高频变化会迁出图集）；
5. 静态界面不挂 `LayoutGroup`（一次排好就写死 `sizeDelta`）；
6. `ScrollRect` 列表自己做虚拟化（列表项数 = 节点数 = draw call）；
7. 裁剪用 `RectMask2D`（不做 alpha / 圆角，也不会跨兄弟 stencil）；
8. 手机端关 MSAA（UI 全是纹理，4x 采样是纯带宽开销）。

**性能红线：不要在热路径调原生桥**。`wx.getWindowInfo()` / `wx.getSystemInfoSync()` 单次约 40µs，
「每帧 × 每节点」都会调用一次就是灾难。窗口尺寸、像素比这类值要缓存，只在 resize 时失效。

## 资源

1. 把图片 / 音频 / 模型放进 `assets/` 对应目录（例如 `assets/ui/`、`assets/audio/`）。
2. 在 `assets/manifest.json` 里登记：

```json
{
  "path": "res://ui/Btn_Blue.png",
  "source": "ui/Btn_Blue.png",
  "notes": {
    "description": "主菜单开始按钮底图（给人也给 AI 读）",
    "tags": ["ui", "button"],
    "aiHint": "横向拉伸时中间文字区保持居中",
    "nineSlice": { "left": 34, "top": 36, "right": 35, "bottom": 51, "unit": "px" }
  }
}
```

3. 用客户端「资源」页或 `npm run edit:assets` 可视化编辑（描述 / 标签 / 九宫格 / 图集 / 远程目录；选中 `.ugui.json` 界面配置时中间实时预览 UI、右侧直接编辑节点与组件属性并保存）。
4. `npm run assets` 生成两端产物；客户端导出时会自动跑这一步。

补充约定：

- 已打进图集的图**不再单独输出**，渲染层按 `res://` 路径自动取子图，游戏代码不用改；
- 九宫格由 `slices.json` 下发，`Image` 写 `res://` 即自动带边框；
- 远程（CDN）目录在编辑器里勾选后，资源带内容 hash 输出，运行时仍然只写 `res://`；
- 字体已经登记（`res://fonts/...`），UI 直接用。

## 导出

在客户端「导出」页选择 Web / 微信小游戏 / Unity（2022 或 Unity 6），可自定义工程名：

- **Web**：静态站点（`index.html` + `game_<hash>.js` + 全 hash 的 `assets/`），可直接托管 / CDN；
- **微信小游戏**：`game.js` + `game.json` + `physics/` + `assets/` + `libs/`，微信开发者工具导入即可；
- **Unity**：完整工程副本（含 `Packages/core` + `Packages/v8` 与默认场景
  `Assets/HaoTS/Scenes/<游戏目录名>.unity`，`HaoTSDriver` 的 bundle 已填成 `haots-<游戏目录名>.js`），
  Build Settings 已加入该场景，打开工程直接 Play 即可。

代码或资源改动后点「同步」：只重新打包代码包 + 把有变化的资源写回已有导出工程
（Web 替换 `assets/` 与注入块，微信替换资源分包，Unity 更新 `Resources/haots/`），
不复制工程、不改导出配置。

升级 Studio 后，如果新版框架更新了 Unity C# 桥接，请从新版客户端重新导出 Unity 工程，让 C# 模板和 JS 包使用同一版框架。已有导出工程的「同步」只更新代码包和资源。涉及自定义网格、透明棋盘、烟花或弹窗动画时，请在 Unity Play Mode 中检查实际画面。实现约定见本项目的 `AGENTS.md`。

## 三端入口

游戏代码（`src/game.ts`）三端共用，入口只负责「选后端 + 启动」：

- `src/web/main.ts`：`getWebStartupLoader()` → `createThreeEngine({ container })` →
  `createGame(engine)` → `bootGame()` → 关闭启动壳
- `src/unity/main.ts`：导出 `HaoTSMainStart` / `HaoTSFrame` / `HaoTSDispose` / `HaoTSGameState`
- `src/weixin/main.ts`：`installWeixinPlatform()` → `createWeixinEngine({ holdLoading: true })` →
  `createGame(engine)` → `bootGame()` → `engine.finishLoading()`

首场景要预热的远程资源 tag 写在 `src/game.ts` 的 `FIRST_SCENE_TAGS`（来自
`assets/manifest.json` 的 `remote.dirs[].tags`）；它只服务于启动 loading，不要拿去做场景切换。
新增玩法时优先只改 `src/game.ts`；需要端特有能力时在对应入口做适配，
不要让 `src/game.ts` 直接依赖某个后端。

## 已知限制（会直接影响实现）

| 限制 | 影响 |
| --- | --- |
| UI 结构复用按 `key`（缺省用 id 或「类型+序号」） | 列表中间插入/删除会让后面的兄弟重建；列表项请显式给 `key` |
| UI 样式子集：`gap` 在 Unity 端未实现 | 用 margin 代替 |
| `overflow: auto/scroll` 只在 Web 生效 | Unity 端滚动必须用 `type: 'scroll'` 节点 |
| 透明材质 | Unity 端目前只支持不透明 |
| 动画混合是全骨骼的（无 AvatarMask） | 「上半身攻击 + 下半身跑步」只能靠权重近似 |
| 动画事件只属于主层 | 需要事件的片段设为主层（layers 第一层） |
| 环境贴图两端是近似 | three 是 PMREM 真实卷积，Unity 是半球环境光 + 128px Cubemap |
| 动画权重是相对值 | 后端会归一化，单层 `weight: 0.5` 与 `1` 表现相同 |
| 贴图导入靠命名约定 | `*_n` / `*_orm` / `*_ao` / `*_rough` / `*_metal` / `*_mask`，由 Unity 菜单批量修正 |
| 法线用屏幕空间导数构造 TBN | UV 接缝处可能有轻微方向偏差；低模强法线会拉伸 |
| `ormMap` 的 AO 走主 UV | 不支持第二套 UV |
| 不支持点云（Points） | 点状效果用 `Sprite` 或 `instances` |
| 线宽固定约 1 像素 | 需要粗线用细长面片（`MeshRenderer` + `quad`） |
| 3D 描边未实现 | 需要时按 `docs/FRAMEWORK.md` 的方案落地 |
| 实例化是即时绘制 | `Graphics.DrawMeshInstanced` 每帧提交，超过 1023 自动分批 |

完整清单、原因与取舍见 `docs/FRAMEWORK.md` 的「已知限制」与「双端一致性：踩过的坑」。

## 参考文档

- `docs/FRAMEWORK.md`：**框架完整文档**（能力地图、API 索引、UGUI 支持范围、补间/粒子/拖尾、
  双端一致性坑、性能实测、已知限制）
- `packages/core/src/index.ts`：**API 唯一权威清单**
- `tools/asset-editor/README.md`：资源字段 / 九宫格 / 图集 / 远程目录
- `AGENTS.md`：给 AI 的硬性规则与常见任务
