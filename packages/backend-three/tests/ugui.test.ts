import { describe, expect, it, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import type { UGUIRenderNode } from '@haots/core';
import { CanvasTextMeasurer, ThreeUGUIRenderer } from '../src/ugui';

function fakeRenderer(pixelRatio = 1): THREE.WebGLRenderer {
  // 位置同步延迟到 render() 前统一执行，测试可以用 render() 触发一次完整刷新
  return {
    domElement: { clientWidth: 640, clientHeight: 360 },
    render: () => {},
    clearDepth: () => {},
    autoClear: true,
    localClippingEnabled: false,
    // 文本光栅化按渲染缓冲倍数 1:1（不再读设备 dpr）
    getPixelRatio: () => pixelRatio,
  } as unknown as THREE.WebGLRenderer;
}

function canvasNode(): UGUIRenderNode {
  return {
    id: 1,
    parentId: -1,
    type: 'canvas',
    rect: { x: 0, y: 0, width: 640, height: 360 },
    active: true,
    renderOrder: 0,
    canvas: { renderMode: 'Overlay', scaleFactor: 1, sortOrder: 0 },
  };
}

function imageNode(): UGUIRenderNode {
  return {
    id: 2,
    parentId: 1,
    type: 'image',
    rect: { x: 10, y: 20, width: 100, height: 50 },
    active: true,
    renderOrder: 1,
    color: { r: 255, g: 0, b: 0, a: 1 },
    sprite: null,
  };
}

describe('WorldSpace 指针命中', () => {
  function worldCanvasNode(): UGUIRenderNode {
    return {
      ...canvasNode(),
      canvas: {
        renderMode: 'WorldSpace',
        scaleFactor: 1,
        sortOrder: 0,
        world: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 0, height: 0 } },
      },
    };
  }

  function fakeRendererWithRect(): THREE.WebGLRenderer {
    return {
      domElement: {
        clientWidth: 640,
        clientHeight: 360,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 360 }),
      },
    } as unknown as THREE.WebGLRenderer;
  }

  /** 正交世界相机：视野恰好覆盖 640×360 平面，位于 z=100 看向原点 */
  function worldCamera(): THREE.OrthographicCamera {
    const camera = new THREE.OrthographicCamera(-320, 320, 180, -180, 0.1, 1000);
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    return camera;
  }

  it('射线命中画布平面：屏幕坐标换算回 UI 坐标', () => {
    const renderer = new ThreeUGUIRenderer(fakeRendererWithRect());
    renderer.createNode(worldCanvasNode());
    renderer.setWorldCamera(worldCamera());

    // 画布中心在 world.position（原点），相机视野恰好覆盖 640×360 面板
    // → client (cx, cy) = 世界 (cx - 320, 180 - cy) = UI (cx, cy)
    expect(renderer.hitTestWorld(420, 230)).toEqual({ x: 420, y: 230 });
    // 画布原点附近（视口左上角；射线求交在边界附近有浮点误差）
    const originHit = renderer.hitTestWorld(1, 1);
    expect(originHit?.x).toBeCloseTo(1, 5);
    expect(originHit?.y).toBeCloseTo(1, 5);
    // 画布右下角内
    expect(renderer.hitTestWorld(639, 359)).toEqual({ x: 639, y: 359 });
  });

  it('旋转画布的命中点与逻辑 Canvas 变换一致', () => {
    const renderer = new ThreeUGUIRenderer(fakeRendererWithRect());
    renderer.createNode({ ...worldCanvasNode(), rotation: 90 });
    renderer.setWorldCamera(worldCamera());
    const hit = renderer.hitTestWorld(420, 180)!;
    expect(hit.x).toBeCloseTo(420);
    expect(hit.y).toBeCloseTo(180);
    const q = renderer['records'].get(1)!.object.quaternion;
    expect(q.z).toBeCloseTo(-Math.SQRT1_2);
  });

  it('超出画布矩形 / 无相机 / 非 WorldSpace 返回 null', () => {
    const renderer = new ThreeUGUIRenderer(fakeRendererWithRect());
    renderer.createNode(worldCanvasNode());
    renderer.setWorldCamera(worldCamera());

    // 画布外（左边界外 / 右边界外）
    expect(renderer.hitTestWorld(-10, 180)).toBeNull();
    expect(renderer.hitTestWorld(700, 90)).toBeNull();

    // 未注入 worldCamera
    const noCamera = new ThreeUGUIRenderer(fakeRendererWithRect());
    noCamera.createNode(worldCanvasNode());
    expect(noCamera.hitTestWorld(320, 180)).toBeNull();

    // 根 Canvas 是 Overlay：不走世界命中
    const overlay = new ThreeUGUIRenderer(fakeRendererWithRect());
    overlay.createNode(canvasNode());
    overlay.setWorldCamera(worldCamera());
    expect(overlay.hitTestWorld(320, 180)).toBeNull();
  });

  it('WorldSpace 画布的摆放会作用到子节点（真实父子层级）', () => {
    const renderer = new ThreeUGUIRenderer(fakeRendererWithRect());
    renderer.createNode({
      ...worldCanvasNode(),
      canvas: {
        renderMode: 'WorldSpace',
        scaleFactor: 1,
        sortOrder: 0,
        world: {
          position: { x: 100, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0 },
          size: { width: 0, height: 0 },
        },
      },
    });
    renderer.createNode({ ...imageNode(), parentId: 1 });

    const imageObject = renderer['scene'].getObjectByName('ugui-2')!;
    // 画布中心 (320,180)，图片中心 (60,45) → 局部 (-260, +135)；画布在 x=100
    const world = imageObject.getWorldPosition(new THREE.Vector3());
    expect(world.x).toBeCloseTo(100 + (60 - 320), 5);
    expect(world.y).toBeCloseTo(180 - 45, 5);

    // 画布绕 y 轴转 90°：子节点世界位置随之旋转
    renderer.updateNode(1, {
      canvas: {
        renderMode: 'WorldSpace',
        scaleFactor: 1,
        sortOrder: 0,
        world: {
          position: { x: 100, y: 0, z: 0 },
          rotation: { x: 0, y: 90, z: 0 },
          size: { width: 0, height: 0 },
        },
      },
    });
    const rotated = imageObject.getWorldPosition(new THREE.Vector3());
    expect(rotated.x).toBeCloseTo(100, 5);
    expect(rotated.y).toBeCloseTo(135, 5);
    expect(rotated.z).toBeCloseTo(260, 5);
  });

  it('world.rotation 按 Unity 的 ZXY 欧拉序解释', () => {
    const renderer = new ThreeUGUIRenderer(fakeRendererWithRect());
    renderer.createNode({
      ...worldCanvasNode(),
      canvas: {
        renderMode: 'WorldSpace',
        scaleFactor: 1,
        sortOrder: 0,
        world: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 10, y: 20, z: 30 },
          size: { width: 0, height: 0 },
        },
      },
    });
    const object = renderer['scene'].getObjectByName('ugui-1')!;
    expect(object.rotation.order).toBe('ZXY');
    const deg = (value: number): number => (value * Math.PI) / 180;
    const expected = new THREE.Quaternion().setFromEuler(new THREE.Euler(deg(10), deg(20), deg(30), 'ZXY'));
    expect(object.quaternion.angleTo(expected)).toBeCloseTo(0, 6);
  });

  it('旋转过的画布：命中点跟随世界变换换算回 UI 坐标', () => {
    const renderer = new ThreeUGUIRenderer(fakeRendererWithRect());
    renderer.createNode({
      ...worldCanvasNode(),
      canvas: {
        renderMode: 'WorldSpace',
        scaleFactor: 1,
        sortOrder: 0,
        world: {
          position: { x: 100, y: 0, z: 0 }, // 挪出相机射线所在平面，避免「射线在平面内」的退化命中
          rotation: { x: 0, y: 90, z: 0 }, // 面板转向 +x 侧面
          size: { width: 0, height: 0 },
        },
      },
    });
    renderer.setWorldCamera(worldCamera());

    // 面板侧对相机（法线 +x），沿 -z 的视线与面板平行且不在面内 → 无交点
    expect(renderer.hitTestWorld(320, 180)).toBeNull();
  });

  it('world.position 偏移：命中点跟随画布世界位置', () => {
    const renderer = new ThreeUGUIRenderer(fakeRendererWithRect());
    renderer.createNode({
      ...worldCanvasNode(),
      canvas: {
        renderMode: 'WorldSpace',
        scaleFactor: 1,
        sortOrder: 0,
        world: {
          position: { x: 100, y: -50, z: 0 }, // 画布中心搬到世界 (100, -50)
          rotation: { x: 0, y: 0, z: 0 },
          size: { width: 0, height: 0 },
        },
      },
    });
    renderer.setWorldCamera(worldCamera());

    // 画布对象在世界 (100,-50)：applyRect 不得把 position 覆写回屏幕中心
    expect(renderer['scene'].getObjectByName('ugui-1')!.position).toMatchObject({ x: 100, y: -50, z: 0 });
    // UI (100, 50) → 世界 (-120, 80) → client (200, 100)
    const offsetHit = renderer.hitTestWorld(200, 100);
    expect(offsetHit?.x).toBeCloseTo(100, 5);
    expect(offsetHit?.y).toBeCloseTo(50, 5);
    // 面板下边界外（世界 y > 130 → UI y < 0）
    expect(renderer.hitTestWorld(200, -20)).toBeNull();
  });

  it('运行时切换 Overlay → WorldSpace：canvas diff 更新模式与 3D 摆放', () => {
    const renderer = new ThreeUGUIRenderer(fakeRendererWithRect());
    renderer.createNode(canvasNode()); // Overlay
    renderer.setWorldCamera(worldCamera());
    expect(renderer.hitTestWorld(320, 180)).toBeNull();

    renderer.updateNode(1, {
      canvas: {
        renderMode: 'WorldSpace',
        scaleFactor: 1,
        sortOrder: 0,
        world: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0 },
          size: { width: 0, height: 0 },
        },
      },
    });
    expect(renderer.hitTestWorld(420, 230)).toEqual({ x: 420, y: 230 });
  });

  it('setDefaultWorldCamera 自动回落 + hitTestWorldCanvas 多面板按距离返回', () => {
    const fake = fakeRendererWithRect();
    (fake as unknown as { getSize: (v: THREE.Vector2) => THREE.Vector2 }).getSize = (v) => v.set(640, 360);
    const renderer = new ThreeUGUIRenderer(fake);
    // 远面板在 z = -5，近面板在 z = 2
    renderer.createNode({
      ...canvasNode(),
      id: 10,
      canvas: {
        renderMode: 'WorldSpace',
        scaleFactor: 1,
        sortOrder: 0,
        world: { position: { x: 0, y: 0, z: -5 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 0, height: 0 } },
      },
    });
    renderer.createNode({
      ...canvasNode(),
      id: 20,
      canvas: {
        renderMode: 'WorldSpace',
        scaleFactor: 1,
        sortOrder: 0,
        world: { position: { x: 0, y: 0, z: 2 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 0, height: 0 } },
      },
    });

    const cam = worldCamera();
    renderer.setDefaultWorldCamera(() => cam);

    const farHit = renderer.hitTestWorldCanvas(10, 320, 180);
    const nearHit = renderer.hitTestWorldCanvas(20, 320, 180);
    expect(farHit).not.toBeNull();
    expect(nearHit).not.toBeNull();
    expect(nearHit!.distance).toBeLessThan(farHit!.distance);
    expect(nearHit!.x).toBeCloseTo(320, 4);
    expect(nearHit!.y).toBeCloseTo(180, 4);
  });

  it('worldDepthTest=true 的 WorldSpace 画布走 renderWorldDepth（不清深度），render() 跳过它', () => {
    const calls: string[] = [];
    const fake = fakeRendererWithRect();
    fake.clearDepth = () => { calls.push('clearDepth'); };
    fake.render = () => { calls.push('render'); };
    const renderer = new ThreeUGUIRenderer(fake);
    renderer.createNode({
      ...canvasNode(),
      id: 1,
      canvas: {
        renderMode: 'WorldSpace',
        scaleFactor: 1,
        sortOrder: 0,
        worldDepthTest: true,
        world: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 0, height: 0 } },
      },
    });
    renderer.setDefaultWorldCamera(() => worldCamera());

    renderer.renderWorldDepth();
    expect(calls).toEqual(['render']);

    calls.length = 0;
    renderer.render();
    expect(calls).toEqual([]);
  });

  it('Canvas scaleFactor=2 时返回 UI 视口坐标（供 GraphicRaycaster 除以 scaleFactor 还原中心）', () => {
    const fake = fakeRendererWithRect();
    (fake as unknown as { getSize: (v: THREE.Vector2) => THREE.Vector2 }).getSize = (v) => v.set(640, 360);
    const renderer = new ThreeUGUIRenderer(fake);
    // 逻辑 rect 640×360，scaleFactor=2 → 世界宽 1280×720，中心世界坐标 (0,0)
    renderer.createNode({
      ...worldCanvasNode(),
      canvas: {
        renderMode: 'WorldSpace',
        scaleFactor: 2,
        sortOrder: 0,
        world: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 0, height: 0 } },
      },
    });
    renderer.setWorldCamera(worldCamera());

    // 命中世界原点 (0,0) = 逻辑画布中心 (320,180) → 返回视口坐标 (640,360)，除以 scaleFactor=2 恰好为 (320,180)
    const hit = renderer.hitTestWorldCanvas(1, 320, 180);
    expect(hit).not.toBeNull();
    expect(hit!.x).toBeCloseTo(640, 4);
    expect(hit!.y).toBeCloseTo(360, 4);
  });

  it('超出相机 near / far 裁剪面的不可见面板不命中', () => {
    const renderer = new ThreeUGUIRenderer(fakeRendererWithRect());
    renderer.createNode(worldCanvasNode()); // 面板在 z=0，相机在 z=100（距离 100）

    const farClipped = new THREE.OrthographicCamera(-320, 320, 180, -180, 0.1, 10);
    farClipped.position.set(0, 0, 100);
    farClipped.lookAt(0, 0, 0);
    farClipped.updateProjectionMatrix();
    renderer.setWorldCamera(farClipped);
    expect(renderer.hitTestWorld(320, 180)).toBeNull();

    const nearClipped = new THREE.OrthographicCamera(-320, 320, 180, -180, 150, 1000);
    nearClipped.position.set(0, 0, 100);
    nearClipped.lookAt(0, 0, 0);
    nearClipped.updateProjectionMatrix();
    renderer.setWorldCamera(nearClipped);
    expect(renderer.hitTestWorld(320, 180)).toBeNull();
  });

  it('worldDepthTest=true 时被前方 3D 模型遮挡的面板不可点击，模型移到后方或关深度后可点击', () => {
    const renderer = new ThreeUGUIRenderer(fakeRendererWithRect());
    renderer.createNode({
      ...worldCanvasNode(),
      canvas: {
        renderMode: 'WorldSpace',
        scaleFactor: 1,
        sortOrder: 0,
        worldDepthTest: true,
        world: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 0, height: 0 } },
      },
    });
    renderer.setWorldCamera(worldCamera());

    const worldScene = new THREE.Scene();
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(100, 100, 10),
      new THREE.MeshBasicMaterial({ depthWrite: true }),
    );
    wall.position.set(0, 0, 50); // 位于相机 (z=100) 与面板 (z=0) 之间
    worldScene.add(wall);
    renderer.setWorldScene(() => worldScene);

    // 中心被墙挡住 → 不可点；右侧空旷处 (x=+200 → clientX=520) 未被墙挡住 → 可点
    expect(renderer.hitTestWorld(320, 180)).toBeNull();
    expect(renderer.hitTestWorld(520, 180)).not.toBeNull();

    wall.visible = false;
    expect(renderer.hitTestWorld(320, 180)).not.toBeNull();
    wall.visible = true;
    worldScene.visible = false;
    expect(renderer.hitTestWorld(320, 180)).not.toBeNull();
    worldScene.visible = true;
    wall.material.visible = false;
    expect(renderer.hitTestWorld(320, 180)).not.toBeNull();
    wall.material.visible = true;
    const first = new THREE.MeshBasicMaterial({ depthWrite: true });
    const actual = new THREE.MeshBasicMaterial({ depthWrite: false });
    const multiWall = new THREE.Mesh(new THREE.PlaneGeometry(100,100), [first, actual]);
    multiWall.geometry.clearGroups();
    multiWall.geometry.addGroup(0,6,1);
    multiWall.position.z = 50;
    worldScene.add(multiWall);
    wall.visible = false;
    expect(renderer.hitTestWorld(320,180)).not.toBeNull();
    actual.depthWrite = true;
    expect(renderer.hitTestWorld(320,180)).toBeNull();
    actual.visible = false;
    expect(renderer.hitTestWorld(320,180)).not.toBeNull();
    worldScene.remove(multiWall);
    multiWall.geometry.dispose();
    first.dispose();
    actual.dispose();
    wall.visible = true;

    // 墙移到面板后方 (z=-50) → 中心恢复可点
    wall.position.set(0, 0, -50);
    expect(renderer.hitTestWorld(320, 180)).not.toBeNull();
  });

  it('兼容 Native 渲染器（无 renderer.getSize、无 camera.matrixWorldInverse）的 3D 射线命中', () => {
    const nativeLikeRenderer = {
      domElement: { width: 1280, height: 720 },
      getDrawingBufferSize: (out: THREE.Vector2) => out.set(1280, 720),
      getPixelRatio: () => 2,
    } as unknown as THREE.WebGLRenderer;
    const renderer = new ThreeUGUIRenderer(nativeLikeRenderer);
    renderer.createNode(worldCanvasNode());

    const cam = worldCamera();
    cam.updateMatrixWorld();
    cam.updateMatrixWorld = () => {};
    cam.updateWorldMatrix = () => {};
    (cam as unknown as { matrixWorldInverse?: THREE.Matrix4 }).matrixWorldInverse = undefined;
    renderer.setWorldCamera(cam);

    const hit = renderer.hitTestWorldCanvas(1, 320, 180);
    expect(hit).not.toBeNull();
    expect(hit!.x).toBeCloseTo(320, 4);
    expect(hit!.y).toBeCloseTo(180, 4);
  });
});

describe('图集与九宫格（atlas / slices 元数据）', () => {
  /** 准备一张「已就绪」的贴图（测试环境没有真实图片解码） */
  function fakeTexture(width: number, height: number): THREE.Texture {
    const texture = new THREE.Texture();
    (texture as unknown as { image: { width: number; height: number } }).image = { width, height };
    return texture;
  }

  function createRenderer() {
    return new ThreeUGUIRenderer(fakeRenderer(), {
      loadTexture: async () => fakeTexture(200, 100),
      loadAtlasTexture: async () => fakeTexture(512, 256),
      spriteAtlas: {
        load: async () => {},
        sprite: (path) =>
          path === 'res://ui/btn'
            ? {
                image: 'atlas/ui.png',
                x: 10,
                y: 20,
                width: 100,
                height: 60,
                slice: { left: 6, top: 8, right: 6, bottom: 8 },
              }
            : null,
        slice: (path) => (path === 'res://ui/plain' ? { left: 4, top: 4, right: 4, bottom: 4 } : null),
      },
    });
  }

  /** applySprite 是异步的（等 atlas.load + 贴图），等一轮宏任务即可 */
  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  function spriteNode(overrides: Partial<UGUIRenderNode> = {}): UGUIRenderNode {
    return {
      ...imageNode(),
      id: 2,
      imageType: 'Sliced',
      sprite: 'res://ui/btn',
      ...overrides,
    } as UGUIRenderNode;
  }

  it('图集碎图：UV 取自子区域，尺寸与九宫格按子图算', async () => {
    const renderer = createRenderer();
    renderer.createNode(canvasNode());
    renderer.createNode(spriteNode());
    await flush();

    const record = renderer['records'].get(2)!;
    // 九宫格边框来自图集元数据（协议没给）
    expect(record.imageState.border).toEqual({ left: 6, top: 8, right: 6, bottom: 8 });
    // 九宫格/平铺按子图尺寸切
    expect(record.textureSize).toEqual({ width: 100, height: 60 });
    // UV 窗口 = 子图在 512×256 大图里的位置（v 以底部为 0）
    expect(record.uvWindow!.u0).toBeCloseTo(10 / 512, 6);
    expect(record.uvWindow!.u1).toBeCloseTo(110 / 512, 6);
    expect(record.uvWindow!.v1).toBeCloseTo(1 - 20 / 256, 6);
    expect(record.uvWindow!.v0).toBeCloseTo(1 - 80 / 256, 6);

    const uv = record.geometry!.attributes.uv as THREE.BufferAttribute;
    let minU = 1;
    let maxU = 0;
    let minV = 1;
    let maxV = 0;
    for (let i = 0; i < uv.count; i++) {
      minU = Math.min(minU, uv.getX(i));
      maxU = Math.max(maxU, uv.getX(i));
      minV = Math.min(minV, uv.getY(i));
      maxV = Math.max(maxV, uv.getY(i));
    }
    // 所有 UV 都落在子图窗口内，不会画到图集其它碎图上
    expect(minU).toBeCloseTo(record.uvWindow!.u0, 6);
    expect(maxU).toBeCloseTo(record.uvWindow!.u1, 6);
    expect(minV).toBeCloseTo(record.uvWindow!.v0, 6);
    expect(maxV).toBeCloseTo(record.uvWindow!.v1, 6);
    // Sliced 是九宫格 → 9 个 quad
    expect(uv.count).toBe(36);
    // sRGB：对齐 Unity TextureImporter 普通贴图 sRGB=true（否则颜色发白）
    expect(record.material!.map!.colorSpace).toBe(THREE.SRGBColorSpace);
  });

  it('独立图片：九宫格来自 slices.json', async () => {
    const renderer = createRenderer();
    renderer.createNode(canvasNode());
    renderer.createNode(spriteNode({ sprite: 'res://ui/plain' }));
    await flush();

    const record = renderer['records'].get(2)!;
    expect(record.uvWindow).toBeNull();
    expect(record.textureSize).toEqual({ width: 200, height: 100 });
    expect(record.imageState.border).toEqual({ left: 4, top: 4, right: 4, bottom: 4 });
  });

  it('协议显式给的 spriteBorder 优先于资产元数据', async () => {
    const renderer = createRenderer();
    renderer.createNode(canvasNode());
    renderer.createNode(
      spriteNode({ spriteBorder: { left: 1, top: 2, right: 3, bottom: 4 } }),
    );
    await flush();

    expect(renderer['records'].get(2)!.imageState.border).toEqual({ left: 1, top: 2, right: 3, bottom: 4 });
  });
});

describe('ThreeUGUIRenderer', () => {
  it('createNode：rect 落到正交 UI 相机坐标系（左上原点，y 翻转）', () => {
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    renderer.createNode(imageNode());

    const canvasObject = renderer['scene'].getObjectByName('ugui-1')!;
    const imageObject = renderer['scene'].getObjectByName('ugui-2')!;
    expect(canvasObject.renderOrder).toBe(0);
    expect(imageObject.renderOrder).toBe(1);

    const mesh = imageObject.children[0] as THREE.Mesh;
    const material = mesh.material as THREE.MeshBasicMaterial;
    expect(mesh.position.x).toBeCloseTo(0, 5);
    expect(mesh.position.y).toBeCloseTo(0, 5);
    // 节点间是真实父子层级：局部坐标 = 自身中心 - 画布中心（y 翻转）
    expect(imageObject.position.x).toBeCloseTo(60 - 320, 5);
    expect(imageObject.position.y).toBeCloseTo(180 - 45, 5);
    // 世界里仍是画布坐标 (60, -45)
    const world = imageObject.getWorldPosition(new THREE.Vector3());
    expect(world.x).toBeCloseTo(60, 5);
    expect(world.y).toBeCloseTo(-45, 5);
    expect(mesh.scale.x).toBeCloseTo(100, 5);
    expect(mesh.scale.y).toBeCloseTo(50, 5);

    // 颜色走**顶点色**（材质保持白色，才能跨节点共享 / 合批）：
    // sRGB 意图值 → linear，带 alpha（itemSize 4 → USE_COLOR_ALPHA）
    const record = renderer['records'].get(2)!;
    const colors = record.geometry!.getAttribute('color') as THREE.BufferAttribute;
    expect(material.vertexColors).toBe(true);
    expect(material.color.getHex()).toBe(0xffffff);
    expect(colors.itemSize).toBe(4);
    expect(colors.getX(0)).toBeCloseTo(1, 3);
    expect(colors.getY(0)).toBeCloseTo(0, 3);
    expect(colors.getZ(0)).toBeCloseTo(0, 3);
    expect(colors.getW(0)).toBeCloseTo(1, 3);
    expect(material.depthTest).toBe(false);
  });

  it('updateNode：diff 只改对应字段，CanvasScaler 变化会同步子孙位置', () => {
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    renderer.createNode(imageNode());

    renderer.updateNode(2, { color: { r: 0, g: 255, b: 0, a: 1 } });
    const mesh = renderer['scene'].getObjectByName('ugui-2')!.children[0] as THREE.Mesh;
    const record = renderer['records'].get(2)!;
    let colors = record.geometry!.getAttribute('color') as THREE.BufferAttribute;
    expect(colors.getY(0)).toBeCloseTo(1, 3);
    expect(colors.getX(0)).toBeCloseTo(0, 3);

    // 颜色是 sRGB 意图值，写进顶点色前必须转 linear（对齐 Unity Linear 工程）；
    // 漏转会让遮罩/面板明显偏亮（如菜单 OVERLAY_BG #030816@0.88）
    renderer.updateNode(2, { color: { r: 3, g: 8, b: 22, a: 1 } });
    colors = record.geometry!.getAttribute('color') as THREE.BufferAttribute;
    expect(colors.getX(0)).toBeCloseTo(0.00091, 5); // sRGB 3/255 → linear（非 0.0118）
    expect(colors.getY(0)).toBeCloseTo(0.00243, 5);
    expect(colors.getZ(0)).toBeCloseTo(0.008, 3); // sRGB 22/255 → linear（非 0.0863）

    renderer.updateNode(1, { canvas: { renderMode: 'Overlay', scaleFactor: 2, sortOrder: 0 } });
    // 位置 / 缩放统一在 render() 前同步（见 fakeRenderer 注释），这里触发一次
    renderer.render();
    const imageObject = renderer['scene'].getObjectByName('ugui-2')!;
    expect(imageObject.position.x).toBeCloseTo((60 - 320) * 2, 5);
    expect(imageObject.position.y).toBeCloseTo((180 - 45) * 2, 5);
    expect(mesh.scale.x).toBeCloseTo(200, 5);

    renderer.updateNode(2, { active: false, renderOrder: 5 });
    expect(imageObject.visible).toBe(false);
    expect(imageObject.renderOrder).toBe(5);
  });

  it('remove/clear 释放材质与几何', () => {
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    renderer.createNode(imageNode());
    expect(renderer['records'].size).toBe(2);

    renderer.removeNode(2);
    expect(renderer['records'].size).toBe(1);
    expect(renderer['scene'].getObjectByName('ugui-2')).toBeUndefined();

    renderer.clear();
    expect(renderer['records'].size).toBe(0);
    expect(renderer['scene'].children).toHaveLength(0);
  });

  it('Radial360 填充：扇形三角扇，起点/扫向与 Unity 一致', () => {
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode({
      ...imageNode(),
      imageType: 'Filled',
      fillMethod: 'Radial360',
      fillOrigin: 'Bottom',
      fillAmount: 0.25,
    });

    const geometry = renderer['records'].get(2)!.geometry!;
    const segments = Math.ceil(64 * 0.25); // 16
    expect(geometry.index!.count).toBe(segments * 3);
    expect(geometry.attributes.position.count).toBe(segments + 2);

    const position = geometry.attributes.position as THREE.BufferAttribute;
    const uv = geometry.attributes.uv as THREE.BufferAttribute;
    // 圆心在局部原点，UV 中点
    expect(position.getY(0)).toBeCloseTo(0, 5);
    expect(uv.getX(0)).toBeCloseTo(0.5, 5);
    expect(uv.getY(0)).toBeCloseTo(0.5, 5);
    // origin=Bottom：首弧点在正下方（局部 y=-0.5，贴图底部 v=0），末弧点在正左（x=-0.5）
    expect(position.getX(1)).toBeCloseTo(0, 5);
    expect(position.getY(1)).toBeCloseTo(-0.5, 5);
    expect(uv.getY(1)).toBeCloseTo(0, 5);
    expect(position.getX(segments + 1)).toBeCloseTo(-0.5, 5);
    expect(position.getY(segments + 1)).toBeCloseTo(0, 5);
  });

  it('Radial360 fillAmount=1：完整圆盘', () => {
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode({
      ...imageNode(),
      imageType: 'Filled',
      fillMethod: 'Radial360',
      fillOrigin: 'Right',
      fillAmount: 1,
    });
    const geometry = renderer['records'].get(2)!.geometry!;
    expect(geometry.index!.count).toBe(64 * 3);
    expect(geometry.attributes.position.count).toBe(66);
  });

  it('localScale：object 承载缩放（mesh 只留 rect 尺寸），围绕 pivot 补偿摆位', () => {
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    renderer.createNode(imageNode());
    const imageObject = renderer['scene'].getObjectByName('ugui-2')!;
    const mesh = imageObject.children[0] as THREE.Mesh;
    expect(imageObject.scale.x).toBeCloseTo(1, 5);
    expect(mesh.scale.x).toBeCloseTo(100, 5);

    // 默认 pivot (0.5,0.5)：中心缩放，rect 中心位置不变
    renderer.updateNode(2, { scale: { x: 2, y: 0.5 } });
    renderer.render();
    expect(imageObject.scale.x).toBeCloseTo(2, 5);
    expect(imageObject.scale.y).toBeCloseTo(0.5, 5);
    expect(imageObject.scale.z).toBeCloseTo(1, 5);
    // mesh.scale 不乘 localScale（object 级联才是最终尺寸），UV/网格换算不受影响
    expect(mesh.scale.x).toBeCloseTo(100, 5);
    expect(mesh.scale.y).toBeCloseTo(50, 5);
    expect(imageObject.position.x).toBeCloseTo(60 - 320, 5);
    expect(imageObject.position.y).toBeCloseTo(180 - 45, 5);

    // pivot (0,0) 左上：缩放围绕世界 (10,20) —— x 外推 2 倍、y 外推 0.5 倍
    // scaledCenter = (10 + 50×2, 20 + 25×0.5) = (110, 32.5)
    renderer.updateNode(2, { pivot: { x: 0, y: 0 } });
    renderer.render();
    expect(imageObject.position.x).toBeCloseTo(110 - 320, 5);
    expect(imageObject.position.y).toBeCloseTo(180 - 32.5, 5);
  });

  it('localScale 会级联到子节点（对齐 Unity Transform.localScale）', () => {
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    renderer.createNode(imageNode());
    renderer.createNode({ ...imageNode(), id: 3, parentId: 2, rect: { x: 20, y: 30, width: 40, height: 40 } });
    const child = renderer['scene'].getObjectByName('ugui-3')!;

    // 缩放前：子中心 (40,50) → 相对父中心 (60,45) UI 偏移 (-20, +5)，three y 取负
    expect(child.position.x).toBeCloseTo(-20, 5);
    expect(child.position.y).toBeCloseTo(-5, 5);
    const before = child.getWorldPosition(new THREE.Vector3());

    // 父 scale 2：子世界位置围绕父 pivot（= 父中心 (60,45)）被级联拉远 2 倍
    renderer.updateNode(2, { scale: { x: 2, y: 2 } });
    renderer.render();
    const after = child.getWorldPosition(new THREE.Vector3());
    const pivotCenter = new THREE.Vector3(60, -45, 0);
    expect(after.x).toBeCloseTo(pivotCenter.x + (before.x - pivotCenter.x) * 2, 5);
    expect(after.y).toBeCloseTo(pivotCenter.y + (before.y - pivotCenter.y) * 2, 5);
  });
});

describe('文本光栅化（按渲染缓冲倍数 1:1 对齐物理像素）', () => {
  /** node 环境没有 DOM：给 applyText 一个能记录尺寸的假 canvas/2d context */
  function installFakeTextDom(): Array<{ width: number; height: number }> {
    const created: Array<{ width: number; height: number }> = [];
    const fakeContext = {
      font: '',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      lineJoin: 'round',
      lineCap: 'round',
      textBaseline: 'alphabetic',
      measureText: (text: string) => ({ width: text.length * 12 }),
      fillText: () => {},
      strokeText: () => {},
      fillRect: () => {},
      clearRect: () => {},
      scale: () => {},
      translate: () => {},
      save: () => {},
      restore: () => {},
    };
    vi.stubGlobal('window', { devicePixelRatio: 3 });
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        const canvas = { tag, width: 0, height: 0, getContext: () => fakeContext };
        created.push(canvas);
        return canvas;
      },
    });
    return created;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function textNode(): UGUIRenderNode {
    return {
      ...imageNode(),
      type: 'text',
      sprite: undefined,
      text: '得分',
      fontSize: 28,
      alignment: 'MiddleCenter',
    } as UGUIRenderNode;
  }

  it('缓冲 2x 时纹理按 1:1 生成（rect 100×50 × screenScale 1 × 2）', () => {
    const created = installFakeTextDom();
    const renderer = new ThreeUGUIRenderer(fakeRenderer(2), { screenScale: () => 1 });
    renderer.createNode(canvasNode());
    renderer.createNode(textNode());

    // 文本进入共享图集：占地区域 = rect 100×50 × canvasScale 1 × screenScale 1 × 缓冲 2
    const record = renderer['records'].get(2)!;
    // 只有一张图集画布（不再逐文本建画布）；粗体探测会额外建一张 1×1 探针画布
    expect(created.filter((canvas) => canvas.width > 0)).toHaveLength(1);
    expect(record.atlasSlot?.width).toBe(200);
    expect(record.atlasSlot?.height).toBe(100);

    // 同参数不重光栅化（区域与重绘次数都不变）
    const versions = record.textVersions;
    renderer.updateNode(2, { text: '得分' });
    expect(record.textVersions).toBe(versions);
    expect(record.atlasSlot?.width).toBe(200);
  });

  it('screenScale 参与 rect 尺寸，缓冲倍数只做超采样；上限 3', () => {
    installFakeTextDom();
    const renderer = new ThreeUGUIRenderer(fakeRenderer(4), { screenScale: () => 2 });
    renderer.createNode(canvasNode());
    renderer.createNode(textNode());

    // 屏幕像素 100×50 × 2（screenScale）= 200×100；× 3（缓冲倍数封顶）= 600×300
    const record = renderer['records'].get(2)!;
    expect(record.atlasSlot?.width).toBe(600);
    expect(record.atlasSlot?.height).toBe(300);
  });

  it('缓冲 1x（retina 关闭）时光栅也是 1:1，不做 3 倍超采样', () => {
    installFakeTextDom();
    const renderer = new ThreeUGUIRenderer(fakeRenderer(1), { screenScale: () => 1 });
    renderer.createNode(canvasNode());
    renderer.createNode(textNode());

    const record = renderer['records'].get(2)!;
    expect(record.atlasSlot?.width).toBe(100);
    expect(record.atlasSlot?.height).toBe(50);
  });
});

describe('默认字体族（与 Unity 共用项目字体）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('未指定 font 时用 HaoTS Sans，显式 font 覆盖默认', () => {
    const fakeContext = {
      font: '',
      measureText: (text: string) => ({ width: text.length * 12 }),
    };
    vi.stubGlobal('document', {
      createElement: (tag: string) =>
        tag === 'style'
          ? { tag, textContent: '', setAttribute: () => {} }
          : { tag, width: 0, height: 0, getContext: () => fakeContext },
      head: { appendChild: () => {} },
    });

    const measurer = new CanvasTextMeasurer();
    measurer.measureWidth('得分', { fontSize: 28, font: '' });
    expect(fakeContext.font).toContain('HaoTS Sans');

    measurer.measureWidth('得分', { fontSize: 28, font: 'Microsoft YaHei' });
    expect(fakeContext.font).toContain('Microsoft YaHei');
    expect(fakeContext.font).not.toContain('HaoTS Sans');
  });
});
