import { describe, expect, it, vi } from 'vitest';
import { MeshRenderer, type MeshDesc } from '@haots/core';
import type { PuertsBridge } from '../src/bridge';
import { UnityScene } from '../src/scene';

type Calls = {
  albedo: { path: string; sx: number; sy: number }[];
  normal: { path: string; scale: number }[];
  orm: string[];
  emission: { color: number; path: string }[];
};

/** 只关心贴图槽位，其余桥接方法用 Proxy 统一返回 vi.fn() */
function createFakeBridge() {
  const calls: Calls = { albedo: [], normal: [], orm: [], emission: [] };

  const stubs: Record<string, unknown> = {
    SetMeshTexture: (id: number, path: string, sx: number, sy: number) => {
      calls.albedo.push({ path, sx, sy });
    },
    SetMeshNormalMap: (id: number, path: string, scale: number) => {
      calls.normal.push({ path, scale });
    },
    SetMeshOrmMap: (id: number, path: string) => {
      calls.orm.push(path);
    },
    SetMeshEmission: (id: number, color: number, path: string) => {
      calls.emission.push({ color, path });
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

function spawn(bridge: PuertsBridge, desc: MeshDesc) {
  const scene = new UnityScene(bridge);
  const entity = scene.createEntity('mesh');
  entity.addComponent(new MeshRenderer(desc));
  return scene;
}

describe('UnityScene 多贴图槽', () => {
  it('四个槽位都会下发（albedo 带平铺次数）', () => {
    const { bridge, calls } = createFakeBridge();
    spawn(bridge, {
      primitive: 'box',
      texture: 'res://textures/wall.png',
      textureRepeat: { x: 4, y: 2 },
      normalMap: 'res://textures/wall_n.png',
      normalScale: 0.8,
      ormMap: 'res://textures/wall_orm.png',
      emissive: 0x112233,
      emissiveMap: 'res://textures/wall_emissive.png',
    });

    expect(calls.albedo).toEqual([{ path: 'res://textures/wall.png', sx: 4, sy: 2 }]);
    expect(calls.normal).toEqual([{ path: 'res://textures/wall_n.png', scale: 0.8 }]);
    expect(calls.orm).toEqual(['res://textures/wall_orm.png']);
    expect(calls.emission).toEqual([{ color: 0x112233, path: 'res://textures/wall_emissive.png' }]);
  });

  it('没有贴图时也下发空路径，避免从有贴图的材质残留上一张', () => {
    const { bridge, calls } = createFakeBridge();
    spawn(bridge, { primitive: 'box' });

    expect(calls.albedo).toEqual([{ path: '', sx: 1, sy: 1 }]);
    expect(calls.normal).toEqual([{ path: '', scale: 1 }]);
    expect(calls.orm).toEqual(['']);
    expect(calls.emission).toEqual([{ color: 0, path: '' }]);
  });

  it('unlit 材质不采样附加槽位（省三次跨语言调用）', () => {
    const { bridge, calls } = createFakeBridge();
    spawn(bridge, {
      primitive: 'quad',
      unlit: true,
      texture: 'res://textures/glow.png',
      normalMap: 'res://textures/glow_n.png',
    });

    expect(calls.albedo).toHaveLength(1);
    expect(calls.normal).toHaveLength(0);
    expect(calls.orm).toHaveLength(0);
    expect(calls.emission).toHaveLength(0);
  });

  it('改材质参数会重新下发槽位（版本号驱动）', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);
    const entity = scene.createEntity('mesh');
    const mesh = entity.addComponent(new MeshRenderer({ primitive: 'box' }));

    mesh.desc = { ormMap: 'res://textures/new_orm.png' };
    // 材质外观在 lateUpdate 里同步（与帧调度顺序一致）
    scene.lateUpdate({ dt: 1 / 60, elapsed: 0, frame: 0 });

    expect(calls.orm[calls.orm.length - 1]).toBe('res://textures/new_orm.png');
  });
});
