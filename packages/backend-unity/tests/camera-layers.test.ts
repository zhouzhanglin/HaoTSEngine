import { describe, expect, it, vi } from 'vitest';
import { Camera, Light, MeshRenderer } from '@haots/core';
import type { PuertsBridge } from '../src/bridge';
import { UnityScene } from '../src/scene';

type LayerCalls = {
  objectLayer: { id: number; layer: number }[];
  cameraMask: { id: number; mask: number }[];
  cameraRT: { id: number; width: number; height: number }[];
};

/** 只关心层/RT 相关的桥调用，其余方法用 Proxy 统一返回 vi.fn() */
function createFakeBridge() {
  const calls: LayerCalls = { objectLayer: [], cameraMask: [], cameraRT: [] };

  const stubs: Record<string, unknown> = {
    SetObjectLayer: (id: number, layer: number) => {
      calls.objectLayer.push({ id, layer });
    },
    SetCameraLayerMask: (id: number, mask: number) => {
      calls.cameraMask.push({ id, mask });
    },
    SetCameraRenderTarget: (id: number, width: number, height: number) => {
      calls.cameraRT.push({ id, width, height });
    },
  };

  const bridge = new Proxy(stubs, {
    get(target, property) {
      if (typeof property !== 'string') return undefined;
      if (!(property in target)) target[property] = vi.fn();
      return target[property];
    },
  });

  return { bridge: bridge as unknown as PuertsBridge, calls };
}

describe('UnityScene 渲染层 / RenderTexture 下发', () => {
  it('MeshRenderer.layer 与 Light.layer 走 SetObjectLayer', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const meshEntity = scene.createEntity('mesh');
    meshEntity.addComponent(new MeshRenderer({ primitive: 'box', layer: 30 }));
    const lightEntity = scene.createEntity('light');
    lightEntity.addComponent(new Light({ type: 'directional', layer: 30 }));

    expect(calls.objectLayer).toEqual([
      { id: meshEntity.id, layer: 30 },
      { id: lightEntity.id, layer: 30 },
    ]);
  });

  it('Camera.cullingMask / renderTexture 走 SetCameraLayerMask / SetCameraRenderTarget，desc 变化重发', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const cameraEntity = scene.createEntity('cam');
    const camera = cameraEntity.addComponent(
      new Camera({ cullingMask: 1 << 30, renderTexture: { width: 512, height: 384 } }),
    );

    expect(calls.cameraMask).toEqual([{ id: cameraEntity.id, mask: 1 << 30 }]);
    expect(calls.cameraRT).toEqual([{ id: cameraEntity.id, width: 512, height: 384 }]);

    // desc 换新（尺寸/掩码变化）→ 版本号变化 → 逐帧重发
    calls.cameraMask.length = 0;
    calls.cameraRT.length = 0;
    camera.desc = { cullingMask: 0xff, renderTexture: { width: 256, height: 256 } };
    scene.lateUpdate({ dt: 0, elapsed: 0, frame: 0 });

    expect(calls.cameraMask).toEqual([{ id: cameraEntity.id, mask: 0xff }]);
    expect(calls.cameraRT).toEqual([{ id: cameraEntity.id, width: 256, height: 256 }]);
  });

  it('没有 cullingMask / renderTexture 时不下发可选方法', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    scene.createEntity('plain').addComponent(new Camera({ fov: 50 }));
    scene.createEntity('mesh').addComponent(new MeshRenderer({ primitive: 'box' }));

    expect(calls.cameraMask).toHaveLength(0);
    expect(calls.cameraRT).toHaveLength(0);
    expect(calls.objectLayer).toHaveLength(0);
  });

  it('Camera.transparencySortMode 走 SetCameraTransparencySortMode（default=0 / perspective=1 / orthographic=2）', () => {
    const sortCalls: Array<{ id: number; mode: number }> = [];
    const { bridge } = createFakeBridge();
    (bridge as unknown as Record<string, unknown>).SetCameraTransparencySortMode = (id: number, mode: number) => {
      sortCalls.push({ id, mode });
    };
    const scene = new UnityScene(bridge);

    const cam = scene.createEntity('cam');
    cam.addComponent(new Camera({ fov: 45, transparencySortMode: 'orthographic' }));

    expect(sortCalls).toEqual([{ id: cam.id, mode: 2 }]);
  });

  it('旧桥没有新方法时静默降级，不抛错', () => {
    // 全方法 Proxy，但三个新方法（SetObjectLayer 等）不存在 = 模拟旧桥程序集
    const missing = new Set(['SetObjectLayer', 'SetCameraLayerMask', 'SetCameraRenderTarget']);
    const stubs: Record<string, unknown> = {};
    const bridge = new Proxy(stubs, {
      get(target, property) {
        if (typeof property !== 'string') return undefined;
        if (missing.has(property)) return undefined;
        if (!(property in target)) target[property] = vi.fn();
        return target[property];
      },
    }) as unknown as PuertsBridge;
    const scene = new UnityScene(bridge);

    expect(() => {
      scene.createEntity('mesh').addComponent(new MeshRenderer({ layer: 30 }));
      scene.createEntity('cam').addComponent(
        new Camera({ cullingMask: 1 << 30, renderTexture: { width: 64, height: 64 } }),
      );
      scene.createEntity('lamp').addComponent(new Light({ layer: 30 }));
    }).not.toThrow();
  });
});
