import { describe, expect, it, vi } from 'vitest';
import { ParticleSystem } from '@haots/core';
import type { PuertsBridge } from '../src/bridge';
import { UnityScene } from '../src/scene';

function createFakeBridge() {
  const calls = {
    create: [] as string[],
    setGeometry: [] as number[],
    updateGeometry: [] as Array<{ id: number; colors: string }>,
    mode: [] as string[],
    billboard: [] as number[],
    color: [] as number[],
  };

  const stubs: Record<string, unknown> = {
    CreateObject: (_id: number, kind: string) => calls.create.push(kind),
    SetMeshGeometry: (id: number) => calls.setGeometry.push(id),
    UpdateMeshGeometry: (id: number, _positions: string, _normals: string, colors: string) => {
      calls.updateGeometry.push({ id, colors });
    },
    SetMeshRenderMode: (_id: number, blending: string) => calls.mode.push(blending),
    SetMeshBillboard: (id: number, enabled: boolean) => {
      if (enabled) calls.billboard.push(id);
    },
    SetMeshColor: (id: number) => calls.color.push(id),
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

describe('UnityScene 粒子', () => {
  it('挂载时全量建网格，并配置 unlit / additive / billboard', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);
    const entity = scene.createEntity('fx');
    entity.addComponent(new ParticleSystem({ capacity: 4, seed: 1 }));

    expect(calls.create).toEqual(['empty', 'empty']);
    expect(calls.setGeometry).toEqual([entity.id]);
    expect(calls.mode).toEqual(['additive']);
    // 粒子顶点是绝对坐标，整块 billboard 会绕原点二次旋转导致位置错位 —— 必须不开
    expect(calls.billboard).toEqual([]);
    expect(calls.color).toEqual([entity.id]);
    expect(calls.updateGeometry).toHaveLength(0);
  });

  it('逐帧只推顶点与顶点色，不重推材质或全量几何', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);
    const entity = scene.createEntity('fx');
    const fx = entity.addComponent(new ParticleSystem({ capacity: 4, seed: 2 }));
    fx.emit(2, 1, 2, 3);

    lateUpdate(scene);

    expect(calls.updateGeometry).toHaveLength(1);
    expect(calls.updateGeometry[0].id).toBe(entity.id);
    // alpha 已预乘进 RGB，顶点色每帧都要过桥（不能走 trail 那种只传位置的路）
    expect(calls.updateGeometry[0].colors.length).toBeGreaterThan(0);
    expect(calls.setGeometry).toHaveLength(1);
    expect(calls.mode).toHaveLength(1);

    // 只有 core 的 onUpdate 推进后版本才变；lateUpdate 不重复推同一版本
    fx.onUpdate({ dt: 1 / 60, elapsed: 0, frame: 0 });
    lateUpdate(scene);
    expect(calls.updateGeometry).toHaveLength(2);
  });

  it('摘掉组件后回到空对象', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);
    const entity = scene.createEntity('fx');
    const fx = entity.addComponent(new ParticleSystem({ capacity: 2 }));

    entity.removeComponent(fx);
    expect(calls.create).toEqual(['empty', 'empty', 'empty']);
  });
});
