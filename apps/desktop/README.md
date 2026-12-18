<!-- haots-doc-version: 10 -->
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

## 创建项目后的平台与桥接

Studio 同步框架时将根 README 写入项目的 `docs/FRAMEWORK.md`。游戏代码使用 `getRuntimePlatform()` 获取缓存的 `runtime` 和 `os`，可区分微信、Web、原生以及 iOS、Android、mac、Windows。平台入口负责初始化，游戏逻辑可在入口启动后读取。

原生端从 `@haots/backend-native` 使用 `jsCallNative` 和 `onNativeEvent`。宿主必须注册对应方法并发送事件。微信端从 `@haots/backend-weixin` 使用 `wxCallNative`、`onWxEvent` 和 `registerGameMethod`。微信宿主集成可通过 `globalThis.__HAOTS_WX_BRIDGE__.callGame` 调用游戏方法。完整示例、支持的微信 API 和超时规则见项目的 `docs/FRAMEWORK.md`。

Studio 同步带模板标记的项目文档时会升级旧版本。没有模板标记的自定义文档会保留。
