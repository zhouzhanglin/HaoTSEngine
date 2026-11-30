import { describe, expect, it, vi } from 'vitest';
import { LineSet } from '@haots/core';
import type { PuertsBridge } from '../src/bridge';
import { UnityScene } from '../src/scene';

type LineCall = {
  id: number;
  positions: string;
  colors: string;
  topology: string;
  color: number;
  opacity: number;
};

function createFakeBridge() {
  const calls = { set: [] as LineCall[], cleared: [] as number[] };

  const stubs: Record<string, unknown> = {
    SetLines: (
      id: number,
      positions: string,
      colors: string,
      topology: string,
      color: number,
      opacity: number,
    ) => {
      calls.set.push({ id, positions, colors, topology, color, opacity });
    },
    ClearLines: (id: number) => {
      calls.cleared.push(id);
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

describe('UnityScene 线段', () => {
  it('挂上 LineSet 立即下发顶点与样式', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const entity = scene.createEntity('lines');
    entity.addComponent(
      new LineSet({
        positions: new Float32Array([0, 0, 0, 1, 1, 1]),
        topology: 'strip',
        color: 0xff0000,
        opacity: 0.5,
      }),
    );

    expect(calls.set).toHaveLength(1);
    expect(calls.set[0]).toMatchObject({
      id: entity.id,
      topology: 'strip',
      color: 0xff0000,
      opacity: 0.5,
      colors: '',
    });
    expect(calls.set[0]!.positions.length).toBeGreaterThan(0);
  });

  it('顶点少于 2 个时走 ClearLines（C# 不建空网格）', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    scene.createEntity('dot').addComponent(new LineSet({ positions: new Float32Array([1, 2, 3]) }));

    expect(calls.set).toHaveLength(0);
    expect(calls.cleared).toHaveLength(1);
  });

  it('markDirty 后下一帧重新下发', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const line = scene
      .createEntity('trail')
      .addComponent(new LineSet({ positions: new Float32Array([0, 0, 0, 1, 0, 0]) }));

    lateUpdate(scene);
    expect(calls.set).toHaveLength(1);

    line.markDirty();
    lateUpdate(scene);
    expect(calls.set).toHaveLength(2);
  });

  it('摘掉组件时清除线段', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const entity = scene.createEntity('lines');
    const line = entity.addComponent(new LineSet({ positions: new Float32Array([0, 0, 0, 1, 0, 0]) }));

    entity.removeComponent(line);
    expect(calls.cleared).toContain(entity.id);
  });
});
