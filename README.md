# HaoTSGame

跨平台 TypeScript 游戏框架。游戏逻辑依赖 `@haots/core`，通过平台入口创建引擎。支持 Web（Three.js）、微信小游戏和 HaoEngineCpp 原生端。HaoTS Studio 提供项目管理、资源编辑、预览与导出。

## 目录

- `packages/core` 提供场景、实体、组件、数学、UGUI、补间与子系统接口。
- `packages/backend-three` 实现 Three.js 渲染、输入和 UI。
- `packages/backend-weixin` 适配微信小游戏环境。
- `packages/backend-native` 接入原生运行时。
- `packages/physics-rapier` 提供 Rapier 物理实现。
- `games/` 包含示例游戏。
- `tools/` 提供资源处理、构建和项目模板。
- `apps/desktop/` 是 Rust / Tauri Studio。

## 开始使用

```bash
npm install
npm run dev:list
npm run dev -- ugui-demo
npm run typecheck
npm test
```

## 构建

```bash
npm run assets
npm run build:web -- air-strike
npm run build:weixin -- air-strike
npm run build:native -- air-strike
```

使用 `res://` 引用资源，在 `assets/manifest.json` 登记。游戏逻辑通过 `IEngine` 使用输入、音频、存储和物理接口。平台实现放在各后端和游戏入口中。

## UI

UGUI 支持 Canvas、RectTransform、Image、Text、Button、布局组件和自定义 MeshGraphic。界面可通过 `.ugui.json` 配置加载。全屏网格使用节点的 `transform.rect` 尺寸，默认坐标空间为 `pixel`。弹窗缩放应作用于包含内容的父节点。

## Studio

```bash
npm run client:install
npm run client:prepare
npm run client:dev
```

导出支持 Web、微信、Native、iOS 和 Android。同步会更新代码包与资源。移动端导出使用 HaoEngineCpp 模板。
