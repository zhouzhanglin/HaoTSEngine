# HaoTS Studio

Electron 客户端提供项目管理、资源编辑、预览和 Web、微信、Native、iOS、Android 导出。

## 开发

```bash
npm install
npm run client:install
npm run client:prepare
npm run client:dev
```

项目目录包含游戏源码、资源清单、框架副本和项目文档。预览使用 Vite，导出由主进程调用框架工具完成。

## 打包

```bash
npm run package
npm run package:mac
npm run package:win
```

同步更新导出记录对应的代码和资源。iOS 与 Android 导出需要 HaoEngineCpp 平台模板及对应工具链。
