# HaoTSGame

一份 TypeScript 游戏代码，同时在 **Three.js（浏览器 / 微信小游戏）**、**Unity（Puerts）** 和 **HaoEngineCpp（C++ / SDL2 原生端）** 上运行。

核心思想：游戏代码永远不直接调用引擎 API，只依赖 `@haots/core` 提供的抽象接口；各后端各自实现同一套接口，于是「在 Three.js 里做的游戏」可以零修改跑进 Unity 与 C++ 原生引擎。

> **文档归属**：本文是**框架仓库文档**，不是某个 HaoTS Studio 项目的 README。
> Studio 创建项目后，本文会被复制为 `docs/FRAMEWORK.md`；项目根 `README.md` 来自 `tools/project-template/README.md`。
> 两者不要混用，详见下文「文档归属」。

```
游戏代码 (games/<your-game>/src)            ← 唯一要写的部分，只 import @haots/core
        │
        ├── @haots/backend-three  →  Three.js 渲染 / DOM UI / WebAudio
        ├── @haots/backend-weixin →  微信小游戏 wx 平台壳（复用 backend-three）
        ├── @haots/backend-native →  HaoEngineCpp（SDL2 + OpenGL 3.3/ES 3.0 + QuickJS + Jolt Physics + FreeType2）
        └── @haots/backend-unity  →  Puerts V8（iOS jitless） → C# 桥接 → GameObject / UI Toolkit
                                     └── 物理：Web/微信 Rapier WASM / Native Jolt / Unity 自带 PhysX
```

## 目录结构

```
packages/
  core/             零依赖抽象层：IEngine / IScene / IEntity / 数学 / 声明式 UI 模型 / UGUI 复刻 / 补间 / 存储
  physics-rapier/   Rapier WASM 物理实现（浏览器端用；Unity 端用自带 PhysX）
  backend-three/    Three.js 后端（渲染、输入、资产、音频、DOM UI、UGUI 渲染、2D 骨骼）
  backend-weixin/   微信小游戏后端（wx 平台壳：画布 / 触摸 / 软键盘 / 音频 / 存储 / 懒加载物理）
  backend-native/   HaoEngineCpp 原生后端（直连 C++ globalThis.THREE / Jolt Physics / SDL2 / miniaudio，剥离 JS three 与 rapier.wasm）
  backend-unity/    Unity 后端的 TS 侧（经桥接调用 C#）
weixin/             微信小游戏模板 / 示例构建目录（`npm run build:weixin -- <游戏名>` 生成；Studio 导出目录自定义）
unity6-bridge/      Unity 6 模板工程（6000.6.7f1 + URP 17 + Puerts 3.0.3 V8 后端，iOS jitless）
unity2022-bridge/   Unity 2022 模板工程（2022.3.62f3 + URP 14，C#/shader 由源工程同步）
  Assets/Hao2D/     2D 骨骼动画运行库：三条渲染路径 + 格式转换器 + shader（自带 README）
  Assets/HaoTS/     桥接 C# / shader / UI Toolkit / Resources（素材与 JS 包）
games/<your-game>/  用本框架写的游戏（只依赖 @haots/core）
tools/
  build-native.mjs          打包 HaoEngineCpp 原生单文件 JS（game.js + assets/ + remote/）
  export-ios-project.mjs    极速导出 iOS Xcode 工程（预编译 HaoEngineIOS + ANGLE Metal xcframework）
  export-android-project.mjs 导出 Android Studio Gradle 工程（内置预编译 libmain.so，无需 NDK 即可直接打包 APK）
  build-unity.mjs           打包 Unity 单文件 JS（默认同时输出到两个工程）
  sync-unity-src.mjs    把 unity6-bridge 的 Assets/HaoTS 同步到其它模板工程
  verify-unity.mjs      Unity 产物冒烟测试（Mock 桥接，无需 Unity 编辑器）
  hao2d-convert.mjs     Hao2D 运行时数据 → `.hao2d`（Unity batchmode）
  gen-bridge-types.mjs  C# 桥接 → `packages/backend-unity/src/bridge.generated.ts`
  pack-framework.mjs    打成可复用的框架 zip
  asset-pipeline/       资产双端同步与校验（按 assets/manifest.json 分发）
  asset-editor/         资源说明编辑器：描述 / 标签 / 九宫格（`npm run edit:assets`）
assets/             资产源（只带 UI 字体；游戏素材自己加进 manifest.json）
```

> `unity2022-bridge/Assets/HaoTS` 是**副本**，源在 `unity6-bridge/Assets/HaoTS`。
> 改完脚本 / shader 记得 `npm run sync:unity`（`sync:unity:check` 只报告差异，可用于 CI）。
>
> **路径约定**：`unity6-bridge` / `unity2022-bridge` 是**框架仓库 / 内置框架**里的两个 Unity 模板工程名，
> 不是每个游戏固定拥有的目录，也不是最终交付工程。HaoTS Studio 导出的 Unity 工程目录名由导出时填写（例如 `test_unity6`）。
> 下文 `<Unity 工程>` 在框架仓库里指 `unity6-bridge`，在 Studio 项目里指你的导出目录；
> `npm run sync:unity` 只适用于框架仓库里的两个 bridge 工程。

## 文档归属（框架仓库 vs Studio 项目）

同一个文件名在不同位置角色不同，按路径判断：

| 文件 / 目录 | 归属 | 在 Studio 项目中的对应 |
| --- | --- | --- |
| 框架根 `README.md` | 框架文档 | 复制为 `docs/FRAMEWORK.md` |
| `tools/project-template/README.md` | 项目文档模板 | 项目根 `README.md` |
| `tools/project-template/AGENTS.md` | 项目规则模板 | 项目根 `AGENTS.md` |
| `games/README.md` | 框架文档（如何往框架里加游戏） | 不会成为项目根文档 |
| `games/<game>/README.md` | 具体游戏文档 | 留在游戏目录 |
| `packages/**/README.md`、`tools/**/README.md` | 框架 / 工具文档 | 随只读副本复制 |
| `weixin/README.md`、`unity*-bridge/README.md` | 模板 / 导出工程文档 | 属于模板或导出工程，不是项目根文档 |

更新规则：

- 项目根 `README.md` / `AGENTS.md` 带 `<!-- haots-template: N -->`；只有模板版本升高时才会更新，删掉标记即视为用户自己的文档。
- `docs/FRAMEWORK.md` 是框架根 README 的原样副本，随框架版本刷新，不要当作项目文档修改。
- `packages/`、`tools/` 是只读副本，里面的 README 也不要改。
- 写框架能力 / API / shader 策略：改框架根 `README.md`。
- 写项目玩法 / 目录 / 导出说明：改 Studio 项目的根 `README.md` 或 `games/<slug>/README.md`。

## 自定义 Shader / 材质策略

框架自带的 shader（例如 `HaoTS/Standard`、`HaoTS/Unlit` 以及 Hao2D 自带 shader）是**公共基线**。给某个游戏新增卡通、描边、溶解、扫描线等视觉风格时，必须遵守以下约定：

- **新增样式一律使用独立 shader / 材质预设，不要修改既有 shader**。不要通过给 `HaoTS/Standard` / `HaoTS/Unlit` 加游戏专属分支、写死颜色或追加专用 uniform 来“顺便支持”某个游戏；否则会影响所有游戏，也让两端差异无法追踪。
- **一个 shader 必须覆盖全部目标渲染体系**：**Three.js 体系（Web / 微信小游戏 / Native C++）一套**，**Unity 一套**。只做 Web 端不算完成。两端应使用同一个稳定的风格名（例如 `ToonRim`），并在验收时对照截图。
- **Native（HaoEngineCpp）不需要单独重写一份 Shader**：`@haots/backend-native` 复用 `@haots/backend-three` 与 `THREE.ShaderMaterial`（直连 C++ `globalThis.THREE`）。C++ 的 `GLShaderPreprocessor` 会在运行时把 GLSL 100（`attribute` / `varying` / `texture2D` / `gl_FragColor` 及 `#include <...>`）自动转译为：
  - **Desktop（macOS / Windows / Linux）** → `#version 330 core`
  - **iOS（ANGLE → Apple Metal）** → `#version 300 es`（自动注入 `precision highp`），再由 ANGLE 实时编译为 Metal Shader（MSL）运行在 Apple GPU 上
  - **Android（OpenGL ES 3.0）** → `#version 300 es`（自动注入精度限定符）
  - 编写自定义 GLSL 时只需遵守标准 GLSL ES 规范（避免桌面 OpenGL 专属扩展，浮点常量写 `1.0` 而非 `1`），一份 shader 即可在 Web / 微信 / Desktop Native / iOS / Android 五端通用。
- **shader 可以写成文件，也可以在后端代码里动态生成**：
  - three 端可以是独立 `.glsl` / `.ts` 模块，也可以在后端代码里用字符串拼出 `THREE.ShaderMaterial`；
  - Unity 端推荐放 `.shader` / `.mat` 资产，材质参数可以在 C# 运行时创建和配置；也可以用编辑器工具生成 `.shader` 文件，但运行前仍要经过 Unity 编译。Unity 不能在运行时把 shader 源码字符串直接编译成 Shader。
  - 承载形式可以不同，但风格名、参数语义和最终效果必须一致。
- **游戏代码仍然只依赖 `@haots/core`**：
  - UGUI 可以使用现有 `Graphic.material = '<风格名>'`；three 端需要先在后端注册同名材质预设或扩展点，Unity 端需要提供同名材质（`Resources/UI/<风格名>`）。
  - 3D `MeshDesc` 当前**没有** `shader` / `material` 字段。新增 3D 风格时，要先在 core 增加 desc 字段与 `SceneCapabilities` 能力位，再由 three 与 Unity 后端各自实现；不要在游戏代码里写 `shader: 'ToonRim'`，也不要直接 `import 'three'`。
- Unity 端如果按运行时 `Shader.Find` 使用新 shader（框架默认的 3D 路径就是），必须加入 Graphics → **Always Included Shaders**，否则打包后可能被 strip。框架工程里对应的代码名单是 `HaoTSUrpSetup.RuntimeShaders`，它也会被移动端自检读取；改完脚本 / shader 后运行 `npm run sync:unity`（CI 可用 `npm run sync:unity:check`）。如果新增了桥接方法，还要运行 `npm run gen:bridge`。

### 新 shader 需要改哪些 C# / 配置文件？

新增 shader 不等于一定要改 `HaoTSBridge.cs` 或 `HaoTSUrpSetup.cs`。改动范围由**接入方式**决定：

| 接入方式 | 必须做 | 可省 / 注意 |
| --- | --- | --- |
| 材质资产直接引用（`.mat` 挂在 Renderer / Prefab / `Resources`） | 提供使用新 shader 的材质；Unity 会通过资产引用保活 shader | 通常不需要改 `HaoTSUrpSetup`，也不需要新桥接方法 |
| UGUI 通过 `Graphic.material = '<风格名>'` | 提供 `Resources/UI/<风格名>.mat`；three 端注册同名预设 | 不需要新增桥接方法，现有 `UGUISetMaterial` 已转发名称 |
| 3D `MeshRenderer` 按 `MeshDesc` 逐物体切换 | 在 core 增加风格字段 / 能力位；在 `HaoTSBridge.cs` 增加切换 shader 和传参的方法（或复用现有材质设置入口） | 不能只放一个 shader 文件就完事，现有 3D 路径不会自动使用它 |
| 运行时 `Shader.Find`，且没有材质资产引用 | 加入 Always Included Shaders；框架工程对应 `HaoTSUrpSetup.RuntimeShaders` | 如果 shader 已被材质资产引用，就不一定需要这一步 |

判断口诀：

- **shader 有没有被资产引用？** 没有，又是运行时 `Shader.Find`，就要做保活；否则打包可能丢。
- **游戏物体怎么选中这个 shader？** 由材质资产指定，就不一定要改 bridge；要按物体 / 参数动态切换，就必须有桥接或等价的 C# 入口。
- **`HaoTSUrpSetup.cs` 不负责让 shader 生效**，它只负责打包保活；编辑器里能正常看到效果，不代表 APK 里也能找到。

文中的 3D `MeshDesc` 说明对应表中第 3、4 行；如果只是给某个模型挂一个固定材质，用第 1 行即可。

### 游戏自己的 shader 放哪里？

- **Three.js / 微信小游戏 / Native (C++)**：可以放在 `games/<game>/src/web/`（微信入口用 `src/weixin/`，Native 可选入口 `src/native/main.ts`）里，作为游戏后端的 shader 模块 / 字符串，随游戏 JS 一起打包。如果自定义材质是在 `packages/backend-three` 或公共模块里注册的，Native 端自动生效；如果是在 `src/web/main.ts` 入口里单独注册的，补一个 `src/native/main.ts` 导入同一份 shader 模块即可，**无需重写 GLSL**。它不属于 `@haots/core`；如果 3D `MeshRenderer` 没有公开的材质 / 风格字段，还需要后端扩展点，光有 shader 字符串不会自动生效。
- **Unity**：`.shader` 不能写成 `src/unity/main.ts` 里的字符串让 Unity 运行时编译。Unity 只认 `Assets/` 下经过导入的 shader 资产；`src/unity` 只负责“选哪个 shader、传什么参数”的桥接逻辑。
- **框架仓库没有游戏 shader 的自动复制步骤**：`npm run build:unity` 只把 `src/unity/main.ts` 打成 `Resources/haots/*.bytes`；`npm run sync:unity` 只同步框架仓库里的 `Assets/HaoTS`；`npm run assets` 的资产管线也不处理 `.shader`。所以要么：
  1. 直接放 `<Unity 工程>/Assets/HaoTS/Shaders/`；在框架仓库的模板工程里就是 `unity6-bridge/Assets/HaoTS/Shaders/`，再 `npm run sync:unity`；
  2. 放 `games/<game>/unity/Shaders/`，自己加一个复制步骤到构建流程，并一起处理 `.shader.meta`。复制必须发生在 Unity 导入 / 出包之前。
- **HaoTS Studio 项目**：当前模板会生成 `src/web` / `src/weixin` / `src/unity`；旧项目缺目录时，从 `tools/project-template/game/src/` 复制对应入口即可，用到哪个平台就补哪个。不要为了放 shader 去改 `packages/` 或 `tools/`（它们是框架只读副本）。Studio 导出 Unity 工程时只复制 Unity 模板、`Resources` 和代码包，不会复制 `games/<game>/unity/` 里的 `.shader`；直接改 `<导出目录>/Assets/HaoTS` 只对当前导出有效，重新导出 / 覆盖会丢。因此 Unity shader 源文件应放在游戏目录（如 `games/<game>/unity/Shaders/`），导出后手动或脚本复制到 `<导出目录>/Assets/`，并一起处理 `.shader.meta` 和 Always Included。

### 示例：新增 `ToonRim` 卡通风格

假设要做一个“分段明暗 + 边缘光”的卡通风格，风格名固定为 `ToonRim`，参数为：阴影色、明暗阈值、边缘光颜色与强度。**不要修改** `HaoTS/Standard` 或 `HaoTS/Unlit`。

**1. Three.js / 微信小游戏 / Native (C++) 后端**

- 新建独立材质实现，例如 `packages/backend-three/src/materials/toon-rim.ts`，导出 `createToonRimMaterial(params)`，返回自己的 `THREE.ShaderMaterial`；不要改 `createMaterial()` 里现有的 standard / unlit 分支。
- shader 可以直接写在 `.ts` 文件里动态生成，也可以拆成 `.glsl` 文件。片元逻辑示意：

```glsl
float ndl = max(dot(normalize(vNormalWS), normalize(_LightDir)), 0.0);
float bands = smoothstep(uThreshold - uSoftness, uThreshold + uSoftness, ndl);
vec3 lit = mix(uShadowColor, uBaseColor, bands);

float rim = pow(1.0 - max(dot(normalize(vNormalWS), normalize(vViewDirWS)), 0.0), uRimPower);
vec3 color = lit + uRimColor * rim * uRimStrength;
```

- 如果是 UGUI，并且只是简单混合 / 乘法变暗，可以继续用 `defineUIMaterial('ToonRim', { ... })`；但真正的分段卡通光照必须注册为独立 shader 材质，不能塞进内置 `Additive` / `Multiply`。
- 材质的缓存键 / 版本签名要把 `ToonRim` 和它的参数一起算进去，否则切换风格或修改参数时不会重建材质。

**2. Unity 后端**

- 新增 `<Unity 工程>/Assets/HaoTS/Shaders/HaoTSToonRim.shader`（框架仓库的模板工程里即 `unity6-bridge/Assets/HaoTS/Shaders/HaoTSToonRim.shader`），Shader 名使用 `Shader "HaoTS/ToonRim"`；在 URP `UniversalForward` pass 中实现与 three 端相同的分段明暗与边缘光。
- UGUI 走现有桥接即可：游戏侧写 `Graphic.material = 'ToonRim'`，最终由 `UGUISetMaterial(id, name)` 从 `Resources/UI/ToonRim` 加载材质。因此需要提供 `<Unity 工程>/Assets/HaoTS/Resources/UI/ToonRim.mat`（使用 `HaoTS/ToonRim` shader），或在 C# 中动态创建并注册同名材质。
- 如果走运行时 `Shader.Find` / 动态创建材质，把 `HaoTS/ToonRim` 加进 Always Included Shaders 与 URP 配置补齐名单；UGUI 的 `Resources/UI/ToonRim.mat` 已经引用 shader 时通常不需要，但加进去更稳妥。
- 框架仓库里运行 `npm run sync:unity`，让 `unity2022-bridge/Assets/HaoTS` 同步到同一份 shader / 材质 / 脚本；Studio 导出工程不需要这一步，把文件放进 `<导出目录>/Assets/...` 后由 Unity 直接导入。

**3. 游戏代码**

```ts
// games/<your-game>/src/...（只依赖 @haots/core）
image.material = 'ToonRim';
```

如果是给 3D `MeshRenderer` 加同样的卡通风格，不能只写上面这一行：要先在 core 增加类似 `toon?: ToonDesc` 的描述字段和 `SceneCapabilities.toon`，再分别改 three 与 Unity 后端；当前 `MeshDesc` 并不支持直接指定 shader。

## 功能地图

一页看清「框架支持什么、代码在哪、怎么用」。完整 API 以各包 `src/index.ts` 的导出与 TypeScript 类型为准。

| 能力 | 代码位置 | 入口 / API | 详述 |
| --- | --- | --- | --- |
| 引擎 / 实体 / 变换 | `packages/core/src/{engine,entity,component,transform}.ts` | `engine.scene`、`entity.addComponent()` | 本文「已实现能力」 |
| 启动 loading（首场景专用） | `packages/core/src/startup.ts`、`backend-three/src/asset-readiness.ts`、`backend-weixin/src/loading.ts` | `bootGame()` / `engine.waitForFirstFrame()` / `engine.finishLoading()` | 本文「启动 loading（首场景专用）」 |
| 数学 | `packages/core/src/math/` | `Vec3` / `Quat` / `Mat4` | 双端共享，含单测 |
| 3D 网格渲染 | `core/src/components/mesh.ts`、`backend-three/src/scene.ts`、C# `HaoTSBridge.cs` | `MeshRenderer` | PBR 材质 / 独立 shader 扩展 / 平铺 / 实例化 / 自建几何；见「自定义 Shader / 材质策略」 |
| 3D 骨骼动画 | `core/src/components/animation.ts`、`backend-unity/src/scene.ts`、C# `HaoTSAnimation.cs` | `Animation` | 多层混合 + 交叉淡化 + 片段事件 |
| **2D 骨骼动画（Hao2D）** | `core/src/components/hao2d-animation.ts`、`backend-three/src/hao2d.ts`、C# `HaoTSHao2D.cs`、`<工程>/Assets/Hao2D/` | `Hao2dAnimation` | [2D 骨骼动画（Hao2D）](#2d-骨骼动画hao2d) |
| **UGUI 风格 UI（默认推荐）** | `core/src/ugui/`（含 `prefab.ts`）、`backend-three/src/ugui.ts`、`backend-unity/src/ui-ugui.ts`、C# `HaoTSUGUIBridge.cs` | `engine.ugui`（`UGUIRoot`、`loadPrefab`、`instantiate`） | [两套 UI](#两套-ui声明式-ui-与-ugui) |
| 声明式 UI（特定场景） | `core/src/ui/`、`backend-three/src/ui-dom.ts`、C# `HaoTSUIBridge.cs` | `engine.ui`（`UIRoot`） | [两套 UI](#两套-ui声明式-ui-与-ugui) |
| **补间动画** | `core/src/tween/` | `TweenSystem` / `tweenTo` | [补间（TweenSystem）](#补间tweensystem) |
| **拖尾 / 飘带** | `core/src/components/trail.ts`（复用 `MeshRenderer` 的动态几何） | `TrailRenderer` | [拖尾（TrailRenderer）](#拖尾trailrenderer) |
| **粒子系统** | `core/src/components/particle-system.ts`、两端 `scene.ts` | `ParticleSystem` | [粒子系统（ParticleSystem）](#粒子系统particlesystem) |
| 物理 | `core/src/physics.ts`、`packages/physics-rapier/`、C# `HaoTSPhysics.cs` | `engine.physics` | Rapier（Web）/ PhysX（Unity） |
| 输入 | `core/src/input.ts`、两端 `input.ts`、C# `HaoTSBridge.cs` | `engine.input` | 设计稿像素，左上原点 |
| 音频 | `core/src/audio.ts`、C# `HaoTSBridge.cs` | `engine.audio.play('res://...')` | HTMLAudioElement / AudioSource |
| 本地存储 | `core/src/storage.ts`、C# `HaoTSStorage.cs` | `engine.storage` + `readJson/writeJson` | localStorage / IBoxDB |
| 资产 / `res://` | `core/src/assets.ts`、`tools/asset-pipeline/` | `engine.assets` | 清单同步与校验 |
| 图集 / 九宫格 | `tools/asset-pipeline/`（`atlas.json`、`slices.json`）、C# `HaoTSAtlasTexturePostprocessor.cs` | 按 `res://` 路径自动应用 | 见「导出框架包」一节 |
| 模型（glTF） | `tools/build-unity.mjs`、C# `HaoTSGltfImport.cs` | `res://models/x.gltf` | glTFast → GameObject 资产 |
| Hao2D 资源转换 | `tools/hao2d-convert.mjs`、C# `Hao2DBatchConvert.cs` | `npm run hao2d:convert` | [2D 骨骼动画（Hao2D）](#2d-骨骼动画hao2d) |
| 打包 / 加密 | `tools/build-unity.mjs`、`tools/bundle-key.mjs`、C# `HaoTSBundleKey.cs` | `npm run build:unity` | 压缩 + AES-128-CBC + HMAC |
| 桥接类型生成 | `tools/gen-bridge-types.mjs` | `npm run gen:bridge` | C# → `bridge.generated.ts` |
| 产物冒烟测试 | `tools/verify-unity.mjs` | `npm run verify:unity` | Mock 桥接，不需要 Unity |
| 资源说明编辑器 | `tools/asset-editor/` | `npm run edit:assets` | 描述 / 标签 / 九宫格 |
| 移动端出包 | C# `HaoTSMobileCheck.cs`、`HaoTSIosPostprocess.cs`、`<工程>/Assets/HaoTS/link.xml` | 菜单 `HaoTSGame/移动端/…` | IL2CPP / shader 保活 / iOS 合规 |
| **网页（WebGL）** | `tools/build-web.mjs` | `npm run build:web -- <游戏名>` | [Web（网页 / WebGL）构建与部署](#web网页--webgl构建与部署) |
| **微信小游戏** | `packages/backend-weixin/`、`weixin/`、`tools/build-weixin.mjs` | `npm run build:weixin -- <游戏名>` | [微信小游戏（weixin/）](#微信小游戏weixin) |
| 微信端冒烟 | `tools/verify-weixin.mjs` | `npm run verify:weixin` | Mock `wx`，不需要开发者工具与 WebGL |
| 框架打包 | `tools/pack-framework.mjs` | `npm run pack:framework` | 按 Unity 版本出两个 zip |

随包分发的文档（`<工程>` = 包里实际带的那个 Unity 工程目录）：

| 文档 | 讲什么 |
| --- | --- |
| `README.md`（本文） | 框架能力、双端约定、移植要点 |
| `<工程>/README.md` | 这个 Unity 工程的依赖、场景、真机出包与排错 |
| `<工程>/Assets/Hao2D/README.md` | Hao2D 三条渲染路径、资源转换、播放 API、挂点与常见问题（**用 2D 骨骼动画前必读**） |
| `tools/asset-editor/README.md` | 资源说明编辑器的 `notes` 字段 / 九宫格 / 图集 |
| `games/README.md` | 游戏目录的结构约定 |

### `@haots/core` 导出索引

游戏代码只需要认识这一个包。下表按职能分组，完整清单以 `packages/core/src/index.ts` 为准。

| 模块 | 关键导出 |
| --- | --- |
| 数学 | `Vec3` `Quat` `Mat4`（+ `Vec3Like` / `QuatLike` / `Mat4Like`） |
| 基础 | `Entity` `Component` `Transform` `Emitter` `Lifecycle` `SceneBase` `SceneScope` |
| 引擎 | `EngineBase`、`IEngine`（`scene` / `input` / `assets` / `physics` / `audio` / `ui` / `storage` / `time`） |
| 输入 | `KeyCode` `InputState` `mousePointerId` `isMousePointerId` |
| 资产 | `RES_PREFIX` `isValidResPath` `assertResPath` `stripExtension` |
| 物理 | `integrateCharacterVertical` `NullPhysicsWorld`、`IPhysicsWorld` / `IPhysicsBody` / `ICharacterController` / `ShapeDesc` / `BodyOptions` / `CharacterOptions` / `RaycastHit` |
| 音频 | `NullAudio`、`IAudio` / `PlayOptions` |
| 存储 | `MemoryStorage` `readJson` `writeJson`、`IStorage` |
| 3D 组件 | `MeshRenderer` `LineSet` `Sprite` `Camera` `Light` `Animation` `TrailRenderer` `ParticleSystem` |
| 2D 骨骼 | `Hao2dAnimation`（`Hao2dAnimationDesc` / `Hao2dPendingOp`） |
| 补间 | `TweenSystem` `Tween` `TweenBase` `Sequence` `ActionTween` `UIStyleTween` `tweenTo` `easeWith` `Ease` `evaluateEase` `lerpValue` `parseColor` `formatColor` |
| 声明式 UI | `UIRoot` `NullUIRenderer` `panel` `text` `button` `image` `DESIGN_RESOLUTION`（+ `UINode` / `UIStyle` / `UILength` / `UIStyleSource`） |
| UGUI | `UGUIRoot` `UGUIObject` `UGUIComponent` `RectTransform` `Canvas` `CanvasScaler` `CanvasGroup` `EventSystem` `GraphicRaycaster` `Text` `Image` `RawImage` `MeshGraphic` `Button` `Toggle` `ToggleGroup` `Slider` `Scrollbar` `ScrollRect` `Dropdown` `InputField` `Mask` `RectMask2D` `Outline` `Shadow` `LayoutElement` `Horizontal/Vertical/GridLayoutGroup` `ContentSizeFitter` `AspectRatioFitter` `parseRichText` `buildUGUIFromConfig` `loadUGUIPrefab` `serializeUGUI` `UGUI_CONFIG_FORMAT` 等 |

> 后端差异只有一处：`engine.ugui` 挂在**引擎句柄**（`ThreeEngineHandle` / `UnityEngineHandle`）上，`IEngine` 接口里没有它。
> 玩法代码如果只依赖 `IEngine`，把句柄类型收窄成 `IEngine & { ugui: UGUIRoot }` 即可（见「新建一个游戏」的模板）。

## Unity 菜单全表

打开任意一个桥接工程，菜单都在 `HaoTSGame/` 下（`Assets/Hao2D/` 与 `Tools/` 是 Hao2D 插件与 IBoxDB 自带的）：

| 菜单 | 作用 |
| --- | --- |
| `HaoTSGame/场景/创建 Demo 场景` | 生成可 Play 的场景（`HaoTSDriver` + `UIDocument` + `PanelSettings`，标准设计分辨率） |
| `HaoTSGame/场景/修复 UIDocument（生成 PanelSettings）` | 场景里的 UIDocument 丢了 PanelSettings 时补回来 |
| `HaoTSGame/场景/切换包为 Demo` | 把 Driver 的包名指向 `Demo` |
| `HaoTSGame/场景/切换 JS 包…` | 从 `Resources/haots/*.bytes` 里挑一个包 |
| `HaoTSGame/资产/Hao2D 转换运行时数据` | 把 `Resources/haots/hao2d/` 的 `*_ske.json` 批量转 `.hao2d` 并删中间 JSON（= `npm run hao2d:convert`） |
| `HaoTSGame/资产/配置贴图导入设置` | 按命名约定（`*_n` / `*_orm` / `*_ao` / `*_rough` / `*_metal` / `*_mask`）批量修正导入设置 |
| `HaoTSGame/资产/重导图集纹理（关闭 Mipmap）` | 图集页纹理按「无 mipmap / 不压缩」重导 |
| `HaoTSGame/资产/安装 glTFast` / `安装 glTF 解码器（Draco / meshopt / KTX2）` / `导入 glTF 为 Prefab` / `检查模型导入` | 模型相关（`npm run models:install` / `models:codecs` / `models:prefab` 的编辑器入口） |
| `HaoTSGame/资源/生成 UI 字体资产（FontAsset SDF）` | 由 OTF 生成持久化 SDF FontAsset（域重载会自动补） |
| `HaoTSGame/UI/应用标准设计分辨率（1080×1920 Expand）` | 把现有 PanelSettings 改到标准设计分辨率 |
| `HaoTSGame/自检/运行双端自检` | 不进 Play 也能验证 Puerts + 物理 + UI + 存档 |
| `HaoTSGame/诊断/双端一致性诊断` / `检查所有对象颜色` / `自动采集调试图` / `截取当前画面` / `打印 UI 文本度量` / `物理自检` / `调试着色模式 +1` / `打开诊断目录` | 排查工具（见「排查工具」一节） |
| `HaoTSGame/移动端/打包前自检` | 检查 IL2CPP / ARM64 / 后端包 / link.xml / 静态绑定 / JS 包 / shader 保活 / 字体资产 |
| `HaoTSGame/移动端/生成 Puerts 静态绑定` | 生成静态绑定代码（IL2CPP 裁剪需要） |
| `HaoTSGame/移动端/iOS 使用非豁免加密（需 ERN）` | 切换 `ITSAppUsesNonExemptEncryption`（默认按豁免写 `false`） |
| `HaoTSGame/配置 URP 渲染管线` | 重新指定 URP 管线并补齐 Always Included Shaders（首次加载自动执行） |
| `Assets/Hao2D/Convert to .hao2d (30fps / 60fps)` | 手动转换选中的骨骼 JSON（**不删**中间 JSON） |
| `Assets/Hao2D/Create Hao2DRenderer` / `Create Hao2DUGUI` / `Create Hao2DGpu` | 从 `.hao2d` 一键创建对应渲染对象 |
| `Assets/Hao2D/生成 / 更新并列材质` | 重建 `.hao2d` 的并列材质（`_0_Hao2D.mat`） |
| `Assets/Hao2D/GPU Instancing/烘焙 GPU 资产…` | 烘焙顶点动画给 `Hao2DGpu` 用 |
| `Tools/DBHelper/保存数据` / `读取数据文件` / `打开数据库目录` / `清除数据` | IBoxDB 存档的导出 / 查看 / 清档（清档前先退出 Play） |
| `Tools/Hao2D/Spine 官方库采样对比` | 用 Spine 官方运行库做逐帧对比 |

> 本文早期小节里出现的 `HaoTSGame/运行双端自检`、`HaoTSGame/检查所有对象颜色`、
> `HaoTSGame/自动采集四张调试图`、`HaoTSGame/截取当前画面到 /tmp` 是旧路径，实际入口以本表为准。

## 桌面客户端（HaoTS Studio）

`apps/desktop/` 是内置框架的 Electron 客户端，把「创建项目 → 编辑资源 → 三端导出 → 同步 → 本地预览」
收进图形界面。用户只要安装客户端，不需要自己准备 Node / npm / Unity 工程模板。

```bash
npm run client:install     # 安装客户端依赖（独立 npm 工程）
npm run client:prepare     # 组装内置框架：packages/tools/fonts/weixin + 两个 Unity 模板 + 共享 Puerts
npm run client:dev         # 开发模式启动

npm run package            # 当前平台未打包目录（release/）
npm run package:mac        # macOS dmg + zip（x64 / arm64）
npm run package:win        # Windows NSIS 安装包（x64）
npm run package:all        # macOS + Windows
```

核心约定：

- **项目是轻量的完整工作区**：项目自带只读的 `packages/`（框架源码）、`tools/`（构建工具）、
  `README.md` / `AGENTS.md`（结构、设计分辨率/UI 适配/性能红线与 AI 开发规则）、
  `docs/FRAMEWORK.md`（框架完整文档：API 索引、双端差异、已知限制）、`tsconfig*`、
  `games/<slug>/`（游戏代码）、独立的 `assets/`（manifest + 字体 + 源资源）与 `exports/`；
  `project.json` 记录导出工程的相对路径。Unity 工程与 node_modules 由客户端按需生成/共享。
- **导出即完整工程**：Web、微信小游戏、Unity 2022 / Unity 6（完整副本，含 `Packages/core`、`Packages/v8`
  与以游戏名命名的默认场景，`HaoTSDriver` 的 bundle 已填好，打开即可 Play），工程名可自定义；
  两个 Unity 版本共用一份 Puerts（安装包省约 240MB）。
- **同步**：资源按摘要增量写入已导出的工程（Web 替换 `assets/` 与注入块，微信替换资源分包，
  Unity 更新 `Resources/haots/`），同时重新打包代码包；不复制工程、不改导出配置，
  改完 `src/**` 点一下即可。
- **不重写构建逻辑**：客户端用 Electron 自带的 Node（`ELECTRON_RUN_AS_NODE=1`）编排
  `tools/*.mjs`，这些脚本也仍然可以单独在终端执行（新增 `--game-dir` / `--framework` / `--assets-only`
  等参数，不传时行为与原来一致）。

详细开发、打包、签名与体积说明见 [apps/desktop/README.md](apps/desktop/README.md)。

## 快速开始

```bash
npm install          # 本项目使用 npm workspaces
npm run help         # 忘了命令就跑这个（含常用参数与 Unity 菜单）
npm run assets       # 按 manifest 同步资产 + 导出九宫格切片表 / 图集（atlas.json、atlas/*.png）
npm run dev          # 交互式选择 games/ 下的游戏（无 TTY 时只打印清单）
npm run dev -- <名字> # 直接启动某个游戏
```

`games/` 下每个带 `dev` 脚本的项目都会被自动发现，端口从各自的 `dev` 脚本解析。

**本仓库是框架仓库，`games/` 默认是空的**（示例游戏已移除）：把游戏放进 `games/<name>/` 后
`npm run dev` 就能识别，目录结构见 [games/README.md](games/README.md)。名字支持目录名、前缀、后缀和包名。

`npm run dev -- --all` 同时启动全部（端口互不冲突），`npm run dev -- --list` 只列清单。

Unity 端（一份代码，两个模板工程）：

```bash
npm run setup:unity                                  # 安装 Puerts 3.0.3（core + v8，含 iOS jitless 原生库）
npm run build:unity -- <游戏名>                       # 出包到两个模板工程（--project unity6-bridge 只出一个）
npm run verify:unity -- --bundle haots-<游戏名>.js     # 无需 Unity，跑一遍产物（物理/UI/帧同步）
npm run sync:unity                                   # 仅框架仓库：把 C# / shader / UI Toolkit 同步到另一个工程
```

微信小游戏端（第三端，产物可直接导入开发者工具）：

```bash
npm run assets                                       # 先同步资源（public/assets 是 res:// 的唯一真源）
npm run build:weixin -- <游戏名>                       # → weixin/game.js + physics/ + assets/ + libs/
npm run build:weixin -- <游戏名> -- --split            # game.js 只剩引导脚本，代码在 bundle/main.js
npm run verify:weixin                                # Mock wx 冒烟（平台/存储/输入/音频/WASM/物理懒加载）
```

| 模板工程 | 编辑器 | URP |
| --- | --- | --- |
| `unity6-bridge` | 6000.6.7f1 | 17.6.0（`Assets/Settings/PC_RPAsset.asset`） |
| `unity2022-bridge` | 2022.3.62f3 | 14.0.12（`Assets/Settings/URP-HighFidelity.asset`） |

打开工程后菜单一致：

| 菜单 | 作用 |
| --- | --- |
| `HaoTSGame/场景/创建 Demo 场景` | 生成可 Play 的场景（含 UIDocument + PanelSettings） |
| `HaoTSGame/场景/切换包为 …` | 把场景里的 `HaoTSDriver` 指向某个已构建的包 |
| `HaoTSGame/运行双端自检` | 不开 Play 也能验证 Puerts + 物理 + UI |
| `HaoTSGame/配置 URP 渲染管线` | 重新指定 URP 管线（首次加载会自动执行） |

完整清单（资产 / 诊断 / 移动端 / Hao2D）见 [Unity 菜单全表](#unity-菜单全表)。

Unity 工程的依赖、版本、菜单与排错见 [unity6-bridge/README.md](unity6-bridge/README.md) 与
[unity2022-bridge/README.md](unity2022-bridge/README.md)。

> **JS 后端全平台统一用 V8**（`com.tencent.puerts.v8`），不使用 QuickJS / Node.js。
> iOS 与 Android 装的是同一个 V8 release 包，区别只在 JIT：
> App Store 禁止运行时生成可执行代码，Puerts 官方 V8 的 iOS 静态库用 `#if PLATFORM_IOS`
> 关闭 JIT（jitless，Ignition 解释执行）；Android / 桌面可开 JIT。
> 这是原生库编译期决定的，C# 侧无需按平台切换；`HaoTSBackendFactory` 只用反射创建 V8。
>
> **后端与物理无关**：Unity 端一律用自带 PhysX（见下），所以换后端不会改变物理行为。
> 官方 V8 release 未启用 WebAssembly，但 Unity 端不依赖 WASM。
>
> Puerts 的原生库不在源码仓库里（`Plugins/` 只有 `.meta` 占位），只能从 release 包获取；
> `npm run install:puerts` 会下载 core + v8 并同步改各工程的 `Packages/manifest.json`
> （同一工程只启用一个后端）。iOS 不需要切换后端，`npm run install:puerts:ios` 是等价别名。

## 常用命令

### 框架通用命令

解压出来的框架包同样可用（框架包的 `package.json` 只保留这一组脚本）。

| 命令 | 说明 |
| --- | --- |
| `npm run help` | **列出所有命令与常用参数**（`npm run help -- <关键字>` 过滤，例如 `npm run help -- weixin`；含 Unity 菜单清单） |
| `npm run assets` | 按 `assets/manifest.json` 同步资产到两端，并导出 `slices.json` / `atlas.json`；`assets/hao2d/` 也在这一步镜像到 Web 与 Unity |
| `npm run edit:assets` | 启动资源说明编辑器：给资产写描述 / 标签 / 九宫格（字段见 `tools/asset-editor/README.md`） |
| `npm run hao2d:convert` | 把工程里的 `*_ske.json` 转成 `.hao2d` 并删中间 JSON（编辑器开着会跳过并提示） |
| `npm run gen:bridge` | 从 C# 桥接源码生成 `packages/backend-unity/src/bridge.generated.ts` |
| `npm run gen:bridge -- --check` | 校验生成物是否与 C# 一致（CI 用，漂移即失败） |
| `npm run sync:unity` | 仅框架仓库：把 `unity6-bridge/Assets/HaoTS` 同步到其它 Unity 工程；`npm run sync:unity:check` 只报告差异 |
| `npm test` | 单元测试（框架 `packages/*/tests`，游戏自己的 `tests` 会被一起带上） |
| `npm run typecheck` / `npm run lint` | 全量类型检查 / 架构隔离规则检查 |
| `npm run check` | typecheck + **gen:bridge:check** + **models:lint** + test |
| `npm run models:lint` | 模型体检：压缩扩展（Draco/meshopt/KTX2）未装解码器、缺外部依赖、缺 UV/NORMAL、体积超限（`build:unity` 自动跑） |
| `npm run models:install` / `npm run models:codecs` | 装 glTFast / 装 Draco·meshopt·KTX2 解码器（Unity batchmode，每工程一次） |
| `npm run clean:games` | 清空游戏资源回到纯框架状态：`games/*`、`assets/{audio,models,textures,env,atlas,hao2d}`、Unity 的 `Resources/haots/*`（留 `fonts`）与 `Scenes/`、`.cache` 里的旧包；加 `-- --dry-run` 只预演 |
| `npm run install:puerts` / `npm run install:puerts:ios` | 安装 / 重装 Puerts `core` + `v8`（全平台，含 iOS jitless）；框架包已内置，只在升级 Puerts 时需要 |
| `npm run pack:framework` | 把框架打包成 zip（`--target unity6` / `--target unity2022`、`--out`、`--no-verify`，见下） |

> ⚠️ `models:install` / `models:codecs` 内部写死了两个工程名（`unity6-bridge` + `unity2022-bridge`）。
> 框架包里只有一个工程，直接跑会在缺失的那个上失败 —— 改用
> `node tools/unity-batch.mjs --project <你的工程> --method HaoTS.Editor.HaoTSGltfSetup.AddBatch`（或 `AddCodecsBatch`）。

### 需要游戏目录的命令

框架仓库里这些脚本已就绪；框架包的 `package.json` 不含它们（因为都要指定游戏名或包名），
按「新建一个游戏」的约定补进自己的 `package.json` 再执行，或直接用对应的 `node tools/...`。

| 命令 | 说明 |
| --- | --- |
| `npm run dev -- <名字>` | 启动某个游戏的浏览器端（`tools/dev.mjs` 自动发现 `games/*` 的 `dev` 脚本，`--list` 只列清单、`--all` 全启） |
| `npm run build:unity -- <名>` | 打包 Unity 用 JS（两个工程各一份；模型默认单份 glb 增量）并自动准备同名场景 |
| `npm run build:web -- <名>` | 打包网页版到 `dist/web/<名>/`（资源全部带内容 hash，可直接静态托管 / CDN） |
| `npm run build:weixin -- <名>` | 打包微信小游戏到 `weixin/`（主包 + 物理分包 + 资源分包，含包体校验） |
| `npm run verify:weixin` | 微信后端冒烟测试（Mock `wx`，不需要开发者工具） |
| `npm run verify:unity -- --bundle <包名>` | Unity 产物冒烟测试（Mock 桥接，两个工程各跑一遍；默认包名 `haotsgame.js`） |
| `npm run models:prefab` | 把 glb 生成 Unity Prefab（需要工程内可编辑的覆盖时才用） |
| `npm run setup:unity` | 安装 Puerts 3.0.3（`install:puerts` 的别名，首次用） |

> 框架仓库不预置任何游戏：`games/` 是空的，`build:unity` 靠第一个位置参数、`verify:unity` 靠 `--bundle`
> 指定具体游戏。游戏的 `dev` / `build` 脚本写在游戏自己的 `package.json` 里。

### 打包产物：压缩 + 加密

`npm run build:unity` 默认做三件事：

1. **压缩混淆**：esbuild `minify` + 改名 + 去注释 + 无 sourcemap（`--no-minify` 可关）；
2. **加密**：AES-128-CBC + HMAC-SHA256，产物写到 `Assets/HaoTS/Resources/haots/<包名>.bytes`
   （原地加密覆盖），**明文不入工程**。运行时由 C# 在内存里解密再交给 Puerts（明文不落盘）；
3. **准备游戏场景**：按游戏名找已有场景（`AirStrike.unity` ↔ `air-strike` 也算同名），
   有就复用并校正 `HaoTSDriver` 的包名 + 加入 Build Settings，没有才用 Demo 骨架新建。
   Unity 没开时走 batchmode；正开着时写 `Library/HaoTSSceneRequest.txt`，编辑器自动消费，
   不用手动「创建 Demo 场景 / 切换 JS 包」（`--no-scene` 可跳过）。

密钥的**唯一真源**是 `<Unity 工程>/Assets/HaoTS/Scripts/HaoTSBundleKey.cs`
（框架仓库的模板工程里为 `unity6-bridge/Assets/HaoTS/Scripts/HaoTSBundleKey.cs`；4 段十六进制分片 + 异或掩码）。
构建脚本 `tools/bundle-key.mjs` 解析同一份文件得到密钥，所以改密钥只改这一个 C# 文件，构建与运行自动一致。

```bash
npm run build:unity                  # 默认：压缩 + 加密
npm run build:unity -- --no-encrypt  # 出明文包（调试用）
npm run build:unity -- --no-minify   # 不压缩（排查混淆带来的问题）
npm run build:unity -- --no-scene    # 只出包，不建/改 Unity 场景
```

- 明文副本会写到 `.cache/unity-bundles/`（已 gitignore），只给 `verify:unity` 冒烟测试用；
- `verify:unity` 支持直接解密 `.js.bin` 跑，两个工程都验证过；
- `HaoTSDriver` 的 `Bundle File Name` 仍填 `.js`，存在 `.js.bin` 时自动优先读加密包。

> 客户端加密只能把「解包即可读」变成「需要逆向」，不是安全边界。
> 抽卡概率、伤害公式这类真正值钱的规则，请放到 C# 或服务端下发。

### 移动端（Android / iOS）

| 平台 | JS 后端 | JIT | WebAssembly | 物理 |
| --- | --- | --- | --- | --- |
| 编辑器 / 桌面 | V8 | ✅ | ❌ | Unity PhysX |
| Android | V8 | ✅ | ❌ | Unity PhysX |
| iOS | **V8（jitless）** | ❌ | ❌ | Unity PhysX |

Unity 端**所有平台都用自带 PhysX**：只有一套实现，验证一次即覆盖编辑器 / Android / iOS。
iOS 与 Android 装同一个 V8 release 包；iOS 的 jitless 由 Puerts 原生库 `#if PLATFORM_IOS`
分支在编译期关闭 JIT，C# 侧没有开关，也不需要在出包时切换后端。

```bash
npm run install:puerts        # core + v8（全平台，含 iOS jitless 静态库）
npm run install:puerts:ios    # 等价别名：iOS 不需要换后端
npm run build:unity -- <游戏名>
```

- **包读取**：只有一条路径 —— `HaoTSBundle.TryLoadTextAsset` 用 `Resources.Load<TextAsset>` 同步读
  `Resources/haots/<包名>.bytes`。产物打进资源包，Android / iOS / 桌面行为一致，不经过 StreamingAssets；
- **物理**：Unity 端固定 `UnityPhysicsWorld`（C# `HaoTSPhysics.cs` → PhysX），与 Web 的 Rapier
  接口完全一致（刚体/位姿/速度/冲量/射线），游戏代码不用改；差异用 `engine.physics.kind`
  或 `scene.capabilities.nativePhysics` 感知；
- **裁剪**：`Assets/HaoTS/link.xml` 保留 `Assembly-CSharp`（桥接全部方法）、Puerts 后端与
  UI/物理模块，否则 IL2CPP 真机会抛 `MissingMethodException`。**link.xml 只管托管代码**，
  shader / 字体资产是另一套机制：
  - `HaoTS/Standard` 与 `HaoTS/Unlit` 全靠运行时 `Shader.Find`，没有任何 `.mat` 引用，
    必须都进 `ProjectSettings/GraphicsSettings.asset` 的 **Always Included Shaders**，否则 APK 里
    `Shader.Find` 返回 null → 材质洋红。菜单 `HaoTSGame/配置 URP 渲染管线` 会按名单补齐；
  - SDF FontAsset 是 Dynamic 图集，真机靠 `m_SourceFontFile` 现场生成中文字形。源字体引用断链或
    `Clear Dynamic Data on Build` 开着，就会出现「编辑器正常、APK 里部分文字不显示」；
- **打包配置**：Scripting Backend 用 IL2CPP；Android 只带 `arm64-v8a` / `armeabi-v7a`（x86 模拟器无原生库），
  iOS 目标架构 ARM64。出包前先点 Unity 菜单 **`HaoTSGame/移动端/打包前自检`**
  （检查 IL2CPP / ARM64 / 后端包与平台匹配 / link.xml / 静态绑定 / JS 包 / shader 保活 / 字体资产，缺什么直接列出来）。
  Android / iOS 出包时 `HaoTSBuildGuard` 会**自动补齐 shader 名单、修复字体资产引用**，
  校验不过直接中止构建，避免再出一个紫色 + 没字的包。
- **iOS 出包后处理**：`HaoTSIosPostprocess`（`IPostprocessBuildWithReport`）会在生成 Xcode 工程后
  写入 `ITSAppUsesNonExemptEncryption`、按需生成并注册 `PrivacyInfo.xcprivacy`、列出没用到的
  `NS*UsageDescription`。出口管制是否属于豁免是**你的合规判断**：默认按豁免写 `false`，
  若不适用，点菜单 **`HaoTSGame/移动端/iOS 使用非豁免加密（需 ERN）`** 切换，并在 App Store Connect
  提供 ERN。打包前自检另会检查 Bundle ID 是否还是模板值、最低部署目标、Unity Analytics 开关。

详细的打包步骤与真机验证清单见 [unity6-bridge/README.md](unity6-bridge/README.md) 的「移动端打包」一节。

### Web（网页 / WebGL）构建与部署

```bash
npm run assets                                  # 先出资源（生成 remote.json / atlas.json）
npm run build:web                               # games/ 下全部游戏 → dist/web/<游戏>/
npm run build:web -- ugui-demo                  # 只构建一个
npm run build:web -- --base https://cdn.xxx/web/   # 资源换成绝对基址（也可写子路径 /game/）
```

产物结构（可直接丢到任意静态托管）：

```text
dist/web/<游戏>/
  index.html                    # 已把 vite 开发入口换成打包产物
  game_<hash>.js                # esbuild 打包（默认压缩；--no-minify 可关）
  assets/
    remote_<hash>.json          # res:// → 带 hash 的 URL 映射（**全部**资源都在这）
    atlas_<hash>.json           # 图集索引 + 九宫格表，同样带内容 hash
    slices_<hash>.json
    atlas/ui_<hash>.png         # 图集页、音频、模型、Hao2D 都带内容 hash
    audio/bomb_<hash>.wav
    fonts/NotoSansSC-Regular_566c21b2.otf   # 字体同样带 hash（文件名注入页面）
```

- **网页端不区分「本地 / 远程」**：`public/assets` 与 `public/remote` 在构建时合并成一份 `assets/`，
  **包括三份元数据与字体在内全部带内容 hash**；
- 三份元数据的文件名由构建写进 `index.html`：

  ```html
  <script>globalThis.__HAOTS_ASSET_MANIFEST__ = {"atlas":"atlas_57a21d74.json","slices":"slices_369f6e8b.json",
    "remote":"remote_2292f8d5.json","fonts":{"regular":"fonts/NotoSansSC-Regular_566c21b2.otf", ...}};</script>
  ```

  运行时（`assetMetaUrl()` / `assetFontUrl()`）优先读它，没有注入时（微信分包 / 开发服务器）沿用固定的
  `atlas.json` / `slices.json` / `remote.json` / `fonts/NotoSansSC-*.otf` —— 所以微信端行为完全不变；
- **整份资源清单也内联**（`__HAOTS_REMOTE_MANIFEST__`）：游戏模块顶层（`createGame` 之前）就会发请求的
  音频 / Hao2D，等不到 `boot()` 里的异步读取，内联后首个请求就能拿到带 hash 的真实 URL；
- **hash 分隔符统一用下划线**（`Btn_Blue_3f2a1b9c.png`、`remote_2292f8d5.json`、`game_ea78abb0.js`），
  不用点：点会被当成「又一个扩展名」，也更容易被 CDN / 缓存规则误判；
- 运行时仍然只写 `res://`：`resolveAssetUrl()` 查 `assets/remote.json`，游戏代码零改动；
- 字体也带 hash：`@font-face` 是同步注入的，所以字体文件名一并写进 `__HAOTS_ASSET_MANIFEST__.fonts`；
- 子路径部署用 `--base`（会往 `index.html` 注入 `__HAOTS_ASSET_BASE__`，并写进清单 `baseUrl`）；
- `--no-assets` 只出代码与页面：**此时不会注入元数据文件名**，必须配合「上一次生成的 assets/」使用，
  且要求那次构建的元数据文件名一致（一般只在本地反复调代码时用）；
- 本地预览：`npx serve dist/web/ugui-demo`（或任意静态服务器，注意不要用 `file://`）。

**部署到子路径 / Tomcat**

默认基址是 `./assets`（相对当前页面），所以放在**任意子目录或 Servlet 上下文**都能直接用，不需要重新构建：

```bash
npm run build:web -- ugui-demo
# 产物整个目录拷进 Tomcat 的上下文目录
cp -R dist/web/ugui-demo/* /path/to/tomcat/webapps/ugui-demo/
# 访问（注意结尾斜杠）
# http://localhost:8080/ugui-demo/
```

- 早期构建默认是站点根 `/assets`，部署在 `/ugui-demo/` 这类上下文里会全部 404
  （`http://localhost:8080/assets/...` 找不到）；现在改成相对基址后不会再踩；
- 需要固定根路径或 CDN：`--base /ugui-demo/`、`--base https://cdn.xxx/web/`；
- 若页面用前端路由（URL 不在目录根上），请显式传 `--base /`，否则相对基址会解析到上层目录。

> 网页端与微信端共用同一份 `npm run assets` 产物与 `res://` 约定；区别只在分发方式：
> 微信是「分包 + 可选部分 CDN」，网页是「一份全 hash 的静态目录」。

### 启动 loading（首场景专用）

Web / 微信的启动 loading 只覆盖「进程启动 → **第一个界面**可用」，**不是游戏内切场景的 loading**。
后续「登录 → 大厅 → 关卡」请自己用 `scene.createScope()` + 游戏内 loading UI，不要把启动壳搬去复用。

| 阶段 | Web | 微信 |
| --- | --- | --- |
| `code` | `index.html` 的内联启动壳在 `game_<hash>.js` 下载 / 执行前就可见；`build-web.mjs` 会自动给旧项目导出页补上 | Native 主包下载发生在 `main.ts` 之前，TS 无法测量；`main.ts` 执行后由引擎 GL loading 接管，先显示不确定态 |
| `engine` | `bootGame()` → `engine.boot()`（资源清单 + Rapier） | 资产分包 / manifest / 引擎 boot，引擎内最多推进到 60% |
| `first-scene` | 按 `firstSceneTags` 预热 `remote.dirs` 资源，进度 60→100% | 同一套 `ThreeAssets` 预加载，进度 60→100% |
| `first-frame` | `engine.waitForFirstFrame()` 等贴图 / 模型 / UGUI 图片就绪并实际渲染两帧 | 同样等待，用微信的帧调度 |
| `ready` | 淡出并移除启动壳 | `engine.finishLoading()` 淡出 GL loading |

`bootGame()` 只在 `first-frame` 完成后才报 `ready`。这解决「loading 一关，画面白一下、
贴图才慢慢出现」的问题：Three / 微信后端的纹理是同步创建对象、异步填 image，
`engine.boot()` 结束并不代表画面已经能看。渲染层会自动登记贴图、glTF 模型、Hao2D 与
UGUI 图片的加载；随后等 `EngineBase.waitForRenderedFrames(3)`，也就是引擎 `onFrame`
真正渲染过 3 帧，而不是只数普通 `requestAnimationFrame`（手机 WebView 上两者经常错位）。
等待上限 10s，超时只告警，避免坏 URL 把启动永久卡住。

Web 启动壳在 `ready` 后先用**全屏不透明**保持一小段时间，等 WebGL 合成稳定，
再渐隐消失并移除 —— 不是一到位就突然删除，也不是立即淡出（立即淡出会把还没合成的 canvas
露出来，手机上就是一闪白）。默认：

- 保持 `holdMs`：手机 400ms / 桌面 120ms；
- 渐隐 `fadeMs`：240ms。

可在页面里覆盖：

```html
<script>
  globalThis.__HAOTS_STARTUP_HOLD_MS__ = 800;
  globalThis.__HAOTS_STARTUP_FADE_MS__ = 300;
</script>
```

也可在入口调 `getWebStartupLoader().setHoldMs?.(800)` / `setFadeMs?.(300)`。
手机上如果还闪，优先调大 `holdMs`，不要把它设成 0。

`index.html` 里同时给 `html/body/canvas` 加深色兜底，避免 WebGL 初始化前露出浏览器默认白底。
要换主题色，请连同这几处背景一起改。

首场景 tag 写在三端共用的 `src/game.ts`（**不是** `src/weixin/main.ts`）；tag 来自
`assets/manifest.json` 的 `remote.dirs[].tags`，不是 `notes.tags`。首场景资源少时留空数组即可。

```ts
// games/<name>/src/game.ts
export const FIRST_SCENE_TAGS: readonly string[] = ['ui', 'login'];
```

```ts
// src/web/main.ts
import { bootGame } from '@haots/core';
import { createThreeEngine, getWebStartupLoader } from '@haots/backend-three';
import { createGame, FIRST_SCENE_TAGS } from '../game';

const startup = getWebStartupLoader();
const engine = createThreeEngine({ container });
createGame(engine);
void bootGame(engine, {
  firstSceneTags: FIRST_SCENE_TAGS,
  onProgress: ({ value }) => startup.setProgress(value),
}).then(() => startup.finish());
```

```ts
// src/weixin/main.ts
import { bootGame } from '@haots/core';
import { createWeixinEngine } from '@haots/backend-weixin';
import { createGame, FIRST_SCENE_TAGS } from '../game';

// holdLoading：让 loading 覆盖到首场景资源预热结束，而不是 boot() 一结束就关
const engine = createWeixinEngine({ holdLoading: true });
createGame(engine);
void bootGame(engine, {
  firstSceneTags: FIRST_SCENE_TAGS,
  onProgress: ({ value }) => engine.setLoadingProgress(value),
}).then(() => engine.finishLoading());
```

Web 启动壳用 `<!-- HAOTS:STARTUP:BEGIN/END -->` 包住，可整块替换成自己的 HTML/CSS；
替换时保留 `__HAOTS_STARTUP__` 的 `setProgress/finish/fail` 三个方法即可。
两个平台都有兜底：入口忘了 `finish()` 时 Web 20s 后自动关闭，微信 `holdLoadingTimeoutMs`
（默认 30s）后自动关闭，避免 loading 永久盖住画面。

### 微信小游戏（weixin/）

> `weixin/` 是**框架仓库默认的模板 / 示例构建目录**，不是每个游戏固定拥有的目录。HaoTS Studio 导出微信时目录名由导出时指定，下文 `weixin/` 应替换为 `<微信导出目录>/`。

> 用到远程资源时：把 CDN 域名写进 **`weixin/config.json` 的 `remoteBase`**（运行时读，**不会**注入 `game.js`；
> 构建时用 `--remote-base <url>` 等价于帮你写进这份配置），然后把 `weixin/remote/` 整个目录上传 CDN
> （它不进 `game.json` 分包、也不计入包体）。改完域名只需重新编译，不用重新构建。

第三端：`weixin/` 是框架的微信模板构建目标（对标 `unity6-bridge/`），`packages/backend-weixin` 是平台壳。
游戏代码依然是同一份 `games/<名>/src/game.ts`，只多一个入口 `src/weixin/main.ts`：

```ts
import { installWeixinPlatform } from '@haots/backend-weixin/platform';
import { createWeixinEngine } from '@haots/backend-weixin';
import { createGame } from '../game';

installWeixinPlatform();          // 必须在建引擎之前：引擎构造期要拿上屏画布 / 像素比
const engine = createWeixinEngine();   // antialias / shadows 由 weixin/config.json 控制
createGame(engine);
void engine.boot();
```

```bash
npm run assets
npm run build:weixin -- <游戏名>    # → weixin/{game.js, game.json, physics/, assets/}
# 微信开发者工具 → 导入项目 → 选 weixin/ 目录
```

产物与包体（构建脚本会校验）：

| 产物 | 内容 | 上限 |
| --- | --- | --- |
| `game.js`（主包） | 游戏 + three 渲染件，**不含 Rapier** | 主包 ≤ 4MB |
| `physics/rapier.js` | Rapier + 内嵌 wasm，**用到物理才下载** | — |
| `assets/**` | `public/assets` 镜像（`res://` 路径不变；默认剔除 16MB 字体） | 主包 + 分包 ≤ 30MB |

超限才用 `--cdn <地址>`（只影响资源基址，游戏代码不变）。三处平台差异：

- **WebGL2**：three r170 只支持 WebGL2，iOS 需要高性能模式（`game.json` 已写 `iOSHighPerformance`）；
  拿不到上下文时抛可读错误，不会白屏；
- **UI 只用 `engine.ugui`**：声明式 UI（`engine.ui`）在小游戏里用空渲染器，只打印一次提示；
- **字体用系统字体**：不加载项目 OTF（`platform.ts` 的 `fontFamily = sans-serif`）；
- **启动 loading**：引擎自带 GL 启动屏（**一张底图 + 进度条**，无文字、不依赖字体），
  `boot()` 内的资产分包 / 引擎进度只推进到 60%，剩下 60→100% 由 `bootGame()` 的首场景 tag 预热填充；
  **盖在游戏画面之上**、至少显示 `minDurationMs` 再 `fadeMs` 淡出；
  `holdLoading: true` 时由游戏用 `setLoadingProgress()` / `finishLoading()` 控制；
- **retina 默认关闭**：`weixin/config.json` 的 `retina: false` 会注入 `game.js` 顶部，
  1 逻辑像素 = 1 物理像素（省 GPU 填充率），需要清晰度时改成 `true`；
- **浏览器全局由平台补齐**：`Image` / `Blob` / `URL.createObjectURL`（Hao2D 运行库靠它们解码图集页，
  缺了会只剩灰剪影）。见 `packages/backend-weixin/src/web-globals.ts`；
- **按需模块**：Hao2D 运行库（84KB）与 GLTFLoader（43KB）放在 `libs` 分包，
  第一次用到时才 `loadSubpackage` + `require`（从全局 `THREE` 共享引擎实例，不会出现第二份 three）。

物理保留但**默认懒加载**：`boot()` 不碰 WASM，游戏真正用到物理时

```ts
await engine.boot();
await engine.physics.init();   // 这一步才下载 physics 分包 + 实例化 wasm（WXWebAssembly）
```

详细说明（分包策略、真机验证清单、排错表）见 [weixin/README.md](weixin/README.md)。

### 新建一个游戏

```
games/<name>/
  package.json        name: @haots/example-<name>，依赖 @haots/core + 三个 backend
  index.html          vite 入口
  src/web/main.ts     浏览器端：new ThreeEngine(...) + 你的 game
  src/unity/main.ts   原生端：new UnityEngine(...)，导出 HaoTSMainStart / HaoTSFrame / HaoTSDispose
  src/weixin/main.ts  微信小游戏端：installWeixinPlatform() + createWeixinEngine() + 你的 game
  src/...             游戏代码（只 import @haots/core）
  tests/              单测（npm test 会一起跑）
  README.md           玩法/操作/进度（游戏自己的文档）
```

两个入口只负责「选后端 + 启动」，游戏代码两者共用；这样 ESLint 的依赖隔离规则也天然成立。

#### 最小可运行模板（可直接抄）

`games/<name>/package.json`（workspace 会自动 `npm install` 它）：

```json
{
  "name": "@haots/example-<name>",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite --port 5188 --host 0.0.0.0",
    "test": "vitest run --passWithNoTests"
  },
  "dependencies": {
    "@haots/core": "*",
    "@haots/backend-three": "*",
    "@haots/backend-unity": "*"
  },
  "devDependencies": {
    "vite": "^5.4.0",
    "vitest": "^2.1.4"
  }
}
```

`index.html`：一个铺满窗口的 `#app` 容器 + `<script type="module" src="/src/web/main.ts">`（容器要 `overflow:hidden; touch-action:none`）。

`src/game.ts` —— 游戏逻辑，两端共用（**只有这个文件不该出现 three / Unity 的东西**）：

```ts
import { Camera, Light, MeshRenderer, TweenSystem, type IEngine, type UGUIRoot } from '@haots/core';

export interface GameHandle {
  dispose(): void;
  /** 冒烟测试 / 双端对照用的快照：框架只认 physics 字段 */
  state(): Record<string, unknown>;
}

export function createGame(engine: IEngine & { ugui: UGUIRoot }): GameHandle {
  const scene = engine.scene;

  // 补间驱动器：不 attach 的话补间永远不会推进
  const tweens = new TweenSystem();
  const stopTweens = tweens.attach(engine);

  // 相机看向自身 -Z（框架约定为前方）；Unity 端由 C# 自动补偿 180° 偏航
  const camera = scene.createEntity('Camera');
  camera.transform.setPosition(0, 0, 8);
  camera.addComponent(new Camera({ fov: 50, clearColor: 0x101820 }));

  const sun = scene.createEntity('Sun');
  sun.transform.setRotationEuler(-50, -30, 0);
  sun.addComponent(new Light({ type: 'directional', intensity: 1.2, castShadow: true }));

  scene.createEntity('Floor').addComponent(
    new MeshRenderer({ primitive: 'plane', size: { x: 20, y: 1, z: 20 }, color: 0x3a4a3f }),
  );

  const box = scene.createEntity('Box');
  box.addComponent(new MeshRenderer({ primitive: 'box', size: { x: 1, y: 1, z: 1 }, color: 0xff8a3d }));
  tweens.doMove(box, { x: 2, y: 0.5, z: 0 }, 1.2, { loops: -1, loopType: 'yoyo' });

  // 每帧回调：两端相位一致（逻辑 → 物理 → lateUpdate → transform 同步 → UI → 渲染）
  const stopUpdate = engine.onUpdate(() => {
    if (engine.input.isKeyPressed('Space')) tweens.pauseAll();
  });

  return {
    dispose() {
      stopUpdate();
      stopTweens();
      tweens.killAll();
    },
    state: () => ({ physics: engine.physics.kind, tweens: tweens.count }),
  };
}
```

`src/web/main.ts`：

```ts
import { createThreeEngine } from '@haots/backend-three';
import { createGame } from '../game';

const container = document.getElementById('app');
if (!container) throw new Error('找不到 #app 容器');

// 不要再自己读 clientWidth / clientHeight：视口与指针由 ThreeInput 维护（且已换算成设计稿像素）
const engine = createThreeEngine({ container });
const game = createGame(engine);
void engine.boot();

(globalThis as unknown as Record<string, unknown>).__GAME__ = { engine, game };
```

`src/unity/main.ts`（C# 只认这四个全局函数名，名字不能改）：

```ts
import { createUnityEngine, type UnityEngineHandle } from '@haots/backend-unity';
import { createGame, type GameHandle } from '../game';

const globals = globalThis as unknown as Record<string, unknown>;
let engine: UnityEngineHandle | null = null;
let game: GameHandle | null = null;

globals.HaoTSMainStart = (bridge: unknown): void => {
  engine = createUnityEngine({ bridge });
  game = createGame(engine);
  void engine.boot();
};

globals.HaoTSFrame = (dt: number): void => {
  engine?.tick(dt);
};

globals.HaoTSDispose = (): void => {
  game?.dispose();
  engine?.dispose();
  game = null;
  engine = null;
};

/** 冒烟测试读取：框架只认 physics 字段 */
globals.HaoTSGameState = (): Record<string, unknown> => ({
  ...(game?.state() ?? {}),
  physics: engine?.physics.kind ?? 'unity-physics',
});
```

在根 `package.json` 补两条脚本（框架包的 `package.json` 里没有，按同样写法加）：

```json
"dev:mine": "npm run dev -w @haots/example-<name>",
"build:unity:mine": "node tools/build-unity.mjs <name>"
```

跑通的完整顺序：

```bash
npm install && npm run assets            # 装依赖 + 同步资产（新工程先跑一次）
npm run dev:mine                         # 浏览器：终端会打印端口
npm run build:unity:mine                 # 出加密包到各工程 Resources/haots/haots-<name>.bytes
npm run verify:unity -- --bundle haots-<name>.js   # 不需要 Unity 的冒烟（含存档断言）
# 打开 Unity → 直接 Play（build 已自动建好/复用同名场景并指向包）
```

### 设计分辨率标准：1080×1920 + Expand

**新游戏统一按 1080×1920 的竖屏设计稿写 UI**，屏幕匹配模式用 Expand（短边撑满、长边补空间）：

|  | Web（Three.js 后端） | Unity（UI Toolkit） |
| --- | --- | --- |
| 参考分辨率 | `createThreeEngine()` 不传 `uiReferenceWidth/Height` 时默认 1080×1920 | `PanelSettings.referenceResolution = 1080×1920` |
| 匹配模式 | `DomUIRenderer` 取 `min(容器宽/1080, 容器高/1920)`，画布 = 容器 / 系数 | `PanelScreenMatchMode.Expand`（Unity 2022.3+ 同名枚举，序列化值 `m_ScreenMatchMode: 2`；**不是** `Shrink`，那是裁切、系数取 max） |
| 怎么生效 | 默认就生效，不用写配置 | 新工程跑一次 `HaoTSGame/场景/创建 Demo 场景` 自动生成；已有工程点 `HaoTSGame/UI/应用标准设计分辨率` |
| 输入坐标 | `ThreeInput` 把 CSS 像素 / UI 系数换算成设计稿像素 | `ScreenToUiPoint` 把屏幕像素换算成面板像素 |

- **输入跟着画布走**：`input.pointer` 与 `input.viewport` 两端都是设计稿/面板像素，游戏不要再自己写回
  `container.clientWidth` 之类的屏幕值，否则两端会差一个缩放系数；
- 常量只有一份：TS 在 `packages/core/src/ui/design.ts`（`DESIGN_RESOLUTION`），
  C# 在 `HaoTSBridge.DesignWidth / DesignHeight / DesignScreenMatchMode`；
- 选 Expand 而不是按宽度/高度缩放：设计稿整块永远完整可见，不会被裁，也不会因为设备纵横比
  不同而改变「一屏能放多少行」；
- **换设计分辨率必须同时重排所有 px 数值**（字号 / 间距 / 圆角 / 定宽）。只改参考分辨率不重排，
  UI 会整体缩放错位（从 390 宽的老设计稿搬过来的代码，字会看起来小一圈）；
- 老代码迁移：Web 端只传 `uiReferenceWidth` 而不传高度时，仍走历史上的「按宽度缩放」分支
  （Unity 端对应 `match = 1` 按高度缩放），两端要一起改成 1080×1920 + Expand 才能对齐。

### 导出框架包（给新项目用）

按 Unity 版本出**两个**包，每个包只带一个 Unity 工程 + 它自己的 `Packages/v8`：

```bash
npm run pack:framework                          # → dist/haotsgame-framework-<version>-unity6.zip
                                                #   dist/haotsgame-framework-<version>-unity2022.zip
npm run pack:framework -- --target unity6       # 只出 Unity 6 那个
npm run pack:framework -- --target unity2022    # 只出 2022 那个
npm run pack:framework -- --out /tmp/x.zip      # 指定输出（多目标时自动加 -unity6/-unity2022 后缀）
```

**打包进去**：`packages/*`（core / backend-three / backend-unity / physics-rapier）、`tools/*`（构建、同步、冒烟、
资产管线、Puerts 安装、**资源说明编辑器 `tools/asset-editor/`**、以及本脚本）、**一个** Unity 桥接工程（`Assets/HaoTS` + `Assets/Settings` + `Assets/GameKit`
+ `ProjectSettings` + `Packages/manifest.json` + `Packages/core` + `Packages/v8`）、UI 字体（`assets/fonts` 与只含字体的 `manifest.json`）、根
`package.json`（改写为只留框架脚本，**含 `npm run edit:assets`**）、`README.md`（去掉「示例工程」一节、加发布包说明）、以及
`games/README.md` 占位（告诉使用者游戏放哪）。

解压后直接 `npm run edit:assets` 就能打开资源说明编辑器，给 `assets/manifest.json` 的条目写用途描述 / 标签 / 九宫格信息，
也可以选中目录把整目录打成图集（单图可勾「不参与图集」保持独立导出）。
描述类字段供 AI 读取；**九宫格与图集都已接进两端运行时**——`npm run assets` 会导出 `assets/slices.json` 与 `assets/atlas.json`，
Web 用 canvas 分块绘制、Unity 用 Sprite 的 border / `-unity-slice-*`，按 `res://` 路径自动应用，游戏代码不用传参；
图集纹理导入时自动关闭 Mipmap 与压缩，避免碎图串色和九宫格发虚。详见 `tools/asset-editor/README.md`。

**排除**：`games/`（具体游戏）、`node_modules`、`.git`、`.cache`、`dist`、`puerts-master`、
Unity 的 `Library/Temp/Logs/obj/UserSettings`、
`Assets/HaoTS/{Scenes,Resources,Generated}` 与 `Assets/HaoTS/UI Toolkit/HaoTSPanelSettings.asset`
（都是编辑器按菜单生成的；PanelSettings 要在新工程里重新生成才会带上设计分辨率标准）、
`Packages/nodejs`（旧后端残留）、**另一个 Unity 工程**、
以及 `assets/{audio,models,textures,env}`（游戏素材，框架只带 UI 字体）。

> `Packages/core`（17MB）与 `Packages/v8`（240MB，含 Android/iOS/桌面原生库）都随包分发，
> 解压后直接打开 Unity 即可，不需要联网跑 `npm run install:puerts`。
> 因此两个 zip 各约 150MB（压缩后），打包时对大文件用低压缩级别，避免耗时过久。

脚本自带**自检**：出现 `games/`（除占位 README）、`node_modules`、`Library`、
`Packages/nodejs`、加密包，或缺少自己的 `Packages/{core,v8}`、混入另一个 Unity 工程时直接失败（`--no-verify` 可跳过）。

解压到新项目后的第一步：

```bash
npm install          # 只装框架依赖（esbuild / typescript / vitest / eslint）
# 依赖已内置 Packages/core + Packages/v8，Unity 直接打开即可
```

然后把游戏放进 `games/<name>/`，Unity 里用 `HaoTSGame/场景/创建 Demo 场景` 初始化场景。

## 资产清单（assets/manifest.json）

`npm run assets` 的唯一输入：一份源资产，双端按 `res://` 虚拟路径同名落地，游戏代码只写 `res://`。

```json
{
  "version": 1,
  "description": "资产清单说明（给人/AI 看）",
  "atlas": {
    "maxSize": 2048,
    "padding": 3,
    "powerOfTwo": true,
    "groups": [{ "dir": "ui", "name": "ui" }]
  },
  "remote": {
    "baseUrl": "https://cdn.example.com/haots",
    "dirs": [
      { "dir": "ui", "tags": ["ui", "common"] },
      { "dir": "audio/bgm", "tags": ["audio", "bgm"] }
    ]
  },
  "persistent": {
    "dirs": ["ui/common"]
  },
  "assets": [
    {
      "path": "res://ui/Btn_Blue.png",
      "source": "ui/Btn_Blue.png",
      "unity": "haots/ui/Btn_Blue",
      "atlasExclude": false,
      "persistent": false,
      "notes": {
        "description": "主菜单『开始游戏』按钮底图，常态蓝、按下变亮；不要用于弹窗按钮",
        "tags": ["ui", "button"],
        "aiHint": "横向拉伸时中间文字区保持居中",
        "nineSlice": { "left": 34, "top": 36, "right": 35, "bottom": 51, "unit": "px" }
      }
    }
  ]
}
```

| 字段 | 说明 |
| --- | --- |
| `path` | 游戏里用的虚拟路径，必须是 `res://...`；两端同名 |
| `source` | `assets/` 下的相对路径，唯一真源文件 |
| `unity` | 可选。模型等**非原始格式**用它定位 `Resources/<unity>.prefab`；省略时按 `source` 直接放 `Resources/haots/` |
| `atlasExclude` | `true` = 这张图不参与图集打页，保持独立导出 |
| `persistent` | `true` = 该资源**不卸载**（内存常驻），默认 `false`；调用 `engine.assets.unloadUnused()` 时跳过 |
| `notes.description` | 这张图/音频是干什么的（**给人也给 AI 读**，写清用途和禁用场景） |
| `notes.tags` | 检索用标签 |
| `notes.aiHint` | 使用要点（九宫格、拉伸方式、不要改色等） |
| `notes.nineSlice` | 九宫格：`left` / `top` / `right` / `bottom` + `unit`（`px` 或 `%`），由 `npm run assets` 导出给两端 |
| `atlas.groups[].dir` | 参与打页的目录（`assets/<dir>/` 下的全部图片） |
| `atlas.maxSize` / `padding` / `powerOfTwo` | 单页上限（默认 2048）、碎图间距（默认 3px）、边长是否取 2 的幂 |
| `remote.dirs[].dir` | 设为**远程（CDN）**的目录，相对 `assets/`，**对子目录递归生效**；根目录（`""`）不允许 |
| `remote.dirs[].tags` | 该目录（含子目录）的 tag，可多个；运行时按 tag 预加载 |
| `remote.baseUrl` | CDN 基址；留空 = 同源 `remote/`（微信端可用 `config.json` 的 `remoteBase` 覆盖） |
| `persistent.dirs` | 设为**不卸载（内存常驻）**的目录数组，相对 `assets/`，**对子目录递归生效**；若图集目录命中该列表，打包出的图集页自动继承为 `persistent` |

产物全部由 `npm run assets` 生成，**不要手改**：

| 产物 | Web / 微信 / Native | Unity |
| --- | --- | --- |
| 九宫格切片表 | `public/assets/slices.json` | `Resources/haots/slices.bytes` |
| 图集索引 | `public/assets/atlas.json` | `Resources/haots/atlas.bytes` |
| 图集页 | `public/assets/atlas/*.png`（远程组除外） | `Resources/haots/atlas/*.png` |
| 远程与常驻清单 | `public/assets/remote.json`（含 `persistent` 数组） | `Resources/haots/persistent.json.bytes`（仅常驻清单，Unity 暂未支持远程） |
| 远程资源 | `public/remote/**`（文件名带内容 hash） | 仍按本地导出（Unity 本次不接入） |

- 已打进图集的图**不再单独输出**，渲染层按 `res://` 路径自动从图集取子图（游戏代码不用改）；
- 源格式决定 Unity 的落地方式：`.png/.jpg/.wav/.mp3/.ogg/.hdr/.exr/.ttf/.otf/.txt/.json` 原样复制到
  `Resources/haots/`；其它（如 `.glb`）要求工程里已有同名 Prefab，缺了 `npm run assets` 会报 warning；
- `notes` 是**给 AI 用的元数据**：新加素材时把「这是什么、能怎么用、不要怎么用」写进 `description` / `aiHint`，
  AI 才能在不认识文件名的情况下选对图（可视化编辑见 `tools/asset-editor/README.md`）。

### 远程资源（CDN）与 tag 预加载

目录在编辑器里勾上「远程（CDN）」后（`manifest.remote.dirs`），该目录及子目录的资产会：

1. 导出到 `games/<name>/public/remote/`，文件名变成 `<原名>_<sha1前8位>.<ext>`（内容变则文件名变，避免网络缓存）；
2. 目录若同时「打包成图集」，合并出的**图集页 PNG 也走远程**（本地 `public/assets/atlas/` 只留非远程页）；
3. 在 `public/assets/remote.json` 里登记 `res://` → 相对 URL + `kind` + `tags`；

运行时**游戏代码不用改**，仍写 `res://`：命中清单的自动拼成 CDN 地址，未命中走包内资源。

```ts
// 微信/Web 同一套：多 tag 取并集，只预热，不影响后续正常加载（不会重复下载）
await engine.assets.preloadByTags?.(['ui', 'common']);
await engine.assets.preloadByTag?.('audio');
```

- 失败不抛错（返回统计），正式加载时还会再试；
- 并发默认 4，避免小游戏 `wx.downloadFile` 一次打满；
- 清单只在启动时读一次（`assets/remote.json`），查表 O(1)，不进每帧热路径；
- **Hao2D 也支持**：`assets/hao2d/` 被设为远程时，项目目录下的 `*_ske.json` / `*_atlas.json` / 图集页 PNG
  全部按文件走 CDN（`res://hao2d/<项目>/<骨架>` 的加载路径不变），Unity 侧仍保留本地副本；
- Unity 端本次不接入：远程目录在 Unity 侧仍按本地资源导出（行为不变）。

### 资产引用计数、不卸载（`persistent`）与切场景手动卸载

所有后端（Web / 微信 / Native / Unity）均支持按 `res://` 路径进行**引用计数**与**手动卸载**：

1. **标记常驻**：在资源编辑器（`npm run edit:assets`）中可对任意**文件夹**或**单文件**勾选「不卸载（内存常驻）」（默认关闭）。若打包图集的文件夹勾选了「不卸载」，生成的图集页自动继承为常驻类型，切场景不会被回收。
2. **托管加载句柄**：在场景内通过 `scope.trackAsset(handle)` 托管加载得到的资产句柄；切场景时先 `scope.dispose()`（销毁实体并归零对应资产的引用计数），再手动调用 `await engine.assets.unloadUnused()`：

```ts
const scope = engine.scene.createScope();
const tex = scope.trackAsset(await engine.assets.loadTexture('res://level1/ground.png'));
const bgm = scope.trackAsset(await engine.assets.loadAudio('res://level1/bgm.mp3'));

// 切换场景时：
scope.dispose();                          // 销毁本场景实体 & 释放本场景托管的资产引用
const report = await engine.assets.unloadUnused?.();
// report: { unloaded: string[], keptPersistent: string[], keptInUse: string[] }
```

- `engine.assets.unloadUnused()` 会一次卸载所有 **引用计数 ≤ 0 且非 `persistent`** 的资产，包括：
  - 通过 `engine.assets` 加载的纹理、音频、模型与原始字节；
  - 未被任何活跃 UGUI 节点（`Image` / `RawImage` / `MeshGraphic`）引用的**独立贴图**与**静态图集页**；
  - 未被任何活跃 3D 场景材质/粒子引用的**场景贴图与平铺克隆贴图**；
  - 微信端还会触发 `wx.triggerGC()`，Unity 端调用 `Resources.UnloadUnusedAssets()`。
- 如需在运行时动态控制常驻或查询引用计数，可使用：
  - `engine.assets.isPersistent?.(path)` / `engine.assets.setPersistent?.(path, boolean)`
  - `engine.assets.getRefCount?.(path)` / `engine.assets.release?.(path)`

### 资源 URL 约定（强制）

`res://` 只是逻辑路径，**实际 URL 一律由 `packages/backend-three/src/remote.ts` 计算**：

| 场景 | 用什么 |
| --- | --- |
| 普通资源（图片 / 音频 / 模型 / Hao2D 数据） | `resolveAssetUrl('res://…', base)` |
| 三份元数据（remote / atlas / slices） | `assetMetaUrl(kind)` |
| UI 字体 | `assetFontUrl(kind)` |

两条硬性规则（违反会导致「带 hash / CDN 部署」整批 404）：

1. **不允许任何地方自己拼** `${base}/…`、`${assetBase()}/…`；确需例外在该行加注释 `asset-url-allow`；
2. **每个异步资源入口先 `await loadRemoteManifest()`**：游戏可能在 `createGame()`（早于 `boot()`）就播音频、建 Hao2D 视图，清单必须先就绪（幂等、带缓存）。已有入口 `ThreeAssets` / `ThreeAudio` / `WeixinAudio` / `createHao2dView` / `SpriteAtlasIndex` / `DomUIRenderer` 都遵守，新增入口照抄。

`npm run check:urls`（已并入 `npm run check`）会扫描 `packages/*/src`，发现绕过立即失败。

> 这条约定是事故换来的：`ugui-demo` 只在 `boot()` 之后加载资源所以一直正常，
> `air-strike` 在模块顶层就播音频、建 Hao2D，于是音频和骨骼图集体 404；同时 `scene.ts`/`WeixinAudio`
> 各自藏了一份 URL 拼装。现在入口统一 + 机械守卫 + 顺序无关，才算真正收口。

## 架构约束（重要）

1. **游戏代码只允许 `import '@haots/core'`**。ESLint 会拦截 `three` / `@haots/backend-*` 的直接引用（后端只允许出现在 `src/web`、`src/unity`、`src/weixin` 入口）。
2. **不要使用 three 的数学类型**。`Vec3` / `Quat` / `Mat4` 是框架自带的，Unity 端没有 three 的类型。
3. **资产一律用 `res://` 虚拟路径**，由 `tools/asset-pipeline` 保证两端同名。
4. **材质锁定标准 PBR（metallic/roughness）**。复杂着色器请放两端各自的材质扩展点，不要指望自动等价。
5. **坐标约定**：前方为 `-Z`（three/OpenGL 约定）。Unity 相机由 C# 桥接层自动补偿 180° 偏航，游戏代码不需要处理。

## 已实现能力

- 引擎抽象：场景 / 实体（GameObject 式组件模型）/ 变换 / 生命周期 / 事件
- 内置组件：`MeshRenderer`（内置几何体 + 标准材质）、`Camera`、`Light`（环境光/平行光/点光/聚光）
- 数学库：`Vec3` / `Quat` / `Mat4`（含单测，保证两端数值一致）
- 物理：`IPhysicsWorld` 抽象。Web 端用 Rapier WASM（固定 1/60 步长 + 累加器，可复现）；
  Unity 端固定用自带 PhysX（`engine.physics.kind === 'unity-physics'`），全平台同一套实现，
  接口一致、数值与 Rapier 不同
- **角色控制器**：`physics.createCharacter(entity, { radius, height, slopeLimit, stepOffset })` ——
  Web 走 Rapier `KinematicCharacterController`、Unity 走 `CharacterController`（PhysX），
  胶囊 / 滑动 / 台阶 / 爬坡角 / 贴地探测接口一致；垂直速度（重力、跳跃）由两端共用的
  `integrateCharacterVertical` 积分，所以同一套参数下「跳多高、落多久」是对齐的：

  ```ts
  const body = engine.physics.createCharacter(player, { radius: 0.4, height: 1.8 });

  const result = body.move({ x: forward.x * speed * dt, y: 0, z: forward.z * speed * dt }, dt);
  if (result.grounded && jumpPressed) body.setVerticalVelocity(5.2);
  if (result.hitWall) { /* 贴墙减速 / 播放撞墙动作 */ }
  ```

  胶囊**以实体原点为中心**（脚底在 `position.y - height / 2`），
  `result` 给出 `grounded / hitWall / hitCeiling`；角色位移由控制器接管，
  `SetTransform` 不再覆盖它的位置（与 dynamic 刚体同一处理）。
- 输入：统一 `KeyboardEvent.code` 命名，Unity 侧做 `KeyCode` 映射
- 资产：`res://` 虚拟路径、清单式双端同步与校验；`tools/asset-pipeline` 可离线生成 png / wav
- 音频：统一 `IAudio.play('res://...')`，Web 用 HTMLAudioElement、Unity 用 AudioSource（C# 侧带 AudioClip 缓存）
- 声明式 UI：`panel / text / button / image / scroll` + flex 样式子集，Web 渲染 DOM+CSS，Unity 渲染 UI Toolkit
- **UI 动态样式**：`style` 支持函数形式（每帧求值 + 浅比较），摇杆这类跟手元素无需每帧无脑下发
- **UI 样式表 + 批量下发**：同一份样式只向 C# 登记一次，之后每帧只发 `id:styleId` 批量串；
  早期实测（已移除的示例工程）里跨语言样式调用从 **479 次降到 122 次**（样式条目数不变）。动态样式（摇杆这类）走直发，不进表。
- **骨骼动画（多层混合 + 交叉淡化 + 片段事件）**：`new Animation({ clip, layers, fade, events })` ——
  Web 走 `AnimationMixer`、Unity 走 `PlayableGraph` + `AnimationMixerPlayable`（零 AnimatorController 资产），
  片段从模型资产的子资产取。时间推进、权重逼近、事件判定两端是**同一套算法**
  （`advanceClipTime` / `approachWeight` / `eventsCrossed`，C# 侧逐行对应），
  所以 Web 与 Unity 会播到同一帧、在同一事件点触发：

  ```ts
  const anim = new Animation({
    clip: 'Idle',
    fade: 0.2,                                // 之后每次切片段都按 0.2s 交叉淡化
    layers: [{ clip: 'Aim', weight: 0.6 }],   // 附加层，权重是相对值（后端归一化）
    events: [{ time: 0.45, name: 'attack-hit' }],
  });
  anim.onEvent((name) => spawnHitbox(name));  // 由动画时间驱动，不靠帧计数
  anim.onFinished((clip) => onAttackDone());  // 非循环片段播完

  anim.crossFade('Attack', 0.15, { loop: false });
  anim.setWeight('Aim', 0.3);                 // 上/下半身式的连续混合
  ```

  切换只花**一次**跨语言调用：层列表由 `encodeAnimationPayload` 压成
  `clip␟weight␟loop␟speed␟offset␟removing␟events` 一条字符串（与 UI 样式批量下发同一思路）。
  事件由 C# 侧判定后回调一次 JS，不做逐帧回读。
- **环境贴图（IBL）**：`await scene.setEnvironment('res://env/studio.hdr', { intensity: 1 })`，
  传 `null` 清除；`false` 表示后端没加载成功（可据此降级）。three 走 `PMREMGenerator`
  （预卷积辐照度，漫反射与镜面都是真实的）；Unity 端运行时把等距柱状贴图转成 Cubemap
  （`RenderSettings.customReflectionTexture`）+ 上下半球平均色做**半球环境光**，
  glTF 模型自带的 URP/Lit 材质走常量 SH 探针。
  贴图放 `assets/env/`，`npm run assets` 会同步到 `Resources/haots/env/`；
  能力判断用 `scene.capabilities.environment`。
- **UI 结构复用（keyed reconcile）**：再次挂载时按 `key`（缺省用 `id` 或「类型+序号」）比对上一棵树，
  同 key 同类型的节点保留原 id、只下发变化的部分，只对增删节点调用 create/remove。
  早期是整树销毁重建（一次面板切换要重建 358 节点 / 479 次样式调用，且 id 重排会让按 id 缓存的状态串位）
- **指针输入**：`input.pointer` 提供按下/移动/抬起与按下点，坐标统一是**UI 设计稿像素**
  （Web 把 CSS 像素除以 UI 缩放系数，Unity 把屏幕像素换算到面板像素，都是左上原点；
  `input.viewport` 也返回面板逻辑尺寸），所以虚拟摇杆这类「画在手指下面」的 UI 改了分辨率也不会偏离
- **本地存储**：`IStorage` 抽象，Web 走 localStorage、Unity 走 `DBHelper`（IBoxDB），一份存档代码两端通用
- **Sprite / 贴图图元**：带纹理的公告牌，不透明与 additive 混合，three 侧 `SpriteMaterial`、Unity 侧自建 quad + `HaoTS/Unlit`
- **贴图平铺**：`MeshDesc.textureRepeat` 按世界尺度重复采样（three 克隆贴图 + `RepeatWrapping`，Unity 写 `_MainTex_ST`）
- **PBR 贴图槽**：`texture` / `normalMap`(+`normalScale`) / `ormMap` / `emissive`(+`emissiveMap`)，
  四个槽共用一套 UV 与 `textureRepeat`。`ormMap` 按 glTF 约定打包（R=AO，G=粗糙度，B=金属度）：
  three 用同一张图分别喂 `aoMap` / `roughnessMap` / `metalnessMap`，Unity 一次采样取三个通道。
  法线**不需要网格提供切线** —— shader 用屏幕空间导数构造 TBN，所以自建几何与合批网格也能用：

  ```ts
  createMesh(scene, root, 'Wall', {
    primitive: 'box',
    size: { x: 4, y: 3, z: 0.3 },
    texture: 'res://textures/wall.png',
    textureRepeat: { x: 2, y: 2 },
    normalMap: 'res://textures/wall_n.png',
    normalScale: 0.8,
    ormMap: 'res://textures/wall_orm.png',
    emissive: 0x223344,
    emissiveMap: 'res://textures/wall_emissive.png',
  });
  ```
- **自建几何 / 静态合批**：`MeshDesc.customGeometry` 直接吃顶点缓冲（three 建 BufferGeometry；Unity 走 base64 顶点缓冲，自动切 32 位索引）
- **线段**：`new LineSet({ positions, colors, topology })` —— three 走 `Line` / `LineSegments`，
  Unity 走 `MeshTopology.LineStrip` / `Lines`（挂在专用的 "Lines" 子节点上，不与 MeshRenderer 抢网格）。
  顶点数组就地改写后 `markDirty()` 只重传顶点，轨迹逐帧追加不会重建几何：

  ```ts
  const trail = entity.addComponent(
    new LineSet({ positions: new Float32Array([0, 0, 0, 1, 0.5, 0, 2, 0.2, 0]), topology: 'strip' }),
  );
  trail.desc = { color: 0x66ffcc };
  trail.markDirty();
  ```

- **实例化**：`MeshDesc.instances = { matrices }`（列主序 4×4，与 `Mat4` 一致）——
  three 建 `InstancedMesh`，Unity 用 `Graphics.DrawMeshInstanced`（由 `TickInstances` 每帧提交，
  超过 1023 个自动分批）。适合「形状一致、数量大」的装饰物（岩石、草、护栏）：

  ```ts
  // matrices：每实例 16 个 float（列主序），实例数 = matrices.length / 16
  entity.addComponent(
    new MeshRenderer({ primitive: 'box', size: { x: 0.6, y: 0.6, z: 0.6 }, instances: { matrices } }),
  );
  ```
- **顶点色与动态几何**：`CustomGeometry.colors` 驱动 `vertexColors`；`dynamic` 让后端每帧只重传属性（布料这类逐帧变形的网格）
- **世界投影到 UI**：纯数学投影工具，把世界坐标换算成 UI 像素（世界内血条、浮动文字）
- **场景作用域（SceneScope）**：`scene.createScope()` / `dispose()` / `scene.destroyEntity()` 批量回收实体子树，不碰 UI
- **2D 骨骼动画（Hao2D）**：`Hao2dAnimation` 组件 + `.hao2d` 资源（Unity 侧对应 `Hao2DRenderer`；另有 UGUI / GPU 两条 Unity 内路径），见 [2D 骨骼动画（Hao2D）](#2d-骨骼动画hao2d)
- **UGUI 风格 UI**：`engine.ugui` 复刻 `Canvas / RectTransform / LayoutGroup / ScrollRect / Slider / Toggle / Dropdown / InputField` 等，见 [两套 UI](#两套-ui声明式-ui-与-ugui)
- **补间动画**：DOTween 风格 `TweenSystem`（`doMove / doJump / doShake / Sequence`），两端同一份补间代码，见 [补间（TweenSystem）](#补间tweensystem)
- **拖尾 / 飘带**：`TrailRenderer`（固定段数三角形带，贴图 alpha 渐隐；Unity 端每帧只 1 次顶点上传），见 [拖尾（TrailRenderer）](#拖尾trailrenderer)
- 帧调度：双端完全相同的顺序（逻辑 → 物理 → lateUpdate → transform 同步 → UI → 渲染 → 输入清理）

## 2D 骨骼动画（Hao2D）

框架的 2D 骨骼动画通道：TS 侧只有一个组件 `Hao2dAnimation`，Unity 侧由 Hao2D 运行库渲染。
Hao2D 在 Unity 里提供**三条互相独立的渲染路径**：`Hao2DRenderer`（世界空间 Mesh）、
`Hao2DUGUI`（画在 UGUI Canvas 里）、`Hao2DGpu`（烘焙顶点动画后 Instanced）。

- **TS 组件驱动的是 `Hao2DRenderer`**：桥接层只会给实体挂这一个组件；
- `Hao2DUGUI` / `Hao2DGpu` 是 Unity 内直接使用的路径（场景里挂组件 / 编辑器菜单一键创建），
  游戏逻辑在 C# 侧重时选它们，不用 `Hao2dAnimation`；
- 三条路径互相独立、可同时存在于一个工程里；细节见 `<工程>/Assets/Hao2D/README.md`。

### 数据流

```
Spine / DragonBones 源（骨骼 JSON + 图集）
   ↓ Hao2DEditor「导出运行时」（⌘E）
assets/hao2d/<项目名>/                        ← 真源：*_ske.json + *_atlas.json + 图集页 *.png
   ↓ npm run assets
games/<名>/public/assets/hao2d/<项目名>/       （Web：原样镜像）
<工程>/Assets/HaoTS/Resources/haots/hao2d/<项目名>/   （Unity：中间态）
   ↓ npm run hao2d:convert（Unity batchmode；或菜单 HaoTSGame/资产/Hao2D 转换运行时数据）
<工程>/…/hao2d/<项目名>/<骨架名>.hao2d + <图集页>.png + <图集页>_0_Hao2D.mat
```

- 游戏代码只写虚拟路径 `res://hao2d/<项目名>/<骨架名>`（**不带扩展名**），两端各自解析；
- `.hao2d`、`_0_Hao2D.mat` 是**可重建产物**：真源在 `assets/hao2d/`，重跑 `npm run assets` + `npm run hao2d:convert` 即可恢复；
- `npm run assets` 覆盖复制时会**保留**工程里已生成的 `.hao2d` / `.mat`，只清理源里已经没有的 png/json；
- `hao2d:convert` 成功后**删除**中间的 `*_ske.json` / `*_atlas.json`（不删的话会作为 TextAsset 进包体）；
  手动菜单 `Assets/Hao2D/Convert to .hao2d` 不删，适合排查；
- Unity 转换时会把图集页纹理按「无 mipmap / 不压缩 / Clamp / max 4096」重导，避免 4096 图集被静默缩半。

### 组件 API

```ts
import { Hao2dAnimation } from '@haots/core';

const hero = scene.createEntity('hero');
const anim = hero.addComponent(
  new Hao2dAnimation({
    path: 'res://hao2d/demo/armature', // 不带扩展名
    clip: 'idle',                      // Unity 端没有「默认动画」元数据，建议显式传
    loop: true,
    skin: 'default',                   // 可选：与默认皮肤叠加
    unitScale: 1,                      // 骨架单位 → 世界单位（Web 端骨架自带 ppu，通常不用传）
  }),
);

anim.play('run');
anim.crossFade('attack', 0.15, { loop: false });
anim.onEvent((name) => {
  if (name === 'hit') spawnHitbox(); // 事件名由 Hao2DEditor 时间轴的事件帧决定
});
anim.onFinished(() => anim.crossFade('idle', 0.2));
```

| 成员 | 说明 |
| --- | --- |
| `play(clip, { loop })` | 播放片段；重复传同名是「恢复播放」而不是从头重播 |
| `crossFade(clip, duration, { loop })` | 交叉淡化到目标片段 |
| `pause()` / `resume()` / `seek(seconds)` | 暂停 / 继续 / 跳到指定秒 |
| `setSkin(name)` | 换皮肤（与默认皮肤叠加；名字不存在时后端返回 false、保持当前皮肤） |
| `setSlotAttachment(slot, attachment)` | 换装（插槽名 + 附件名） |
| `setSlotVisible(slot, visible)` | 插槽显隐 |
| `setSlotDisplayIndex(slot, index, force?)` | 插槽显示下标（`-1` = 不显示；`force` 压过动画自带的 attachment 轨道） |
| `onEvent(fn)` / `onFinished(fn)` | 帧事件 / 非循环片段播完，返回退订函数 |

- 所有操作都是**离散命令**：组件把命令攒进队列，后端发现版本号变化才一次性 `drainPending()` 下发，不逐帧过桥；
- 播放进度由各自端内推进，组件不持有时间（与 3D 的 `Animation` 一致）；
- GPU 路径（`Hao2DGpu`）**不支持运行期换皮肤 / 换装**，需要这些能力就用 `Hao2DRenderer` 或 `Hao2DUGUI`；
- 只吃 2D 骨骼 + 图集资源，不参与 3D 光照（走 `Assets/Hao2D/Shader`）。

## 两套 UI：声明式 UI 与 UGUI

框架里有**两套互不干扰的 UI 通道**，都是「core 算布局、两端只渲染」，可以同时存在（两棵独立的树）。

> **做游戏默认选 UGUI（`engine.ugui`）。** 它的控件集、两端一致性、图集九宫格、补间动画都是
> 按「直接做游戏」铺的，`games/` 下的两个示例（`air-strike` / `ugui-demo`）也都走这条路径。
> 声明式 UI 只在「纯 Web 优先 + 文字密集面板」这类特定场景才更划算，见下面的选型建议。

### 选型建议

| 需求 | 选择 |
| --- | --- |
| 双端（Web + Unity）上线，需要按钮 / 列表 / 滑动条 / 开关 / 输入框 / 下拉 | **UGUI** |
| 要九宫格按钮、图集贴图、`tween.ugui` 动效、圆角遮罩之外的常规裁剪 | **UGUI** |
| 界面是从 Unity / uGUI 工程迁过来的 | **UGUI** |
| 纯 Web 优先，界面以长文本 / 表单 / 设置页为主，不需要复杂控件 | 声明式 UI |
| 已经在 Unity 里用 UI Toolkit 做了一套，只想共用同一份数据 | 声明式 UI |

同一块界面**不要混写**两套：坐标与缩放口径不同，混排会错位。

### 能力与实现对照

| | 声明式 UI | UGUI 风格 UI（默认） |
| --- | --- | --- |
| 入口 | `engine.ui`（`UIRoot`） | `engine.ugui`（`UGUIRoot`） |
| 写法 | 声明式节点树 `panel / text / button / image / scroll` + flex 样式子集 | 组件式：`Canvas` + `RectTransform` + `Image / Text / Button / ScrollRect…` |
| 节点类型 | 5 种（panel / text / button / image / scroll） | 20+ 组件（见后文「UGUI 复刻支持范围」） |
| 样式 | CSS 子集（`UIStyle`） | Unity 的锚点 / `sizeDelta` / LayoutGroup 语义 |
| 布局 | 完全交给 flex 引擎（Web 是浏览器 CSS，Unity 是 UI Toolkit 的 Yoga） | core 计算 rect，布局组 / Fitter 在 TS 侧算完再下发 |
| Web 渲染 | 真实 DOM + CSS（无 draw call 概念，开销在浏览器排版/合成） | Three.js 网格（每节点 1 mesh + 1 material） |
| Unity 渲染 | UI Toolkit（`VisualElement`） | 原生 uGUI + TextMeshPro |
| 更新 | keyed reconcile：按 `key` 保留节点，只下发变化 | 对象常驻，每帧 diff 后只下发变化的属性 |
| 动画 | 只能改 style，没有配套补间通道 | `tween.ugui`：`moveTo / moveBy / scaleTo / sizeTo / fade / colorTo` |
| 九宫格 | Web 走 `border-image`（canvas 预渲染缓存）；Unity 必须 `CopyTexture` 裁成独立 `Texture2D` 走 `background-image` | 两端都走 `Image` + `Sprite.border`，图集碎图由 `slices.json` 自动带边框 |
| 示例 / 测试 | `games/` 下没有示例，只有单测 | `air-strike`（完整游戏）、`ugui-demo`（全组件）+ 多个回归测试 |
| 详述 | 本文「CSS → UI Toolkit 样式子集」 | 本节 |

### 为什么默认是 UGUI

1. **控件够用**：`ScrollRect`（含 Elastic/Clamped、滚轮、拖拽）、`Slider`、`Scrollbar`、`Toggle` + `ToggleGroup`、
   `Dropdown`、`InputField`、`LayoutGroup` / `Fitter`、`Mask` / `RectMask2D` / `Outline` / `Shadow`、`Navigation`
   与 12 个指针事件——声明式只有 5 种节点，做不了这些。
2. **两端行为更一致**：UGUI 是「TS 算完、Unity 用原生 uGUI 复刻」，坐标与控件语义就是 Unity 的；
   声明式在 Unity 侧要受 UI Toolkit 的约束（九宫格只能 `background-image` + `CopyTexture`、样式子集要逐条翻译）。
3. **有实战背书**：`air-strike` 是完整游戏（HUD + 四个弹窗 + 补间 + 九宫格按钮），`ugui-demo` 是全组件对照，
   两套都有回归测试；声明式目前没有任何游戏示例。
4. **动效在同一条链上**：`tween.ugui` 直接补间组件状态（位置 / 尺寸 / 缩放 / 颜色 / 透明度），由 `UGUIRoot`
   每帧 diff 下发，不需要额外的动画层。

声明式真正的优势只有一个：**布局不用自己算**。做「长文本说明页、表单、设置列表」这类纵向流式排版的
纯 Web 界面时，写 CSS flex 比手算 `sizeDelta` 快，且文本不占纹理。愿意接受 Unity 端的那些限制再用它。

### Web 端渲染与 draw call（性能）

Web 端的 UGUI 是**逐节点绘制**：每个 `image / text / rawImage` 建一个 `PlaneGeometry` + 材质 + `Mesh`
（`backend-three/src/ugui.ts`），`Shadow` / `Outline` 每个效果副本再加一个 mesh。

现在已经做了以下优化（都在 `ThreeUGUIRenderer` 内部，协议与 Unity 端不变）：

| 优化 | 做法 | 效果 |
| --- | --- | --- |
| 材质共享 | 颜色与透明度改走**顶点色**（带 alpha），材质按 `(贴图, 裁剪来源, 材质预设)` 缓存 | 同图集的 Image 共用一份材质，状态切换与显存下降 |
| 合批按**绘制序列** | 只有真正提交 mesh 的项（主图形 / 效果副本）占绘制位置，空容器不再把前后同材质的图片劈成两批 | 批次覆盖更多节点 |
| 图片 + 文本动态图集 | 文本光栅进共享图集（`backend-three/src/ui-atlas.ts`，2048²，按行打包），纯色 Image 的 UV 指向图集预留白块，独立 sprite 也画进图集 | 文本 / 纯色 / sprite 共用一份材质 → **三者可一起合批**；纹理数 114 → 5 |
| 单 pass 双面 | `material.forceSinglePass = true`：Three 默认把 `transparent + DoubleSide` 渲两遍（背面 + 正面） | draw call **直接减半** |
| 全透明跳过 | `alpha ≈ 0` 的图形（承接点击的透明容器）不提交 mesh | 少一层全屏 overdraw |
| **批次重建粒度** | 分段结构变化只重建脏画布（对应 Unity 的 Canvas rebuild 边界）；颜色 / rect / 变换变化只重烘包含该节点的批次；批次另有**几何签名**，滚动平移 content 时签名不变直接跳过 | 静态界面每帧 0 次重建；滚动时 0 次分段重建 |
| 裁剪按来源共享材质 | core 下发 `clipKey`（参与裁剪的 Mask / RectMask2D 元素 id），后端用它做材质键，滚动平移只更新材质上的裁剪平面 | 滚动时**不再每帧新建材质**、不再打断合批 |
| 动态文本复用纹理 | 文本重绘时尺寸没变就复用同一份 canvas / `CanvasTexture`（只置 `needsUpdate`） | 改字不再换材质（此前每次改字都泄漏一份材质并触发分段重建） |
| **延迟层级更新** | `applyRect` / `scale` / `pivot` 变化只置脏，位置在 `render()` 前统一算一次 | 滚动时不再「逐节点触发全量重算」（原本 O(N²)：桌面 three 侧 3.1ms → **0.28ms**）|
| 文本测量缓存 | 换行结果按（文本 / 字号 / 宽度 / 字体 / 溢出模式）签名缓存，行高同理 | 布局每帧不再重复分词与逐 token 测量 |
| 移动端动态分辨率（可选，默认关） | `createThreeEngine({ dynamicResolution: true })`：触摸拖动 / 滚动期间 pixelRatio 降到 1.25，停手 0.5s 恢复 | 掉帧严重时用清晰度换帧率的兜底；**UI 文本是纹理会因此发糊、出锯齿**，以文字为主时不要开 |

顺带修掉一个隐藏问题：`renderOrder` 以前只写在容器的 `Object3D` 上，而 Three 排序读的是 **mesh 自己**的
`renderOrder`（全为 0），叠放其实一直依赖对象树顺序——合批网格一追加到树末尾就会盖住整屏。
现在 `createNode` / `updateNode` 会同步到 mesh，`Outline` / `Shadow` 副本用 `order - 0.5` 垫在主图形下面。

实测（`ugui-demo` 全页 227 个节点，1080×1920，真实 `gl.drawElements` 计数）：

| 指标 | 优化前 | 优化后 |
| --- | --- | --- |
| draw call | 374 | **96**（首屏）/ 94（滚到底部） |
| 材质 | 128 | 18 |
| 纹理 | 114 | 5 |
| 三角形 | 2040 | 2040 |
| 滚动 24 帧的分段重建 | — | **0 次**（材质数不增长） |
| 静态帧的批次重建 | — | **0 次** |
| 滚动帧 JS（桌面） | core 4.3ms + three 更新 3.1ms | core **2.0ms** + three 更新 **0.28ms** |

复测方式：`engine.ugui.renderer.renderer.info.render.calls`（或拦截 `gl.drawElements`）；demo 第 8 张卡有实时读数。

几点实现细节：

- **文本图集的逃生舱**：同一段文本第二次变化（状态栏、角度回显这类动态文本）会自动迁出图集、改用独立纹理——
  否则每次改字都要把整张 2048² 图集重新上传，比省下的 draw call 更贵；迁出后的纹理会被复用，不再每次新建；
- **跨域图片不进图集**：会污染 canvas 导致整张图集上传失败，`atlasSlotForSprite` 只接受同源图片；
- 图集在无 2D canvas 上下文的环境（SSR / jsdom 单测）自动降级为「文本各自一张纹理」的旧路径。

所以 Web 端的性能预算仍按**节点数**算，顺序是：

1. **图集 + 九宫格**：同一张 `atlas/ui.png`，`Image.sprite` 写 `res://` 路径即可（边框来自 `slices.json`）；
2. **连续同贴图元素尽量同父、紧挨着创建**：满足合批条件，一张贴图一个批次；
3. **少挂 `Shadow` / `Outline`**：每个效果都是一次额外绘制，且不参与合批；
4. **文本只在变化时改**：纹理缓存键包含 `text / fontSize / alignment / 尺寸 / 描边 / dpr`，改字号或盒子尺寸
   会重烘（图集里是重绘该区域），动态数字要给固定盒子 + 脏检查（高频变动的文本会迁出图集）；
5. **静态界面不挂 `LayoutGroup`**：布局组在尺寸变化时要重算，一次性排好就写死 `sizeDelta`；
6. **`ScrollRect` 列表自己做虚拟化**：框架没有内置回收，列表项数 = 节点数 = draw call；
7. **静态 UI 与高频 HUD 分 Canvas**：Unity 端能避免整 Canvas rebuild，Web 端多 Canvas = 多 pass，主要用来控 `sortOrder`；
8. **裁剪用 `RectMask2D`**：它与 `Mask` 在 core 里共用「祖先矩形交集」管道，不做 alpha / 圆角，
   也不会跨兄弟节点做 stencil；
9. **手机端关 MSAA**：本页 UI 全是纹理，抗锯齿收益接近 0，`antialias: true` 的 4x 采样是纯带宽开销
   （demo 的 `web/main.ts` 在粗指针设备上自动关闭）。

另需注意：合批只在 `batchDirty` 时重建，有补间动画的批次会随 rect / 颜色变化重建（顶点数很小，代价可控）。

剩余可优化项：sprite 贴图若也能打进同一张 UI 图集（素材层打包），材质可再降到 2 个以内、
批次更连贯；目前 demo 的 5 张小图各自独立纹理，是剩余 96 次提交里的主要来源。

### UGUI 界面配置化（`.ugui.json`）与可视化编辑

框架推荐**界面配置与业务逻辑分离**：每个 UGUI 界面先生成一份 `.ugui.json` 配置文件（`"format": "haots-ugui"`）放入 `assets/ui/` 并登记到 `assets/manifest.json`，运行时优先加载配置：

```ts
const hud = await engine.ugui.loadPrefab(engine.assets, 'res://ui/main-menu.ugui.json');
hud.requireComponent('coinText', Text).text = String(coins);
hud.requireComponent('startBtn', Button).onClick.addListener(() => startGame());
```

- **跨端读取**：Web / 微信 / Native 通过 `assets.loadJson` 读取，Unity 通过 `HaoTSBridge.LoadText` 从 `Resources/haots/` 读取；
- **桌面端实时预览与编辑**：在 HaoTS Studio 的「资源编辑」中选中任意 `.ugui.json` 文件，中间自动显示按 `RectTransform` 规则渲染的交互式 UI 预览画布（支持点击选中、拖拽移动、角点缩放、层级树增删节点），最右侧显示完整属性面板并可直接保存回源文件。

### UGUI 复刻支持范围

声明与逻辑在 `packages/core/src/ugui/`，渲染在 `packages/backend-three/src/ugui.ts`、
`packages/backend-unity/src/ui-ugui.ts`（+ C# `HaoTSUGUIBridge.cs` 走 Unity 原生 `UnityEngine.UI`）：

- 画布：`Canvas`（Overlay / ScreenSpaceCamera / WorldSpace）、`CanvasScaler`
  （`ConstantPixelSize` / `ScaleWithScreenSize` + `MatchWidthOrHeight`·`Expand`·`Shrink` / `ConstantPhysicalSize`）、`CanvasGroup`
- 布局：`RectTransform`（锚点 / 中心点 / `anchoredPosition` / `sizeDelta`）、`HorizontalLayoutGroup` /
  `VerticalLayoutGroup` / `GridLayoutGroup`、`LayoutElement`、`ContentSizeFitter`、`AspectRatioFitter`、富文本
- 控件：`Image` / `RawImage` / `MeshGraphic`（自定义非矩形 UI 网格） / `Text` / `Button` / `Toggle` / `ToggleGroup` / `Slider` / `Scrollbar` / `ScrollRect` / `Dropdown` / `InputField`
- 交互与效果：`EventSystem` + `GraphicRaycaster`（含多指、`Navigation`）、`Mask` / `RectMask2D`、`Outline` / `Shadow`

```ts
import { Button, CanvasScaler, CanvasScreenMatchMode, Image, Text } from '@haots/core';

// engine 是 ThreeEngineHandle 或 UnityEngineHandle，两者都带 ugui
const canvas = engine.ugui.createCanvas('HUD');
const scaler = canvas.addComponent(new CanvasScaler());
scaler.referenceResolution = { width: 1080, height: 1920 };
scaler.screenMatchMode = CanvasScreenMatchMode.Expand;

const btn = engine.ugui.create('Start', canvas);
btn.transform.anchoredPosition.x = 0;    // 默认锚点 / 中心点都是 (0.5, 0.5)
btn.transform.anchoredPosition.y = -300;
btn.transform.sizeDelta.x = 420;         // 锚点重合时 sizeDelta 就是自身尺寸
btn.transform.sizeDelta.y = 120;
btn.addComponent(new Image()).sprite = 'res://ui/btn-start.png';

const label = engine.ugui.create('Label', btn).addComponent(new Text());
label.text = '开始游戏';
label.fontSize = 48;

btn.addComponent(new Button()).onClick.addListener(() => startGame());
```

- `engine.ugui` 挂在**引擎句柄**上（`ThreeEngineHandle` / `UnityEngineHandle`），不在 `IEngine` 上；
  每帧 `update()` 由引擎内部驱动，不用自己调；

### 自定义非矩形 UI 网格（`MeshGraphic`）

> **坐标系与全屏特效要点（容易混淆）**：
> - **`engine.input.viewport`**：输入/面板视口像素（受 `DESIGN_RESOLUTION` 与窗口比例影响）；
> - **Canvas 画布单位**：`CanvasScaler` 缩放后的画布逻辑坐标（节点 `transform.rect` 的单位）；
> - **`MeshGraphic` 局部坐标**：`coordinateSpace: 'pixel'` 时原点在**该节点自身左上角**、单位为**画布局部单位**（`coordinateSpace: 'normalized'` 时为 `0..1` 相对节点宽高）。
> - **全屏特效（烟花 / 彩带 / 遮罩）不要用 `input.viewport.width/height` 生成顶点**：有 UI 缩放时会偏小并偏向一侧。正确做法是让特效节点四边拉伸铺满 Canvas（`anchorMin: (0,0)`、`anchorMax: (1,1)`、`sizeDelta: (0,0)`），每帧直接读取 `fxNode.transform.rect.width` 与 `fxNode.transform.rect.height` 作为顶点范围；特效结束时传空数组（`mesh.setMesh({ positions: [], indices: [] })`）即可清空网格。

```ts
// 全屏烟花/彩带节点示例（以节点实际布局尺寸生成局部顶点，适配任意分辨率与 CanvasScaler）
const fx = engine.ugui.create('FxLayer', canvas);
fx.transform.anchorMin.x = 0; fx.transform.anchorMin.y = 0;
fx.transform.anchorMax.x = 1; fx.transform.anchorMax.y = 1;
fx.transform.sizeDelta.x = 0; fx.transform.sizeDelta.y = 0;
const mesh = fx.addComponent(new MeshGraphic());
mesh.raycastTarget = false;

// 每帧按节点真实布局宽高生成顶点（不要读 input.viewport）
const w = fx.transform.rect.width;
const h = fx.transform.rect.height;
if (w > 0 && h > 0) {
  mesh.setMesh({ positions: buildVertices(w, h), colors, indices, coordinateSpace: 'pixel' });
}
```

`MeshGraphic` 继承自 `Graphic`，四端统一支持（Web / 微信 / Native C++ / Unity `HaoTSMeshGraphic`），天然兼容 `Mask` / `RectMask2D`、`CanvasGroup` 透明度、自定义 UI 材质与精确三角形命中检测（`raycastMesh = true`）：

```ts
import { Button, MeshGraphic } from '@haots/core';

// 1. 雷达图 / 正多边形（normalized 坐标空间，自动随 RectTransform 缩放）
const radar = engine.ugui.create('Radar', canvas);
radar.transform.sizeDelta.x = 300;
radar.transform.sizeDelta.y = 300;
radar.addComponent(new MeshGraphic()).setRegularPolygon(5, {
  radii: [0.9, 0.7, 0.85, 0.5, 0.95],
  centerColor: { r: 80, g: 220, b: 255, a: 0.8 },
  edgeColor: { r: 40, g: 120, b: 255, a: 0.45 },
});

// 2. 任意凸/凹多边形异形按钮（耳切自动三角化 + 精确三角形点击命中）
const polyBtn = engine.ugui.create('PolyBtn', canvas);
polyBtn.transform.sizeDelta.x = 240;
polyBtn.transform.sizeDelta.y = 180;
const poly = polyBtn.addComponent(new MeshGraphic());
poly.sprite = 'res://ui/panel.png'; // 可选：支持图集碎图自动 UV 映射
poly.setPolygon([
  { x: 30, y: 0 }, { x: 240, y: 0 }, { x: 210, y: 180 }, { x: 0, y: 180 },
]);
polyBtn.addComponent(new Button()).onClick.addListener(() => console.log('hit!'));

// 3. 完全自定义顶点 / 索引 / UV / 顶点色（positions 为节点局部左上原点像素，或设 coordinateSpace: 'normalized'）
mesh.setMesh({
  positions: [100, 0, 200, 150, 0, 150],
  indices: [0, 1, 2],
  uvs: [0.5, 1, 1, 0, 0, 0],
  colors: [1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1], // 0..1 RGBA，与 graphic.color 相乘
});
```
- `RectTransform` 的 `anchorMin` / `anchorMax` / `anchoredPosition` / `sizeDelta` / `pivot` 是只读引用，
  改坐标要改它们的字段（`t.anchoredPosition.x = …`），不要整体赋值；
- 文本测量：Web 用 canvas 真实测量，Unity 用兜底估算（CJK 按全宽、拉丁按 0.55em）——
  **会被文本撑开的节点请写死 `sizeDelta`**，否则两端换行点可能不同；
- 图集 / 九宫格与声明式 UI 同源（`atlas.json` / `slices.json`），`Image.sprite` 直接写 `res://` 路径；
- UGUI 与 3D 世界的穿插靠 `Canvas.renderMode`（`WorldSpace` 时支持屏幕点击射线命中）。

### UI 用独立相机渲染（ScreenSpaceCamera）

UI 不必走 Overlay：给画布配一台专用相机即可（`games/ugui-demo` 全页即此模式）：

```ts
// 1) UI 专用相机（Unity 端就是它渲 Canvas；Web 端仅作主画面相机，UI 由内置透视相机渲）
const uiCamera = engine.scene.createEntity('ui-camera');
uiCamera.transform.setPosition(0, 0, 10);
uiCamera.addComponent(new Camera({ fov: 60, clearColor: 0x10141e }));

// 2) 画布切到 ScreenSpaceCamera，并把相机注入渲染器
const canvasObject = engine.ugui.createCanvas('HUD');
const canvas = canvasObject.getComponent(Canvas)!;
canvas.renderMode = 'ScreenSpaceCamera';
canvas.planeDistance = 10;
engine.setUGUICanvasCamera(uiCamera.id); // Web 端为 no-op，两端调用代码一致
```

Web 端的透视相机按「画布恰好铺满视口」反推 fov，几何坐标与 Overlay 完全一致，
因此同一套布局在两种模式下像素级对齐；Unity 端走原生 `RenderMode.ScreenSpaceCamera`。

### InputField 与移动端软键盘

canvas 本身触发不了输入法，Web 端靠一个**不可见但可聚焦**的 `textarea` 承接键盘
（`backend-three/src/input.ts` 的 `beginTextCapture`）。移动端要注意三点，否则软键盘会
「闪一下就收起」：

- 承载元素只做**视觉隐藏**（`opacity: 0.01`），不能用 `opacity: 0` / `z-index: -1` / `pointer-events: none`——
  iOS 会判定元素不可交互而立即收回键盘；`font-size` 给到 16px（否则还会触发页面放大）；
- 编辑中再次 tap canvas 时输入层会 `preventDefault()`，阻止 tap 的默认「把焦点交给点击目标」；
- 焦点被浏览器/系统收走时（`blur`）会自动补焦，直到 `InputField` 真正失焦（`endTextCapture`）。

`InputField.contentType` 会透传给软键盘（`inputmode`）：`IntegerNumber` → 数字键盘、
`DecimalNumber` → 小数键盘；`lineType = MultiLine` 时回车换行而不是提交。

### 3D 模型渲进 RawImage（RenderTexture）

相机渲染到离屏纹理、`RawImage.texture` 以 `rt://<相机实体 id>` 引用；模型放在
特殊层级 `UI_MODEL_PREVIEW_LAYER`（bit 30，两端 ProjectSettings 均命名为
`HaoTSUIModelPreview`），缺省剔除掩码排除该层，预览模型不会漏进主画面：

```ts
import { Camera, Light, MeshRenderer, RawImage, UI_MODEL_PREVIEW_LAYER, UI_MODEL_PREVIEW_MASK } from '@haots/core';

const model = engine.scene.createEntity('Preview');
model.addComponent(new MeshRenderer({ primitive: 'sphere', layer: UI_MODEL_PREVIEW_LAYER }));
const lamp = engine.scene.createEntity('PreviewLight');
lamp.addComponent(new Light({ type: 'directional', layer: UI_MODEL_PREVIEW_LAYER }));

const cameraEntity = engine.scene.createEntity('PreviewCamera');
cameraEntity.transform.setPosition(0, 1, 4).lookAt({ x: 0, y: 0, z: 0 });
cameraEntity.addComponent(new Camera({
  clearColor: 0x1d2536,
  cullingMask: UI_MODEL_PREVIEW_MASK,        // 只看预览层
  renderTexture: { width: 512, height: 384 }, // 渲到离屏纹理
}));

const raw = engine.ugui.create('PreviewRT', canvas).addComponent(new RawImage());
raw.texture = `rt://${cameraEntity.id}`; // RawImage 直接引用相机的 RenderTexture
```

- 预览相机不参与主画面渲染（three 端 `activeCamera` 会跳过它；Unity 端挂 `targetTexture` 后自动离屏）；
- `MeshDesc.layer` / `LightDesc.layer` 指定层级（Unity 端同步整个 Visual 子树与 `Light.cullingMask`）；
- 完整示例（含拖动旋转模型）见 `games/ugui-demo` 的「9. RenderTexture」分区。

## 补间（TweenSystem）

DOTween 风格，**两端跑同一份补间代码**：补间只写 `Transform` 或 UI 样式，后端在 lateUpdate 统一 diff 后同步。

```ts
import { Ease, TweenSystem } from '@haots/core';

const tweens = new TweenSystem();
tweens.attach(engine); // 必须：挂到引擎 update 相位；返回退订函数

tweens.doMove(entity, { x: 3, y: 0, z: 0 }, 0.4, { ease: Ease.OutQuad, delay: 0.1 });
tweens.doJump(entity, { x: 2, y: 0, z: 0 }, 1.5, 1, 0.6); // endValue, jumpPower, numJumps, duration
tweens.doRotate(entity, { y: 360 }, 0.6, { loops: -1 });
tweens.doShakePosition(entity, 0.3, { x: 0.15, y: 0.15, z: 0 }); // duration, amplitude

tweens
  .sequence()
  .append(tweens.doScale(entity, { x: 1.2, y: 1.2, z: 1.2 }, 0.12))
  .append(tweens.doScale(entity, { x: 1, y: 1, z: 1 }, 0.12))
  .appendCallback(() => openPanel());
```

| 分类 | API |
| --- | --- |
| 接入 / 控制 | `attach(engine)`、`timeScale`、`pauseAll()` / `resumeAll()`、`kill(target?)` / `killAll()`、`count` |
| 通用 | `to(target, props, duration, options)` —— 直接补间任意对象的属性 |
| 变换 | `doMove` / `doLocalMove`、`doJump` / `doLocalJump`、`doScale`、`doRotate`、`doLookAt` |
| 抖动 / 冲量 | `doShakePosition` / `doShakeScale` / `doShakeRotation`、`doPunchPosition` / `doPunchScale` |
| 串行 | `sequence()` → `append` / `join` / `insert` / `appendInterval` / `appendCallback` |
| UI | `ui(baseStyle, initial)`（声明式 UI 样式补间）、`ugui(object)`（UGUI 组件的 `anchoredPosition / sizeDelta / alpha / color`） |

`TweenOptions` 与 DOTween 对齐：`delay` / `ease`（`Ease.*`，默认 `OutQuad`）/ `easeParams` /
`loops`（`-1` 无限）/ `loopType` / `relative` / `snapping` / `autoKill` / `paused` / `timeScale` /
`onStart` / `onUpdate` / `onComplete` / `onLoop` / `onKill`。

- 抖动类补间用**固定随机种子**（`options.seed`），所以两端抖动轨迹完全一致；想要随机感就传不同 seed；
- 补间写在 update 相位、由后端 lateUpdate 同步，**不要**在补间里直接改后端对象；
- `TweenSystem` 不随 `EngineBase` 自动创建，忘了 `attach()` 补间不会推进（`tweens.count` 有值但画面不动）。

## 拖尾（TrailRenderer）

`TrailRenderer` 是 `MeshRenderer` 的子类：一条固定段数的三角形带，顶点每帧由 TS 算好写进
`customGeometry`（`dynamic: true`）。three 端就地 `needsUpdate`，Unity 端每帧只走**一次**
`UpdateMeshGeometry`（复用同一份 Mesh —— 不新建网格、不重推材质）。

```ts
import { TrailRenderer } from '@haots/core';

// 拖尾实体自己不要跟着发射点动：顶点写的是世界坐标
const trail = scene.createEntity('JetTrail').addComponent(
  new TrailRenderer({
    width: 0.18,                          // 头部宽度（米）
    segments: 32,                         // 段数：顶点数固定 (segments+1)×2
    minDistance: 0.02,                    // 采样间距，停住时不抖
    lifetime: 0.6,                        // 每个点活 0.6 秒（0 = 只受段数限制）
    breakDistance: 3,                     // 跨度超过 3 米就断开（传送/卡帧不长带）
    texture: 'res://textures/trail.png',  // 建议沿 V 方向做 alpha 渐变
    // up: { x: 0, y: 1, z: 0 },          // 相机不在 +Z 时必须改，否则 edge-on 看不见
  }),
);

engine.onUpdate(() => {
  trail.push(jet.transform.getWorldPosition()); // 每帧喂机头 / 刀尖的世界坐标
});

trail.clear(); // 重生 / 传送时灭掉尾巴
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `width` | `0.2` | 头部宽度（世界单位）；尾部按 `taper` 收窄 |
| `segments` | `32` | 段数，构造后不可改（改它等于换网格） |
| `minDistance` | `0.02` | 小于它的位移不产生新采样点 |
| `lifetime` | `0` | 每个采样点的存活秒数；`0` = 只受 `segments` 限制。用组件自己的时钟（`onUpdate` 累加），暂停时 `dt = 0` 不会吃尾巴 |
| `breakDistance` | `0` | 相邻点距离超过它（米）就把这一段断开，`0` = 不断开。**传送/重生/卡帧必配**，否则会看到一条横穿场景的长带 |
| `taper` | `true` | 头 → 尾线性收窄到 0（关掉是硬切断面） |
| `texture` / `color` / `opacity` | 无 / 白 / `1` | 与 `MeshRenderer` 同一套材质参数 |
| `blending` | `'additive'` | 尾迹 / 刀光用加色；要遮挡后面东西用 `'alpha'` |
| `up` | `(0,0,1)` | 宽度方向 = 切线 × `up`；默认面朝 -Z 相机 |

运行期方法：`push(point)`（返回是否真的采样到）、`clear()`、`setWidth()`、`setTaper()`、
`setMinDistance()`、`setLifetime()`、`setBreakDistance()`、`setUp()`、
`setColor() / setOpacity() / setTexture()`，只读：`pointCount` / `time`。

三条硬约束（实现方式全是被它们逼出来的）：

1. **顶点数固定**：Unity 端顶点数一变就退回全量重建（每帧新建 Mesh + base64 上传），
   所以内部是「定长缓冲 + 整体平移」，不是 push/pop 数组；
2. **颜色 / UV 建好后不变**（拖尾自己的选择）：动态几何通道每帧可传 `positions` / `normals` / `colors`
   （逐帧变色由 `ParticleSystem` 使用），但拖尾不需要它——渐隐靠**贴图 alpha**（UV 固定为 0→1）
   和**几何收窄**；
3. 需要 `scene.capabilities.dynamicGeometry`（Web 与 Unity 都是 `true`）。

> 自己写动态网格（布料、自定义飘带）时，改完 `customGeometry.positions` 请调
> `mesh.markGeometryDirty()` 而**不是** `markDirty()`：后者会把材质外观整套重推一遍
> （Unity 端十几次跨语言调用），前者每帧只剩一次顶点上传。

## 粒子系统（ParticleSystem）

框架级粒子组件：**模拟只跑在 TS 层**，两端只负责画，所以发射规则/寿命/曲线不用写两遍。
three 端是常驻 `THREE.Points` + 自定义 shader（顶点缓冲直接引用 core 的数组，不逐帧拷贝）；
Unity 端复用已有的动态几何通道（本地 XY 平面 quad + 顶点色；框架相机固定朝 -Z，
不开 billboard——整块 mesh 转到相机朝向会让粒子顶点绕原点二次旋转而错位），
每帧一次 `UpdateMeshGeometry`，
不新建 Mesh、不新增桥方法。

```ts
import { ParticleSystem } from '@haots/core';

const sparks = scene.createEntity('Sparks').addComponent(new ParticleSystem({
  capacity: 256,          // 池容量（同时存活上限）
  rate: 60,               // 每秒自动发射数；0 = 只靠 emit()
  lifetime: 0.6, lifetimeVariance: 0.2,
  speed: 5, speedVariance: 2,
  direction: { x: 0, y: 1, z: 0 }, spread: Math.PI,
  gravity: { x: 0, y: -9.8, z: 0 }, drag: 0.5,
  size: 0.3, sizeVariance: 0.12, endSize: 0,
  // 给 colors 后每颗随机取色（endColors 按同一索引配对），比单一颜色更有爆炸层次
  colors: [0xffe27a, 0xff9a45, 0xff4d6d, 0x8ef0ff],
  endColors: [0xff9a3d, 0xff5a24, 0xb32447, 0x3aa8c4],
  texture: 'res://fx/spark.png',   // 粒子形状靠贴图，缺省是方块
  blending: 'additive', seed: 1,
}));

engine.onUpdate(() => {
  if (hit) sparks.emit(12, x, y, z);   // 命中爆发：本地坐标
});
```

- 常用 API：`emit(count, x?, y?, z?)`、`clear()`、`setRate()`、`setGravity()`、`setDirection()`、`setTexture()`；
  `count` / `time` / `buffer` / `geometry` 只读。
- 颜色和 alpha **预乘进顶点色**（Unity 动态几何仅 RGB），additive 下两端一致；
  `blending: 'alpha'` 在 Unity 端只能近似（顶点色 alpha 恒为 1）。
- 粒子坐标是实体本地坐标，实体动则整簇跟着动；实体自己不要跟着粒子跑。
- 容量固定，池满后 `emit()` 静默丢弃；`seed` 相同 + 同样 dt 序列可复现（不依赖 `Math.random`）。

## 3D 描边（方案 A：反向外扩壳）· 未实现

**当前状态：未实现。** 这一节是定稿方案，需要 3D 描边时照此实现即可，不要重新选型；
落地后把标题里的「未实现」改成「已实现」，并把下面的「边界与取舍」搬进「已知限制」。

### 为什么是外扩壳，而不是后处理

| 候选 | 做法 | 结论 |
| --- | --- | --- |
| **方案 A：反向外扩壳**（本文） | 复制一份同几何的壳，顶点沿法线外扩，**只画背面**，无光照纯色 | 两端都能用现成管线落地，不改渲染管线。代价：硬边有裂缝、宽度是世界/对象单位（远处变细）、draw call ×2 |
| 方案 B：后处理边缘检测 | 全屏 pass 按深度/法线不连续描边 | 像素级恒定宽度、可做发光；但 Unity 要 URP Renderer Feature、Web 要 EffectComposer，框架目前**没有任何后处理管线**，两端还得对齐深度/法线 RT。成本远大于收益 |
| 方案 C：Stencil 选中描边 | 模板缓冲打标记再膨胀 | 只能做「选中高亮」，要改渲染队列与模板状态，两端差异大 |

前提：描边对象是**少量**角色 / 敌人 / 可交互物（几个到几十个），不是全场几百个物件。

### 为什么必须在后端做

游戏代码单靠现有 API 伪造不出来，三条路都被堵死：

1. **three 端没有 `side` 控制**：`createMaterial()` 只有顶点色时 `DoubleSide`、`unlit` 恒 `DoubleSide`
   （`packages/backend-three/src/scene.ts`），外扩壳会把物体整个包住，看起来是一个实心块；
2. **Unity 端的 `_Cull` 被重置**：`SetMeshColor` 每次都写 `_Cull = 2`（Back，`HaoTSBridge.cs`），没有「只画背面」的口子；
3. **`MeshDesc` 没有 shader / material 字段**：架构约束 4 说「复杂着色器放两端各自的材质扩展点」——描边就是这个扩展点的第一个使用者。

所以正确做法是：core 加一个 desc 字段 + 一个能力位，两端各写一份实现，游戏侧只写一行 desc。

### 1. core：一个字段 + 一个能力位

```ts
// packages/core/src/components/mesh.ts
export interface OutlineDesc {
  color?: number;   // 描边颜色，默认 0x000000
  width?: number;   // 外扩宽度，世界单位，默认 0.02
}

export interface MeshDesc {
  // ...
  /** 3D 描边（反向外扩壳）。后端不支持时忽略，不报错 */
  outline?: OutlineDesc | false;
}
```

```ts
// packages/core/src/scene.ts
export interface SceneCapabilities {
  // ...
  /** 支持 MeshDesc.outline（3D 描边外扩壳） */
  outline?: boolean;
}
```

要点：

- 放 `MeshDesc` 而不是新建组件：描边是「网格的一种外观」，生命周期与网格一致，
  `geometryKey` / `instances` / `visible` 的现有同步逻辑直接复用；
- 关闭用 `outline: false` 而不是 `enabled: false`：`desc` setter 是浅合并，写 `false` 才能覆盖旧值；
- **两端都必须把 `outline` 并入材质签名 / 版本比较**，否则改宽度、颜色不生效
  （同类教训见「两个只在 three 端出现的同步坑」）；
- 不支持的后端静默忽略（按 `capabilities.outline` 降级），游戏代码里不出现 `if (是 Unity)`。

### 2. Web 端（three）

- **挂载**：`attachMesh()` 里 `createMeshObject` 之后，若有 `outline` 就给主 Mesh 挂一个**子 Mesh**——
  共享同一份 `BufferGeometry`、identity 变换（随父节点走），`castShadow = receiveShadow = false`，
  `raycast = () => {}`（不参与拾取）；
- **材质**：新增 `createOutlineMaterial(desc)`，返回 `THREE.ShaderMaterial`：
  - `side: THREE.BackSide`、`depthWrite: true`、`fog: false`、无光照；
  - vertex：`position + normalize(normal) * width`（对象空间，跟随缩放）；
  - fragment：`vec4(color, 1.0)`；
  - 颜色走线性空间，**不要**自己做 sRGB→Linear（见「双端一致性 1」）；
  - 把 `outline` 拼进 `materialSignature()`，否则改参数不重建材质；
- **更新**：颜色 / 宽度变化只改 uniform，不重建材质；关闭时 `outlineMesh.visible = false`，
  不要 `remove`（否则开关一次就要重建一次）；
- `instances`（`InstancedMesh`）暂不支持描边，遇到时 `warn` 一次即可。

### 3. Unity 端

新增 shader `unity6-bridge/Assets/HaoTS/Shaders/HaoTSOutline.shader`（`unity2022-bridge` 同步副本），
Shader 名 `HaoTS/Outline`：

```
Cull Front          // 只画背面，正面被原网格挡住，只剩轮廓一圈
ZWrite On
// vert: v.vertex.xyz += normalize(v.normal) * _OutlineWidth;
// frag: return _OutlineColor;
```

只保留 `UniversalForward` pass，**不要**写 `ShadowCaster` —— 外扩壳投影会得到一圈反向外翻的黑影。

C# 侧（`HaoTSBridge.cs`）：

- 新增桥接方法 `SetMeshOutline(int id, int color, float width, bool enabled)`，
  TS 侧执行 `npm run gen:bridge` 重新生成 `bridge.generated.ts`；
- 实现：在该网格的 GameObject 下建一个**子物体**（第二份 `MeshFilter` + `MeshRenderer`），
  `sharedMesh` 用同一份 Mesh，材质 `new Material(Shader.Find("HaoTS/Outline"))`；
  子物体跟着父节点 `SetActive`，显隐天然一致，不用另写同步；
- 每个网格用**独立材质实例**（颜色/宽度各不同），不要共用；
- 必须把 `HaoTS/Outline` 加进 Graphics → **Always Included Shaders**（与 `HaoTS/Standard`、`HaoTS/Unlit` 同理，
  见「打包产物」一节），并把名字加进 `HaoTSGame/配置 URP 渲染管线` 的补齐名单，否则 APK 里 `Shader.Find`
  返回 null → 描边变洋红。

三个必踩的坑：

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 描边只有内壁有颜色 / 物体变实心块 | cull 方向反了 | 外扩壳要画**背面**：three `BackSide`、Unity `Cull Front`（Unity 正面是顺时针） |
| 改一次颜色描边就消失 | `SetMeshColor` 把 `_Cull` 重置成 2（Back） | 描边用独立材质，绝不复用主材质 |
| 影子变成一圈黑边 | 外扩壳进了 ShadowCaster | 外扩壳不开 `castShadow`，shader 不写 ShadowCaster pass |

### 4. 坐标与宽度

- 外扩在**对象空间**做（`position + normal * width`），随实体缩放一起缩放；
- three 与 Unity 的 X 轴镜像（`SetTransform` 里 x → -x）会翻转手性，**正面/背面互换** ——
  这是最容易翻车的地方。验收时在 `x < 0` 与 `x > 0` 各放一个描边物体截图，两边都不能出现
  「只有内壁有颜色」；
- 非均匀缩放（`scale.x ≠ scale.y`）下对象空间外扩会变粗/变细，接受这个近似（默认按对象空间），
  要精确就改用世界空间外扩 + 法线逆转置矩阵，成本更高；
- 宽度是**世界单位** → 远处变细。要像素恒定宽度就切屏幕空间模式
  （vertex 里 `posCS.xy += normalize(normalCS.xy) * width * posCS.w / _ScreenParams.xy`），
  **两端必须一起切**：一端对象空间、一端屏幕空间，就是「两边看起来不一样」最常见的原因。

### 5. 边界与取舍

- draw call ×2：只给主角 / 敌人 / 交互物用，不要给整场合批网格加；
- 硬边模型（法线不连续、UV 缝）会出现裂缝：顶点法线在硬边处分叉，外扩后两片壳对不上。
  缓解：宽度调小，或建模时给描边物体合并法线；
- 外扩壳不参与物理、射线、包围盒计算，`entity` 的 Transform 语义完全不变；
- 不支持半透明描边（排序会错），`blending` 保持 opaque；
- `instances` 与 `customGeometry.dynamic`（布料、拖尾）暂不支持描边；
- 每帧改描边参数等于每帧重推材质（Unity 端十几次跨语言调用）：受击闪红这类需求请降频，
  或用颜色插值，不要逐帧 `markDirty()`。

### 6. 验收清单

1. `scene.capabilities.outline === true`（两端都是）；
2. 同一实体加 / 去 `outline`，`renderer.info.render.calls` 增 / 减 1；
3. 四方向截图：描边四周均匀，没有「某一侧消失」；
4. Unity：`SetMeshVisible(false)` 后描边一起消失；改宽度 / 颜色立即生效；APK 真机不洋红；
5. 两端同一 `width` 下的屏幕像素宽度差异 < 20%，否则检查是否一端对象空间、一端屏幕空间；
6. 不带描边的实体，其渲染路径与开销**完全不变**（不能因为加了这个字段就多一次调用）。

### 改动清单（实现时按此顺序）

| 层 | 文件 | 改动 |
| --- | --- | --- |
| core | `packages/core/src/components/mesh.ts` | 新增 `OutlineDesc`、`MeshDesc.outline` |
| core | `packages/core/src/scene.ts` | `SceneCapabilities.outline` |
| core | `packages/core/src/index.ts` | 导出 `OutlineDesc` |
| three | `packages/backend-three/src/scene.ts` | `createOutlineMaterial()` + `attachMesh` / `updateMesh` / `materialSignature` / `capabilities.outline = true` |
| unity TS | `packages/backend-unity/src/scene.ts`、`bridge.generated.ts` | 调 `SetMeshOutline`、`capabilities.outline = true` |
| unity C# | `unity6-bridge/Assets/HaoTS/Scripts/HaoTSBridge.cs`（`unity2022-bridge` 同步副本） | 子物体 + 独立材质 + `SetMeshOutline` |
| unity shader | `unity6-bridge/Assets/HaoTS/Shaders/HaoTSOutline.shader`（`unity2022-bridge` 同步） | 新 shader（`HaoTS/Outline`），并加入 Always Included Shaders |
| 测试 | `packages/backend-three/tests/`、`tools/verify-unity.mjs` | 开关描边的 draw call 断言；Mock 桥接断言 `SetMeshOutline` 被调用 |

## Three.js → Unity：移植要点

浏览器里能直接用的东西，在 Unity 里**一样都没有**。移植的本质是把它们逐个换成接口，
再给两端各写一份实现：

| 浏览器原生能力 | Three.js 里的用法 | 移植后 |
| --- | --- | --- |
| `window` / `document` | DOM、事件、canvas | `IInput` / `IUIRoot`（Unity 用 UI Toolkit） |
| `requestAnimationFrame` | 主循环 | `EngineBase.tick()`，Unity 由 `HaoTSDriver.Update()` 驱动 |
| `THREE.Vector3` 等 | 数学 | `Vec3` / `Quat` / `Mat4`（自研，零依赖） |
| `localStorage` / `IndexedDB` | 存档、设置 | `IStorage`（见下节） |
| `HTMLAudioElement` | 音效 | `IAudio`（Unity 用 `AudioSource`） |
| `fetch('/assets/...')` | 资源 | `IAssetManager`（Unity 用 `Resources`） |
| `SceneManager` / 关卡卸载 | — | `IScene.createScope()`（实体作用域，见下文） |

约束只有一条，但必须严格执行：**游戏代码只 `import '@haots/core'`**，
`three`、`@haots/backend-*` 的引用只能出现在 `src/web`、`src/unity` 两个入口里（ESLint 已拦截）。

### 1. 子系统对照表

| 子系统 | Three.js 端 | Unity 端 | 备注 |
| --- | --- | --- | --- |
| 场景/实体 | `ThreeScene` → `Object3D` | `UnityScene` → `GameObject` | 都是 `SceneBase` 子类，只实现 `handle*` 钩子 |
| 变换同步 | 快照比较后写 `Object3D` | 快照比较后调 `SetTransform`（跨语言） | 两端同一套「变了才推」 |
| 相机 | `PerspectiveCamera` 挂实体下 | `Camera` + 180° 偏航补偿 | 前方向约定 `-Z` |
| 输入 | Pointer Events + `KeyboardEvent.code` | `UnityEngine.Input` + KeyCode 映射 | 指针坐标统一成左上原点 |
| UI | DOM + CSS（flex） | UI Toolkit（USS/flex） | 样式子集见「CSS → UI Toolkit」一节 |
| 资产 | `/assets/...` | `Resources/haots/...` | `res://` 虚拟路径，由 `npm run assets` 同步 |
| 音频 | `HTMLAudioElement` | `AudioSource` | C# 侧缓存 `AudioClip` |
| 物理 | Rapier WASM | Unity 自带 PhysX（`HaoTSPhysics.cs`） | Unity 全平台统一 PhysX；与 Web 数值不同，用 `physics.kind` 区分 |
| 存储 | `localStorage` | `DBHelper`（IBoxDB） | 见下节 |

### 2. 本地存储：一份存档代码，两种落盘

`localStorage` 在 Unity（Puerts + V8）里不存在，`window` 也没有；即使垫内存版，关掉游戏就丢档。
所以存档和渲染一样变成接口：

```
游戏代码  save.ts ──> IStorage（@haots/core）
                        │
                        ├── BrowserStorage  →  localStorage['haots:xxx']
                        └── UnityStorage    →  Puerts 桥接 → C# HaoTSStorage.cs
                                                            → DBHelper（IBoxDB）
                                                            → persistentDataPath/db1.box
```

接口契约（`packages/core/src/storage.ts`）：

```ts
export type StorageKind = 'memory' | 'browser' | 'unity';

export interface IStorage {
  readonly kind: StorageKind;             // 后端标识，日志与自检用
  getString(key: string): string | null;  // 不存在返回 null
  setString(key: string, value: string): void;
  has(key: string): boolean;
  remove(key: string): void;
  clear(): void;                          // 只清框架命名空间
}
```

配套两个工具函数，游戏侧只跟它们打交道：

| 函数 | 行为 |
| --- | --- |
| `writeJson(storage, key, value)` | `JSON.stringify` 后写入；值不可序列化（函数/循环引用）会抛错 —— 这是代码 bug，不该静默 |
| `readJson<T>(storage, key, fallback)` | 读取并解析；**键不存在、内容损坏、`null` 一律返回 `fallback`，不抛错** |

「存档损坏不能让游戏起不来」是这里的硬要求：玩家手改文件、旧版本残留、写入被截断都可能发生。
框架自带 `MemoryStorage`（`kind: 'memory'`），用于单测和降级。

两端实现要点：

- **Web（`BrowserStorage`）**：键前缀 `haots:`；`clear()` 只删自己前缀的键；localStorage 在无痕/被禁用/
  配额满时会抛异常，全部 `try/catch` 并退化为内存实现（本次会话仍可玩），只 `warn` 一次。
- **Unity（`UnityStorage` → `HaoTSStorage.cs` → `DBHelper`）**：
  - 只用 `StringObj` 表（键值都是字符串），与 Web 的 key-value 语义一致；
  - 所有键固定在 `TAG = 77`，`StorageClear()` 用 `DeleteTag` 批量删，不碰同库里业务方的数据；
  - 键前缀在 TS 侧拼好（`haots/...`），C# 原样存，两端日志里看到的键一致；
  - 跨语言**不传 `null`**：`StorageGet` 用空字符串表示「不存在」；
  - 整个类 `try/catch`，失败只 `LogWarning` 一次并返回空值（WebGL / dll 缺失时游戏仍能跑，只是不落盘）；
  - `DBHelper` 的 `#define Encrypt` 开着，落盘是 DES 加密后的 base64，用 IBoxDB 工具看是乱码，属预期。

存档结构的三条通用规则：

1. **存档结构单独一层**：`serialize()` 导出纯数据，`restore()` 负责校验与钳制
   （负数、非法枚举、缺失字段都要能兜住），业务对象本身不关心 JSON；
2. **版本迁移显式写**：存档带 `version`，每个旧版本一个 `fromVx()`，缺字段填默认值、链式走到当前版本；
   **未来版本一律丢弃**（读到更高版本就当没有存档），比「猜着读」安全；迁移只补形状，数值钳制交给 `restore()`；
3. **改字段时同步三处**：`Snapshot` 类型、`serialize()`、`restore()`，并补一条迁移单测。
   写入时机用「定时 + 关键事件 + 启动初值」，不要逐帧写 —— IBoxDB 每次 `SetString` 都是一次事务提交。

调试与合规：

| 场景 | 做法 |
| --- | --- |
| 浏览器看存档 | DevTools → Application → Local Storage → `haots:xxx` |
| Unity 看/备份 | 菜单 `Tools/DBHelper/保存数据`（导出 JSON）、`打开数据库目录` |
| Unity 清档 | `Tools/DBHelper/清除数据`（**先退出 Play 模式**），不要热删 `db1.box`（IBoxDB 持有句柄） |
| 链路是否生效 | `HaoTSGame/运行双端自检` 或 `node tools/verify-unity.mjs`：Mock 桥接会断言启动后已写入并读回校验 |
| 存档没生效 | 先看 `engine.storage.kind` 是不是 `memory`（退化中），再看控制台 `[HaoTS] 本地存储不可用` |

- 不要把 `IStorage` 当配置中心：它是「小体量、低频写」的键值存储，大对象走资产管线；
- 两端不共享存档（Web 与 Unity 是两套落盘介质），要跨端得加服务端，`IStorage` 只是本地缓存；
- Unity 侧密文只是实现细节，不要当安全边界做反作弊。

### 3. 贴图与平铺：一份 `textureRepeat`，两端各自实现

模型资源不一定有，但「大平面要有细节」是通用需求。给 `MeshDesc` 加一个平铺次数，
由两端各按自己的方式实现，游戏侧只写世界尺寸：

```ts
createMesh(scene, root, 'Floor', {
  primitive: 'box',
  size: { x: 44, y: 0.4, z: 44 },
  color: 0x4c7a53,
  texture: 'res://textures/ground-noise.png',
  textureRepeat: { x: 15, y: 15 },   // 一般由「世界尺寸 / 3m」算出来
}, { x: 0, y: -0.2, z: 0 });
```

- **three**：`textureRepeat` 不为 1 时克隆缓存贴图（不能直接改共享 Texture 的 repeat），
  设置 `RepeatWrapping` 后写 `repeat`；材质签名带上平铺次数，改了会重建材质。
- **Unity**：`SetMeshTexture(id, path, scaleX, scaleY)` → `material.mainTextureScale`，
  贴图按 Repeat 导入，`wrapMode` 再保险设置一次。
- **注意贴图的「平均亮度」**：贴图与 `color` 相乘。用中灰噪点（0.4 左右）会把配色整体压暗一个数量级，
  做成接近白的细颗粒（0.8～0.95）才只增加细节、不改变颜色。

### 4. 静态合批：先给框架加「自建几何」，再让游戏决定用不用

几百块岩石各自一个 Mesh 时 draw call 是主要瓶颈。合批分两步：

```
core:  MeshDesc.customGeometry（positions / normals / uvs / indices）
       IScene.capabilities.customGeometry   ← 后端声明支持与否
            ↓
three: createCustomGeometry() → BufferGeometry + setAttribute，一次提交
Unity: backend-unity/geometry.ts 做「X 取反 + UV 取反 + 反绕序」→ base64
       HaoTSBridge.SetMeshGeometry(...) → C# 解码建 Mesh（>65000 顶点开 UInt32 索引）
            ↓
game:  把「同一形状 + 旋转 + 平移」合并成一份缓冲，按 capabilities 选择
       「一个合并 Mesh」还是「N 个 Mesh」
```

要点：

- **能力声明放在 `IScene`，不放游戏**：同一份代码两端都不需要 `if (是 Unity)`，
  只判断 `scene.capabilities?.customGeometry`；后端没实现时自动退回逐个 Mesh，画面一致；
- **只在「形状都一样」时合并**：可交互物（要单独隐藏某个部件）刻意不合并；
- **绕序是最容易踩的坑**：three 逆时针为正面、Unity 顺时针为正面。按 three 生成后看到
  「黑剪影 / 只有背面有光」，八成是绕序反了；
- **Unity 要跟着它的坐标映射走**：C# 的 `SetTransform` 对位置做了 `x → -x`，
  所以推送顶点前也要把 x 取反；镜像翻转手性，索引必须同时反绕序；
- **几何签名要带上内容**：`geometryKey` 参与材质/几何重建判断，否则改了顶点数组后端不重建；
- **大网格要 32 位索引**：合批后顶点轻松破 6 万，Unity 侧按顶点数切 `IndexFormat.UInt32`。

### 5. 动态几何：顶点色 + 每帧就地更新

布料、飘带这类逐帧变形的网格需要两件事：

- `CustomGeometry.colors`：顶点色（**线性空间**），给了就开 `vertexColors`，
  一份材质就能做金边/渐变，不用拆多个 Mesh；
- `CustomGeometry.dynamic` + `IScene.capabilities.dynamicGeometry`：数组内容每帧就地改写，
  后端只把 `position/normal/color` 标记为 `needsUpdate`，**不重建** BufferGeometry；
  游戏侧用 `renderer.markDirty()` 通知后端。

三个坑：

1. **坐标系先对齐**。若参考实现里角色「背后是 `-Z`」，而本框架前方是 `-Z`（背后 `+Z`），
   静止形状、背向速度向量、碰撞面三处都要镜像，否则布料会长在胸前。用一条质心单测钉死。
2. **动态几何必须关视锥裁剪**。包围球是建网格时算的（那时顶点还在原点），布料跑出包围球后整块被裁掉，
   表现是「看不见但 `renderer.info.render.triangles` 里又有它」。
3. **Unity 端要复用 Mesh**。首次 `SetMeshGeometry` 建 Mesh，之后每帧 `UpdateMeshGeometry(id, pos, norm)`：
   `SetVertices` + `RecalculateBounds`，不再销毁重建；顶点数变化时直接返回，交给下一帧的全量路径。
4. **Unity 端要传顶点色**：`mesh.colors32` + 材质关键字 `_HAOTS_VERTEX_COLOR`，由 `HaoTS/Standard`
   把 `COLOR` 乘到 albedo 上；漏了这一步，顶点色网格在 Unity 里是纯白。

### 6. UI 挂载性能：Unity 慢在「逐节点过桥」，不是布局

Web 端 `document.createElement` 是本地调用；Unity 端每个节点都要一次 **Puerts 编组调用**，量级差一个数量级：

| 项目 | 优化前 | 优化后 |
| --- | --- | --- |
| 单次挂载的节点数 | 含全部隐藏面板 | 只建当前可见的（早期实测 617 → 358） |
| 样式调用次数 | 逐属性（早期实测 3169） | 逐节点一条 `UISetStyles`（早期实测 479） |

两条措施：

1. **隐藏面板不建节点**：`overlay(visible, bg, () => [...])` 的 `children` 支持工厂，不可见时直接返回空数组；
2. **样式批量下发**：`UIRoot.mount/update` 末尾有 `flush()` 钩子，Unity 渲染器把本帧样式攒进
   `pendingStyles`，每节点合并成一条 `UISetStyles(id, "key=value␟…")`，C# 按 U+001F 拆开走同一套 `ApplyStyleKey`。

> 仍存在的开销：任何状态变化都会整树重挂。下一步可把 HUD 与遮罩层拆成两棵子树，
> 或用「文本就地更新」替代整树重建。

### 7. 场景加载 / 卸载：`SceneScope`

Unity 的 `SceneManager.LoadScene` 不适用 —— 游戏对象都是运行时由 TS 创建的，
Unity 场景里只有 `HaoTSDriver` 和 `UIDocument`。所以「场景」在框架层是**实体作用域**：

```ts
const scope = scene.createScope('level-a');   // 一个区块一个作用域
const root = scope.createEntity('Root');
scope.adopt(existingEntity);                   // 收养工具函数里创建的实体

scope.dispose();                               // 一次性回收整棵子树
```

要点：

- **`dispose()` 只碰实体，不碰 UI 树**。HUD / 面板是 `UIRoot` 独立的树，卸载场景后照常渲染与点击
  （有单测锁住：dispose 作用域后 `ui.current` 不变、渲染器没收到 `clear`）；
- **级联销毁必须用 `scene.destroyEntity(entity)`**：`entity.destroy()` 只解绑自身，
  子节点 Transform 会留在父节点下变成孤儿（Unity 侧就是一堆没销毁的 GameObject）；
- 作用域是纯逻辑概念，两端行为一致，不需要 UIDocument / 引擎能力配合；
- 换关卡的标准写法：`oldScope.dispose()` → 重建 → `scene.createScope()` → `adopt(新 root)`。

### 8. UI 生命周期：一份驱动、一棵树

切场景后出现「弹窗没居中 / UI 叠了两层 / UI 全乱」时，按顺序排除：

1. **驱动只能有一份**。`HaoTSDriver` 是 `DontDestroyOnLoad` 的，新场景里再放一份会建两套运行时 +
   两棵 UI 树，绝对定位的遮罩层互相错位。`Awake` 里有单例守卫，重复的直接销毁并告警。
2. **销毁要通知 JS**。`OnDestroy` 先 `Eval("HaoTSDispose()")` 让游戏清 UI、停物理，再 `Dispose()` 运行时。
3. **清树要扫全量**。`UIClear()` 除了移除自己记录的 `_uiNodes`，还会把根节点下所有子元素清掉。
4. **所有按 id 缓存的桥接状态都必须在 `UIClear()` 里清空**（`_uiNodes` / `_pendingClicks` / `_uiBoxes`）。
   节点 id 每棵树都从 1 重新分配，只要有一处残留，新树里**同 id 的无关节点**就会继承旧规格：
   曾经因为 `_uiBoxes`（模拟 content-box 的尺寸/内边距缓存）没清，上一棵树里某个 `width: 100%` 的节点
   把规格留给了下一棵树同 id 的按钮 → 按钮撑满整行、标题被挤成 3px。
   **诊断特征**：按钮 `grow=0 shrink=0` 但宽度等于父级宽度。
5. **不要在 UI 事件回调里销毁整棵树**。`button.clicked` 里直接调 JS 时，回调常常是 `rebuildUi()`
   （回城 / 重开 / 关面板）；在 UI Toolkit 的事件派发过程中移除正在派发的元素，会留下失效的指针捕获。
   现在点击先入队 `_pendingClicks`，由 `HaoTSDriver.Update` 在**帧首**统一派发。
6. **运行期不要开关 UIDocument**。`document.enabled = false/true` 会让 `rootVisualElement` 整个被替换，
   `_uiNodes` 里的旧节点变成孤儿（表现为 UI 全空）。只在第一次引导时允许开关。

遮罩层还要显式写 `width/height: 100%`：只写 `position: absolute` + `left/right/top/bottom: 0`
时，UI Toolkit 的拉伸依赖父级尺寸是否已结算，重建瞬间可能退化成「按内容撑开」，看起来就是没居中。

### 9. 两个只在 three 端出现的同步坑（都已修）

把「挂在角色身上的特效」「运行期显隐」搬进 Unity 时暴露出两处后端差异：

1. **换父节点 ≠ 本地变换变化**。`Transform.setParent()` 不改 position/rotation/scale，
   而 three 后端原本只在「transform 快照变了」时才顺带检查父节点，于是「先 createEntity、
   再挂到玩家身上、本地位置仍是 (0,0,0)」的节点会一直留在场景根目录：数据上父节点是对的，画面上却在世界原点。
   现在父节点检查每次 `lateUpdate` 都跑，与 Unity 端的 `parentIds` 方案对齐。
2. **运行期显隐必须单独同步**。`MeshRenderer.visible` 有 `visibleVersion`，Unity 端每帧比对后调 `SetActive`；
   three 端以前只在创建 Mesh 时读一次，之后再 `setVisible()` 完全不生效。现在 `syncMeshes` 一并比对。

> 经验：任何「数据改了但画面没变」的问题，先确认三件事 —— 后端有没有消费对应的 version、
> 父节点是否同步过、材质是不是被 `version` 缓存挡住了。

### 10. CSS → UI Toolkit 样式子集

Unity 的 `HaoTSUIBridge` 按 OneJS 的规则解析样式，目标是让大多数 HTML/div/CSS 写法直接可用：

| 类别 | 支持 |
| --- | --- |
| 长度 | 裸数字（=px）、`px`、`%`、`auto`、`vw`/`vh`（转百分比）、`em`/`rem`（按元素字号换算） |
| 颜色 | `#RGB`、`#RRGGBB`、`#RRGGBBAA`、`rgb()`、`rgba()`、`hsl()`、命名色、`transparent` |
| 简写 | `margin` / `padding`（1~4 值）、`paddingHorizontal/Vertical`、`marginHorizontal/Vertical`、`borderRadius`、`borderWidth`/`borderColor`、`border: 1px solid #fff`、`flex: 1 1 auto` |
| 枚举 | `display: block/none`、`text-align`、`font-weight: 400/700/bold`、`justify-content`、`position: fixed`（按 absolute 处理） |
| 变换 | `translate: [x, y]`、`rotate: 45 / "0.5turn"`、`scale: 1.5 / [2, 1]` |
| 文本 | `fontSize`、`letterSpacing`、`whiteSpace`、`textOverflow: ellipsis`、`fontStyle` |
| 其它 | `opacity`、`visibility`、`overflow`、`alignSelf`、`alignContent`、`flexBasis`、四边独立边框 |

**默认值补偿**（UI Toolkit 与 CSS 的差异，桥接层已对齐）：

| 项 | UI Toolkit 默认 | 本框架 |
| --- | --- | --- |
| `flex-direction`（panel） | 与 `div` 语义不同 | 建节点时显式设为 **column**（与 Web 的 div 一致） |
| `flex-direction`（button / image） | row | 显式写 row，不依赖主题默认值 |
| `margin` | Button 等主题自带 | 建节点时清零（CSS 默认无 margin） |
| `padding`（文本元素） | 主题给 Label 自带 1~2px（上下也有） | 建节点时清零，否则每行都被撑高（累积起来「Unity 行距比 Web 大」） |
| `flex-shrink` | 0 | 容器 1、**文本 0**（文本被压缩会高度塌陷、文字重叠、按钮竖排） |
| `white-space`（button） | 可换行 | 强制 `NoWrap`，宁可溢出也不竖排 |
| `box-sizing` | border-box | 两端一致（Web 渲染器也显式 `border-box`） |

不支持属性（`gap`、`box-shadow`、`z-index`、`aspect-ratio`、`filter` 等）会**告警一次并忽略**，不会中断 UI 构建。
`overflow: auto/scroll` 只在 Web 端生效，Unity 端要滚动必须用 `type: 'scroll'` 节点（内部是 `ScrollView`）。

## 双端一致性：踩过的坑

这一节记录「同一份 TS 代码，Unity 画面却和 three.js 对不上」的排查结论，
每条都有像素采样或日志实证。1~4 是颜色与材质，5~8 是坐标、阴影与光照，9~10 是字体与指针。

### 1. 材质颜色**不要**自己做 sRGB→Linear（最容易错）

Unity 在把材质 Color 上传到 shader 时会**自动做一次 gamma→linear**。
如果桥接层再手动转一次，就是重复转换：

```
0x1c2b21 的 R 通道: 0.110 →(我们转)→ 0.0116 →(Unity 再转)→ 0.0009 → 渲染后只剩 3/255
```

表现：整屏暗一个数量级、色相不变、亮色（R=1.0）不受影响。
**正确做法**：材质色传 sRGB 原值（`new Color(r/255, g/255, b/255)`），转换交给 Unity。
环境光这类全局 uniform 不受影响，仍按线性值传。

### 2. URP 的「全局默认 Volume Profile」可能是个脏配置

`UniversalRenderPipelineGlobalSettings.defaultVolumeProfile` 如果指向带
`LiftGammaGain / SplitToning / ColorAdjustments / FilmGrain` 的 profile，
这些调色会作用在**所有相机**上，且优先级盖过场景 Volume。
`HaoTSUrpSetup` 会在域重载时自动把它指向干净的 profile。

### 3. 自定义 shader 里 `_Metallic`/`_Smoothness` 不要只靠 CBUFFER

实测从 `UnityPerMaterial` CBUFFER 读到的 PBR 参数不可靠（读到 0 而非 0.95，roughness=0 变成镜面）。
改为普通 uniform（`x=metallic, y=roughness`）由 C# 写入。

> 注意：`material.HasProperty("_HaoTSParams")` 对「只在 HLSL 里声明、没进 Properties 块」的变量返回 **false**，
> 用它做守卫会静默跳过赋值。

### 4. 色调映射放在 shader 内，不依赖 URP Volume

相机默认 `renderPostProcessing = false`，Volume 里的 Tonemapping 不会生效。
`HaoTS/Standard` 在片元着色器里**逐行复刻 three 的 `NeutralToneMapping`**
（含 `StartCompression`、`Desaturation`、暗部 offset），两端走同一条曲线。

### 5. Unity 是左手坐标系 → 画面水平镜像

框架约定相机前方 `-Z`，Unity 相机前方 `+Z`，桥接层只能靠 180° 偏航补偿，
结果让相机 `right` 反号（画面左右翻转）。引擎用 `IEngine.viewMirrored` 把这一事实暴露给逻辑层，
输入映射据此翻转，保证「摇杆向右 = 角色向屏幕右侧移动」。

### 6. 地面这类大平面不要投影

64 米的地面投进阴影图，每个纹素覆盖好几厘米，会把自己投成一片暗斑。
桥接层把**又大又薄**的图元设成 `shadowCastingMode = Off`（只接收阴影）：

```
worldSize.y <= 0.5 且 max(worldSize.x, worldSize.z) >= 8
```

> 只判断 `PrimitiveType.Plane` 不够 —— 地面常是 64×0.2×64 的 **box**。

### 7. 主光阴影必须自己算 shadowCoord 再传进 frag

URP 的 `GetMainLight()` **无参版本把 `shadowAttenuation` 写死成 1**
（`RealtimeLights.hlsl`：`light.shadowAttenuation = 1.0;`），只有 `GetMainLight(shadowCoord)` 才真去采样阴影图。
修法：片元里 `GetMainLight(shadowCoord)`，把 `shadowAttenuation` 乘进 `irradiance`——
这样漫反射和镜面会被同时衰减，与 three 的 `directLight.color *= shadow` 语义一致。

**级联索引必须逐像素算**。`GetShadowCoord()` 里含 `ComputeCascadeIndex(positionWS)`，
放顶点里算会被插值放大（64 米宽的地面只有 24 个顶点），阴影变成大片斜向暗带：

```hlsl
#if defined(_MAIN_LIGHT_SHADOWS_SCREEN) && !defined(_SURFACE_TYPE_TRANSPARENT)
    float4 shadowCoord = input.shadowCoord;                             // 屏幕空间：顶点插值即正确
#else
    float4 shadowCoord = TransformWorldToShadowCoord(input.positionWS); // 级联：逐像素
#endif
```

### 8. 点光源要求 URP 的附加光是 Per Pixel

URP 模板默认 `Additional Lights = Per Vertex`，低模大平面几乎收不到光
（一个 64 米地面只有十几个顶点），表现是「Web 里营地火光很亮，Unity 里全黑」。
`HaoTSUrpSetup` 会把所有管线资产改成 Per Pixel（域重载时自动修），运行时会打一次警告；
shader 里同时补了 `_ADDITIONAL_LIGHTS_VERTEX` 分支，换管线也不至于全黑。

### 9. 字体：同一份文件 + 行高对齐 + 真粗体

浏览器用系统字体、UI Toolkit 用内置字体时，字形宽度不同 —— 表现为「字间距、行距、字重都不一样」，
仅调 `fontSize` 修不好。统一做法：

| 端 | 实现 |
| --- | --- |
| 资产 | `assets/fonts/NotoSansSC-Regular.otf` / `NotoSansSC-Bold.otf`（OFL，`npm run assets` 同步） |
| Web | `@font-face` 400 / 700 两档 + `font-family: 'HaoTS Sans'` |
| Unity | 由编辑器把 OTF 生成 **FontAsset（SDF）** 资产，运行时 `FontDefinition.FromSDFFont` |

- **Web 必须真的声明 `@font-face`**：只写 `font-family` 会静默回退系统字体（粗体变成合成加粗）；
- **Unity 的 `IStyle.unityFont` 在 2022.2+ 已被 TextCore 忽略**，必须用 `unityFontDefinition`；
  且**不要每次 `FontDefinition.FromFont(Font)`** —— TextCore 会为每次调用现场造临时 FontAsset（连同图集），
  被回收后抛 `MissingReferenceException: m_AtlasTextures of FontAsset doesn't exist anymore`，排版测量直接中断。
  正确做法是预生成持久化 FontAsset 资产（菜单 `HaoTSGame/资源/生成 UI 字体资产`，域重载自动补），
  并缓存 FontDefinition 复用；
- **行高要显式对齐**：`fontSize` 两端单位一致（面板像素），但 CSS 实测每行 = fontSize × **1.45~1.49**，
  TextCore 用 OS/2 typo 度量 + line gap 能算出 1.7em，同样字号 Unity 每行高 15%~20%。
  生成 FontAsset 时**同时**改 `faceInfo.lineHeight` 和 `ascentLine/descentLine`（只改前者会被排版重算覆盖），
  让二者都等于 `pointSize × 1.49`；
- **`fontSize` 要最后应用**：赋值 `unityFontDefinition` 可能把 `TextElement` 的字号重置回主题默认值（14），
  而样式是按对象字面量顺序下发的 —— 批量样式里把 `fontSize` 单独拎出来，等其它键应用完再写一次；
- **UI 缩放基准也要一致**：**设计分辨率标准是 1080×1920 + Expand**（详见「新建一个游戏」一节）：
  Web 端默认就按 `min(容器宽/1080, 容器高/1920)` 缩放；Unity 端在 `PanelSettings` 上设
  参考分辨率 1080×1920 + `Screen Match Mode = Expand`（UI Toolkit 的 `Shrink` 是裁切，别选错），
  两个方向都不按单边缩放 —— 按单边缩放会随设备纵横比改变「一屏能放多少行」，两端构图就飘了；
  现有 demo 还停在 390×844（Unity `match = 1` 按高度缩放），是历史设计稿，换标准要与重排 px 数值一起做；
- **字体只写在根节点上**让子节点继承（逐节点强制 Regular 会打断父级粗体继承），
  `fontWeight >= 600` 换真 Bold 字形并把 `unityFontStyleAndWeight` 置 `Normal`（否则在真粗体上再叠一层合成加粗）。

### 10. 点 UI 时不要顺带生成虚拟摇杆

Unity 的 `Input` 是全局的，不处理会出现「点 UI 按钮的同时摇杆也响应」。判定放在桥接层，
用两道判据：① UI 根节点注册 `PointerDownEvent`（trickle-down）记下帧号，不依赖坐标换算；
② 兜底用 `RuntimePanelUtils.ScreenToPanel` + 按钮 `worldBound` 命中测试。
**按下要延迟一帧确认**：UI Toolkit 的 PointerDown 可能在本帧 Update 之后才派发，当场判定会漏掉那一下。

顺带两个同源的坑（都踩过）：

1. **指针坐标必须换算到设计稿/面板像素**再交给游戏，`input.viewport` 也返回面板逻辑尺寸
   （Web 端 `ThreeInput` 把 CSS 像素除以 `DomUIRenderer.uiScale`，Unity 端 `ScreenToUiPoint` 把屏幕像素
   除以面板缩放）。漏了这一步，Expand 缩放下同一窗口 Web 的 viewport 是 430×932、Unity 却是 1080×2341，
   用 `viewport` 归一化拖动量的游戏两端灵敏度会差好几倍；
2. **换算要自己做，别直接用 `RuntimePanelUtils.ScreenToPanel`**。它的入参在不同版本里对
   「是否已经翻过 y」的约定不一致，把 `Input.mousePosition`（左下原点）直接传进去会再翻一次，
   表现是「点屏幕上面、摇杆出现在下面」。桥接层按面板高度自己算：
   `scale = Screen.height / panelHeight; ui = (mouse.x / scale, (Screen.height - mouse.y) / scale)`，
   语义明确「屏幕左上角 = 面板左上角」。

### 排查工具

| 工具 | 用途 |
| --- | --- |
| `HaoTSGame/检查所有对象颜色` | 把每个材质实际拿到的 `_BaseColor` 倒推回十六进制，验证颜色链路 |
| `HaoTSGame/自动采集四张调试图` | 一键导出 albedo / diffuseColor / 环境光 / 主光 / PBR 参数 / 常量基准 |
| `HaoTSGame/截取当前画面到 /tmp` | 导出 Game 视图原图，与 Web 端同分辨率逐格比对 |
| `HaoTSGame/诊断/打印 UI 文本度量` | Play 中打印每个文本节点的 `高度 / 字号 / padding / margin / ratio`（ratio 应 ≈1.45） |
| `HaoTSGame/运行双端自检` | 不进入 Play，验证 Puerts + 物理 + UI + 存档 |
| 浏览器 `__HAOTS_DIAG__()` | 输出相机基向量、环境光、灯光、指针，字段名与 Unity 侧一致 |

## 已知限制

- **结构复用按 key 比对**：没给 `key` 时退回「类型 + 兄弟序号」，列表中间插入/删除会让**后面的兄弟重建**
  （React 的 index key 行为）。列表类 UI 请显式给 `key`。

- **UI 样式子集**：`gap` 暂未在 Unity 端实现（用 margin 代替）；`overflow: auto/scroll` 只在 Web 端生效，
  Unity 端要滚动必须用 `type: 'scroll'` 节点。
- **透明材质**：Unity 端透明度切换需要改材质 Surface Type，目前仅支持不透明。
- **动画混合是「全骨骼」的**：还没有骨骼遮罩（AvatarMask），「上半身攻击 + 下半身跑步」只能靠权重近似。
  真分层要接 Unity 的 `AnimationLayerMixerPlayable` + AvatarMask，以及 three 侧按骨骼名过滤轨道，尚未实现。
- **动画事件只属于主层**：`layers` 里的附加层不带事件；需要某片段的事件时，把它设为主层
  （`setLayers` 的第一层）。
- **环境贴图两端只是近似**：three 是 PMREM 真实卷积，Unity 端漫反射是「上下半球两色插值」、
  镜面是运行时生成的 128px Cubemap（没有 mip 卷积）。金属反射的锐利度、地平线渐变会有可见差异；
  要逐像素一致，只能两端各自烘焙一份环境资产。
- **环境贴图只支持等距柱状投影**（equirectangular）：不支持 6 面 Cubemap 图集。
  `.hdr` / `.exr` 按线性处理，`.png` 按 sRGB 处理（Unity 端 Blit 到线性 RT 时完成解码）。
- **环境贴图会接管 `RenderSettings` 的环境光与反射**：此时 `Light('ambient')` 只作用于自定义
  shader（叠加），不再写进 Unity 的常量探针。
- **权重是相对值**：后端会把当前所有层的权重归一化，单层 `weight: 0.5` 与 `weight: 1` 表现相同。
  想要「动作整体变淡」应该用材质/透明度，不要用权重。
- **贴图导入设置靠命名约定**：法线贴图必须导入成 `Normal map`、ORM/AO 必须关 sRGB，
  否则法线会发紫、数据被多解一次 gamma。执行 Unity 菜单 `HaoTSGame/资产/配置贴图导入设置`
  （batchmode 调 `HaoTS.Editor.HaoTSTextureSetup.FixBatch`），它会按
  `*_n.png` / `*_norm*` / `*_orm.png` / `*_ao.png` / `*_rough*` / `*_metal*` / `*_mask*` 批量修正。
- **法线贴图用导数构造 TBN**：不依赖顶点切线，代价是 UV 接缝处可能有轻微方向偏差；
  低模上的强法线（>45°）会拉伸，属预期。
- **`ormMap` 的 AO 走主 UV**（three 侧 `aoMap.channel = 0`）：不支持第二套 UV。
- **不支持 Points（点云）**：three 能画尺寸可调的点，但 Unity 的 `MeshTopology.Points` 固定 1px，
  两端会明显不一致，所以没有暴露这个 API。点状效果请用 `Sprite`（尺寸可控的公告牌）
  或 `instances`（大量小面片，尺寸由基础几何决定）。
- **线宽固定约 1 像素**：Web 由 GPU 画线（`lineWidth > 1` 在多数平台被驱动忽略）；
  Unity 端 `strip` 走 `MeshTopology.LineStrip`，`segments` 因为**实测 Metal 后端不渲染
  `MeshTopology.Lines`**（同一批顶点换 `LineStrip` 正常）退化成 0.01 世界单位的细带。
  要明显更粗的线请用细长面片（`MeshRenderer` + `quad`）。
- **3D 描边未实现**：方案（反向外扩壳）、两端改动清单与验收标准见
  [3D 描边（方案 A：反向外扩壳）](#3d-描边方案-a反向外扩壳-未实现)；需要时照该节落地，
  当前 `MeshDesc` 没有 `outline` 字段。
- **实例化是即时绘制**：`Graphics.DrawMeshInstanced` 必须每帧提交，由 `HaoTSDriver.Update`
  调 `TickInstances()`；单批上限 1023，框架自动分批。实例增减会重建对象（`InstancedMesh`
  的 count 构造后固定），不要逐帧改实例数。
- **模型资源**：`npm run build:unity` 把 glb **单份**放进 `Resources/haots/models/`，由 glTFast 导入成 GameObject 资产
  （`Resources.Load<GameObject>` 与 Prefab 等价，动画片段还能 `LoadAll<AnimationClip>`）；
  要在工程内可编辑（换材质 / 加组件）才用 `npm run models:prefab` 生成 Prefab —— 走 Prefab 时资产管线会校验并提示缺失；
  没有 glTFast 时 `--models=obj` 回退成静态 OBJ，CI 用 `--models=skip`。
- **胶囊体**：两端原始几何体的尺寸约定不同，已做近似映射，精细场景建议用模型代替。
- **物理两端不同实现**：Web 用 Rapier WASM，Unity 用自带 PhysX（全平台统一，便于验证）。
  接口一致但**数值不同**：需要逐帧一致的游戏不要依赖物理轨迹，或用 `physics.kind` 分支。
- **角色控制器两端的台阶/斜坡细节不同**：Rapier 的 `KinematicCharacterController` 与
  PhysX 的 `CharacterController` 对同一个 `stepOffset` / `slopeLimit` 的实际判定有差异
  （尤其自动上台阶的容差）。平台跳跃这类对身体接触敏感的玩法要按 `physics.kind` 分参数。
- **角色控制器会接管实体位置**：它和 dynamic 刚体一样不再接受 `SetTransform` 的位置写入，
  位置以控制器为准；`syncTransform: false` 时实体 transform 不会跟着动（游戏自己维护）。
- **Puerts 包体积**：`Packages/core` + `Packages/v8`（含各平台 V8 原生库，iOS 为 jitless），
  已在 `.gitignore` 排除，克隆后执行 `npm run install:puerts` 重新安装（全平台同一个包）
  （会用本地 `.cache/puerts` 缓存）。
- **UI 重建开销**：任何状态变化都会整树重挂；量大时可拆子树或用「文本就地更新」。
- **Hao2D 的 TS 通道只覆盖 `Hao2DRenderer`**：桥接层只会挂这一个组件。`Hao2DUGUI`（画在 UGUI Canvas 里）
  与 `Hao2DGpu`（烘焙顶点动画 + `DrawMeshInstanced`）要在 Unity 内直接挂组件 / 用编辑器菜单创建，
  游戏逻辑就得放在 C# 侧，不再经过 `Hao2dAnimation`。
- **`Hao2DGpu` 是「只烘焙默认皮肤」**：不支持运行期换皮肤 / 换附件 / display index，层序（drawOrder 动画）固定，
  顶点阶段采样位置纹理要求 Shader Model 3.0 / ES 3.0；换装需求请走 `Hao2DRenderer` 或 `Hao2DUGUI`。
- **`.hao2d` 不是长期稳定格式**：格式版本随 Hao2D 升级（旧文件导入会报 `unsupported version` 并变成空资源），
  遇到就在对应的 `*_ske.json` 上重新 `Convert to .hao2d`；`Resources/haots/hao2d/` 里的 `.hao2d` / `.mat` 都是产物，
  真源在 `assets/hao2d/`。
- **Hao2D 只吃三种源格式**：Hao2DEditor 运行时导出（`*_ske.json` + `*_atlas.json` + 图集页）、Spine、DragonBones
  （按内容判别，不看扩展名）。Spine 由官方运行库**逐帧采样**，30fps / 60fps 两个入口结果不同，同一份资源别混用。
- **UGUI 的文本测量在 Unity 端是估算**：Web 用 canvas 真实测量，Unity 用兜底算法（CJK 全宽、拉丁 0.55em），
  会被文本撑开的节点请写死 `sizeDelta`，否则两端换行点、按钮宽度会有差异。
- **两套 UI 不共享坐标与布局**：`engine.ui` 与 `engine.ugui` 是两棵独立的树，各自的命中测试互不影响；
  同一块界面别混写（缩放与锚点口径不同，混排会错位）。
- **补间要自己 `attach(engine)`**：`EngineBase` 不自动创建 `TweenSystem`，忘了挂就完全不推进；
  补间只改数据（`Transform` / 声明式 UI 样式 / UGUI 属性），不驱动物理、骨骼动画或音频。

## 设计取舍

| 决策 | 原因 |
| --- | --- |
| Puerts 而不是 OneJS | 避免双 JS 运行时；Puerts 可直接驱动 UI Toolkit，一套运行时搞定逻辑与 UI |
| Web 用 Rapier WASM / Unity 用 PhysX | Web 端要可复现、可单测，单文件 wasm 最省事；Unity 端要全平台一份实现（iOS 无 JIT、无 WASM），PhysX 是唯一稳的选择。代价是两端数值不同，需要精确轨迹的玩法不要依赖物理 |
| 自研数学库 | 双端共享的数学层是行为一致的前提 |
| 规则抽成纯函数并单测 | 判定/数值不依赖渲染与物理实现，两端跑同一份断言 |
| 快照比较 + 只推变化 | 跨语言调用有编组开销，不能每帧逐属性推全量数据 |
| `SceneScope` 而不是 Unity Scene | 对象都是运行时创建的，Unity 场景里只有驱动与 UIDocument；实体作用域两端语义一致 |

## 移植检查清单

把一个新游戏从浏览器搬到 Unity 时按顺序过一遍：

1. `import` 里没有 `three`，也没有直接摸 `localStorage / sessionStorage / indexedDB`
   —— 由 `npm run lint` 拦截（必须用 `engine.storage`）；
2. 数学全用 `Vec3/Quat/Mat4`，不要出现 `THREE.Vector3`；
3. 需要落盘的东西全部走 `engine.storage` + `readJson/writeJson`；存档带 `version`，`restore()` 对每个字段做钳制；
4. UI 只用 `UIStyle` 支持过的属性：
   - 长内容用 `type: 'scroll'` + 卡片 `maxHeight: '100%'`（否则溢出会被居中的遮罩层顶出屏幕）；
   - 文本元素不要被压缩（容器 `flex-shrink: 1`、文本 `0`、按钮 `white-space: nowrap`）；
   - 样式简写 `paddingHorizontal/Vertical`、`marginHorizontal/Vertical` 两端都要实现
     （新增样式键时 `ui-dom.ts` 映射表与 C# 的 `ApplyStyleKey` 必须同时加）；
   - 显隐用节点 `visible`，**不要**在 `style` 里写 `display`（mount 时会被 `setVisible` 覆盖）；
   - 字体走共用 OTF + FontAsset，行高按上文归一化；
5. 资产走 `res://`：贴图/音频直接放 `Assets/HaoTS/Resources/haots/<类型>/`；
   **模型**由 `npm run build:unity` 复制成 `Resources/haots/models/<名字>.glb`（**单份**）：
   glTFast 把它导入成 GameObject 资产，网格/材质/骨骼动画都在里面，
   `Resources.Load<GameObject>` 与 Prefab 等价，动画片段还能直接 `LoadAll<AnimationClip>`。
   需要工程内可编辑的覆盖（换材质/加组件）时用 `--models=prefab`；没有 glTFast 时 `--models=obj`
   回退成静态 OBJ；CI 用 `--models=skip`。游戏里统一写 `res://models/x.gltf`，
   Unity 里用 `HaoTSGame/资产/检查模型导入` 确认 Load 得到；
6. `npm run build:unity` 出包 → `npm run verify:unity` 冒烟（含存档断言）；
7. 音效：先 `npm run assets` 生成并同步 `assets/audio/*.wav`，再用 `play('res://audio/...')`；
8. 在 Unity 里 `创建 Demo 场景` → 切换包 → Play，用 `HaoTSGame/运行双端自检` 对齐数值。

在 Unity 里跑某个游戏：`npm run build:unity` 出包并自动准备同名场景 → 打开工程 → Play
（Unity 正开着时 build 写 `Library/HaoTSSceneRequest.txt`，编辑器会自动建/校正场景）。
游戏可以把运行时状态收敛到一个 `debugState()` 里，两端字段一致，
便于做「同一帧、两套后端」的数值对照。
