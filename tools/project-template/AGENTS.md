<!-- haots-template: 7 -->
# AGENTS.md —— 给 AI / 协作者的开发规则

本文件是**当前项目的硬性约束**。开始写代码前先读一遍；与它冲突的做法一律视为错误。
框架通用说明与原因见 `docs/FRAMEWORK.md`（框架完整文档），不要混入本文件。

项目：`__NAME__`（slug：`__SLUG__`）
游戏目录：`games/__SLUG__/`
框架源码：`packages/`（**只读副本，不要修改**）
工具链：`tools/`（**只读副本，不要修改**）

## 1. 允许修改的范围

| 路径 | 说明 |
| --- | --- |
| `games/__SLUG__/src/game.ts` | 玩法逻辑（主要工作区） |
| `games/__SLUG__/src/**` | 其它模块（建议按功能拆分文件） |
| `games/__SLUG__/src/web/main.ts` | 浏览器入口，可改引擎参数 |
| `games/__SLUG__/src/unity/main.ts` | Unity 入口，必须保留四个全局函数名 |
| `games/__SLUG__/src/weixin/main.ts` | 微信入口 |
| `games/__SLUG__/src/native/main.ts` | Native (C++ / iOS / Android) 可选入口；缺省时由 `build-native.mjs` 自动合成，若入口层注册了自定义 shader/材质则建此文件复用 `src/web/shaders/**` |
| `games/__SLUG__/src/web/shaders/**`、`games/__SLUG__/src/weixin/shaders/**` | Three / 微信 / Native 共用 GLSL shader 模块（Native 自动转译适配 Desktop GL3.3 / iOS ANGLE Metal / Android GLES3） |
| `games/__SLUG__/unity/Shaders/**` | Unity shader 源文件（导出后复制到 Unity 工程） |
| `games/__SLUG__/index.html` | 页面标题 / 容器样式 / 启动 loading 壳（可整块替换，保留 `HAOTS:STARTUP` 标记） |
| `games/__SLUG__/package.json` | 只加依赖；`name` 保持 `@haots/example-__SLUG__` |
| `assets/**` | 资源源文件 |
| `assets/manifest.json` | 资源登记（path/source/notes/atlas/remote/persistent） |

**不要改** `packages/`、`tools/`、`docs/`、`project.json`（导出记录由客户端维护）、
`games/__SLUG__/public/`（资源管线生成物）。

项目根的 `node_modules` 是指向客户端内置依赖的只读链接，`tsc` / `vite` 可直接使用；
不要在里面装包，也不要删除它（除非你要脱离客户端独立 `npm install`）。

## 2. 硬性禁止

1. **禁止**在 `games/__SLUG__/src/game.ts` 里 `import 'three'` 或任何 `@haots/backend-*`。
   后端引用只允许出现在 `src/web/main.ts`、`src/unity/main.ts`、`src/weixin/main.ts`、`src/native/main.ts`。
2. **禁止**使用 `THREE.Vector3` / `THREE.Quaternion` / `THREE.Matrix4`；
   用 `import { Vec3, Quat, Mat4 } from '@haots/core'`。
3. **禁止**自己拼资源 URL（`/assets/...`、`${base}/...`）；只写 `res://...`。
4. **禁止**在 `@haots/core` 层使用 `window` / `document` / `localStorage` /
   `sessionStorage` / `indexedDB`（Unity、微信与 Native 端没有完整 DOM 全局）。
   存档用 `engine.storage`，输入用 `engine.input`，音频用 `engine.audio`。
5. **禁止**在游戏逻辑里判断「当前是不是 Unity/微信」；能力差异用
   `scene.capabilities.*` / `engine.physics.kind` 判断，或放到入口层。
6. **禁止**手写 `packages/` 里的引擎实现来「临时绕过」API 缺失；需要新能力应改框架仓库。
7. **禁止**用固定屏幕像素做 UI 定位（见第 4 节），也禁止用「每帧 × 每节点」的方式调平台接口。
8. **禁止**修改框架自带 shader（`HaoTS/Standard` / `HaoTS/Unlit`），或往里面加游戏专属分支 / uniform。
   新增视觉样式必须使用独立 shader，并同时实现 Three（Web / 微信 / Native 共用）与 Unity 两版；只做单端不算完成。
   写 Three/Native GLSL 时遵守标准 GLSL ES 规范（浮点常量写 `1.0` 而非 `1`，不用桌面专属扩展），即可通过 C++ 预处理器同时支持 Desktop、iOS（ANGLE Metal）与 Android（GLES 3.0）。
9. **禁止**把 Unity shader 只写成 `src/unity/main.ts` 里的字符串。Unity 只认 `Assets/` 下经过导入的
   `.shader` 资产；源文件放 `games/__SLUG__/unity/Shaders/`，导出后复制到 Unity 工程。
   运行时用 `Shader.Find` 时，还要把 shader 加入 Always Included Shaders。
10. **禁止**把启动 loading 当成游戏内场景切换 loading。启动 loading 只覆盖到第一个界面可用；
    后续登录 / 大厅 / 关卡切换用 `scene.createScope()` + 游戏自己的 loading UI。

## 3. 必须遵守

- **资源走 `res://`**：新资源先放进 `assets/`，再登记到 `assets/manifest.json`
  （`path` 必须是 `res://...`，`source` 是 `assets/` 下的相对路径）。
- **首场景资源**：tag 写在 `src/game.ts` 的 `FIRST_SCENE_TAGS`（只取 `remote.dirs[].tags`）；
  Web / 微信入口用 `bootGame()` 预热，并在 `ready` 后关闭启动 loading。
- **设计分辨率 1080×1920 + Expand**：字号、间距、圆角都按 1080 宽设计稿写。
- **UI 默认用 UGUI 且必须配置优先**：每个 UGUI 界面先在 `assets/ui/<Name>.ugui.json` 生成标准界面配置文件（`"format": "haots-ugui"`）并登记到 `assets/manifest.json`；代码里**优先通过 `await engine.ugui.loadPrefab(engine.assets, 'res://ui/<Name>.ugui.json')` 加载配置**，再通过 `ui.requireComponent('<key>', Button / Text / ...)` 绑定事件与更新动态数据，不要在 `.ts` 里手写整棵静态 UI 节点树。桌面端「资源编辑」选中 `.ugui.json` 可直接预览界面并编辑节点属性。
- **会被文本撑开的节点写死 `sizeDelta`**：两端文本测量不同，靠内容撑开会错位。
- **补间必须 `attach`**：`const tweens = new TweenSystem(); tweens.attach(engine);`
  否则 `tweens.count` 有值但画面不动。
- **场景回收与资源卸载**：实体回收用 `scene.destroyEntity()` / `scene.createScope()`，不要直接 `entity.destroy()`（子节点会变成孤儿）；场景内加载的资产建议用 `scope.trackAsset(handle)` 托管，切场景时在 `scope.dispose()` 后调用 `await engine.assets.unloadUnused?.()` 释放无用资源（在资源编辑器中勾选「不卸载」的文件、目录及其打包图集会自动常驻跳过）。
- **物理运动交给控制器/刚体**：`createCharacter` 后不要再每帧 `transform.setPosition` 覆盖。
- **帧率无关**：所有移动/计时用 `dt`，不要按帧计数。
- **列表类 UI 显式给 `key`**：结构复用按 key 比对，缺省会按「类型+序号」导致插入后整段重建。
- **高频 HUD 与静态内容分 Canvas**：Unity 分 batcher，Web 按画布分段重建。

## 4. 设计分辨率与 UI 适配（最容易错）

| 项 | 约定 |
| --- | --- |
| 参考分辨率 | 1080×1920，匹配模式 Expand |
| 输入 / 视口 | `input.pointer`、`input.viewport` 已经是**设计稿像素**（左上原点） |
| 设计稿 | 所有字号 / 间距 / 圆角 / 定宽按 1080 宽写 |

Game 视图比例会变（100:216、3:4 等），布局**不能写死绝对像素**：

- 底部左右按钮：`bottom` 锚定，或按 `input.viewport.height` 动态算 y；
- 顶部居中：`x = input.viewport.width / 2 - width / 2`；
- 左右贴边：左右锚点 + `sizeDelta`，不要固定 x；
- 需要随屏幕伸缩的容器：锚点拉伸（`anchorMin/Max`），不要每帧读屏幕尺寸再手算。

## 5. UI 选择与 UGUI 支持范围

**默认 UGUI**（`engine.ugui`），它复刻了 Unity uGUI 的语义：

- 画布：`Canvas`（Overlay / ScreenSpaceCamera / WorldSpace）、`CanvasScaler`
  （`ScaleWithScreenSize` + `MatchWidthOrHeight` / `Expand` / `Shrink`）、`CanvasGroup`
- 布局：`RectTransform`（锚点 / 中心点 / `sizeDelta`）、`Horizontal/Vertical/GridLayoutGroup`、
  `LayoutElement`、`ContentSizeFitter`、`AspectRatioFitter`、富文本
- 控件：`Image` / `RawImage` / `MeshGraphic`（自定义非矩形网格，支持多边形/雷达图/顶点色/精确三角形命中） / `Text` / `Button` / `Toggle` / `ToggleGroup` / `Slider` /
  `Scrollbar` / `ScrollRect` / `Dropdown` / `InputField`
- 交互与效果：`EventSystem` + `GraphicRaycaster`（含多指、`Navigation`）、
  `Mask` / `RectMask2D`、`Outline` / `Shadow`

声明式 UI（`engine.ui`）只在「纯 Web 优先 + 文字密集面板」使用；两套**不要混写**（坐标与缩放口径不同）。

注意：`engine.ugui` 挂在**引擎句柄**上（`ThreeEngineHandle` / `UnityEngineHandle`），
`IEngine` 接口里没有它。玩法函数只依赖 `IEngine` 时，把参数类型收窄成
`IEngine & { ugui: UGUIRoot }`。

## 6. 已知限制（实现前先确认）

- UI 结构复用按 `key`；列表中间插入/删除会让后面的兄弟重建 → 列表项必须给 `key`。
- UI 样式子集：`gap` 在 Unity 端未实现（用 margin）；`overflow: auto/scroll` 只在 Web 生效
  （Unity 用 `type: 'scroll'` 节点）。
- 透明材质：Unity 端目前只支持不透明。
- 动画混合是全骨骼的（无 AvatarMask）；事件只属于主层。
- 动画权重是相对值（后端归一化），单层 `0.5` 与 `1` 表现相同。
- 环境贴图两端是近似（three 真实卷积，Unity 半球光 + 128px Cubemap）。
- 贴图导入靠命名约定（`*_n` / `*_orm` / `*_ao` / `*_rough` / `*_metal` / `*_mask`）。
- 法线用导数构造 TBN：UV 接缝可能偏差，低模强法线会拉伸。
- `ormMap` 的 AO 走主 UV，不支持第二套 UV。
- 不支持点云（Points）；点状效果用 `Sprite` 或 `instances`。
- 线宽固定约 1 像素；需要粗线用细长面片。
- 3D 描边未实现。
- 实例化是即时绘制（每帧提交，>1023 自动分批）。

完整原因与替代方案见 `docs/FRAMEWORK.md`。

## 7. 双端一致性：不要重复做的四件事

这些框架已经处理，**不要自己再写一遍**（写了反而两端不一致）：

1. **不要自己做 sRGB→Linear 转换**：材质色传 sRGB 原值，Unity 上传时会自动转；
   再转一次会整屏暗一个数量级。
2. **不要手动处理相机 180° 偏航 / X 轴镜像**：桥接层已补偿；输入映射由 `engine.viewMirrored` 处理。
3. **不要自己换算指针坐标**：`input.pointer` / `input.viewport` 已是设计稿像素。
4. **不要给地面这类大平面开投影**：桥接层会把「又大又薄」的图元设为只接收阴影。

另外：字体与行高由框架统一（同一份 OTF + 行高 1.49）；不要逐节点强制字体或改行高。

### Unity 导出时的网格、棋盘和弹窗

- 自定义 3D 网格按原图集坐标填写 UV。Unity 桥接会转换顶点和三角形绕序并保留 UV，移植旧项目时去掉为旧桥接添加的 U 轴补偿。
- 使用透明网格叠放的平面棋盘，若需要按相机深度排序，在棋盘相机上设置 `transparencySortMode: 'orthographic'`。投影方式仍由相机投影配置决定。
- 弹窗标题、插图和按钮挂在同一逻辑面板下，对面板设置 `localScale`。Unity 后端会把祖先缩放与缩放中心应用到子节点。
- 全屏 `MeshGraphic` 使用四边拉伸的节点。用 `node.transform.rect` 的宽高生成顶点，坐标空间使用 `'pixel'`（默认）或 `'normalized'`。动画结束后调用 `mesh.clear()`。

## 8. 性能红线

- **不要在热路径调原生桥**：`wx.getWindowInfo()` / `wx.getSystemInfoSync()` 单次约 40µs，
  「每帧 × 每节点」会直接掉帧。窗口尺寸 / 像素比要缓存，只在 resize 时失效。
- **静态界面不挂 `LayoutGroup`**：一次排好写死 `sizeDelta`。
- **文本只在变化时改**：动态数字给固定盒子 + 脏检查；高频变化会迁出图集。
- **`ScrollRect` 自己虚拟化**：列表项数 = 节点数 = draw call。
- **少挂 `Shadow` / `Outline`**：每个效果一次额外绘制且不参与合批。
- **裁剪用 `RectMask2D`**：不做 alpha / 圆角，不跨兄弟 stencil。
- **手机端关 MSAA**：UI 全是纹理，4x 采样是纯带宽开销。

## 9. 目录地图

```
games/__SLUG__/src/
  game.ts            玩法入口：createGame(engine) → GameHandle（dispose / state）
  web/main.ts        getWebStartupLoader() + createThreeEngine + createGame + bootGame
  unity/main.ts      HaoTSMainStart / HaoTSFrame / HaoTSDispose / HaoTSGameState
  weixin/main.ts     installWeixinPlatform() + createWeixinEngine({ holdLoading: true }) + bootGame
packages/core/src/   抽象层：Scene/Entity/Component/Transform/UGUI/Tween/Physics/Storage
packages/core/src/index.ts   ← 所有可用 API 的导出清单（先读它再写代码）
packages/backend-three/src/  Web 实现（渲染/输入/资产/音频/UGUI）
packages/backend-unity/src/  Unity 侧 TS（经桥接调 C#）
packages/backend-weixin/src/ 微信平台壳
docs/FRAMEWORK.md    框架完整文档
tools/asset-editor/README.md 资源字段说明（notes / 九宫格 / 图集 / 远程目录）
```

## 10. 常见任务

### 加一张 UI 图

1. 放 `assets/ui/xxx.png`；
2. `assets/manifest.json` 追加 `{ "path": "res://ui/xxx.png", "source": "ui/xxx.png", "notes": { ... } }`；
3. 代码里 `new Image({ sprite: 'res://ui/xxx.png' })` 或 `image.sprite = 'res://ui/xxx.png'`；
4. 跑 `npm run assets`（或客户端导出时自动跑）。

### 加一个 3D 物件

```ts
import { MeshRenderer, Vec3 } from '@haots/core';
const box = scene.createEntity('Box');
box.transform.setPosition(0, 1, 0);
box.addComponent(new MeshRenderer({
  primitive: 'box',
  size: { x: 1, y: 1, z: 1 },
  color: 0xff8a3d,
  texture: 'res://textures/wood.png', // 可选
}));
```

### 制作一个 UGUI 界面（配置优先，必须遵守）

1. 在 `assets/ui/<Name>.ugui.json` 生成界面配置文件（需代码绑定的节点写上 `"key"`）：

```json
{
  "format": "haots-ugui",
  "version": 1,
  "designResolution": { "width": 1080, "height": 1920 },
  "root": {
    "name": "MainMenu",
    "components": [
      { "type": "Canvas", "renderMode": "Overlay", "sortOrder": 0 },
      { "type": "CanvasScaler", "uiScaleMode": "ScaleWithScreenSize", "referenceResolution": { "width": 1080, "height": 1920 }, "screenMatchMode": "Expand" },
      { "type": "GraphicRaycaster", "blockRaycasts": true }
    ],
    "children": [
      {
        "name": "Title",
        "key": "titleText",
        "rect": {
          "anchorMin": { "x": 0.5, "y": 0.5 },
          "anchorMax": { "x": 0.5, "y": 0.5 },
          "anchoredPosition": { "x": 0, "y": -320 },
          "sizeDelta": { "x": 640, "y": 96 },
          "pivot": { "x": 0.5, "y": 0.5 }
        },
        "components": [
          { "type": "Text", "text": "星际征途", "fontSize": 64, "color": "#ffffff", "fontWeight": "bold", "alignment": "MiddleCenter", "outlineWidth": 2, "outlineColor": "#000000" }
        ]
      },
      {
        "name": "BtnStart",
        "key": "startBtn",
        "rect": { "anchoredPosition": { "x": 0, "y": 240 }, "sizeDelta": { "x": 420, "y": 120 } },
        "components": [
          { "type": "Image", "sprite": "res://ui/Btn_Blue.png", "imageType": "Sliced", "color": "#ffffff" },
          { "type": "Button", "interactable": true, "transition": "colorTint" }
        ],
        "children": [
          {
            "name": "Label",
            "rect": { "anchorMin": { "x": 0, "y": 0 }, "anchorMax": { "x": 1, "y": 1 }, "sizeDelta": { "x": 0, "y": 0 } },
            "components": [
              { "type": "Text", "text": "开始游戏", "fontSize": 42, "color": "#ffffff", "fontWeight": "bold", "alignment": "MiddleCenter", "raycastTarget": false }
            ]
          }
        ]
      }
    ]
  }
}
```

字段速查（完整类型见 `packages/core/src/ugui/prefab.ts`）：
- `rect`：`anchorMin` / `anchorMax` / `anchoredPosition` / `sizeDelta` / `pivot` / `localScale`（缺省按居中 `0.5` 与 `100×100`）；
- `Image`：`sprite`（`res://...`）、`imageType`（`Simple`/`Sliced`/`Tiled`/`Filled`，注意**不是** `type`）、`color`（`#RRGGBB` 或 `#RRGGBBAA`）、`fillAmount`、`preserveAspect`、`raycastTarget`；
- `Text`：`text`、`fontSize`、`color`、`alignment`（`Upper/Middle/Lower` + `Left/Center/Right`）、`fontWeight`（`normal`/`bold`）、`outlineWidth`、`outlineColor`；
- 跨节点引用字段：`Slider` 用 `fillRectRef` / `handleRectRef`，`ScrollRect` 用 `contentRef` / `viewportRef`，`Toggle` 用 `graphicRef`，`InputField` 用 `textComponentRef` / `placeholderRef`（填节点 `key`、名称或相对路径）。

2. 在 `assets/manifest.json` 登记 `{ "path": "res://ui/main-menu.ugui.json", "source": "ui/main-menu.ugui.json" }`；
3. 跑 `npm run assets`（或客户端导出/同步时自动跑）；
4. 代码里**优先读取配置**再绑定交互（用户可在桌面端「资源编辑」里随时预览并调整布局、文案、图片与颜色）：

```ts
import { Button, Text } from '@haots/core';

const menu = await engine.ugui.loadPrefab(engine.assets, 'res://ui/main-menu.ugui.json');
menu.requireComponent('titleText', Text).text = '星际征途';
menu.requireComponent('startBtn', Button).onClick.addListener(() => startGame());
```

### 补间

```ts
import { Ease, TweenSystem } from '@haots/core';
const tweens = new TweenSystem();
tweens.attach(engine); // 必须
tweens.doMove(entity, { x: 3, y: 0, z: 0 }, 0.4, { ease: Ease.OutQuad });
```

### 播音效 / 存档

```ts
engine.audio.play('res://audio/laser.wav');
engine.storage.setString('haots/save', JSON.stringify(data));
```

## 11. 验证

```bash
npm run typecheck        # 全量类型检查（packages + games）
npm test                 # vitest（games/*/tests）
npm run assets           # 资源登记是否有效、源文件是否齐全
```

UI / 玩法改动建议在客户端「预览」页跑一遍；三端一致性问题先怀疑：
资源路径写错、UI 文本撑开、Canvas 混用、固定像素定位、物理两端数值差异、`dt` 用法。

## 12. 参考资料

- `docs/FRAMEWORK.md`：**框架完整文档**（能力地图、API 索引、UGUI 支持范围、
  双端一致性坑、性能实测、已知限制）
- `packages/core/src/index.ts`：**API 唯一权威清单**
- `tools/asset-editor/README.md`：资源字段 / 九宫格 / 图集 / 远程目录
- `README.md`：项目结构、资源与导出说明
