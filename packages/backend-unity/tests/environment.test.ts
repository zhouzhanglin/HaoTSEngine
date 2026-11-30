import { describe, expect, it, vi } from 'vitest';
import type { PuertsBridge } from '../src/bridge';
import { UnityScene } from '../src/scene';

/** 只关心环境贴图两个方法的假桥接，其余一律 vi.fn() */
function createFakeBridge(result = true) {
  const calls = { set: [] as [string, number][], cleared: 0 };

  const stubs: Record<string, unknown> = {
    SetEnvironment: (path: string, intensity: number) => {
      calls.set.push([path, intensity]);
      return result;
    },
    ClearEnvironment: () => {
      calls.cleared++;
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

describe('UnityScene 环境贴图（IBL）', () => {
  it('声明 environment 能力', () => {
    const { bridge } = createFakeBridge();
    expect(new UnityScene(bridge).capabilities?.environment).toBe(true);
  });

  it('把 res:// 路径与强度透传给 C#', async () => {
    const { bridge, calls } = createFakeBridge(true);
    const scene = new UnityScene(bridge);

    await expect(scene.setEnvironment('res://env/studio.hdr', { intensity: 0.5 })).resolves.toBe(true);
    expect(calls.set).toEqual([['res://env/studio.hdr', 0.5]]);
  });

  it('默认强度是 1，负值钳到 0', async () => {
    const { bridge, calls } = createFakeBridge(true);
    const scene = new UnityScene(bridge);

    await scene.setEnvironment('res://env/studio.hdr');
    await scene.setEnvironment('res://env/studio.hdr', { intensity: -2 });

    expect(calls.set).toEqual([
      ['res://env/studio.hdr', 1],
      ['res://env/studio.hdr', 0],
    ]);
  });

  it('C# 加载失败时返回 false（游戏据此降级）', async () => {
    const { bridge } = createFakeBridge(false);
    const scene = new UnityScene(bridge);

    await expect(scene.setEnvironment('res://env/missing.hdr')).resolves.toBe(false);
  });

  it('传 null 走 ClearEnvironment', async () => {
    const { bridge, calls } = createFakeBridge(true);
    const scene = new UnityScene(bridge);

    await expect(scene.setEnvironment(null)).resolves.toBe(true);
    expect(calls.cleared).toBe(1);
    expect(calls.set).toHaveLength(0);
  });
});
