<!-- haots-doc-version: 23 -->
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

3D UGUI 使用根 Canvas 的 `WorldSpace` 模式，配置 `worldPosition`、`worldEuler`（度）、`worldSize` 和 `worldDepthTest`。平台引擎默认使用场景主相机，可与屏幕空间 HUD 共存。完整预制体配置、点击与遮挡规则见共享 `docs/ai/AI-RECIPES.md` 的「3D UGUI 世界空间画布」小节。原生端需要包含新版 Raycaster 的运行器和模板库。

UGUI 支持 Canvas、RectTransform、Image、Text、Button、布局组件和自定义 MeshGraphic。界面可通过 `.ugui.json` 配置加载。全屏网格使用节点的 `transform.rect` 尺寸，默认坐标空间为 `pixel`。弹窗缩放应作用于包含内容的父节点。

普通 UGUI 节点可设置 `transform.localRotation`，单位为度，正值沿屏幕顺时针旋转。旋转围绕 `pivot`，会作用于子节点和点击区域，布局尺寸保持不变。多层旋转与非均匀缩放可以组合使用。

```ts
panel.transform.pivot.x = 0.5;
panel.transform.pivot.y = 0.5;
panel.transform.localRotation = 30;
tweens.ugui(panel).rotateTo(90, 0.4);
```

预制体的 `rect.localRotation` 可保存该角度。旋转遮罩按变换后的边界裁剪。WorldSpace 画布的三维摆放继续使用 `worldEuler`。

## Studio

```bash
npm run client:install
npm run client:prepare
npm run client:dev
```

导出支持 Web、微信、Native、iOS 和 Android。同步会更新代码包与资源。移动端导出使用 HaoEngineCpp 模板。

## Hao2D 骨骼动画

在 Hao2DEditor 导出运行时数据，将骨架 JSON、图集 JSON 和图集图片放在 `assets/hao2d/<项目名>/`。同一项目的骨架共享 `<项目名>_atlas.json`，骨架文件命名为 `<骨架名>_ske.json`。嵌套骨架文件也放在该目录。登记资源后使用 `res://hao2d/<项目名>/<骨架名>`。

```ts
import { Hao2dAnimation } from '@haots/core';

const animation = entity.addComponent(new Hao2dAnimation({
  path: 'res://hao2d/hero/hero',
  clip: 'idle',
  loop: true,
}));
animation.play('run', { loop: true });
animation.crossFade('idle', 0.2, { loop: true });
animation.onEvent(name => console.log(name));
```

Native、iOS、Android 使用 HaoEngineCpp 内置的 Hao2D C++ 播放器。框架通过原生绑定提交骨骼动画网格，原生导出包无需加载 `hao2d-three.js`。Web 和微信继续使用 `hao2d-three.js`。游戏统一使用 `Hao2dAnimation` 控制播放、换装、显隐和定位。

Native 预览需要包含 Hao2D 绑定的 `hao_runner`。更新 HaoEngineCpp 后，应同步运行器和 iOS、Android 模板库。图集按普通资源导出，ASTC 支持和解码规则见下文。

### Hao2D GPU 实例化动画

Hao2DEditor 的「导出烘焙动画」会生成 `.vat.json` 以及 `*_vat_pos.png`、`*_vat_color.png` 数据贴图。将整套目录放到 `assets/hao2d/<项目名>/`，从 `@haots/backend-three` 导入 `createHao2dVatView`，并传入 `{ parent, source, count, maxInstances }`。游戏更新循环调用 `view.update(dt)`，实例使用 `play`、`setTransform`、`setTime`、`setSpeed`、`setPaused`、`setVisible` 和 `setTint` 控制；切换场景前调用 `view.destroy()` 释放 GPU 资源。

VAT 数据贴图必须保留 PNG 原始字节并按原文件名复制，不要转 ASTC；普通角色图集仍按平台导出 ASTC。Native、iOS 和 Android 使用 HaoEngineCpp 的 VAT 桥接，因此必须同步包含该桥接的新版 `hao_runner` 和移动端模板库；Web、微信使用同一套 `.vat.json` 描述和 Three.js 后端。

## 平台判断与双向桥接

游戏逻辑从 `@haots/core` 获取缓存的平台信息。后端入口在创建游戏前初始化它。微信运行环境和操作系统分别判断，微信也可以运行在 iOS、Android 或开发者工具中。

```ts
import { getRuntimePlatform } from '@haots/core';

const { runtime, os } = getRuntimePlatform();
// runtime: web | weixin | native | unknown
// os: ios | android | mac | windows | linux | unknown
if (runtime === 'weixin') { /* 微信功能 */ }
if (os === 'ios') { /* iOS 功能 */ }
```

重复读取只返回 JS 缓存。微信在安装时读取系统信息，原生端通过 HaoEngineCpp 的 `getPlatform` 获取系统类型。旧版原生宿主未提供该接口时返回 `unknown`，需重新编译宿主。微信开发者工具可能报告 `unknown`。

### 原生桥接

```ts
import { jsCallNative, onNativeEvent } from '@haots/backend-native';

const model = await jsCallNative<string>('getDeviceModel', null, { timeoutMs: 5000 });
const unsubscribe = onNativeEvent<{ level: number }>('batteryChanged', data => {
  console.log(data.level);
});
// 场景销毁时调用 unsubscribe()
```

参数和结果必须可 JSON 序列化。宿主须注册同名方法，未知方法应拒绝请求。超时释放 JS 等待，宿主已开始的操作可能继续执行。Android 使用 `HaoNativeBridge`，iOS 使用 `hao_bridge_set_handler`、`hao_bridge_resolve`、`hao_bridge_reject` 和 `hao_bridge_emit`。宿主注册和线程规则见 HaoEngineCpp 的 `docs/native-bridge.md`。桌面原生宿主需要自行注册处理器。

### 微信桥接

```ts
import { wxCallNative, onWxEvent, registerGameMethod } from '@haots/backend-weixin';

const { code } = await wxCallNative<{ code: string }>('login', {}, { timeoutMs: 5000 });
const off = onWxEvent('show', () => console.log('前台'));
const unregister = registerGameMethod('getScore', () => 42);
// 不再使用时调用 off() 和 unregister()
```

`wxCallNative` 支持 login、getUserInfo、showToast、showModal、vibrateShort、vibrateLong、requestPayment，实际可用性取决于微信版本、权限和配置。调用遵循微信 API 的 success/fail 约定。事件支持 show 和 hide。宿主集成代码与游戏处于同一 JS 上下文时，可通过 `globalThis.__HAOTS_WX_BRIDGE__.callGame('getScore')` 调用已注册的方法，返回 Promise。微信自身不会自动调用此入口。跨上下文调用需要业务自行接入微信开放的数据通道。


### 导出纹理

Desktop 导出 Web、微信、Native、iOS 和 Android 时，PNG 图片、HaoTS 图集和 Hao2D 图集输出为 6×6 ASTC。项目源 PNG 保持不变，代码继续使用原来的 `res://...png` 路径。

支持 ASTC 的设备直接上传压缩数据。Web 和微信在设备不支持时通过 WebAssembly 解码为 RGBA8，Native 由 HaoEngineCpp 解码并上传。解码需要 CPU 时间和更多显存。ASTC 为有损压缩，细小文字和透明边缘应检查实际显示效果。glTF 外部 PNG 引用会转换为 ASTC。GLB 等模型内嵌纹理由模型加载器处理。

项目的 `library/astc/` 按图片内容和编码配置缓存 ASTC。再次导出会复用缓存，图片或编码代码变化时自动生成新缓存。可以随时删除 `library/`，下次导出会重建。该目录不进入导出包，并由 Git 忽略。


### 资源偏移加密

Web、微信、Native、iOS 和 Android 导出资源时使用相同的 `HAORES01` 格式。源资源保持不变。原生端的 `game.js` 继续使用原有加密方式，Web 和微信脚本保持原有格式。

Web 资源位于 `assets/haores01/`。微信使用 CDN 时，将相邻的 `<工程目录>-cdn/assets/` 内容上传到配置的资源基址，远程资源上传到配置的远程基址。旧项目先同步代码，再更新资源。更多部署说明见框架仓库的 `docs/native-script-encryption.md`。
