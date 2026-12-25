<!-- haots-doc-version: 23 -->
# HaoTS Studio

游戏网络请求使用 `@haots/core` 的 `GameHttp`，Web、微信与原生共用错误类型、成功失败回调及自动重试。共享 `docs/ai/AI-RECIPES.md` 包含配置、取消和下载示例。

桌面窗口使用 Rust / Tauri 和系统 WebView。项目服务由本地 Node 进程执行框架构建工具，安装包内置对应平台的 Node 运行时。

## 开发与打包

```bash
npm install
npm run client:install
npm run client:prepare
npm run client:dev
```

在仓库根目录执行。打包使用 `npm run package:mac` 或 Windows 上的 `npm run package:win`。需要 Rust、Tauri 平台构建依赖、curl 和 tar。Windows 构建也可在 GitHub Actions 的 Windows Desktop 工作流中手动运行。产物位于 `apps/desktop/src-tauri/target/release/bundle/`。

iOS 与 Android 导出需要 HaoEngineCpp 平台模板和对应工具链。更新宿主桥接后重新编译平台库并运行框架准备和打包，以便把新模板带入 Studio。

## Hao2D 运行时

Native、iOS、Android 使用 HaoEngineCpp 内置的 Hao2D C++ 播放器。Web 和微信使用 `hao2d-three.js`。游戏通过 `Hao2dAnimation` 使用相同的资源路径和播放接口。

从 Hao2DEditor 导出骨架 JSON、图集 JSON 和图集图片到 `assets/hao2d/<项目名>/`，嵌套骨架放在同目录。组件路径使用 `res://hao2d/<项目名>/<骨架名>`，不带扩展名。Native 预览和移动端导出需要同步新版运行器与平台模板库。完整示例见共享框架的 `docs/ai/FRAMEWORK.md`。

GPU 实例化动画使用 Hao2DEditor 的「导出烘焙动画」产物。将整个目录放到 `assets/hao2d/<项目名>/`，从 `@haots/backend-three` 导入 `createHao2dVatView`，传入 `res://hao2d/<项目名>/<骨架名>.vat.json` 和配置 `{ parent, count, maxInstances }`。创建后每帧调用 `view.update(dt)`；实例可调用 `play(index, clip, loop)`、`setTransform(index, x, y, rotation, scaleX, scaleY, z)`、`setTime`、`setSpeed`、`setPaused`、`setVisible` 和 `setTint`。场景退出时必须调用 `view.destroy()`，避免 GPU 资源和实例句柄泄漏。位置以烘焙像素为单位，旋转以弧度为单位。Web、微信、Native、iOS 和 Android 共用这套资源描述；Native、iOS 和 Android 需要包含支持 VAT 桥接的新版 hao_runner 与移动端模板库。

VAT 的 `*_vat_pos.png` 与 `*_vat_color.png` 是烘焙数据，必须保留原始 PNG 字节并随导出复制；角色图集仍可按平台转为 ASTC，设备不支持 ASTC 时由运行时解码为 RGBA8。不要把 VAT 数据贴图改成普通 ASTC 纹理。


## 创建项目后的平台与桥接

框架说明位于 Studio 共享目录的 `docs/ai/FRAMEWORK.md`。游戏代码使用 `getRuntimePlatform()` 获取缓存的 `runtime` 和 `os`，可区分微信、Web、原生以及 iOS、Android、mac、Windows。平台入口负责初始化，游戏逻辑可在入口启动后读取。

原生端从 `@haots/backend-native` 使用 `jsCallNative` 和 `onNativeEvent`。宿主必须注册对应方法并发送事件。微信端从 `@haots/backend-weixin` 使用 `wxCallNative`、`onWxEvent` 和 `registerGameMethod`。微信宿主集成可通过 `globalThis.__HAOTS_WX_BRIDGE__.callGame` 调用游戏方法。完整示例、支持的微信 API 和超时规则见共享的 `docs/ai/FRAMEWORK.md`。

Studio 同步带模板标记的项目文档时会升级旧版本。没有模板标记的自定义文档会保留。

各平台导出 ASTC 纹理，设备不支持时解码为 RGBA8。源 PNG 保持不变。资源编码会增加导出时间。

项目的 `library/astc/` 按图片内容和编码配置缓存 ASTC。再次导出会复用缓存，图片或编码代码变化时自动生成新缓存。可以随时删除 `library/`，下次导出会重建。该目录不进入导出包，并由 Git 忽略。

新项目可使用普通 UGUI 节点的 `transform.localRotation` 和 `rotateTo`。原生模板包含多层旋转遮罩裁剪支持。


### 资源偏移加密

Web、微信、Native、iOS 和 Android 导出资源时使用相同的 `HAORES01` 格式。源资源保持不变。原生端的 `game.js` 继续使用原有加密方式，Web 和微信脚本保持原有格式。

Web 资源位于 `assets/haores01/`。微信使用 CDN 时，将相邻的 `<工程目录>-cdn/assets/` 内容上传到配置的资源基址，远程资源上传到配置的远程基址。旧项目先同步代码，再更新资源。更多部署说明见框架仓库的 `docs/native-script-encryption.md`。


## 共享框架与项目配置

新项目引用 Studio 安装目录中的共享框架，项目内保留游戏代码、资源、导出设置和可选的 `extensions/src/`。使用 `@project/<模块名>` 导入项目扩展。各项目的设置和扩展互相独立。

Studio 打开项目时刷新本机 `.haots/` 路径及类型配置。项目命令通过 `haots.mjs` 调用共享工具。共享框架随当前 Studio 版本更新，项目记录的版本用于追踪来源，暂不自动下载或锁定旧版框架。

打开旧项目时，Studio 会迁移标准脚本和类型路径，将项目根目录的 `packages/`、`tools/` 备份到 Studio 用户数据目录的 `migration-backups/`，校验后移除原目录。游戏改用 Studio 共享框架。

迁移报告位于项目的 `docs/migrations/`，记录备份位置、修改过的导入和需要检查的引用。旧框架的自定义修改可从备份恢复并迁入 `extensions/src/`。项目需要第三方扩展依赖时，可在项目目录单独安装。


## AI 开发资料

### 3D UGUI

UGUI 编辑器的 Canvas 属性支持 `Overlay`、`ScreenSpaceCamera`、`WorldSpace`。选择 `WorldSpace` 后可设置三维位置、欧拉角、世界尺寸和模型深度遮挡，保存至 `.ugui.json`。世界空间设置用于游戏运行时，编辑器的二维布局视图用于排版。

新建项目和打开升级后的项目通过根 `AGENTS.md` 定位共享资料。共享 `docs/ai/AGENTS.md` 提供 3D UGUI 阅读入口，`AI-RECIPES.md` 包含配置示例与交互规则。离线资料模式会同步这些说明到项目的 `docs/haots-shared/`。

原生运行器和 iOS、Android 模板需包含支持 `Raycaster.layers`、`intersectObject`、`intersectObjects` 的 HaoEngineCpp 版本。源码测试通过后还需重新编译并同步各平台成品，已导出的工程需更新库才能使用这些接口。

默认使用 Studio 共享目录的 `docs/ai/` 和 `docs/haots-api/`。项目保留轻量 `AGENTS.md`、`docs/PROJECT-CONTEXT.md` 和项目自己的设计说明。通过 `.haots/framework.json` 定位共享目录。

项目概览可切换到离线资料模式，将规范、框架说明、示例和 API 声明同步至 `docs/haots-shared/`，供 GitHub 或无法访问 Studio 的 AI 使用。切回共享模式会备份并清理生成的离线资料。

升级旧项目时，Studio 备份并清理识别到的旧生成文档。自定义文档保留。旧版 AGENTS 的自定义内容会保存为项目内的历史约定，供整理到新文件。


Studio 每次打开或刷新项目结构时重新生成项目根 `AGENTS.md`。项目专属规则请写入 `docs/PROJECT-RULES.md`。旧版自定义入口会先保存到项目的规则文档，并由新入口链接。
