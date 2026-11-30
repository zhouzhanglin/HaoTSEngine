import { describe, expect, it, vi } from 'vitest';
import { Transform, type IEntity } from '@haots/core';
import { UnityPhysicsWorld } from '../src/physics';
import type { PuertsBridge } from '../src/bridge';

/** 只实现物理相关的假桥接，其余方法不会被调用 */
function createFakeBridge() {
  const hits: { distance: number; px: number; py: number; pz: number; handle: number } = {
    distance: 0,
    px: 0,
    py: 0,
    pz: 0,
    handle: 0,
  };

  const bridge = {
    Log: vi.fn(),
    PhysicsConfigure: vi.fn(),
    PhysicsCreateBody: vi.fn(),
    PhysicsDestroy: vi.fn(),
    PhysicsSetPosition: vi.fn(),
    PhysicsSetRotation: vi.fn(),
    PhysicsGetPositionX: vi.fn(() => 1),
    PhysicsGetPositionY: vi.fn(() => 2),
    PhysicsGetPositionZ: vi.fn(() => 3),
    PhysicsGetRotationX: vi.fn(() => 0),
    PhysicsGetRotationY: vi.fn(() => 0),
    PhysicsGetRotationZ: vi.fn(() => 0),
    PhysicsGetRotationW: vi.fn(() => 1),
    PhysicsReadPoses: vi.fn(() => ''),
    PhysicsSetLinearVelocity: vi.fn(),
    PhysicsGetLinearVelocityX: vi.fn(() => 0),
    PhysicsGetLinearVelocityY: vi.fn(() => 0),
    PhysicsGetLinearVelocityZ: vi.fn(() => 0),
    PhysicsSetAngularVelocity: vi.fn(),
    PhysicsApplyImpulse: vi.fn(),
    PhysicsRaycast: vi.fn(() => false),
    PhysicsHitDistance: 0,
    PhysicsHitPointX: 0,
    PhysicsHitPointY: 0,
    PhysicsHitPointZ: 0,
    PhysicsHitNormalX: 0,
    PhysicsHitNormalY: 0,
    PhysicsHitNormalZ: 0,
    PhysicsHitBodyHandle: 0,
  };

  return { bridge: bridge as unknown as PuertsBridge, fake: bridge, hits };
}

function createEntity(id: number): IEntity {
  return { id, transform: new Transform() } as unknown as IEntity;
}

describe('UnityPhysicsWorld（PhysX 回退）', () => {
  it('init 把重力交给 C#，之后才能创建刚体', async () => {
    const { bridge, fake } = createFakeBridge();
    const world = new UnityPhysicsWorld({ bridge });

    expect(world.ready).toBe(false);
    expect(() => world.createBody(null, { type: 'sphere', radius: 1 })).toThrow(/尚未初始化/);

    await world.init();

    expect(world.ready).toBe(true);
    expect(world.kind).toBe('unity-physics');
    expect(fake.PhysicsConfigure).toHaveBeenCalledWith(0, -9.81, 0);
  });

  it('createBody 按形状展开标量参数，并以实体位姿作为初始值', async () => {
    const { bridge, fake } = createFakeBridge();
    const world = new UnityPhysicsWorld({ bridge });
    await world.init({ x: 0, y: -12, z: 0 });

    const entity = createEntity(7);
    entity.transform.position.set(4, 5, 6);

    const body = world.createBody(
      entity,
      { type: 'capsule', radius: 0.4, halfHeight: 0.9 },
      { type: 'dynamic', friction: 0.7, restitution: 0.3, linearDamping: 0.1, angularDamping: 0.2, mass: 2.5 },
    );

    expect(fake.PhysicsCreateBody).toHaveBeenCalledWith(
      1, // handle 从 1 开始
      7,
      'capsule',
      0.4,
      0.9,
      0,
      'dynamic',
      0.7,
      0.3,
      0.1,
      0.2,
      2.5,
      // 初始位姿（创建时就定位，避免「全部生成在原点」造成的穿模）
      4,
      5,
      6,
      0,
      0,
      0,
      1,
    );

    // 初始位姿从 entity 推给 C#（C# 负责镜像）
    expect(fake.PhysicsSetPosition).toHaveBeenCalledWith(1, 4, 5, 6);
    expect(body.id).toBe(1);
    expect(body.entity).toBe(entity);
  });

  it('step 批量拉回位姿并写回实体，不同步的刚体跳过', async () => {
    const { bridge, fake } = createFakeBridge();
    const world = new UnityPhysicsWorld({ bridge });
    await world.init();

    const synced = createEntity(1);
    const unsynced = createEntity(2);
    world.createBody(synced, { type: 'sphere', radius: 1 });
    world.createBody(unsynced, { type: 'sphere', radius: 1 }, { syncTransform: false });

    fake.PhysicsReadPoses.mockReturnValue('1,10,0.5,-2,0,0,0,1;2,99,99,99,0,0,0,1;');

    world.step(1 / 60);

    expect(synced.transform.position.x).toBe(10);
    expect(synced.transform.position.y).toBe(0.5);
    expect(synced.transform.position.z).toBe(-2);
    // 未开启同步的实体保持原样
    expect(unsynced.transform.position.x).toBe(0);
  });

  it('运动学刚体在 step 里把实体位姿推给 C#', async () => {
    const { bridge, fake } = createFakeBridge();
    const world = new UnityPhysicsWorld({ bridge });
    await world.init();

    const entity = createEntity(3);
    world.createBody(entity, { type: 'box', halfExtents: { x: 1, y: 1, z: 1 } }, { type: 'kinematic' });

    fake.PhysicsSetPosition.mockClear();
    entity.transform.position.set(8, 0, 9);

    world.step(1 / 60);

    expect(fake.PhysicsSetPosition).toHaveBeenCalledWith(1, 8, 0, 9);
  });

  it('raycast 组装命中信息并关联到刚体', async () => {
    const { bridge, fake } = createFakeBridge();
    const world = new UnityPhysicsWorld({ bridge });
    await world.init();

    const entity = createEntity(5);
    const body = world.createBody(entity, { type: 'sphere', radius: 1 });

    fake.PhysicsRaycast.mockReturnValue(true);
    fake.PhysicsHitDistance = 3.5;
    fake.PhysicsHitPointX = 0;
    fake.PhysicsHitPointY = 1.25;
    fake.PhysicsHitPointZ = -4;
    fake.PhysicsHitNormalX = 0;
    fake.PhysicsHitNormalY = 1;
    fake.PhysicsHitNormalZ = 0;
    fake.PhysicsHitBodyHandle = body.id;

    const hit = world.raycast({ x: 0, y: 10, z: 0 }, { x: 0, y: -2, z: 0 }, 20);

    expect(fake.PhysicsRaycast).toHaveBeenCalledWith(0, 10, 0, 0, -1, 0, 20);
    expect(hit).not.toBeNull();
    expect(hit?.distance).toBe(3.5);
    expect(hit?.point.y).toBe(1.25);
    expect(hit?.body).toBe(body);
  });

  it('raycast 未命中返回 null，零向量直接返回 null', async () => {
    const { bridge, fake } = createFakeBridge();
    const world = new UnityPhysicsWorld({ bridge });
    await world.init();

    expect(world.raycast({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 10)).toBeNull();
    expect(fake.PhysicsRaycast).not.toHaveBeenCalled();

    fake.PhysicsRaycast.mockReturnValue(false);
    expect(world.raycast({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }, 10)).toBeNull();
  });

  it('destroy 与 dispose 都会回收 C# 侧刚体', async () => {
    const { bridge, fake } = createFakeBridge();
    const world = new UnityPhysicsWorld({ bridge });
    await world.init();

    const a = world.createBody(null, { type: 'sphere', radius: 1 });
    const b = world.createBody(null, { type: 'sphere', radius: 1 });

    a.destroy();
    expect(fake.PhysicsDestroy).toHaveBeenCalledWith(a.id);
    expect(world.bodyCount).toBe(1);

    world.dispose();
    expect(fake.PhysicsDestroy).toHaveBeenCalledWith(b.id);
    expect(world.bodyCount).toBe(0);
    expect(world.ready).toBe(false);
  });

  it('速度与冲量使用标量桥接调用', async () => {
    const { bridge, fake } = createFakeBridge();
    const world = new UnityPhysicsWorld({ bridge });
    await world.init();

    const body = world.createBody(null, { type: 'sphere', radius: 1 });

    body.setLinearVelocity({ x: 1, y: 2, z: 3 });
    expect(fake.PhysicsSetLinearVelocity).toHaveBeenCalledWith(1, 1, 2, 3);

    body.setAngularVelocity({ x: 0, y: 1, z: 0 });
    expect(fake.PhysicsSetAngularVelocity).toHaveBeenCalledWith(1, 0, 1, 0);

    body.applyImpulse({ x: 0, y: 5, z: 0 });
    expect(fake.PhysicsApplyImpulse).toHaveBeenCalledWith(1, 0, 5, 0);

    expect(body.getTranslation().x).toBe(1);
    expect(body.getTranslation().y).toBe(2);
  });
});
