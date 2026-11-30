# unity6-bridge（Unity 6 工程）

框架的原生端目标工程之一。用 Unity 打开本目录即可，C# 桥接、shader、UI Toolkit 资源都在
`Assets/HaoTS/` 下；`unity2022-bridge` 是它的副本（`npm run sync:unity` 同步）。

> 框架能力、Three.js → Unity 的移植要点、双端一致性坑都在根 [`README.md`](../README.md)，
> 本文件只写 Unity 工程自身的东西：依赖、版本、菜单、桥接层结构、排错。

## 1. 版本与依赖

| 项 | 值 |
| --- | --- |
| 编辑器 | **6000.6.7f1**（见 `ProjectSettings/ProjectVersion.txt`） |
| URP | `com.unity.render-pipelines.universal` **17.6.0** |
| Puerts core | `com.tencent.puerts.core` **3.0.3**，embedded 于 `Packages/core` |
| Puerts v8 | `com.tencent.puerts.v8` **3.0.3**，embedded 于 `Packages/v8`（全平台；iOS 为 jitless） |
| 物理 | **Unity 自带 PhysX**（全平台统一，与 JS 后端无关；Web 端才是 Rapier） |

- Puerts 以 `file:core` / `file:v8` 引用，**同一工程只启用一个后端**
  （`install-puerts.mjs` 会自动改 `Packages/manifest.json`）
- URP 版本取自 Unity 6000.6.7f1 自带的 `com.unity.template.urp-blank` 模板，保证与编辑器严格匹配
- `Packages/core` + `Packages/v8` 已加入 `.gitignore`，克隆后执行一次
  `npm run install:puerts`（全平台，iOS 无需另装）

> **如果你是从框架包解压出来的**：`Packages/core` + `Packages/v8`（约 260MB）已经随包内置，
> **不要**再跑 `npm run install:puerts`；只有升级 Puerts 版本时才需要。

### 后端怎么选

本项目全平台统一 **V8**（`com.tencent.puerts.v8`），不使用 QuickJS / Node.js。

| 平台 | 后端 | JIT | WebAssembly | 物理 |
| --- | --- | --- | --- | --- |
| 编辑器 / 桌面 | V8 | ✅ | ❌ | Unity PhysX |
| Android | V8 | ✅ | ❌ | Unity PhysX |
| **iOS** | **V8（jitless）** | ❌ | ❌ | Unity PhysX |

iOS 的 jitless 不是 C# 开关：Puerts 官方 V8 的 iOS 静态库在
`unity/native_src/Src/JSEngine.cpp` 用 `#if PLATFORM_IOS` 关闭 JIT，改用 Ignition 解释器执行
（运行时不分配可执行内存）。解释器与加密后的 JS 包都随 App 分发、不下载，
符合 App Store 对解释型代码的要求。只要装的是带 `Plugins/iOS` 的官方 V8 release 即可。

物理与后端无关：Unity 端**始终** PhysX，换后端不会改变手感与数值。
官方 V8 release 未启用 WebAssembly（`ReferenceError: WebAssembly is not defined`），
但 Unity 端不依赖 WASM，游戏代码也不应假设它存在。

`HaoTSDriver` 上的 **Backend** 字段只有 `Auto` / `V8` 两个选项，两者都按 V8 处理；
QuickJS / Node.js 后端已从工程移除（`Packages/nodejs`、`Packages/quickjs` 不再安装，
`manifest.json` 只引用 `com.tencent.puerts.core` + `com.tencent.puerts.v8`）。

### 为什么从 release 下载而不是源码仓库

`Tencent/puerts` 的 GitHub 源码里，`upms/*/Plugins/` **只有 `.meta` 占位文件**，
真正的 `*.bundle` / `*.dll` / `*.so` 是构建产物，不托管在仓库中。
所以只能用 release 的 `PuerTS_Core_x.y.z.tar.gz` / `PuerTS_V8_x.y.z.tar.gz`。

```bash
npm run setup:unity                              # 安装 core + V8（3.0.3）并打包 JS
npm run install:puerts                           # 只装 Packages/core + Packages/v8（全平台）
npm run install:puerts:ios                       # 等价别名，iOS 不需要换后端
node tools/install-puerts.mjs --version 3.0.4    # 指定其他版本
node tools/install-puerts.mjs --force            # 强制重装
node tools/install-puerts.mjs --backend v8       # 显式指定（默认即 v8）
```

## 2. URP 渲染管线

| 文件 | 作用 |
| --- | --- |
| `Assets/Settings/PC_RPAsset.asset` | URP 管线资产（Metallic/Roughness PBR、阴影 50m） |
| `Assets/Settings/PC_Renderer.asset` | Forward 渲染器数据（另有 `Mobile_RPAsset` / `Mobile_Renderer`） |
| `Assets/Settings/DefaultVolumeProfile.asset` | 模板自带的默认 Volume；`HaoTSUrpSetup` 会检查它是否带脏的后处理，找不到干净 profile 时在 `Assets/HaoTS/Settings/HaoTS_VolumeProfile.asset` 生成一个 |
| `Assets/HaoTS/Editor/HaoTSUrpSetup.cs` | 一键配置 / 自动配置（按类型找资产，不写死路径） |

- 菜单 **HaoTSGame/配置 URP 渲染管线**：写入 `GraphicsSettings.defaultRenderPipeline`
  与全部质量等级的 `customRenderPipeline`，并把附加光调到 **Per Pixel**（否则点光源在低模大平面上几乎不可见）
- 首次加载时若尚未配置管线，会自动执行一次（幂等）
- 桥接层不直接引用 URP 程序集，只用 `RenderPipelineAsset`，换成内置管线也能编译
- 材质：`SetMeshColor` 同时写 `_BaseColor`（URP）与 `_Color`（内置管线），`_Smoothness`/`_Metallic` 同理
- 自定义 shader：`Assets/HaoTS/Shaders/HaoTSStandard.shader`（对齐 three 的 `MeshStandardMaterial`）、
  `HaoTSUnlit.shader`（光晕/光柱/精灵）

## 3. 生成 JS 包

```bash
npm run build:unity                              # 两个工程各出一份（默认压缩 + 加密）
npm run build:unity -- --project unity6-bridge   # 只出本工程
npm run build:unity -- --no-encrypt              # 出明文 .js（调试用）
npm run build:unity -- --no-minify               # 不压缩（排查混淆问题）
```

> 框架包里只有一个 Unity 工程，「两个工程各出一份」自然只会出一份，`--project` 可以省略。

产物（默认走 `asset` 路线，四种模式的区别见 §10「模型：默认单份，直接吃 glb」）：

| 文件 | 说明 |
| --- | --- |
| `Assets/HaoTS/Resources/haots/models/<名字>.glb` | **默认**：单份源模型，glTFast 导入成 GameObject 资产（网格 / 材质 / 蒙皮 / 动画片段都在里面） |
| `Assets/HaoTS/Resources/haots/models/<名字>.prefab` + `models/src/<名字>.glb` | `--models=prefab` 路线的可编辑 Prefab 与源副本 |
| `Assets/HaoTS/Resources/haots/models/<名字>.obj` | `--models=obj` 回退：静态模型，丢蒙皮 / 动画 |
| `Assets/HaoTS/Resources/haots/<包名>.bytes` | JS 包本体（TextAsset，`Resources.Load` 同步读；默认加密，`--no-encrypt` 时为明文） |

**格式**：`[16 字节 IV][AES-128-CBC 密文][32 字节 HMAC-SHA256]`，HMAC 覆盖 `IV + 密文`。
运行时先校验 HMAC 再解密，明文只在内存里存在，不落盘。

**密钥**：唯一真源是 `Assets/HaoTS/Scripts/HaoTSBundleKey.cs`（4 段十六进制分片 + 异或掩码），
`tools/bundle-key.mjs` 解析同一份文件做加密，所以换密钥只改这一个文件。
密钥在客户端，只能提高逆向门槛，不是安全边界。

**读取方式**：只有一条路径 —— `HaoTSBundle.TryLoadTextAsset` 用 `Resources.Load<TextAsset>`
同步读 `Resources/haots/<包名>.bytes`（`HaoTSDriver.bundleFileName` 只填包名，扩展名固定 `.bytes`）。

- 同步、无协程、无 I/O 等待，编辑器 / Android / iOS 行为完全一致
- 产物随资源打进包体，不经过 `StreamingAssets`，真机上不存在「apk 内路径读不到」的问题
- 日志里会写 `[HaoTS] JS 包来源: TextAsset（Resources/haots/<包名>.bytes）`

明文副本会写到仓库根的 `.cache/unity-bundles/`（gitignore），仅供 `verify:unity` 冒烟测试。

菜单 **HaoTSGame/场景/切换 JS 包…** 等价于改 `HaoTSDriver` 上的 **Bundle File Name**
（仍填 `.js`，存在 `.js.bin` 时自动优先读加密包）。

## 4. 场景搭建

菜单 **HaoTSGame/场景/创建 Demo 场景** 会自动生成：

| 生成物 | 说明 |
| --- | --- |
| `Assets/HaoTS/Scenes/HaoTSDemo.unity` | 含 `HaoTSDriver` + `UIDocument` 的场景，并加入 Build Settings |
| `Assets/HaoTS/UI Toolkit/HaoTSPanelSettings.asset` | PanelSettings（新建时按设计分辨率标准 **1080×1920 + `Screen Match Mode = Expand`**，序列化值 `m_ScreenMatchMode: 2`；已存在的资产保留它自己的设计稿尺寸） |
| `Assets/HaoTS/UI Toolkit/UnityDefaultRuntimeTheme.tss` | UI Toolkit 默认运行时主题 |
| `Assets/HaoTS/Resources/haots/fonts/* SDF.asset` | 由 OTF 生成的 FontAsset（域重载时自动补齐） |

手动搭建：

1. 新建场景，空 GameObject 挂 `HaoTSDriver`（`Assets/HaoTS/Scripts/HaoTSDriver.cs`）
2. 创建 UI：`GameObject > UI > UI Toolkit > UI Document`（需要 PanelSettings 资源）
3. 可选：删掉场景里的 Main Camera（游戏自己创建相机）
4. Play

`HaoTSDriver` 在 `Start()` 的下一帧才启动 JS（Unity 的顺序是「所有 Awake → 所有 OnEnable」，
在 Awake 里建 UI 会丢节点）。一个场景只能有一份驱动，重复的会被自动销毁。

## 5. 菜单与自检

| 菜单 | 作用 |
| --- | --- |
| `HaoTSGame/场景/创建 Demo 场景` | 生成可 Play 的场景（`HaoTSDriver` + `UIDocument` + PanelSettings） |
| `HaoTSGame/场景/修复 UIDocument（生成 PanelSettings）` | 资产丢失时重建 PanelSettings 并写回场景 |
| `HaoTSGame/场景/切换包为 Demo` | 把 Driver 的包名指向 `Demo` |
| `HaoTSGame/场景/切换 JS 包…` | 从 `Resources/haots/*.bytes` 里挑一个包 |
| `HaoTSGame/资产/Hao2D 转换运行时数据` | 把 `Resources/haots/hao2d/` 的 `*_ske.json` 批量转 `.hao2d` 并删中间 JSON（= `npm run hao2d:convert`） |
| `HaoTSGame/资产/配置贴图导入设置` | 按命名约定（`*_n` / `*_orm` / `*_ao` / `*_rough` / `*_metal` / `*_mask`）批量修正导入设置 |
| `HaoTSGame/资产/重导图集纹理（关闭 Mipmap）` | 图集页纹理按「无 mipmap / 不压缩」重导 |
| `HaoTSGame/资产/安装 glTFast` / `安装 glTF 解码器（Draco / meshopt / KTX2）` | 模型依赖（`npm run models:install` / `models:codecs` 的编辑器入口） |
| `HaoTSGame/资产/导入 glTF 为 Prefab` / `检查模型导入` | 逐个 `Resources.Load` 打印顶点数 / 蒙皮 / 骨骼 / 动画片段（模型显示不出来先看这里） |
| `HaoTSGame/资源/生成 UI 字体资产（FontAsset SDF）` | 重新生成 FontAsset |
| `HaoTSGame/UI/应用标准设计分辨率（1080×1920 Expand）` | 把现有 PanelSettings 改到标准设计分辨率 |
| `HaoTSGame/配置 URP 渲染管线` | 重设管线 / 附加光模式 / shader Always Included 名单 |
| `HaoTSGame/自检/运行双端自检` | 加载指定包跑 120 帧，验证 Puerts + 物理 + UI + 存档（异步读包，结果出来后弹窗） |
| `HaoTSGame/诊断/双端一致性诊断` | 打印相机基向量、环境光模式与 SH 常数、灯光方向强度、指针坐标 |
| `HaoTSGame/诊断/检查所有对象颜色` | 把材质实际拿到的 `_BaseColor` 倒推回十六进制 |
| `HaoTSGame/诊断/自动采集调试图` | 导出 albedo / diffuseColor / 环境光 / 主光 / PBR 参数 / 常量基准 |
| `HaoTSGame/诊断/截取当前画面` | 导出 Game 视图原图，用于和 Web 端逐格比对 |
| `HaoTSGame/诊断/打印 UI 文本度量` | Play 中打印每个文本节点的行盒/字号/ratio |
| `HaoTSGame/诊断/物理自检` | Play 中打印物理实现、刚体数量、向下射线命中情况 |
| `HaoTSGame/诊断/调试着色模式 +1` | 切换到下一个调试着色模式（PBR 通道分离用） |
| `HaoTSGame/诊断/打开诊断目录` | 打开 `persistentDataPath/HaoTSDiag`（物理对齐导出的 json 在这里） |
| `HaoTSGame/移动端/打包前自检` | 一条命令查完：目标平台 / IL2CPP / ARM64 / 后端包与平台匹配 / link.xml / 静态绑定 / JS 包 / shader / 字体 |
| `HaoTSGame/移动端/生成 Puerts 静态绑定` | 生成 `Assets/HaoTS/Generated`（wrap + RegisterInfo），出 IL2CPP 包前建议跑一次 |
| `HaoTSGame/移动端/iOS 使用非豁免加密（需 ERN）` | 切换 `ITSAppUsesNonExemptEncryption`（默认按豁免写 `false`） |
| `Assets/Hao2D/Convert to .hao2d (30fps / 60fps)` | 手动转换选中的骨骼 JSON（**不删**中间 JSON） |
| `Assets/Hao2D/Create Hao2DRenderer` / `Create Hao2DUGUI` / `Create Hao2DGpu` | 从 `.hao2d` 一键创建对应渲染对象 |
| `Assets/Hao2D/生成 / 更新并列材质` | 重建 `.hao2d` 的并列材质（`<图集页>_0_Hao2D.mat`） |
| `Assets/Hao2D/GPU Instancing/烘焙 GPU 资产…` | 烘焙顶点动画给 `Hao2DGpu` 用 |
| `Tools/DBHelper/保存数据` / `读取数据文件` / `打开数据库目录` / `清除数据` | IBoxDB 存档导出 / 查看 / 清档（清档前先退出 Play） |
| `Tools/Hao2D/Spine 官方库采样对比` | 用 Spine 官方运行库做逐帧对比 |

命令行（需先关闭编辑器）：

```bash
Unity -batchmode -projectPath "$PWD/unity6-bridge" \
  -executeMethod HaoTS.Editor.HaoTSAutoCheck.RunBatch -logFile -
```

> **不要加 `-quit`**：自检改成异步读包后，`RunBatch` 会立即返回，
> 由 `HaoTSEditorPump` 驱动协程，自检结束后代码自己 `EditorApplication.Exit(code)`。
> 加了 `-quit` 会在包还没读完时直接退出。

## 6. 桥接层结构

| 文件 | 职责 |
| --- | --- |
| `HaoTSBridge.cs` | 实体 ↔ GameObject 映射、transform 同步、输入、资源、音频、灯光、相机、合批几何 |
| `HaoTSUIBridge.cs` | 声明式 UI ↔ UI Toolkit（`VisualElement` / `IStyle`），含样式解析与布局自检 |
| `HaoTSUGUIBridge.cs` | UGUI 复刻 ↔ `UnityEngine.UI`（Canvas / RectTransform / Image / Text / ScrollRect…），每帧 diff 下发 |
| `HaoTSAnimation.cs` | 3D 骨骼动画 ↔ `PlayableGraph` + `AnimationClip`（零 AnimatorController，片段从模型资产取） |
| `HaoTSHao2D.cs` | 2D 骨骼动画 ↔ `Hao2DRenderer`（离散命令 drain、帧事件回调） |
| `HaoTSPhysics.cs` | 无 WebAssembly 时的物理回退：PhysX 刚体/碰撞体、批量位姿读取、射线（`partial class HaoTSBridge`） |
| `HaoTSStorage.cs` | 本地存储 ↔ `DBHelper`（IBoxDB） |
| `HaoTSDriver.cs` | 读包（`HaoTSBundle.TryLoadTextAsset`，`Resources.Load` 同步）→ 初始化 Puerts → 每帧 `Tick()` + `HaoTSFrame(dt)` |
| `HaoTSBackendFactory.cs` | 反射创建 V8 后端（全平台唯一；iOS jitless 由原生库保证） |
| `HaoTSBundleKey.cs` | 包读取（`HaoTSBundle.TryLoadTextAsset`）+ 密钥 + HMAC/AES 解密 |
| `HaoTSRenderExtras.cs` | 线段（`MeshTopology.Lines/LineStrip`）与实例化绘制（`DrawMeshInstanced`，每帧由 Driver 驱动 `TickInstances()`） |
| `HaoTSEnvironment.cs` | 环境贴图 / IBL：等距柱状 → Cubemap（`customReflectionTexture`）+ 半球环境光（近似 PMREM） |
| `HaoTSDiagnostics.cs` | 诊断数据落盘到 `persistentDataPath/HaoTSDiag/`（物理对齐、诊断菜单导出的 json） |
| `HaoTSObjectQuery.cs` | 编辑器/运行时共用的对象查找工具 |
| `link.xml` | IL2CPP 保留清单（防止桥接成员被裁剪，iOS/Android IL2CPP 必需） |
| `Editor/HaoTSUrpSetup.cs` | URP 管线与附加光配置 |
| `Editor/HaoTSFontAssets.cs` | OTF → FontAsset（SDF）生成与行高归一化 |
| `Editor/HaoTSDemoScene.cs` | Demo 场景 / PanelSettings / UIDocument 修复 |
| `Editor/HaoTSAutoCheck.cs`、`Editor/HaoTSDiag.cs`、`Editor/HaoTSMobileCheck.cs`、`Editor/HaoTSModelCheck.cs` | 双端自检 / 诊断导出 / 打包前自检 / 模型检查 |
| `Editor/HaoTSEditorPump.cs` | 用 `EditorApplication.update` 驱动协程（自检读包是异步的） |

关键实现细节：

- **根节点 + Visual 子节点**：实体根节点承接 Transform（由 TS 驱动），网格挂在 `Visual` 子节点上，
  「模型尺寸」与「实体缩放」互不干扰。
- **相机朝向补偿**：框架约定 `-Z` 为前方，Unity 相机前方是 `+Z`，桥接层对带 `Camera` 的对象追加 180° 偏航。
- **平行光方向**：TS 端把光源放在实体本地 `+Z`，光线沿实体 `-Z` 射出，与 three 的 DirectionalLight 对齐。
- **UI 点击**：C# `Button.clicked` → 入队 → `HaoTSDriver` 帧首 `FlushUiClicks()` → JS `HaoTSOnUIClick(id)`。
  延迟一帧是为了避免在 UI Toolkit 事件派发过程中销毁整棵树（回调里常常会重建 UI）。
- **UI 字体**：只写在根节点上让子节点继承；`fontWeight >= 600` 换 FontAsset Bold 并置 `unityFontStyleAndWeight = Normal`。
- **UI 尺寸语义**：UI Toolkit 是 border-box，桥接层记录每个节点的 `width/height` 规格来模拟 CSS 的 content-box；
  这份缓存按节点 id 存，`UIClear()` 时必须一起清空。
- **UI Toolkit 限制**：`border*Width` 是 `StyleFloat`（不是 `StyleLength`），桥接层做了换算。
- **UGUI 复刻**：`engine.ugui` → `HaoTSUGUIBridge.cs`。布局与状态机（`RectTransform` 锚点 / LayoutGroup /
  `EventSystem` 命中测试）全在 `@haots/core` 的 `ugui/` 里算，C# 只把每帧 diff 应用到 `UnityEngine.UI`；
  文本测量在 TS 侧（Unity 端是兜底估算），会撑开的节点要写死 `sizeDelta`。
- **2D 骨骼**：`Hao2dAnimation` → `HaoTSHao2D.cs` → `Hao2DRenderer`。播放控制是离散命令（版本号变化才 drain），
  帧事件由 C# 回调一次，「非循环播完」用空串事件名；三条渲染路径互相独立，见 §8。
- **3D 骨骼**：`Animation` → `HaoTSAnimation.cs` → `PlayableGraph`，零 AnimatorController，片段从模型资产的
  `Resources.LoadAll<AnimationClip>` 取（路径见 §10「骨骼动画」）。

## 7. 资产

- 音频 / 贴图 / 字体 / 环境图：管线原样复制进 `Resources/haots/`，桥接层用 `ToResourcePath()` 统一解析
  （`res://audio/beep.wav` → `haots/audio/beep`）
- 图集与九宫格：`npm run assets` 额外产出 `Resources/haots/atlas.bytes` + `Resources/haots/atlas/*.png` 与
  `slices.bytes`，`Image` / `Texture` 按 `res://` 路径自动查表（游戏代码不传参）；图集页纹理导入时关 Mipmap 与压缩
- 模型：`npm run build:unity` 把**单份** `.glb` 放进 `Resources/haots/models/`，glTFast 导入成 GameObject 资产；
  要在工程内做覆盖（换材质 / 加组件）才用 `npm run models:prefab`，此时路径由 `assets/manifest.json` 的 `unity` 字段决定
- Hao2D：`assets/hao2d/` 经 `npm run assets` 复制到 `Resources/haots/hao2d/`，再由 `npm run hao2d:convert`
  转成 `.hao2d`（见 §8）
- 执行 `npm run assets` 会同步并校验，缺失 Prefab / 图集页时给出提示

## 8. Hao2D（2D 骨骼动画）

`Assets/Hao2D/` 是随工程分发的 Hao2D 运行库（60 个 cs + 自带 `README.md`），与 `Assets/HaoTS/` 的桥接层配合：

| 层 | 位置 |
| --- | --- |
| 数据 | `Resources/haots/hao2d/<项目名>/<骨架名>.hao2d` + 图集页 `<图集页>.png` + 并列材质 `<图集页>_0_Hao2D.mat` |
| TS 组件 | `@haots/core` 的 `Hao2dAnimation`，路径写 `res://hao2d/<项目名>/<骨架名>` |
| 桥接 | `Scripts/HaoTSHao2D.cs`：`Hao2DCreate / Play / CrossFade / SetPaused / Seek / SetSkin / SetSlot* / Clear` |
| 渲染 | `Hao2DRenderer`（世界空间 Mesh，TS 走这条）/ `Hao2DUGUI`（画在 UGUI Canvas 里）/ `Hao2DGpu`（烘焙 + Instanced） |

数据流：

```
Hao2DEditor「导出运行时」（⌘E）
  → assets/hao2d/<项目名>/                 （真源：*_ske.json + *_atlas.json + 图集页 png）
  → npm run assets                         （复制到 Resources/haots/hao2d/）
  → npm run hao2d:convert / 菜单 HaoTSGame/资产/Hao2D 转换运行时数据
  → <骨架>.hao2d + <图集页>_0_Hao2D.mat    （中间 JSON 被删）
```

要点：

- `.hao2d` 与 `.mat` 都是**可重建产物**：真源在 `assets/hao2d/`，重跑上面两步即可恢复；
  `npm run assets` 覆盖复制时**保留**已生成的 `.hao2d` / `.mat`，只清理源里已删除的 png/json；
- 转换时图集页纹理会被重导成「无 mipmap / 不压缩 / Clamp / max 4096」，4096 图集不会被静默缩半；
  手动菜单 `Assets/Hao2D/Convert to .hao2d` **不删**中间 JSON，适合排查；
- `.hao2d` 不做向后兼容：旧版本导出的文件会报 `unsupported version` 并变成空资源，重新转换即可；
- TS 侧只驱动 `Hao2DRenderer`；`Hao2DUGUI` / `Hao2DGpu` 要在 Unity 内直接挂组件
  （`Assets/Hao2D/Create Hao2DUGUI` / `Create Hao2DGpu` 菜单），GPU 路径不支持运行期换皮肤 / 换装 / display index；
- 播放控制是**离散命令**：TS 攒队列，桥接层按版本号 `drainPending()` 后逐条下发，不逐帧过桥；
  帧事件由 C# 回调一次，「非循环播完」用空串事件名表达；
- **挂载位置**：`Hao2DRenderer` 挂在实体的 `Visual` 子节点（和网格 / 模型 / 精灵一样是几何宿主），
  根节点只承载 TS 同步过来的 Transform —— 这样 `SetMeshVisible` / `SetMeshColor` / 公告牌 等按 `Visual`
  查找的逻辑对 Hao2D 实体同样有效（Hierarchy 里看到的是 `Haots_<id> → Visual (Hao2DRenderer)`）；
- 骨骼数据结构（骨骼 / 插槽 / 动画 / 物理约束）都在 `.hao2d` 里，Unity 侧不需要 SkinnedMeshRenderer 那套资产。

三条路径的取舍、Inspector 字段、挂点、常见问题见 [`Assets/Hao2D/README.md`](Assets/Hao2D/README.md)。

## 9. 本地存储（C# 侧）

`Assets/HaoTS/Scripts/HaoTSStorage.cs`（`partial class HaoTSBridge`）把 TS 的 `IStorage` 接到 `DBHelper`：

- 只用 `StringObj` 表；键由 TS 拼成 `haots/xxx` 后原样存；
- 所有键统一 `TAG = 77`，`StorageClear()` 用 `DeleteTag(77, 's')` 批量删，不碰业务方的数据；
- `DBHelper` 的 `#define Encrypt` 开着，落盘内容为 DES 加密（IBoxDB 工具里是密文，正常）；
- 读写全部 `try/catch`，失败只 `LogWarning` 一次并返回空值（WebGL / dll 缺失时不致崩）；
- 跨语言不传 `null`：`StorageGet` 用空字符串表示「不存在」。

前置条件：工程里必须有 `Assets/GameKit/DB/DBHelper.cs` 与 `Assets/Plugins/iBoxDB.NET2.dll`。

运维菜单：`Tools/DBHelper/打开数据库目录`、`保存数据`（导出 JSON）、`清除数据`
（**先退出 Play 模式**，且不要热删 `db1.box`）。

## 10. 移动端打包（Android / iOS）

### 第 0 步：先跑自检

菜单 **`HaoTSGame/移动端/打包前自检`**，它会逐项检查并给出 ✅/⚠️/❌：

- 目标平台、Scripting Backend（必须 IL2CPP）、Android 是否勾了 ARM64、iOS 是否 Device SDK
- `Packages/v8` 是否安装、反射能否拿到 `Puerts.BackendV8`；iOS 额外检查 `Plugins/iOS`（jitless 静态库）
- 反射能否创建出 `Puerts.Backend*`（拿不到 = 真机必然起不来）
- `Assets/HaoTS/link.xml`、`Assets/HaoTS/Generated`（静态绑定）、`Resources/haots` 里的 JS 包
- 自定义 shader 是否都在 Always Included Shaders、SDF 字体资产源字体引用是否有效
- **仅 iOS**：Bundle ID 是否还是模板值、最低部署目标、Unity Analytics 开关、出口管制提醒

出包时两个钩子会自动兜底，都不用手动跑：

| 钩子 | 时机 | 做什么 |
| --- | --- | --- |
| `HaoTSBuildGuard`（`IPreprocessBuildWithReport`） | Android/iOS 构建前 | 补 shader 名单、修字体资产引用，校验不过直接中止构建 |
| `HaoTSIosPostprocess`（`IPostprocessBuildWithReport`） | iOS 生成 Xcode 工程后 | 写 `ITSAppUsesNonExemptEncryption`、按需生成并注册 `PrivacyInfo.xcprivacy`、提示多余的 `NS*UsageDescription` |

**出口管制是合规判断**：框架用 AES-128-CBC 加密自有 JS 包，默认按「豁免」写 `false`；若不适用，
点菜单 **`HaoTSGame/移动端/iOS 使用非豁免加密（需 ERN）`** 切换后重新出包，并在 App Store Connect
提供 ERN、如实回答问卷。

**静态绑定**：菜单 `HaoTSGame/移动端/生成 Puerts 静态绑定`（等价于 `Tools/PuerTS/Generate C# Static Wrappers`）。
不生成也能跑（反射模式），但每次跨语言调用都要反射 + 装箱，UI 密集时在手机上明显掉帧。
产物在 `Assets/HaoTS/Generated`，建议入库。

### 通用

| 项 | 要求 |
| --- | --- |
| Scripting Backend | **IL2CPP**（iOS 强制；Android 建议 arm64-v8a） |
| 包读取 | 已统一为 `Resources.Load<TextAsset>`（`Resources/haots/*.bytes`），无 StreamingAssets 依赖 |
| 裁剪 | `Assets/HaoTS/link.xml` 已保留 `Assembly-CSharp`、Puerts 后端、UIElements/Physics 模块 |
| 启动 | `HaoTSDriver` 会打印 `[HaoTS] JS 后端: …（WebAssembly: 有/无 → …）`，先看这一行 |

### 模型：默认单份，直接吃 glb

| 路线 | 命令 | Unity 里是什么 | 依赖 | 份数 |
| --- | --- | --- | --- | --- |
| **asset**（默认） | `npm run build:unity` | `Resources/haots/models/<名字>.glb`，glTFast 导入成 **GameObject 资产** | 只要工程装了 glTFast（导入器） | **1 份** |
| **prefab** | `--models=prefab` | 另存的 `<名字>.prefab` + `src/<名字>.glb`（取动画片段用） | 还要能跑 Unity batchmode | 2 份 |
| **obj** | `--models=obj` | `<名字>.obj` | 无（Unity 内置导入器），丢蒙皮/动画 | 1 份 |
| **skip** | `--models=skip` | 不处理（CI 用） | 无 | — |

默认走 `asset`：`Resources.Load<GameObject>("haots/models/<名字>")` 对「导入的 glb」和「另存的 Prefab」
**完全等价**，而 glb 自己就带着网格/材质/**动画片段**（子资产）——没必要再存一份 Prefab 和一份源模型副本。

构建是**增量**的：glb 不比源文件旧就整段跳过；`asset` 模式**完全不启动 Unity**（几十毫秒），
产物在下次打开工程时由 glTFast 自动导入。

什么时候才需要 `--models=prefab`：想给模型做工程内的覆盖（换材质、加组件、调 LOD），
Prefab 是可编辑资产，导入的 glb 不是。代价是模型两份（Prefab 只存层级引用，主要是 `src` 那份副本占空间）。

没装 glTFast 时 `.glb` 在 Unity 里不会被导入成 GameObject（`Resources.Load` 拿不到，只打警告）；
用 `npm run models:install` 装一次即可，版本固定 **6.18.0**（与两个工程的 `Packages/manifest.json` 一致）：

> 不要升到 6.14.x —— 它在 batchmode 下导入带骨骼的 glb 会崩
> （`SortAndNormalizeBoneWeightsJob ... You must call JobHandle.Complete()`）。

### 模型体检 + 压缩格式

`npm run build:unity` 会先跑 **`npm run models:lint`**，有问题直接中止（`--models=skip` 可跳过）：

| 检查 | 级别 |
| --- | --- |
| 同名冲突（`x.glb` 与 `x.gltf` 争同一个 Resources 路径） | ❌ |
| **Draco / meshopt / KTX2 压缩**但工程没装解码器（Unity 端会导入失败，表现是「模型凭空消失」） | ❌ |
| `.gltf` 的外部 `.bin` / 贴图缺失 | ❌ |
| 体积 > 32MB | ❌ |
| 体积 > 8MB、有贴图材质但缺 `TEXCOORD_0`、缺 `NORMAL` | ⚠️ |

同时打印概览（网格/图元/顶点/骨骼/动画片段名），拿着别人的模型先跑一遍就知道能不能用。

**压缩格式支持**：Draco / meshopt / KTX2 需要额外解码器包，一条命令装（每工程一次）：

```bash
npm run models:codecs      # = HaoTS.Editor.HaoTSGltfSetup.AddCodecsBatch
```

菜单里也有：`HaoTSGame/资产/安装 glTF 解码器（Draco / meshopt / KTX2）`。
不装也能用 —— 只是遇到压缩模型时 `models:lint` 会报错并给出这条命令。

**glTFast 固定 6.18.0**（两个工程的 `Packages/manifest.json` 已写死）。踩过的坑：

- 6.0.0～6.14.1 的 versionDefines 只认老的 `com.atteneder.draco`（已从 npm 下架），
  所以装了官方的 `com.unity.cloud.draco` 也**不激活** Draco 支持，模型导入失败；
- 6.15+ 才改认 `com.unity.cloud.draco`（`DRACO_IS_INSTALLED` / `DRACO_IS_RECENT`）；
- 6.14.x 在 batchmode 下导入带骨骼的 glb 会崩（`SortAndNormalizeBoneWeightsJob` 未 Complete），
  影响 `--models=prefab` 模式；6.18.0 实测两类模型都正常。

解码器组合（与 6.18.0 的 `#error` 门槛对齐 —— 低于 RECENT 版本会直接编译失败）：
`com.unity.cloud.draco@5.4.3` + `com.unity.cloud.ktx@3.6.3` + `com.unity.meshopt.decompress@0.2.0-exp.1`
（draco ≥5.4.0 / ktx ≥3.6.0 / meshopt ≥0.2.0-exp.1，且都兼容 2022.3 与 6000）。

已实测（Unity 2022.3.62f3）：

```
✅ triangle.prefab（3 顶点）
✅ robot-sample.prefab（4364 顶点，蒙皮网格 7 个 / 2850 顶点 / 43 骨骼，有 Animator，动画片段 14 条）
```

Unity 里 `HaoTSGame/资产/检查模型导入`（batchmode: `HaoTS.Editor.HaoTSModelCheck.CheckBatch`）实测：

```
✅ robot-sample → Resources.Load 成功（64 静态顶点，蒙皮 7 个 / 2850 顶点 / 43 骨骼，
   Animator ✓，可加载动画片段 14 条，材质 Shader Graphs/glTF-pbrMetallicRoughness）
```

最后一项「可加载动画片段」就是运行时 `HaoTSAnimation.FindClip` 走的那条路，
它通过说明**蒙皮与动画确实保住了**，而不只是「有个 Prefab」。

**测试资产**：建议在 `assets/models/` 放一个 CC0 的蒙皮样例
（如 three.js 示例的机器人：多套蒙皮、几十个关节、十余条动画），
专门用来验证「蒙皮 + 动画」这条链路 —— 框架包不含它，随示例仓库提供。

| | OBJ 路线 | Prefab 路线 |
| --- | --- | --- |
| 静态网格 | ✅ | ✅ |
| **骨骼蒙皮** | ❌ 丢弃 JOINTS/WEIGHTS，只剩绑定姿势 | ✅ `SkinnedMeshRenderer` + 骨骼层级 |
| **动画片段** | ❌ 无 | ✅ 作为子资产随模型导入，Prefab 引用 |
| 材质 | 基础色 | PBR（metallic/roughness/贴图） |

### 骨骼动画

框架层已经能用（`@haots/core` 的 `Animation` 组件），两端各自实现：

```ts
const robot = scene.createEntity('robot');
robot.addComponent(new MeshRenderer({ asset: 'res://models/<机器人样例>.glb' }));
const anim = robot.addComponent(new Animation({ clip: 'Running', loop: true, speed: 1 }));

anim.play('Wave', { loop: false });   // 换片段
anim.stop();                          // 暂停在当前帧
anim.setSpeed(1.5);
```

| | Web（three） | Unity |
| --- | --- | --- |
| 载体 | `THREE.AnimationMixer` | `PlayableGraph` + `AnimationClipPlayable` |
| 片段来源 | `GLTFLoader` 返回的 `gltf.animations` | 先 `Resources.LoadAll<AnimationClip>("haots/models/<模型名>")`（默认单份 glb），取不到再试 `haots/models/src/<模型名>`（Prefab 路线的源副本） |
| 循环/暂停/变速 | `AnimationAction` | 自己按 dt 推进 `SetTime`（与 Web 同算法） |
| 前提 | 模型 `.glb` 放在 `assets/models/` | 模型已由 `build:unity` 复制进 `Resources/haots/models/`（默认单份 glb；`--models=prefab` 时另有 `src/` 副本） |

**为什么 Unity 要用 Playables**：片段来自运行时导入的 glTF，而 `AnimatorController` 是编辑器资产 ——
要么为每个模型预生成 controller（片段一变就得重生成），要么直接播 `AnimationClip`。选后者：零资产、片段任意。

**为什么要往 Resources 复制一份源模型**：glTFast 把动画作为**源模型资产**的子资产，
运行时只有 `Resources` 下的资产能按路径 `LoadAll`。`models:prefab` 会自动把 `.glb` 复制到
`Resources/haots/models/src/`（`.gltf` + 外部 `.bin` 暂不支持，会打警告）。

**代价**：模型在包里存两份（Prefab + 源 glb）。动画模型建议控制在几 MB 内；
不需要动画的模型可以只留 Prefab（把 `src` 下的副本删掉）。

> 蒙皮模型在 Unity 里**没有 MeshFilter**（用 `SkinnedMeshRenderer`），
> 所以「按顶点数判断导入是否成功」会误报 0 —— `HaoTSGltfImport` 与
> `HaoTSGame/资产/检查模型导入` 现在会把静态顶点 / 蒙皮网格数 / 骨骼数 / 动画片段数分开报。

首次用 Prefab 路线：

```bash
npm run models:install          # 装 glTFast（自动跳过本机没装对应版本 Unity 的工程）
npm run models:prefab           # 源模型 → Resources/haots/models/<名字>.prefab
```

两个前置条件（脚本会提前检查并给出明确原因）：

1. **该工程的 Unity 必须已关闭** —— 编辑器开着时 batchmode 会直接失败（`Temp/UnityLockfile`）；
2. **本机要有工程对应那一代 Unity** —— 例如 `unity6-bridge` 是 6000.6.7f1，
   只有 2022 的机器上会被自动跳过（用 2022 打开 6000 工程会触发降级，脚本拒绝这么做）。

Unity 里「导入 glTF 为 Prefab」菜单与 `HaoTS.Editor.HaoTSGltfImport.ImportBatch` 是同一段逻辑，
菜单适合单工程手动跑，batchmode 适合接到构建流程里。

### Android

1. `npm run install:puerts`（core + V8，含 `arm64-v8a` / `armeabi-v7a` 的 `.so`）
2. `npm run build:unity`
3. Build Settings → Android → **ARM64**（x86 模拟器没有原生库，跑不了）
4. 真机首启看日志：`JS 后端: V8（WebAssembly: 无）` + `物理: Unity PhysX（全平台统一…）`

### iOS

1. `npm run install:puerts`（或等价别名 `npm run install:puerts:ios`）：装的是同一个
   `Packages/v8`，manifest 为 `com.tencent.puerts.v8: file:v8`；确认 `Plugins/iOS` 存在
   （官方 V8 release 的 iOS 静态库即 jitless 版本，无需换后端）
2. `npm run build:unity`
3. Build Settings → iOS → **IL2CPP**、目标架构 ARM64、最低 iOS 版本按 Xcode 默认即可
4. 出包后真机首启，日志应为：
   ```
   [HaoTS] JS 后端: V8（WebAssembly: 无）
   [HaoTS] iOS: V8 jitless（Puerts 原生库 PLATFORM_IOS 分支关闭 JIT，解释器与脚本均随包）
   [HaoTS] 物理: Unity PhysX（全平台统一；与 Web 端 Rapier 数值不同）
   ```

**物理**：Unity 端一律 PhysX（编辑器 / Android / iOS 同一套实现），与 Web 端的 Rapier 接口一致但数值不同。
游戏可以读 `engine.physics.kind`（`'unity-physics'`）或 `scene.capabilities.nativePhysics` 做分支。

`HaoTSDriver` 在 `Awake` 里把 `Time.fixedDeltaTime` 设成 **1/60**，与 Rapier 的固定步长对齐
（PhysX 只在 `FixedUpdate` 推进，默认 0.02s 会让同一段模拟少 17% 的步数）。
两端的数值差异用量化工具测（物理对齐实验台：`physics:baseline` → Unity 导出 → `physics:compare`，随示例仓库提供）。

### 真机验证清单

- [ ] 启动无 `找不到 JS 包` / `WebAssembly is not defined` 报错
- [ ] 3D 画面正常（不是黑屏 / 不是洋红）
- [ ] UI（HUD + 面板）正常显示，文字不裁切
- [ ] 触摸摇杆跟手（改设备分辨率/旋转后仍跟手）
- [ ] 存档写入后杀进程重进仍在（`DBHelper` → `persistentDataPath`）
- [ ] 若游戏用物理：`engine.physics.kind` 与预期一致，物体不穿地

## 11. 常见问题

| 现象 | 原因 / 处理 |
| --- | --- |
| 真机「找不到 JS 包」 | `Resources/haots/*.bytes` 没生成或包名不匹配：跑 `npm run build:unity`，并确认 `HaoTSDriver.bundleFileName` 与 `Resources/haots/<包名>.bytes` 一致 |
| `ReferenceError: WebAssembly is not defined` | 官方 V8 release 未启用 WASM（预期行为）；Unity 端物理固定 PhysX，游戏代码不要依赖 WASM |
| iOS 启动即崩 / `DllNotFoundException` | `Packages/v8` 没装或 `Plugins/iOS` 缺失：跑 `npm run install:puerts` 重装官方 V8 release |
| IL2CPP 真机报 `MissingMethodException` | `link.xml` 未生效（被覆盖/未同步）：确认 `Assets/HaoTS/link.xml` 存在且保留 `Assembly-CSharp` |
| `DllNotFoundException: PuertsCore` | 原生插件缺失：确认 `Packages/*/Plugins` 有 `.bundle/.dll/.so`，必要时 `--force` 重装 |
| 场景发灰 / 材质洋红 | URP 未启用或管线资产丢失：跑 `HaoTSGame/配置 URP 渲染管线` |
| **APK 里 shader 全丢、背景紫色（编辑器正常）** | 自定义 shader 全靠运行时 `Shader.Find`，没有任何 `.mat` 引用，构建期会被 strip。跑 `HaoTSGame/配置 URP 渲染管线` 把 `HaoTS/Standard` + `HaoTS/Unlit` 都加进 **Always Included Shaders**；`HaoTSGame/移动端/打包前自检` 会列出缺项。Android/iOS 出包时 `HaoTSBuildGuard` 会自动补并在仍缺失时中止构建 |
| 黑屏但 UI 正常 | 相机方向补偿或平行光方向问题，确认 `SetCamera/SetLight` 被调用 |
| `JS 包未导出 HaoTSMainStart` | 未执行 `npm run build:unity`，或 Bundle File Name 不对 |
| UI 不显示 | 场景缺 `UIDocument` / `PanelSettings` 丢失；跑 `创建 Demo 场景` 或 `修复 UIDocument` |
| **APK 里部分文字不显示（粗体可见、常规体空白）** | SDF FontAsset 是 Dynamic 图集，真机靠 `m_SourceFontFile` 现场栅格化中文字形；源字体 GUID 断链或 `Clear Dynamic Data on Build` 开着就会整段空白。跑 `HaoTSGame/资源/生成 UI 字体资产`；出包钩子会自动修引用并校验，修不好会中止构建 |
| UI 文字报 `m_AtlasTextures` 缺失 | FontAsset 未生成或已损坏：跑 `HaoTSGame/资源/生成 UI 字体资产` |
| **Unity 里按钮文字看起来偏下（Web 正常）** | 中文墨迹在 SDF 行盒里天然偏低（行盒 1.489em、cap 约 0.733em），TextCore 的 `MiddleCenter` 居中的是行盒。桥接层对 `textAlign: center` 的按钮自动加 `padding-bottom: 0.18em`（文字上移 0.09em），**只影响 Unity**；Web 端 flex 居中实测正常，不加补偿。需要更强/更弱改 `ButtonTextOpticalPaddingEm` |
| 点光源不亮 | 管线附加光是 Per Vertex/Disabled：跑 `HaoTSGame/配置 URP 渲染管线` |
| 点 UI 同时出现摇杆 | 桥接层的指针判定未生效，检查 `PollPointer` 日志与 UI 是否有 `PointerDown` |
| 改了 C# 但没生效 | Unity 需窗口获得焦点才自动刷新编译；聚焦后等编译完成 |
