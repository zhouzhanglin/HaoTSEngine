<!-- haots-ai-recipes: 1 -->
# HaoTS 开发示例

示例使用框架公开入口。完整签名见 [API 索引](../haots-api/README.md)，平台限制见 [框架说明](FRAMEWORK.md)。

## 场景与生命周期

```ts
import { Camera, MeshRenderer, type IEngine } from '@haots/core';

export function enterLevel(engine: IEngine): () => void {
  const scope = engine.scene.createScope('level');
  const camera = scope.createEntity('Camera');
  camera.transform.setPosition(0, 0, 8);
  camera.addComponent(new Camera({ fov: 50, clearColor: 0x101820 }));
  const box = scope.createEntity('Box');
  box.addComponent(new MeshRenderer({
    primitive: 'box', size: { x: 1, y: 1, z: 1 }, color: 0xff8a3d,
  }));
  const stop = engine.onUpdate(() => {
    // 在此更新游戏逻辑。
  });
  return () => {
    stop();
    scope.dispose();
  };
}
```

切换关卡时调用返回的清理函数。场景作用域管理实体和登记的资产句柄，UI 树需要单独销毁。

## UGUI

```ts
import { Button, Image, Text, type UGUIRoot } from '@haots/core';

export function showButton(ugui: UGUIRoot, onClick: () => void): () => void {
  const canvas = ugui.createCanvas('Menu');
  const node = ugui.create('Confirm', canvas);
  node.transform.sizeDelta.x = 240;
  node.transform.sizeDelta.y = 80;
  node.addComponent(new Image());
  const button = node.addComponent(new Button());
  button.onClick.addListener(onClick);
  const label = ugui.create('Label', node);
  const text = label.addComponent(new Text());
  text.text = '确定';
  return () => canvas.destroy();
}
```

优先使用编辑器生成的 `.ugui.json` 预制体。锚点、尺寸和旋转见 API 中的 `RectTransform`。坐标以左上角为原点，向右和向下为正。

## 补间

```ts
import { TweenSystem, type IEngine } from '@haots/core';

export function animate(engine: IEngine): () => void {
  const tweens = new TweenSystem();
  const detach = tweens.attach(engine);
  const box = engine.scene.createEntity('AnimatedBox');
  tweens.doMove(box, { x: 2, y: 0, z: 0 }, 1.2, { loops: -1, loopType: 'yoyo' });
  return () => {
    tweens.killAll();
    detach();
    engine.scene.destroyEntity(box);
  };
}
```

## 平台判断

```ts
import { getRuntimePlatform } from '@haots/core';

// 在平台入口初始化后读取。
const { runtime, os } = getRuntimePlatform();
if (runtime === 'weixin') {
  // 微信小游戏功能
}
if (os === 'ios') {
  // iOS 系统功能
}
```

原生桥接使用 `@haots/backend-native` 的 `jsCallNative` 和 `onNativeEvent`。微信桥接使用 `@haots/backend-weixin` 的 `wxCallNative`、`onWxEvent` 和 `registerGameMethod`。调用示例和宿主接入见 [框架说明](FRAMEWORK.md)。订阅和注册应在销毁时清理。

## 资源

### 3D UGUI 世界空间画布

在根 Canvas 上配置世界空间面板，子节点继续使用现有 RectTransform、Button、Slider、ScrollRect 和遮罩。预制体 Canvas 组件可使用以下配置。

```json
{
  "type": "Canvas",
  "renderMode": "WorldSpace",
  "worldPosition": { "x": 0, "y": 1.5, "z": 0 },
  "worldEuler": { "x": 0, "y": 15, "z": 0 },
  "worldSize": { "width": 2, "height": 1 },
  "worldDepthTest": true,
  "sortOrder": 0
}
```

运行时可从 Canvas 组件修改同名属性。欧拉角单位为度。明确设置世界宽高可稳定控制面板尺寸，只有宽度时高度跟随相同比例缩放。各平台引擎会提供场景主相机与场景对象，Web 和 Native 引擎句柄可调用 `setUGUIWorldCamera(camera)` 覆盖相机，传入 `null` 恢复默认主相机。

屏幕 Overlay、ScreenSpaceCamera、无深度 WorldSpace、启用深度的 WorldSpace 依次参与叠放。同类无深度面板按 `sortOrder` 排序。多个启用深度的面板按根位置距离由远到近绘制，点击优先选射线交点较近的面板。交叉或大幅倾斜面板的局部遮挡仍受透明面板整体排序限制。

点击会检查相机近远裁剪面，并处理 Canvas 缩放及旋转。鼠标静止时，相机或面板移动也会重新检查悬停。拖动使用按下时命中的画布平面，支持移出面板继续拖动。

`worldDepthTest=true` 时参与场景深度测试。点击遮挡检测按网格几何求交，过滤隐藏模型、隐藏父节点及隐藏材质，按命中面的 `materialIndex` 检查材质的 `depthWrite`。该几何检测无法逐像素复现透明贴图和自定义 shader 的丢弃规则。

Native、iOS、Android 共用 HaoEngineCpp JS Raycaster 接口，支持 `layers`、`near/far`、`intersectObject` 和 `intersectObjects`。使用包含这些接口的新版运行器和平台库。包内旧二进制需重新编译同步后再导出。

### HTTP 与本地文件

在平台入口创建引擎后，从 `@haots/core` 导入 `GameHttp` 和 `GameFiles`。Web、微信和原生共用以下写法。

```ts
import { GameFiles, GameHttp } from '@haots/core';

const profile = await GameHttp.getJson<{ name: string }>('https://api.example.com/profile');
await GameHttp.postJson('https://api.example.com/score', { player: profile.name, score: 100 });
const download = GameHttp.download('https://cdn.example.com/data.bin', 'data.bin');
await download;
const bytes = await GameFiles.read('data.bin');
```

`request`、`get`、`post` 和 `download` 返回带 `abort()` 的 Promise。普通请求返回 HTTP 状态和响应体，JSON 快捷方法与下载遇到非 2xx 状态会拒绝。微信普通请求由 `wx.request` 执行，应配置请求合法域名，进度和手动重定向由平台能力决定。Web 遵循 CORS。

`GameFiles` 接收单个文件名，使用浏览器站点私有文件系统、微信用户目录或原生持久化目录。`GameHttp.download` 先将响应读入内存，再写入该目录。原生大文件可使用 `NativeHttp.download` 流式写入，包内资源继续通过 `res://` 加载。

公共 HTTP 方法均返回带 `abort()` 的 Promise，包括 JSON 快捷方法。选项支持 `onSuccess(response)`、`onError(error)` 和 `onComplete()`。成功回调在 JSON 解析或下载写入完成后调用，参数统一为原始 `HttpResponse`，JSON 数据通过 Promise 返回。成功或失败回调只针对最终结果调用一次，随后调用完成回调。回调抛出的异常会被记录，Promise 保留请求本身的结果。使用回调时仍需处理 Promise 拒绝。

```ts
import { GameHttp, GameHttpError, HttpErrorCode } from '@haots/core';

try {
  const data = await GameHttp.getJson('https://api.example.com/profile', {
    timeoutMs: 15000,
    retry: 2,
    retryDelay: 1000,
    onError: error => console.error(error.code, error.status, error.url),
    onComplete: () => hideLoading(),
  });
  showProfile(data);
} catch (error) {
  if (error instanceof GameHttpError && error.code === HttpErrorCode.Aborted) return;
  showNetworkError(error);
}
```

`retry` 为额外尝试次数，默认 0。`retryDelay` 为固定重试间隔，默认 1000 毫秒。`timeoutMs` 为每次请求含响应体读取的超时，默认 30000 毫秒。网络失败、超时及 408、429、500、502、503、504 可重试。POST 等写操作启用重试时应由业务保证幂等。取消会终止等待重试，JSON 解析及文件写入失败直接返回错误。公共接口在传输完成后开始解析或写入，写入开始后的取消无法撤销已写入内容。

`GameHttpError` 提供 `code`、`url`、`status`、`originalError`。错误码为 `Network`、`Timeout`、`Aborted`、`HttpStatus`、`ParseError`、`FileWriteError`、`InvalidOptions`、`Unsupported`、`Unknown`。普通 `request/get/post` 的非 2xx 响应仍通过 `response.ok` 判断，并触发成功回调。JSON 快捷方法及下载的非 2xx 响应触发 `HttpStatus` 和失败回调。

在 `assets/manifest.json` 登记资源，代码使用 `res://` 路径。使用 `engine.assets.loadTexture()` 等接口加载，使用完毕释放返回的句柄。场景作用域可通过 `trackAsset()` 接管句柄。资源生成运行 `npm run assets`。

项目扩展放在 `extensions/src/`，游戏通过 `@project/<模块名>` 引用。项目配置和入口见项目内的 `docs/PROJECT-CONTEXT.md`。

## Hao2D GPU 实例化动画

Web、微信、Native、iOS 和 Android 使用 Hao2DEditor 的「导出烘焙动画」产物。将整套文件放入 `assets/hao2d/<项目名>/`，然后从 `@haots/backend-three` 导入 `createHao2dVatView`：

```ts
const view = createHao2dVatView({
  parent: sceneRoot,
  source: 'res://hao2d/cat/cat.vat.json',
  count: 32,
  maxInstances: 128,
});
view.play(0, 'idle', true);
view.setTransform(0, 100, 80, 0, 1, 1, 0);
view.setTint(0, 0xffffff);
// 游戏更新回调
view.update(dt);
// 切换场景前
view.destroy();
```

实例还可调用 `setTime`、`setSpeed`、`setPaused` 和 `setVisible`。位置以烘焙像素为单位，旋转以弧度为单位；`parent` 必须是当前 Three 场景中的父节点。每个场景只创建自己需要的 view，离开场景时调用 `destroy()`。

保留 `*_vat_pos.png` 和配套的 `*_vat_color.png` 文件名。导出器会按原字节复制它们，角色图集仍可转为 ASTC；VAT 数据贴图不要改成 ASTC。Native、iOS 和 Android 需要包含 VAT 桥接的新版 hao_runner 与移动端模板库。
