<!-- haots-doc-version: 16 -->
# HaoTS Studio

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

从 Hao2DEditor 导出骨架 JSON、图集 JSON 和图集图片到 `assets/hao2d/<项目名>/`，嵌套骨架放在同目录。组件路径使用 `res://hao2d/<项目名>/<骨架名>`，不带扩展名。Native 预览和移动端导出需要同步新版运行器与平台模板库。完整示例见项目的 `docs/FRAMEWORK.md`。

## 创建项目后的平台与桥接

Studio 同步框架时将根 README 写入项目的 `docs/FRAMEWORK.md`。游戏代码使用 `getRuntimePlatform()` 获取缓存的 `runtime` 和 `os`，可区分微信、Web、原生以及 iOS、Android、mac、Windows。平台入口负责初始化，游戏逻辑可在入口启动后读取。

原生端从 `@haots/backend-native` 使用 `jsCallNative` 和 `onNativeEvent`。宿主必须注册对应方法并发送事件。微信端从 `@haots/backend-weixin` 使用 `wxCallNative`、`onWxEvent` 和 `registerGameMethod`。微信宿主集成可通过 `globalThis.__HAOTS_WX_BRIDGE__.callGame` 调用游戏方法。完整示例、支持的微信 API 和超时规则见项目的 `docs/FRAMEWORK.md`。

Studio 同步带模板标记的项目文档时会升级旧版本。没有模板标记的自定义文档会保留。

各平台导出 ASTC 纹理，设备不支持时解码为 RGBA8。源 PNG 保持不变。资源编码会增加导出时间。

项目的 `library/astc/` 按图片内容和编码配置缓存 ASTC。再次导出会复用缓存，图片或编码代码变化时自动生成新缓存。可以随时删除 `library/`，下次导出会重建。该目录不进入导出包，并由 Git 忽略。

新项目可使用普通 UGUI 节点的 `transform.localRotation` 和 `rotateTo`。原生模板包含多层旋转遮罩裁剪支持。


### 资源偏移加密

Web、微信、Native、iOS 和 Android 导出资源时使用相同的 `HAORES01` 格式。源资源保持不变。原生端的 `game.js` 继续使用原有加密方式，Web 和微信脚本保持原有格式。

Web 资源位于 `assets/haores01/`。微信使用 CDN 时，将相邻的 `<工程目录>-cdn/assets/` 内容上传到配置的资源基址，远程资源上传到配置的远程基址。旧项目先同步代码，再更新资源。更多部署说明见框架仓库的 `docs/native-script-encryption.md`。
