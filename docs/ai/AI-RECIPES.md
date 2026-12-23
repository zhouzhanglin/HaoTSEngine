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
