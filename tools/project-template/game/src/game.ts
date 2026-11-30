import { Camera, Light, MeshRenderer, TweenSystem, type IEngine, type UGUIRoot } from '@haots/core';

/**
 * 首场景需要的远程资源 tag（来自 assets/manifest.json 的 remote.dirs[].tags）。
 * 启动 loading 会用它们预热；后续切场景不要复用这里的 tag 列表。
 */
export const FIRST_SCENE_TAGS: readonly string[] = [];

export interface GameHandle {
  dispose(): void;
  /** 冒烟测试 / 双端对照用的快照：框架只认 physics 字段 */
  state(): Record<string, unknown>;
}

/**
 * 游戏逻辑：三端共用（Web / Unity / 微信）。
 * 这里只允许 `import '@haots/core'`，不要直接依赖 three 或后端包。
 */
export function createGame(engine: IEngine & { ugui: UGUIRoot }): GameHandle {
  const scene = engine.scene;

  const tweens = new TweenSystem();
  const stopTweens = tweens.attach(engine);

  const camera = scene.createEntity('Camera');
  camera.transform.setPosition(0, 0, 8);
  camera.addComponent(new Camera({ fov: 50, clearColor: 0x101820 }));

  const sun = scene.createEntity('Sun');
  sun.transform.setRotationEuler(-50, -30, 0);
  sun.addComponent(new Light({ type: 'directional', intensity: 1.2, castShadow: true }));

  scene.createEntity('Floor').addComponent(
    new MeshRenderer({ primitive: 'plane', size: { x: 20, y: 1, z: 20 }, color: 0x3a4a3f }),
  );

  const box = scene.createEntity('Box');
  box.addComponent(new MeshRenderer({ primitive: 'box', size: { x: 1, y: 1, z: 1 }, color: 0xff8a3d }));
  tweens.doMove(box, { x: 2, y: 0.5, z: 0 }, 1.2, { loops: -1, loopType: 'yoyo' });

  const stopUpdate = engine.onUpdate(() => {
    if (engine.input.isKeyPressed('Space')) tweens.pauseAll();
  });

  return {
    dispose() {
      stopUpdate();
      stopTweens();
      tweens.killAll();
    },
    state: () => ({ physics: engine.physics.kind, tweens: tweens.count }),
  };
}
