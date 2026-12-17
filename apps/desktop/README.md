# HaoTS Studio（桌面客户端）

内置框架的 Electron 客户端：创建项目、编辑资源（含 UGUI `.ugui.json` 可视化预览与属性编辑）、导出 Web / 微信小游戏 / Unity 完整工程 / Native (C++) 包、
一键同步代码与资源、本地浏览器预览与原生窗口运行。**安装后不需要用户自己装 Node / npm**。

## 开发

```bash
# 1) 仓库根安装依赖（框架脚本需要 esbuild / vite / three）
npm install

# 2) 客户端依赖（Electron 独立工程，不在根 workspaces 里）
npm run client:install

# 3) 把框架组装进 apps/desktop/resources/framework
#    - packages / tools / assets(fonts+manifest) / weixin 模板
#    - unity-templates/unity6、unity-templates/unity2022（已剔除生成物）
#    - puerts-shared/{core,v8}：两个 Unity 工程共用一份（省约 240MB）
#    - node_modules（构建与预览依赖）
npm run client:prepare

# 4) 启动
npm run client:dev
```

调试提示：

- 首次 `client:prepare` 会复制约 300MB（Unity 模板 + Puerts）与 node_modules；
  APFS 上用 `COPYFILE_FICLONE` 写时复制，通常几秒完成。
- 重复执行是**覆盖更新**（不清空目标目录），避免一次删除数万个文件；
  需要完全重建时加 `--fresh`：`node apps/desktop/scripts/prepare-framework.mjs --fresh`。
- 如果 Electron 二进制没装好（`node_modules/electron/dist` 只有几百 KB），
  重新执行 `node apps/desktop/node_modules/electron/install.js`；解压中断时可用系统 `unzip`
  把 `~/Library/Caches/electron/**/electron-v*.zip` 解到 `node_modules/electron/dist`。
- 如果 `client:dev` 报 `spawn … ENOENT` 且报错路径末尾带 `\n`，是
  `node_modules/electron/path.txt` 被写入了换行。用
  `printf %s "Electron.app/Contents/MacOS/Electron" > node_modules/electron/path.txt`
  修正（`dist/version` 同理，不能有换行）。
- 客户端会优先读取 `resources/framework`；`--skip-unity` / `--skip-node-modules`
  可用于快速调试 UI（功能会缺失对应能力）。

## 项目目录（轻量工作区）

创建项目时会生成一份**可独立读代码、可被 AI 理解**的轻量工作区：

```
<projectsRoot>/<slug>/
  README.md             # 项目结构、设计分辨率/UI 适配、性能、资源与导出说明
  AGENTS.md             # 给 AI/协作者的硬性规则（可改范围/禁止项/已知限制/性能红线/常见任务）
  docs/FRAMEWORK.md     # 框架完整文档（API 索引、双端差异、已知限制，随框架更新）
  package.json          # 工作区根（workspaces: packages/*, games/*）
  tsconfig.base.json    # packages/*/tsconfig.json 继承它
  tsconfig.json
  .gitignore
  .haots-scaffold       # 脚手架来源版本（客户端据此覆盖更新 packages/tools 与文档）
  packages/             # 框架源码副本（core / backend-* / physics-rapier，约 1.7MB）
  tools/                # 构建与资源工具副本（asset-pipeline / asset-editor / build-*）
  games/<slug>/         # 游戏代码
    package.json        # @haots/example-<slug>
    index.html
    vite.config.mjs     # 读 HAOTS_FRAMEWORK，把 @haots/* 指回框架源码
    src/{game.ts,web,unity,weixin}
  assets/               # 本项目独立资源 + manifest.json + fonts/
  exports/
    web/<工程名>/
    weixin/<工程名>/
    unity/<工程名>/      # 完整 Unity 工程（含 Packages/core + Packages/v8）
    native/<工程名>/     # HaoEngineCpp 原生包（game.js + assets/ + remote/）
    ios/<工程名>/        # iOS Xcode 工程（HaoGame.xcodeproj + ANGLE Metal + bundle/）
    android/<工程名>/    # Android Studio Gradle 工程 + 可直接编译生成 <工程名>-debug.apk
  project.json          # 项目元数据 + 导出记录（相对路径）
```

`packages/` 与 `tools/` 是框架的**只读副本**：AI 通过它们读 API 与工具行为，
客户端升级框架后会在打开项目时覆盖更新。旧项目（`game/` 布局）会被自动迁移到
`games/<slug>/` 并补齐缺失的文档与工具。

项目根的 `node_modules` 是指向内置框架依赖的只读链接，让项目内的
`tsc -p tsconfig.json --noEmit`、`vite`、`npm run dev` / `npm run build:web` 可以直接工作；
要脱离客户端独立开发时删除它并 `npm install`（npm 会建真实目录）。

### 项目位置与注册表

客户端在 `app.getPath('userData')/projects.json` 维护「项目 ID → 绝对路径」注册表：

- 项目可以创建在任意目录（新建时选择位置），也可以整体搬移/复制；
- 「打开已有项目」选择一个项目根目录即可登记；目录里缺少 `project.json` 时会自动生成；
- 同名项目会自动分配 ID 后缀（如 `2048-2`），列表里以路径区分；
- **预览 / 导出 / 资源编辑都按注册表解析真实目录**，不会因为同名项目误指到默认目录里的另一份；
- 项目目录被删除/移走后，下次刷新列表会自动从注册表移除；
- 游戏目录允许与项目 ID 不同名（外部项目常见）：优先 `games/<id>`，否则取唯一的 `games/<name>`。

`project.json` 只记录**相对项目根**的路径，整个项目目录可以搬移；绝对路径由主进程按需计算。

## 资源编辑与 UGUI 可视化预览

客户端「资源编辑」页内置了 `tools/asset-editor`：

- 普通资产（图片 / 音频 / 模型等）：编辑用途描述、标签、AI 提示、九宫格切片、目录图集、远程 CDN 与内存常驻（不卸载）。
- **UGUI 界面配置（`.ugui.json` 或含 `"format": "haots-ugui"` 的 JSON）**：左侧资源树自动带 `UI` 角标；选中后界面切换为三栏：
  - **中间**：可折叠的节点层级树 + 按真实 `RectTransform` 规则渲染的实时交互画布（支持分辨率与缩放切换、辅助框、点击选中、拖拽移动 `anchoredPosition`、右下角拖拽调 `sizeDelta`、新增/复制/删除节点）；
  - **最右侧**：节点与组件属性检查器（基础信息、`key` 绑定键、8 种锚点预设、`Image` / `Text` / `Button` / `CanvasGroup` / `Slider` / `Toggle` / `InputField` / `LayoutGroup` / `Shadow` / `Outline` 等实时编辑，以及「资源说明」「JSON」页签）；
  - `Ctrl+S` 或点击「保存 UI」即可原子写回项目 `assets/<path>`（写前自动备份到用户数据目录）。

## 导出与增量同步

| 类型 | 后端命令 | 产物 |
| --- | --- | --- |
| Web | `tools/build-web.mjs --game-dir … --out …` | `index.html` + `game_<hash>.js` + 全 hash 的 `assets/` |
| 微信 | `tools/build-weixin.mjs --game-dir … --out …` | `game.js` / `game.json` / `physics/` / `assets/` / `libs/` |
| Unity | `tools/export-unity-project.mjs` + `pipeline.mjs` + `build-unity.mjs` | 完整工程副本 + 默认场景 `Assets/HaoTS/Scenes/<游戏目录名>.unity`（`HaoTSDriver` 的 bundle 已指向 `haots-<游戏目录名>.js`，并已加入 Build Settings、带 PanelSettings 1080×1920 + Expand）+ `Assets/HaoTS/Resources/haots/*.bytes` |
| Native (C++) | `tools/build-native.mjs --game-dir … --out …` | `game.js`（已剥离 `three.js` 与 `rapier.wasm`）+ `assets/` + `remote/`，可直接点击「运行」拉起 `HaoEngineCpp` 原生窗口，或拷入 Android / iOS 工程 |
| iOS (Xcode) | `tools/export-ios-project.mjs --game-dir … --out …` | 预编译模板秒级导出（< 1 秒，无需 CMake）：`<out>/HaoGame.xcodeproj` + `<out>/bundle/` + `Libs/{HaoEngineIOS,EGL,GLESv2}.xcframework`（ANGLE Metal GPU 硬件加速，真机 + 模拟器双端，含 `PrivacyInfo.xcprivacy`、`AppIcon`、iOS 26/27 `UIScene` 与折叠屏/分屏自适应） |
| Android (Studio) | `tools/export-android-project.mjs --game-dir … --out …` | 预编译免 NDK 模板秒级导出：`<out>/` 完整 Android Studio Gradle 工程（内置 stripped Release 版 `jniLibs/arm64-v8a/libmain.so`、`HaoGameActivity`、SDL2 Java 与 `app/src/main/assets/bundle/`），无需 NDK / CMake，只需 JDK 17 + Android SDK 即可直接「生成 APK」产出 `.apk` |

「同步」（顶部按钮 / 每条记录的按钮）的语义：**资源增量 + 代码重打**。

- **资源**：只把摘要有变化的工程重写；没变化的部分跳过（默认 路径+大小+mtime，可在设置里切成内容 sha1）。
- **代码**：每次同步都重新打包代码包 —— 改完 `src/**` 点一次即可，不会重新导出工程。
- **Web**：资源写 `<导出目录>/assets` + `remote/` 并替换注入块；代码重打 `game_<hash>.js` 并替换 script 引用。
- **微信**：资源替换 `assets/` + `remote/`；代码重打 `game.js`；`config.json` / `project.config.json` 不动。
- **Unity**：资源写 `Assets/HaoTS/Resources/haots/`；代码重跑 `build-unity.mjs` 写 bundle；
  不复制工程（省掉约 260MB 的 Puerts 复制），回 Unity 后触发一次刷新。
- **Native (C++)**：资源同步 `assets/` + `remote/`（含中文字体）；代码重打 `game.js`，导出页和预览页均可一键拉起 `hao_runner` 原生窗口运行。自定义 Shader 直接复用 Three.js 端 GLSL，运行时由 C++ 自动转译适配 Desktop（GL 3.3）/ iOS（ANGLE Metal）/ Android（GLES 3.0）。
- **iOS (Xcode)**：增量同步只更新 `<out>/bundle/`，不覆盖 `HaoGame.xcodeproj` 与签名配置；点击「Xcode 打开」直接拉起 `HaoGame.xcodeproj`（真机与模拟器均走 Metal GPU 加速）。
- **Android (Studio)**：内置预编译 Release 版 `libmain.so`（`arm64-v8a`），导出和直接「生成 APK」均**无需 NDK / CMake / Ninja**；可在设置页指定「JDK 路径（推荐 JDK 17）」「Android SDK 路径」（留空自动探测，NDK 路径仅作可选），增量同步只更新 `<out>/app/src/main/assets/bundle/`。

Unity 首次导出使用客户端内置的 C# 模板和 TypeScript 后端。框架升级包含 C# 桥接变化时（例如 `UGUISetMesh` 改用 Base64 字符串），请用新版客户端重新导出。已有工程的「同步」只重打 JS 包并同步资源，C# 脚本仍来自该工程导出时使用的模板。

脚本层对应 `--assets-only`（只资源）与 `--code-only`（只代码），客户端「同步」两者都跑。

### Native 原生运行器（`hao_runner`）按平台分发

`HaoEngineCpp` 编译出的 `hao_runner`（静态链接 SDL2 / QuickJS-NG / Jolt Physics / FreeType2，0 第三方动态库依赖）按 `${os}-${arch}` 隔离打包：

```text
apps/desktop/resources/native-runners/
  mac-arm64/hao_runner      # Apple Silicon Mac（M1–M4）
  mac-x64/hao_runner        # Intel Mac
  win-x64/hao_runner.exe    # Windows x64（按需放入）
  linux-x64/hao_runner      # Linux x64（按需放入）
```

- 执行 `prepare-platform-deps.mjs` 时会自动把对应平台的 `hao_runner` 复制到 `resources/platform-deps/${os}-${arch}/native-runner/`，由 `electron-builder.yml` 映射到安装包内的 `framework/native-runner/`，避免跨平台混打。
- 开发时也可在「设置 → Native 运行器路径」中手动指定本地编译好的 `hao_runner` 路径；留空时自动探测内置或同级 `HaoEngineCpp/build/hao_runner`。

## 打包安装包

在仓库根或 `apps/desktop/` 下都可以执行（脚本会先 `prepare:framework` + `electron-vite build`）：

```bash
npm run package       # 当前平台的未打包目录，输出到 release/
npm run package:mac   # macOS dmg + zip（x64 / arm64）
npm run package:win   # Windows NSIS 安装包（x64）
npm run package:all   # macOS + Windows
```

产物统一在 `apps/desktop/release/`。

> 在 macOS 上打 Windows 包时，electron-builder 处理图标/版本资源需要 `wine`
> （`brew install --cask wine-stable`）；如果只出安装包、不做签名，部分版本可以直接构建。
> 反过来在 Windows 上打 macOS 包需要 macOS 的签名工具，不推荐。

`electron-builder.yml` 已配置：

- `extraResources` 把 `resources/framework` 放到 `<App>/Contents/Resources/framework`（**不进 asar**，
  因为要执行 Node 脚本、复制 Unity 工程、保留 esbuild 原生二进制权限）；
- macOS：dmg（arm64 + x64）、hardenedRuntime；
- Windows：nsis（x64）；
- Linux：AppImage。

### 签名与公证

- **macOS**：设置 `CSC_LINK` / `CSC_KEY_PASSWORD`（或在钥匙串里准备 Developer ID 证书），
  公证需要 `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` 并开启 notarize。
  未签名时 Gatekeeper 会拦截，内部分发可 `xattr -dr com.apple.quarantine`。
- **Windows**：设置 `CSC_LINK` 指向 .pfx；未签名时 SmartScreen 会提示未知发布者。
- **跨平台**：`extraResources` 里的 esbuild 原生二进制与 Electron 二进制都是**平台相关**的，
  必须在目标平台（或对应 CI runner）上执行 `client:install` + `client:prepare` + `client:dist`。

### 体积

- 安装包约 600MB–1GB：两个 Unity 模板的 Assets（约 18MB）+ 共享 Puerts（约 260MB）
  + framework node_modules（约 300MB）+ Electron 运行时。
- 两个 Unity 工程共用一份 Puerts；导出的 Unity 工程才各自补齐到约 280MB。

## 安全边界

- 渲染层只通过 `contextBridge` 白名单 API（`window.haots`）访问主进程；
  `nodeIntegration: false`、`contextIsolation: true`。
- 资源编辑器只监听 `127.0.0.1` 的随机端口；保存前把 `manifest.json` 与编辑中的 `.ugui.json` 备份到
  `app.getPath('userData')/asset-editor-backups`。
- 所有 IPC 参数做运行时校验；项目 ID 只允许 `[a-z0-9-]`；导出的相对路径由主进程解析。
