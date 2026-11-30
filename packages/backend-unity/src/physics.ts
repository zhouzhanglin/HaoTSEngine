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
import type { PuertsBridge } from './bridge';

export interface UnityPhysicsOptions {
  bridge: PuertsBridge;
  gravity?: Vec3Like;
}

/**
 * Unity 自带物理（PhysX）实现。
 *
 * 什么时候用：Unity 端一律用它 —— Puerts V8 运行时没有 `WebAssembly`，装不了 Rapier。
 * Web 端仍有 WASM，用的是 Rapier —— 两端接口一致，只是数值不同；
 * 游戏可以用 `engine.physics.kind` 判断当前实现。
 *
 * 坐标：桥接层已经做了 X 轴镜像（右手系 ↔ 左手系），
 * 因此这里传出去/收回来的都是**框架坐标**，与 three 端完全一致。
 */
class UnityPhysicsBody implements IPhysicsBody {
  private destroyed = false;

  constructor(
    readonly id: number,
    readonly entity: IEntity | null,
    readonly bodyType: 'dynamic' | 'fixed' | 'kinematic',
    readonly syncTransform: boolean,
    private readonly bridge: PuertsBridge,
    private readonly owner: UnityPhysicsWorld,
  ) {}

  setTranslation(v: Vec3Like): void {
    this.bridge.PhysicsSetPosition(this.id, v.x, v.y, v.z);
  }

  getTranslation(out = new Vec3()): Vec3 {
    return out.set(
      this.bridge.PhysicsGetPositionX(this.id),
      this.bridge.PhysicsGetPositionY(this.id),
      this.bridge.PhysicsGetPositionZ(this.id),
    );
  }

  setRotation(q: QuatLike): void {
    this.bridge.PhysicsSetRotation(this.id, q.x, q.y, q.z, q.w);
  }

  getRotation(out = new Quat()): Quat {
    return out.set(
      this.bridge.PhysicsGetRotationX(this.id),
      this.bridge.PhysicsGetRotationY(this.id),
      this.bridge.PhysicsGetRotationZ(this.id),
      this.bridge.PhysicsGetRotationW(this.id),
    );
  }

  setLinearVelocity(v: Vec3Like): void {
    this.bridge.PhysicsSetLinearVelocity(this.id, v.x, v.y, v.z);
  }

  getLinearVelocity(out = new Vec3()): Vec3 {
    return out.set(
      this.bridge.PhysicsGetLinearVelocityX(this.id),
      this.bridge.PhysicsGetLinearVelocityY(this.id),
      this.bridge.PhysicsGetLinearVelocityZ(this.id),
    );
  }

  setAngularVelocity(v: Vec3Like): void {
    this.bridge.PhysicsSetAngularVelocity(this.id, v.x, v.y, v.z);
  }

  applyImpulse(v: Vec3Like): void {
    this.bridge.PhysicsApplyImpulse(this.id, v.x, v.y, v.z);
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
 * PhysX 角色控制器。
 *
 * `CharacterController.Move` 会直接移动 GameObject 的 transform，
 * 所以这里拿到的位置就是权威值；垂直速度仍由两端共用的
 * `integrateCharacterVertical` 积分，保证与 Web 端同一套重力/贴地逻辑。
 */
class UnityCharacter implements ICharacterController {
  private vy = 0;
  private grounded = false;
  private destroyed = false;

  constructor(
    readonly handle: number,
    readonly entity: IEntity | null,
    private readonly bridge: PuertsBridge,
    private readonly gravity: number,
    private readonly syncTransform: boolean,
    private readonly owner: UnityPhysicsWorld,
  ) {}

  move(horizontal: Vec3Like, dt: number): CharacterMoveResult {
    const { vy, dy } = integrateCharacterVertical(this.vy, this.gravity, dt, this.grounded);
    this.vy = vy;

    // 返回位掩码：1 = 踩地，2 = 侧面受阻，4 = 头顶受阻
    const flags = this.bridge.PhysicsMoveCharacter(this.handle, horizontal.x, dy, horizontal.z);
    const grounded = (flags & 1) !== 0;
    this.grounded = grounded;

    const position = this.getPosition();
    // C# 侧已经移动过 transform，这里同步回实体是为了让相机/游戏逻辑当帧就能用上新位置
    if (this.entity && this.syncTransform) {
      this.entity.transform.position.set(position.x, position.y, position.z);
    }

    return {
      position,
      grounded,
      hitWall: (flags & 2) !== 0,
      hitCeiling: (flags & 4) !== 0,
    };
  }

  setVerticalVelocity(vy: number): void {
    this.vy = vy;
  }

  getVerticalVelocity(): number {
    return this.vy;
  }

  getPosition(out = new Vec3()): Vec3 {
    // 一次取回 x,y,z：三个 getter 就是每帧 3 次跨语言调用
    const pose = this.bridge.PhysicsCharacterPose(this.handle);
    if (!pose) return out.set(0, 0, 0);

    const parts = pose.split(',');
    return out.set(Number(parts[0]), Number(parts[1]), Number(parts[2]));
  }

  setPosition(v: Vec3Like): void {
    this.bridge.PhysicsCharacterSetPosition(this.handle, v.x, v.y, v.z);
    if (this.entity && this.syncTransform) {
      this.entity.transform.position.set(v.x, v.y, v.z);
    }
  }

  setEnabled(enabled: boolean): void {
    this.bridge.PhysicsCharacterSetEnabled(this.handle, enabled);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.owner.removeCharacter(this);
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }
}

export class UnityPhysicsWorld implements IPhysicsWorld {
  readonly kind = 'unity-physics' as const;

  private readonly bridge: PuertsBridge;
  private readonly gravity: Vec3Like;
  private readonly bodies = new Map<number, UnityPhysicsBody>();
  private readonly characters = new Map<number, UnityCharacter>();
  private nextHandle = 1;
  private initialized = false;
  private disposed = false;

  constructor(options: UnityPhysicsOptions) {
    this.bridge = options.bridge;
    this.gravity = options.gravity ?? { x: 0, y: -9.81, z: 0 };
  }

  get ready(): boolean {
    return this.initialized;
  }

  get bodyCount(): number {
    return this.bodies.size;
  }

  async init(gravity?: Vec3Like): Promise<void> {
    if (this.initialized || this.disposed) return;

    const g = gravity ?? this.gravity;
    // 同步给 PhysX；Unity 的 FixedUpdate 自己按固定步长模拟，这里不需要手动 step
    this.bridge.PhysicsConfigure(g.x, g.y, g.z);
    this.initialized = true;
  }

  createBody(entity: IEntity | null, shape: ShapeDesc, options: BodyOptions = {}): IPhysicsBody {
    if (!this.initialized) {
      throw new Error('[HaoTSGame] 物理世界尚未初始化，无法执行 createBody（先 await engine.boot()）');
    }

    const bodyType = options.type ?? 'dynamic';
    const handle = this.nextHandle++;

    const [a, b, c] = shapeParams(shape);
    const p = entity ? entity.transform.position : { x: 0, y: 0, z: 0 };
    const q = entity ? entity.transform.rotation : { x: 0, y: 0, z: 0, w: 1 };

    this.bridge.PhysicsCreateBody(
      handle,
      entity ? entity.id : 0,
      shape.type,
      a,
      b,
      c,
      bodyType,
      options.friction ?? 0.5,
      options.restitution ?? 0,
      options.linearDamping ?? 0,
      options.angularDamping ?? 0,
      options.mass ?? 0,
      p.x,
      p.y,
      p.z,
      q.x,
      q.y,
      q.z,
      q.w,
    );

    const body = new UnityPhysicsBody(
      handle,
      entity,
      bodyType,
      options.syncTransform ?? true,
      this.bridge,
      this,
    );

    // 初始位姿以实体为准（Rapier 版也是从 transform 起手，保持一致）
    if (entity) {
      body.setTranslation(entity.transform.position);
      body.setRotation(entity.transform.rotation);
    }

    this.bodies.set(handle, body);
    return body;
  }

  createCharacter(entity: IEntity | null, options: CharacterOptions = {}): ICharacterController {
    if (!this.initialized) {
      throw new Error('[HaoTSGame] 物理世界尚未初始化，无法执行 createCharacter（先 await engine.boot()）');
    }

    const radius = Math.max(0.05, options.radius ?? 0.4);
    const height = Math.max(radius * 2.05, options.height ?? 1.8);
    const slopeLimit = Math.min(89, Math.max(1, options.slopeLimit ?? 45));
    const stepOffset = Math.max(0, options.stepOffset ?? 0.3);
    const gravity = Math.max(0, options.gravity ?? 9.81);
    const handle = this.nextHandle++;

    const p = entity ? entity.transform.position : { x: 0, y: 0, z: 0 };
    this.bridge.PhysicsCreateCharacter(
      handle,
      entity ? entity.id : 0,
      radius,
      height,
      slopeLimit,
      stepOffset,
      p.x,
      p.y,
      p.z,
    );

    const character = new UnityCharacter(
      handle,
      entity,
      this.bridge,
      gravity,
      options.syncTransform ?? true,
      this,
    );

    this.characters.set(handle, character);
    return character;
  }

  step(_dt: number): void {
    if (!this.initialized) return;

    // 运动学体：实体 transform 是数据源，推给 PhysX（下一个 FixedUpdate 生效）
    for (const body of this.bodies.values()) {
      if (body.bodyType !== 'kinematic' || !body.entity) continue;
      const t = body.entity.transform;
      body.setTranslation(t.position);
      body.setRotation(t.rotation);
    }

    // PhysX 在 FixedUpdate 里已经模拟完了，这里只把位姿批量取回来（一次跨语言调用）
    const poses = this.bridge.PhysicsReadPoses();
    if (!poses) return;

    for (const record of poses.split(';')) {
      if (!record) continue;

      const parts = record.split(',');
      if (parts.length < 8) continue;

      const body = this.bodies.get(Number(parts[0]));
      if (!body || !body.entity || !body.syncTransform) continue;

      const t = body.entity.transform;
      t.position.set(Number(parts[1]), Number(parts[2]), Number(parts[3]));
      t.rotation.set(Number(parts[4]), Number(parts[5]), Number(parts[6]), Number(parts[7]));
    }
  }

  raycast(origin: Vec3Like, direction: Vec3Like, maxDistance: number): RaycastHit | null {
    if (!this.initialized) return null;

    const dir = new Vec3().copy(direction);
    if (dir.lengthSq() === 0) return null;
    dir.normalize();

    const hit = this.bridge.PhysicsRaycast(
      origin.x,
      origin.y,
      origin.z,
      dir.x,
      dir.y,
      dir.z,
      maxDistance,
    );
    if (!hit) return null;

    const handle = this.bridge.PhysicsHitBodyHandle;
    return {
      point: new Vec3(
        this.bridge.PhysicsHitPointX,
        this.bridge.PhysicsHitPointY,
        this.bridge.PhysicsHitPointZ,
      ),
      normal: new Vec3(
        this.bridge.PhysicsHitNormalX,
        this.bridge.PhysicsHitNormalY,
        this.bridge.PhysicsHitNormalZ,
      ),
      distance: this.bridge.PhysicsHitDistance,
      body: this.bodies.get(handle) ?? null,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const body of this.bodies.values()) {
      if (!body.isDestroyed) this.bridge.PhysicsDestroy(body.id);
    }
    this.bodies.clear();

    for (const character of this.characters.values()) {
      if (!character.isDestroyed) this.bridge.PhysicsDestroyCharacter(character.handle);
    }
    this.characters.clear();

    this.initialized = false;
  }

  /** @internal 由 UnityPhysicsBody 调用 */
  removeBody(body: UnityPhysicsBody): void {
    if (!this.bodies.delete(body.id)) return;
    this.bridge.PhysicsDestroy(body.id);
  }

  /** @internal 由 UnityCharacter 调用 */
  removeCharacter(character: UnityCharacter): void {
    if (!this.characters.delete(character.handle)) return;
    this.bridge.PhysicsDestroyCharacter(character.handle);
  }
}

/** ShapeDesc → C# 需要的三个标量（含义随 shape 变化，见 HaoTSPhysics.PhysicsCreateBody） */
function shapeParams(shape: ShapeDesc): [number, number, number] {
  switch (shape.type) {
    case 'box':
      return [shape.halfExtents.x, shape.halfExtents.y, shape.halfExtents.z];
    case 'sphere':
      return [shape.radius, 0, 0];
    case 'capsule':
      return [shape.radius, shape.halfHeight, 0];
    case 'plane':
      return [0, 0, 0];
  }
}

/** 便捷工厂 */
export function createUnityPhysics(options: UnityPhysicsOptions): UnityPhysicsWorld {
  return new UnityPhysicsWorld(options);
}
