# HaoTS Studio

Rust / Tauri 桌面窗口使用系统 WebView 展示 React 界面。项目服务通过本地 Node 进程执行现有 TypeScript 构建工具，安装包内置对应平台的 Node 运行时。

## 开发

```bash
npm install
npm run client:install
npm run client:prepare
npm run client:dev
```

需要 Rust、Tauri 平台构建依赖、curl 和 tar。首次构建会下载并校验官方 Node 发行包，后续使用本地缓存。

## 打包

```bash
npm run package:mac
```

Windows 上运行 `npm run package:win`。产物位于 `src-tauri/target/release/bundle/`。框架资源归档随应用分发，首次启动解压至应用数据目录。Node 运行时按构建机器的平台和架构选择。

同步更新导出记录的代码和资源。iOS 与 Android 导出需要 HaoEngineCpp 平台模板及对应工具链。

预览页内存统计提供 Vite 服务进程 RSS。系统 WebView 的堆与 GPU 内存由系统管理。
