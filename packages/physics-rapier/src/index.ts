import RAPIER from '@dimforge/rapier3d-compat';
import {
  Quat,
  Vec3,
  integrateCharacterVertical,
  type BodyOptions,
  type CharacterMoveResult,
  type CharacterOptions,
  type ICharacterController,
  type IEntity,
  type IPhysicsBody,
  type IPhysicsWorld,
  type QuatLike,
  type RaycastHit,
  type ShapeDesc,
  type Vec3Like,
} from '@haots/core';
import { ensureRuntimeShims } from './shims';

const DEFAULT_FIXED_DT = 1 / 60;
const MAX_SUBSTEPS = 5;

export interface RapierPhysicsOptions {
  gravity?: Vec3Like;
  /** 固定步长，双端必须一致才能保证行为一致 */
  fixedTimestep?: number;
}

let initPromise: Promise<void> | null = null;
let initOverride: (() => Promise<void>) | null = null;

/**
 * 替换 Rapier 内核的初始化方式（目前只有微信小游戏用）。
 *
 * 默认路径是 `@dimforge/rapier3d-compat` 的 `RAPIER.init()`：wasm 以 base64 内嵌在 JS 里，
 * 运行时用全局 `WebAssembly.instantiate` 实例化。小游戏没有标准 `WebAssembly`
 * （iOS 是 JavaScriptCore），要走 `WXWebAssembly` + 代码包内的 `.wasm` 文件，
 * 由 `@haots/backend-weixin` 在这里注入。重复调用会重置已缓存的初始化 Promise。
 */
export function setRapierInit(init: (() => Promise<void>) | null): void {
  initOverride = init;
  initPromise = null;
}

/**
 * 预加载 Rapier WASM。
 *
 * 这是 M4 的 spike 入口：在 Unity/Puerts 的 V8 里调用它，
 * 若成功返回则说明"双端同一份物理内核"成立。
 */
export function preloadRapier(): Promise<void> {
  if (!initPromise) {
    ensureRuntimeShims();
    initPromise = initOverride ? initOverride() : RAPIER.init();
  }
  return initPromise;
}

class RapierBody implements IPhysicsBody {
  private destroyed = false;

  constructor(
    readonly id: number,
    readonly entity: IEntity | null,
    readonly rb: RAPIER.RigidBody,
    readonly collider: RAPIER.Collider,
    readonly bodyType: 'dynamic' | 'fixed' | 'kinematic',
    readonly syncTransform: boolean,
    private readonly owner: RapierPhysicsWorld,
  ) {}

  setTranslation(v: Vec3Like): void {
    this.rb.setTranslation({ x: v.x, y: v.y, z: v.z }, true);
  }

  getTranslation(out = new Vec3()): Vec3 {
    const t = this.rb.translation();
    return out.set(t.x, t.y, t.z);
  }

  setRotation(q: QuatLike): void {
    this.rb.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
  }

  getRotation(out = new Quat()): Quat {
    const r = this.rb.rotation();
    return out.set(r.x, r.y, r.z, r.w);
  }

  setLinearVelocity(v: Vec3Like): void {
    this.rb.setLinvel({ x: v.x, y: v.y, z: v.z }, true);
  }

  getLinearVelocity(out = new Vec3()): Vec3 {
    const v = this.rb.linvel();
    return out.set(v.x, v.y, v.z);
  }

  setAngularVelocity(v: Vec3Like): void {
    this.rb.setAngvel({ x: v.x, y: v.y, z: v.z }, true);
  }

  applyImpulse(v: Vec3Like): void {
    this.rb.applyImpulse({ x: v.x, y: v.y, z: v.z }, true);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.owner.removeBody(this);
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }
}

/**
 * Rapier 角色控制器。
 *
 * Rapier 的实现是「算出位移再自己应用」：`computeColliderMovement` 只做查询，
 * 不移动任何东西。所以这里必须手动把结果写回刚体，并立刻同步实体 transform ——
 * 否则本帧的相机 / 逻辑拿到的还是旧位置。
 */
class RapierCharacter implements ICharacterController {
  private vy = 0;
  private grounded = false;
  private destroyed = false;

  constructor(
    readonly handle: number,
    readonly entity: IEntity | null,
    readonly rb: RAPIER.RigidBody,
    readonly collider: RAPIER.Collider,
    readonly controller: RAPIER.KinematicCharacterController,
    private readonly gravity: number,
    private readonly syncTransform: boolean,
    private readonly owner: RapierPhysicsWorld,
  ) {}

  move(horizontal: Vec3Like, dt: number): CharacterMoveResult {
    const { vy, dy } = integrateCharacterVertical(this.vy, this.gravity, dt, this.grounded);
    this.vy = vy;

    this.controller.computeColliderMovement(this.collider, {
      x: horizontal.x,
      y: dy,
      z: horizontal.z,
    });
    const movement = this.controller.computedMovement();
    const current = this.rb.translation();
    const next = {
      x: current.x + movement.x,
      y: current.y + movement.y,
      z: current.z + movement.z,
    };

    // 同时写「下一帧的运动学位姿」与「立即位姿」：
    // 前者给求解器（这样动态物体能正确被推开），后者让本帧的 transform 立即生效
    this.rb.setNextKinematicTranslation(next);
    this.rb.setTranslation(next, true);

    const grounded = this.controller.computedGrounded();
    this.grounded = grounded;

    // 期望位移与实际位移差得多 → 被挡住（滑动后长度会变短）
    const wanted = Math.hypot(horizontal.x, horizontal.z);
    const got = Math.hypot(movement.x, movement.z);
    const hitWall = wanted > 1e-4 && got < wanted - 1e-3;
    const hitCeiling = dy > 0 && movement.y < dy - 1e-3;

    if (this.entity && this.syncTransform) {
      this.entity.transform.position.set(next.x, next.y, next.z);
    }

    return { position: new Vec3(next.x, next.y, next.z), grounded, hitWall, hitCeiling };
  }

  setVerticalVelocity(vy: number): void {
    this.vy = vy;
  }

  getVerticalVelocity(): number {
    return this.vy;
  }

  getPosition(out = new Vec3()): Vec3 {
    const t = this.rb.translation();
    return out.set(t.x, t.y, t.z);
  }

  setPosition(v: Vec3Like): void {
    this.rb.setTranslation({ x: v.x, y: v.y, z: v.z }, true);
    this.rb.setNextKinematicTranslation({ x: v.x, y: v.y, z: v.z });
    if (this.entity && this.syncTransform) {
      this.entity.transform.position.set(v.x, v.y, v.z);
    }
  }

  setEnabled(enabled: boolean): void {
    this.collider.setEnabled(enabled);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.owner.removeCharacter(this);
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  /** @internal 给 RapierPhysicsWorld.removeCharacter 用 */
  disposeInWorld(world: RAPIER.World): void {
    world.removeCharacterController(this.controller);
    world.removeRigidBody(this.rb);
  }
}

/**
 * Rapier WASM 物理世界。
 *
 * 双端使用同一份 wasm + 同一个固定步长 + 同一套 API 调用顺序，
 * 从而保证物理表现一致（这是选择 Rapier 而不是各端原生物理的根本原因）。
 */
export class RapierPhysicsWorld implements IPhysicsWorld {
  readonly kind = 'rapier' as const;

  private world: RAPIER.World | null = null;
  private readonly bodies = new Map<number, RapierBody>();
  private readonly characters = new Map<number, RapierCharacter>();
  private readonly colliderToBody = new Map<number, RapierBody>();
  private nextHandle = 1;
  private accumulator = 0;
  private readonly fixedDt: number;
  private readonly gravity: Vec3Like;
  private disposed = false;

  constructor(options: RapierPhysicsOptions = {}) {
    this.gravity = options.gravity ?? { x: 0, y: -9.81, z: 0 };
    this.fixedDt = options.fixedTimestep ?? DEFAULT_FIXED_DT;
  }

  get ready(): boolean {
    return this.world !== null;
  }

  get bodyCount(): number {
    return this.bodies.size;
  }

  async init(gravity?: Vec3Like): Promise<void> {
    if (this.world || this.disposed) return;
    await preloadRapier();

    const g = gravity ?? this.gravity;
    const world = new RAPIER.World({ x: g.x, y: g.y, z: g.z });
    world.timestep = this.fixedDt;
    this.world = world;
  }

  createBody(entity: IEntity | null, shape: ShapeDesc, options: BodyOptions = {}): IPhysicsBody {
    const world = this.requireWorld('createBody');
    const bodyType = options.type ?? 'dynamic';
    const transform = entity?.transform;

    let desc: RAPIER.RigidBodyDesc;
    if (bodyType === 'fixed') desc = RAPIER.RigidBodyDesc.fixed();
    else if (bodyType === 'kinematic') desc = RAPIER.RigidBodyDesc.kinematicPositionBased();
    else desc = RAPIER.RigidBodyDesc.dynamic();

    if (transform) {
      desc.setTranslation(transform.position.x, transform.position.y, transform.position.z);
      desc.setRotation({
        x: transform.rotation.x,
        y: transform.rotation.y,
        z: transform.rotation.z,
        w: transform.rotation.w,
      });
    }
    if (options.linearDamping !== undefined) desc.setLinearDamping(options.linearDamping);
    if (options.angularDamping !== undefined) desc.setAngularDamping(options.angularDamping);

    const rb = world.createRigidBody(desc);

    const colliderDesc = createColliderDesc(shape);
    // 显式质量：不设时 Rapier 用密度 1 × 体积、PhysX 用默认质量 1，跨端对比会差很多
    if (options.mass !== undefined && options.mass > 0) colliderDesc.setMass(options.mass);
    if (options.friction !== undefined) colliderDesc.setFriction(options.friction);
    if (options.restitution !== undefined) colliderDesc.setRestitution(options.restitution);

    const collider = world.createCollider(colliderDesc, rb);

    const body = new RapierBody(
      this.nextHandle++,
      entity,
      rb,
      collider,
      bodyType,
      options.syncTransform ?? true,
      this,
    );

    this.bodies.set(body.id, body);
    this.colliderToBody.set(collider.handle, body);
    return body;
  }

  createCharacter(entity: IEntity | null, options: CharacterOptions = {}): ICharacterController {
    const world = this.requireWorld('createCharacter');

    const radius = Math.max(0.05, options.radius ?? 0.4);
    // 胶囊的圆柱段 = 总高 - 两个半球；太矮时至少留 1cm，避免退化形状
    const height = Math.max(radius * 2.05, options.height ?? 1.8);
    const halfHeight = Math.max((height - radius * 2) / 2, 0.01);
    const slopeLimit = Math.min(89, Math.max(1, options.slopeLimit ?? 45));
    const stepOffset = Math.max(0, options.stepOffset ?? 0.3);
    const gravity = Math.max(0, options.gravity ?? 9.81);

    const transform = entity?.transform;
    const desc = RAPIER.RigidBodyDesc.kinematicPositionBased();
    if (transform) {
      desc.setTranslation(transform.position.x, transform.position.y, transform.position.z);
      desc.setRotation({
        x: transform.rotation.x,
        y: transform.rotation.y,
        z: transform.rotation.z,
        w: transform.rotation.w,
      });
    }

    const rb = world.createRigidBody(desc);
    const collider = world.createCollider(RAPIER.ColliderDesc.capsule(halfHeight, radius), rb);

    const controller = world.createCharacterController(0.02);
    controller.setUp({ x: 0, y: 1, z: 0 });
    controller.setMaxSlopeClimbAngle((slopeLimit * Math.PI) / 180);
    controller.setMinSlopeSlideAngle((slopeLimit * Math.PI) / 180);
    controller.enableAutostep(stepOffset, Math.max(stepOffset * 0.5, 0.01), true);
    controller.enableSnapToGround(0.3);
    controller.setApplyImpulsesToDynamicBodies(true);
    controller.setSlideEnabled(true);

    const character = new RapierCharacter(
      this.nextHandle++,
      entity,
      rb,
      collider,
      controller,
      gravity,
      options.syncTransform ?? true,
      this,
    );

    this.characters.set(character.handle, character);
    return character;
  }

  step(dt: number): void {
    const world = this.world;
    if (!world) return;

    // 运动学体：实体 transform 是数据源，推送给物理世界
    for (const body of this.bodies.values()) {
      if (body.bodyType !== 'kinematic' || !body.entity) continue;
      const t = body.entity.transform;
      body.rb.setNextKinematicTranslation({ x: t.position.x, y: t.position.y, z: t.position.z });
      body.rb.setNextKinematicRotation({
        x: t.rotation.x,
        y: t.rotation.y,
        z: t.rotation.z,
        w: t.rotation.w,
      });
    }

    this.accumulator += Math.min(dt, 0.1);
    let steps = 0;
    while (this.accumulator >= this.fixedDt && steps < MAX_SUBSTEPS) {
      world.step();
      this.accumulator -= this.fixedDt;
      steps++;
    }
    // 防止长时间卡顿后追帧死循环
    if (this.accumulator > this.fixedDt * MAX_SUBSTEPS) this.accumulator = 0;

    if (steps > 0) this.syncTransforms();
  }

  raycast(origin: Vec3Like, direction: Vec3Like, maxDistance: number): RaycastHit | null {
    const world = this.world;
    if (!world) return null;

    const dir = new Vec3().copy(direction);
    if (dir.lengthSq() === 0) return null;
    dir.normalize();

    const ray = new RAPIER.Ray(
      { x: origin.x, y: origin.y, z: origin.z },
      { x: dir.x, y: dir.y, z: dir.z },
    );

    // 不同 rapier 版本字段名有差异（toi / timeOfImpact），做兼容处理
    const hit: any =
      (world as any).castRayAndGetNormal?.(ray, maxDistance, true) ??
      (world as any).castRay?.(ray, maxDistance, true);
    if (!hit) return null;

    const distance: number = hit.timeOfImpact ?? hit.toi ?? 0;
    const normal = hit.normal
      ? new Vec3(hit.normal.x, hit.normal.y, hit.normal.z)
      : dir.clone().negate();
    const point = new Vec3().copy(origin).addScaled(dir, distance);

    const colliderHandle: number | undefined = hit.collider?.handle;
    const body =
      colliderHandle !== undefined ? this.colliderToBody.get(colliderHandle) ?? null : null;

    return { point, normal, distance, body };
  }

  /** @internal 由 RapierCharacter 调用 */
  removeCharacter(character: RapierCharacter): void {
    if (!this.characters.delete(character.handle)) return;
    if (this.world) character.disposeInWorld(this.world);
  }

  /** @internal 由 RapierBody 调用 */
  removeBody(body: RapierBody): void {
    if (!this.bodies.delete(body.id)) return;
    for (const [handle, mapped] of this.colliderToBody) {
      if (mapped === body) this.colliderToBody.delete(handle);
    }
    this.world?.removeRigidBody(body.rb);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.bodies.clear();
    this.characters.clear();
    this.colliderToBody.clear();
    this.world?.free();
    this.world = null;
  }

  private syncTransforms(): void {
    for (const body of this.bodies.values()) {
      const entity = body.entity;
      if (!entity || !body.syncTransform) continue;

      const t = body.rb.translation();
      const r = body.rb.rotation();
      entity.transform.position.set(t.x, t.y, t.z);
      entity.transform.rotation.set(r.x, r.y, r.z, r.w);
    }
  }

  private requireWorld(action: string): RAPIER.World {
    if (!this.world) {
      throw new Error(
        `[HaoTSGame] 物理世界尚未初始化，无法执行 ${action}。` +
          '先 await engine.boot()；微信小游戏默认懒加载物理，还需要 await engine.physics.init()。',
      );
    }
    return this.world;
  }
}

function createColliderDesc(shape: ShapeDesc): RAPIER.ColliderDesc {
  const MIN = 1e-3;
  switch (shape.type) {
    case 'box':
      return RAPIER.ColliderDesc.cuboid(
        Math.max(shape.halfExtents.x, MIN),
        Math.max(shape.halfExtents.y, MIN),
        Math.max(shape.halfExtents.z, MIN),
      );
    case 'sphere':
      return RAPIER.ColliderDesc.ball(Math.max(shape.radius, MIN));
    case 'capsule':
      return RAPIER.ColliderDesc.capsule(Math.max(shape.halfHeight, MIN), Math.max(shape.radius, MIN));
    case 'plane':
      // 用一个巨大的扁平立方体代替无限平面（Rapier 的 cuboid 双端表现最稳定）
      return RAPIER.ColliderDesc.cuboid(100, 0.5, 100);
  }
}

/** 便捷工厂 */
export function createRapierPhysics(options: RapierPhysicsOptions = {}): RapierPhysicsWorld {
  return new RapierPhysicsWorld(options);
}

export { ensureRuntimeShims };
