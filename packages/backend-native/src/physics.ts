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
import { getNativeHost } from './platform';

class NativeBody implements IPhysicsBody {
  private destroyed = false;

  constructor(
    readonly id: number,
    readonly entity: IEntity | null,
    readonly syncTransform: boolean,
    private readonly owner: NativePhysicsWorld,
  ) {}

  setTranslation(v: Vec3Like): void {
    getNativeHost().physicsSetTranslation(this.id, v.x, v.y, v.z);
  }

  getTranslation(out = new Vec3()): Vec3 {
    const p = getNativeHost().physicsGetTranslation(this.id);
    return out.set(p.x, p.y, p.z);
  }

  setRotation(q: QuatLike): void {
    getNativeHost().physicsSetRotation(this.id, q.x, q.y, q.z, q.w);
  }

  getRotation(out = new Quat()): Quat {
    const r = getNativeHost().physicsGetRotation(this.id);
    return out.set(r.x, r.y, r.z, r.w);
  }

  setLinearVelocity(v: Vec3Like): void {
    getNativeHost().physicsSetLinearVelocity(this.id, v.x, v.y, v.z);
  }

  getLinearVelocity(out = new Vec3()): Vec3 {
    const v = getNativeHost().physicsGetLinearVelocity(this.id);
    return out.set(v.x, v.y, v.z);
  }

  setAngularVelocity(v: Vec3Like): void {
    getNativeHost().physicsSetAngularVelocity(this.id, v.x, v.y, v.z);
  }

  applyImpulse(v: Vec3Like): void {
    getNativeHost().physicsApplyImpulse(this.id, v.x, v.y, v.z);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.owner.removeBody(this.id);
  }
}

class NativeCharacter implements ICharacterController {
  private vy = 0;
  private grounded = false;
  private destroyed = false;

  constructor(
    readonly handle: number,
    readonly entity: IEntity | null,
    private readonly gravity: number,
    private readonly syncTransform: boolean,
  ) {}

  move(horizontal: Vec3Like, dt: number): CharacterMoveResult {
    const { vy, dy } = integrateCharacterVertical(this.vy, this.gravity, dt, this.grounded);
    this.vy = vy;
    const res = getNativeHost().physicsMoveCharacter(this.handle, horizontal.x, dy, horizontal.z, dt);
    this.grounded = res.grounded;
    if (this.entity && this.syncTransform) {
      this.entity.transform.position.set(res.x, res.y, res.z);
    }
    return {
      position: new Vec3(res.x, res.y, res.z),
      grounded: res.grounded,
      hitWall: res.hitWall,
      hitCeiling: res.hitCeiling,
    };
  }

  setVerticalVelocity(vy: number): void {
    this.vy = vy;
  }

  getVerticalVelocity(): number {
    return this.vy;
  }

  getPosition(out = new Vec3()): Vec3 {
    const p = getNativeHost().physicsGetCharPos(this.handle);
    return out.set(p.x, p.y, p.z);
  }

  setPosition(v: Vec3Like): void {
    getNativeHost().physicsSetCharPos(this.handle, v.x, v.y, v.z);
    if (this.entity && this.syncTransform) {
      this.entity.transform.position.set(v.x, v.y, v.z);
    }
  }

  setEnabled(enabled: boolean): void {
    getNativeHost().physicsSetCharEnabled(this.handle, enabled);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    getNativeHost().physicsDestroyCharacter(this.handle);
  }
}

export class NativePhysicsWorld implements IPhysicsWorld {
  readonly kind = 'native-physics' as const;
  private _ready = false;
  private readonly bodies = new Map<number, NativeBody>();

  constructor(private readonly defaultGravity: Vec3Like = { x: 0, y: -9.81, z: 0 }) {}

  get ready(): boolean {
    return this._ready;
  }

  async init(gravity?: Vec3Like): Promise<void> {
    if (this._ready) return;
    const g = gravity ?? this.defaultGravity;
    this._ready = getNativeHost().physicsInit(g.x, g.y, g.z);
  }

  createBody(entity: IEntity | null, shape: ShapeDesc, options: BodyOptions = {}): IPhysicsBody {
    const t = entity?.transform;
    let a = 0.5;
    let b = 0.5;
    let c = 0.5;
    if (shape.type === 'box') {
      a = shape.halfExtents.x;
      b = shape.halfExtents.y;
      c = shape.halfExtents.z;
    } else if (shape.type === 'sphere') {
      a = shape.radius;
    } else if (shape.type === 'capsule') {
      a = shape.radius;
      b = shape.halfHeight;
    }
    const handle = getNativeHost().physicsCreateBody({
      shape: shape.type,
      a,
      b,
      c,
      type: options.type ?? 'dynamic',
      friction: options.friction ?? 0.5,
      restitution: options.restitution ?? 0,
      linearDamping: options.linearDamping ?? 0.05,
      angularDamping: options.angularDamping ?? 0.05,
      mass: options.mass ?? 0,
      px: t?.position.x ?? 0,
      py: t?.position.y ?? 0,
      pz: t?.position.z ?? 0,
      qx: t?.rotation.x ?? 0,
      qy: t?.rotation.y ?? 0,
      qz: t?.rotation.z ?? 0,
      qw: t?.rotation.w ?? 1,
      syncTransform: options.syncTransform ?? true,
    });
    const body = new NativeBody(handle, entity, options.syncTransform ?? true, this);
    this.bodies.set(handle, body);
    return body;
  }

  createCharacter(entity: IEntity | null, options: CharacterOptions = {}): ICharacterController {
    const t = entity?.transform;
    const handle = getNativeHost().physicsCreateCharacter(
      options.radius ?? 0.4,
      options.height ?? 1.8,
      options.slopeLimit ?? 45,
      options.stepOffset ?? 0.3,
      t?.position.x ?? 0,
      t?.position.y ?? 0,
      t?.position.z ?? 0,
    );
    return new NativeCharacter(handle, entity, options.gravity ?? 9.81, options.syncTransform ?? true);
  }

  step(dt: number): void {
    if (!this._ready) return;
    const host = getNativeHost();
    host.physicsStep(dt);
    const buf = host.physicsReadPoses();
    if (buf.byteLength === 0) return;
    const f = new Float32Array(buf);
    for (let i = 0; i + 7 < f.length; i += 8) {
      const body = this.bodies.get(Math.round(f[i]));
      if (!body || !body.entity || !body.syncTransform) continue;
      body.entity.transform.position.set(f[i + 1], f[i + 2], f[i + 3]);
      body.entity.transform.rotation.set(f[i + 4], f[i + 5], f[i + 6], f[i + 7]);
    }
  }

  raycast(origin: Vec3Like, direction: Vec3Like, maxDistance: number): RaycastHit | null {
    if (!this._ready) return null;
    const hit = getNativeHost().physicsRaycast(
      origin.x,
      origin.y,
      origin.z,
      direction.x,
      direction.y,
      direction.z,
      maxDistance,
    );
    if (!hit) return null;
    return {
      point: new Vec3(hit.px, hit.py, hit.pz),
      normal: new Vec3(hit.nx, hit.ny, hit.nz),
      distance: hit.distance,
      body: this.bodies.get(hit.bodyHandle) ?? null,
    };
  }

  removeBody(handle: number): void {
    this.bodies.delete(handle);
    getNativeHost().physicsDestroyBody(handle);
  }

  dispose(): void {
    for (const h of [...this.bodies.keys()]) getNativeHost().physicsDestroyBody(h);
    this.bodies.clear();
  }
}
