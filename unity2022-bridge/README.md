# unity2022-bridge（Unity 2022 LTS 工程）

框架在 **Unity 2022.3** 上的目标工程。`Assets/HaoTS/` 是 `unity6-bridge/Assets/HaoTS/` 的**副本**，
由 `npm run sync:unity` 同步；本文件只写这个工程自身的信息。

> 框架能力、移植要点、双端一致性坑见根 [`README.md`](../README.md)；
> Unity 6 工程的详细说明（依赖、菜单、桥接层结构、排错）见 [`unity6-bridge/README.md`](../unity6-bridge/README.md)。

## 版本与依赖

| 项 | 值 |
| --- | --- |
| 编辑器 | **2022.3.62f3** |
| URP | `com.unity.render-pipelines.universal` **14.0.12** |
| Puerts | `com.tencent.puerts.core` / `v8` **3.0.3**（embedded 于 `Packages/core`、`Packages/v8`；iOS 为 jitless） |

```bash
npm run setup:unity                                   # 安装 Puerts（core + v8）并打包两个工程的 JS
npm run build:unity -- --project unity2022-bridge     # 只出本工程的包
npm run verify:unity -- --bundle haots-<包名>.js       # 冒烟（无需打开编辑器）
npm run sync:unity                                    # 从 unity6-bridge 同步 Assets/HaoTS
npm run sync:unity:check                              # 只报告差异（CI 用）
```

> **如果你是从框架包解压出来的**：`Packages/core` + `Packages/v8` 已随包内置，**不要**再跑
> `npm run install:puerts`（只有升级 Puerts 时才需要）；包里也只有一个 Unity 工程，
> `build:unity` / `verify:unity` 都只作用在它身上。

## 与 Unity 6 工程的差异

| 项 | unity6-bridge | unity2022-bridge |
| --- | --- | --- |
| Unity | 6000.6.7f1 | 2022.3.62f3 |
| URP | 17.6.0 | 14.0.12 |
| URP 管线资产 | `Assets/Settings/PC_RPAsset.asset` | `Assets/Settings/URP-HighFidelity.asset` |
| shader | `HaoTS/Standard` 同一份源码 | 同上（同步过来，兼容 URP 14） |
| UI 字体 | FontAsset（SDF）由编辑器生成 | 同上 |

- `ProjectSettings/` 与 `Packages/manifest.json` **不参与同步**，各工程独立维护；
- 打包产物在本工程 `Assets/HaoTS/Resources/haots/<包名>.bytes`，默认已被压缩并加密（密钥定义见
  `Assets/HaoTS/Scripts/HaoTSBundleKey.cs`，与 Unity 6 工程同步）；
- 包读取只有一条路径：`Resources.Load<TextAsset>` 同步读（`HaoTSBundle.TryLoadTextAsset`），
  不依赖 StreamingAssets，Android / iOS 行为一致；
- `Assets/HaoTS/link.xml` 随同步过来，本工程打 IL2CPP 时同样生效（iOS/Android 真机必需）；
- 移动端后端：全平台统一 V8（`npm run install:puerts`），iOS 用同一包的 jitless 静态库
  （`npm run install:puerts:ios` 是等价别名），不需要为 iOS 换后端；
  物理与后端无关，Unity 端一律 Unity PhysX（`HaoTSPhysics.cs`）；
- `Assets/HaoTS/UI Toolkit/`、`Assets/HaoTS/Resources/haots/fonts/*.asset`、
  以及所有 `.meta` 由各工程自己生成，同步脚本不会删除它们（删了会丢 GUID 与引用）；
- 生成的包同样放在 `Assets/HaoTS/Resources/haots/`；
- **`Assets/Hao2D/` 不在 `sync:unity` 的范围**（同步只覆盖 `Assets/HaoTS`）：两个工程各装一份，当前两份内容一致。
  2D 骨骼的运行库、格式转换器与 shader 都在这里，用法见
  [`unity6-bridge/README.md`](../unity6-bridge/README.md) 的 §8 与 `Assets/Hao2D/README.md`；
- `Resources/haots/hao2d/`（待转换的 `*_ske.json` / `.hao2d` / 并列材质）是**各工程本地产物**，同步脚本会跳过它，
  两个工程各自跑 `npm run assets` + `npm run hao2d:convert`；
- 声明式 UI（`HaoTSUIBridge.cs`）与 UGUI 复刻（`HaoTSUGUIBridge.cs`）都随 `Assets/HaoTS` 同步过来，
  2022 侧没有额外配置；差别只在 UI Toolkit 的版本限制（见文末「已知限制」）。

## 打开与运行

1. `npm run setup:unity`（首次，安装 Puerts 并出包）
2. Unity 打开本目录（首次导入较慢，正常）
3. 菜单 `HaoTSGame/场景/创建 Demo 场景`（或打开已有场景）
4. 菜单 `HaoTSGame/场景/切换 JS 包…` 选择要跑的游戏包
5. Play

## 已知限制（Unity 2022 特有）

- 2022.3 的 UI Toolkit 没有 `gap`，用 margin 代替；
- `IStyle.unityFont` 在 2022.2+ 已被 TextCore 忽略，字号/粗细走 `unityFontDefinition`（桥接层已处理）；
- 编辑器需获得焦点才会刷新编译；改完 C# 记得点回 Unity 窗口。
