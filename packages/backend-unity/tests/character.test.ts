import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from '@haots/core';
import type { PuertsBridge } from '../src/bridge';
import { UnityPhysicsWorld } from '../src/physics';

type CharacterCall = {
  handle: number;
  objectId: number;
  radius: number;
  height: number;
  slopeLimit: number;
  stepOffset: number;
};

/** 只关心角色控制器相关方法，其余桥接方法用 Proxy 统一返回 vi.fn() */
function createFakeBridge(initialMoveFlags = 0) {
  const calls = {
    created: [] as CharacterCall[],
    moved: [] as { handle: number; dx: number; dy: number; dz: number }[],
    destroyed: [] as number[],
    enabled: [] as [number, boolean][],
  };

  let position: [number, number, number] = [0, 0, 0];
  let moveFlags = initialMoveFlags;

  const stubs: Record<string, unknown> = {
    PhysicsCreateCharacter: (
      handle: number,
      objectId: number,
      radius: number,
      height: number,
      slopeLimit: number,
      stepOffset: number,
      x: number,
      y: number,
      z: number,
    ) => {
      calls.created.push({ handle, objectId, radius, height, slopeLimit, stepOffset });
      position = [x, y, z];
    },
    PhysicsMoveCharacter: (handle: number, dx: number, dy: number, dz: number) => {
      calls.moved.push({ handle, dx, dy, dz });
      position = [position[0] + dx, position[1] + dy, position[2] + dz];
      return moveFlags;
    },
    PhysicsCharacterPose: () => position.join(','),
    PhysicsCharacterSetPosition: (_handle: number, x: number, y: number, z: number) => {
      position = [x, y, z];
    },
    PhysicsCharacterSetEnabled: (handle: number, enabled: boolean) => {
      calls.enabled.push([handle, enabled]);
    },
    PhysicsDestroyCharacter: (handle: number) => {
      calls.destroyed.push(handle);
    },
  };

  const bridge = new Proxy(stubs, {
    get(target, property) {
      if (typeof property !== 'string') return undefined;
      if (!(property in target)) target[property] = vi.fn();
      return target[property];
    },
  });

  return {
    bridge: bridge as unknown as PuertsBridge,
    calls,
    setMoveFlags: (flags: number) => {
      moveFlags = flags;
    },
    setPosition: (x: number, y: number, z: number) => {
      position = [x, y, z];
    },
  };
}

async function createWorld(flags = 0) {
  const fake = createFakeBridge(flags);
  const world = new UnityPhysicsWorld({ bridge: fake.bridge });
  await world.init();
  return { world, ...fake };
}

describe('UnityPhysicsWorld 角色控制器', () => {
  it('创建时把默认参数与实体位置透传给 C#', async () => {
    const { world, calls } = await createWorld();
    const scene = { id: 7, transform: { position: { x: 1, y: 2, z: 3 } } };

    world.createCharacter(scene as never);

    expect(calls.created).toHaveLength(1);
    expect(calls.created[0]).toMatchObject({
      objectId: 7,
      radius: 0.4,
      height: 1.8,
      slopeLimit: 45,
      stepOffset: 0.3,
    });
  });

  it('自定义参数会被透传，高度至少是直径的 1.05 倍', async () => {
    const { world, calls } = await createWorld();

    world.createCharacter(null, { radius: 1, height: 0.5, slopeLimit: 30, stepOffset: 0.1 });

    expect(calls.created[0]).toMatchObject({ radius: 1, slopeLimit: 30, stepOffset: 0.1 });
    // 总高不能小于直径的 1.05 倍，否则胶囊退化成球
    expect(calls.created[0]!.height).toBeCloseTo(2.05, 6);
  });

  it('未初始化时抛错（不静默失败）', () => {
    const { bridge } = createFakeBridge();
    const world = new UnityPhysicsWorld({ bridge });

    expect(() => world.createCharacter(null)).toThrow();
  });

  it('move 返回的位掩码被解成 grounded / hitWall / hitCeiling', async () => {
    const { world, setMoveFlags } = await createWorld(1 | 2);
    const character = world.createCharacter(null);

    setMoveFlags(1 | 2);
    const result = character.move({ x: 0.1, y: 0, z: 0 }, 1 / 60);

    expect(result.grounded).toBe(true);
    expect(result.hitWall).toBe(true);
    expect(result.hitCeiling).toBe(false);

    setMoveFlags(4);
    const ceiling = character.move({ x: 0, y: 0, z: 0 }, 1 / 60);
    expect(ceiling.grounded).toBe(false);
    expect(ceiling.hitCeiling).toBe(true);
  });

  it('首次移动按重力积分出向下的位移', async () => {
    const { world, calls } = await createWorld(0);
    const character = world.createCharacter(null);

    character.move({ x: 0, y: 0, z: 0 }, 1 / 60);

    const dy = calls.moved[0]!.dy;
    expect(dy).toBeLessThan(0);
    expect(dy).toBeGreaterThan(-0.01);
  });

  it('落地后改为贴地探测位移（-0.05），跳跃则向上', async () => {
    const { world, calls } = await createWorld(1);
    const character = world.createCharacter(null);

    // 第一帧还不知道自己在地上：按重力积分
    character.move({ x: 0, y: 0, z: 0 }, 1 / 60);
    expect(calls.moved[0]!.dy).toBeLessThan(0);
    expect(calls.moved[0]!.dy).toBeGreaterThan(-0.01);

    // 上一帧返回 grounded → 这一帧走贴地探测
    character.move({ x: 0, y: 0, z: 0 }, 1 / 60);
    expect(calls.moved[1]!.dy).toBeCloseTo(-0.05, 6);

    character.setVerticalVelocity(5);
    expect(character.getVerticalVelocity()).toBe(5);
    character.move({ x: 0, y: 0, z: 0 }, 1 / 60);
    expect(calls.moved[2]!.dy).toBeGreaterThan(0);
  });

  it('位置读写走桥接，并把结果同步回实体 transform', async () => {
    const { world, setPosition } = await createWorld(1);
    const entity = { id: 3, transform: { position: new Vec3() } };
    const character = world.createCharacter(entity as never);

    setPosition(4, 5, 6);
    const position = character.getPosition();
    expect(position).toMatchObject({ x: 4, y: 5, z: 6 });

    character.move({ x: 0, y: 0, z: 0 }, 1 / 60);
    // y 会叠加这一帧的重力位移，x/z 不受影响
    expect(entity.transform.position.x).toBeCloseTo(4, 6);
    expect(entity.transform.position.z).toBeCloseTo(6, 6);
    expect(entity.transform.position.y).toBeCloseTo(5, 2);
  });

  it('syncTransform=false 时不改动实体 transform', async () => {
    const { world, setPosition } = await createWorld(1);
    const entity = { id: 3, transform: { position: new Vec3() } };
    const character = world.createCharacter(entity as never, { syncTransform: false });

    setPosition(4, 5, 6);
    character.move({ x: 0, y: 0, z: 0 }, 1 / 60);

    expect(entity.transform.position).toMatchObject({ x: 0, y: 0, z: 0 });
  });

  it('destroy 通知 C# 销毁，重复调用只发一次', async () => {
    const { world, calls } = await createWorld(1);
    const character = world.createCharacter(null);

    character.destroy();
    character.destroy();

    expect(calls.destroyed).toHaveLength(1);
    expect(calls.destroyed[0]).toBe(character.handle);
  });

  it('setEnabled 透传', async () => {
    const { world, calls } = await createWorld(1);
    const character = world.createCharacter(null);

    character.setEnabled(false);
    expect(calls.enabled).toEqual([[character.handle, false]]);
  });

  it('dispose 会清掉存活角色控制器', async () => {
    const { world, calls } = await createWorld(1);
    const character = world.createCharacter(null);

    world.dispose();
    expect(calls.destroyed).toContain(character.handle);
  });
});
