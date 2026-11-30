import { describe, expect, it, vi } from 'vitest';
import { TrailRenderer } from '@haots/core';
import type { PuertsBridge } from '../src/bridge';
import { UnityScene } from '../src/scene';

function createFakeBridge() {
  const calls = {
    setGeometry: [] as number[],
    updateGeometry: [] as number[],
    color: [] as number[],
    texture: [] as number[],
    renderMode: [] as number[],
  };

  const stubs: Record<string, unknown> = {
    SetMeshGeometry: (id: number) => {
      calls.setGeometry.push(id);
    },
    UpdateMeshGeometry: (id: number) => {
      calls.updateGeometry.push(id);
    },
    SetMeshColor: (id: number) => {
      calls.color.push(id);
    },
    SetMeshTexture: (id: number) => {
      calls.texture.push(id);
    },
    SetMeshRenderMode: (id: number) => {
      calls.renderMode.push(id);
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

function lateUpdate(scene: UnityScene): void {
  scene.lateUpdate({ dt: 1 / 60, elapsed: 0, frame: 0 });
}

describe('UnityScene 拖尾', () => {
  it('挂上时全量推一次几何', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const entity = scene.createEntity('trail');
    entity.addComponent(new TrailRenderer({ segments: 4 }));

    expect(calls.setGeometry).toEqual([entity.id]);
    expect(calls.updateGeometry).toHaveLength(0);
  });

  it('每帧只调一次 UpdateMeshGeometry，不重推材质外观', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const entity = scene.createEntity('trail');
    const trail = entity.addComponent(new TrailRenderer({ segments: 4, minDistance: 0 }));

    const colorCount = calls.color.length;
    const textureCount = calls.texture.length;
    const modeCount = calls.renderMode.length;

    trail.push({ x: 0, y: 0, z: 0 });
    trail.push({ x: 1, y: 0, z: 0 });
    lateUpdate(scene);

    expect(calls.updateGeometry).toHaveLength(1);
    expect(calls.setGeometry).toHaveLength(1); // 没有退回全量重建
    expect(calls.color).toHaveLength(colorCount);
    expect(calls.texture).toHaveLength(textureCount);
    expect(calls.renderMode).toHaveLength(modeCount);
  });

  it('没 push 就不推顶点（不发空调用）', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    scene.createEntity('trail').addComponent(new TrailRenderer({ segments: 4 }));
    lateUpdate(scene);
    lateUpdate(scene);

    expect(calls.updateGeometry).toHaveLength(0);
  });

  it('改颜色走材质外观，不走顶点', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const trail = scene.createEntity('trail').addComponent(new TrailRenderer({ segments: 4 }));
    const colorCount = calls.color.length;

    trail.setColor(0xff0000);
    lateUpdate(scene);

    expect(calls.color.length).toBeGreaterThan(colorCount);
    expect(calls.updateGeometry).toHaveLength(0);
  });
});
