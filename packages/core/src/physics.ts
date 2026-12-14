import type { IEntity } from './entity';
import type { QuatLike, Vec3Like } from './math/types';
import { Vec3 } from './math/vec3';
import type { Quat } from './math/quat';

export type ShapeDesc =
  | { type: 'box'; halfExtents: Vec3Like }
  | { type: 'sphere'; radius: number }
  | { type: 'capsule'; radius: number; halfHeight: number }
  | { type: 'plane' };

export type BodyType = 'dynamic' | 'fixed' | 'kinematic';

export interface BodyOptions {
  type?: BodyType;
  friction?: number;
  restitution?: number;
  linearDamping?: number;
  angularDamping?: number;
  /**
   * 显式质量（千克）。不填时由后端按形状体积自动算 —— Rapier 用密度×体积、
   * PhysX 用默认质量 1，两者不同。要做跨端物理对比（或需要可预期的推动手感）时请显式填。
   */
  mass?: number;
  /** 是否把物理体的位姿回写到 entity.transform（默认 true） */
  syncTransform?: boolean;
}

export interface IPhysicsBody {
  readonly id: number;
  readonly entity: IEntity | null;
  setTranslation(v: Vec3Like): void;
  getTranslation(out?: Vec3): Vec3;
  setRotation(q: QuatLike): void;
  getRotation(out: Quat): Quat;
  setLinearVelocity(v: Vec3Like): void;
  getLinearVelocity(out?: Vec3): Vec3;
  setAngularVelocity(v: Vec3Like): void;
  applyImpulse(v: Vec3Like): void;
  destroy(): void;
}

export interface RaycastHit {
  point: Vec3;
  normal: Vec3;
  distance: number;
  body: IPhysicsBody | null;
}

/**
 * 角色控制器创建参数。
 *
 * 胶囊**以实体原点为中心**（与 `createBody` 的 capsule 一致）：总高 `height`、半径 `radius`，
 * 脚底在 `position.y - height / 2`。游戏摆放角色时记得把原点抬到「身高一半」。
 */
export interface CharacterOptions {
  /** 半径，默认 0.4 */
  radius?: number;
  /** 总高（含上下半球），默认 1.8 */
  height?: number;
  /** 可爬坡角（度），默认 45 */
  slopeLimit?: number;
  /** 台阶高度，默认 0.3 */
  stepOffset?: number;
  /** 重力加速度（正数，向下），默认 9.81 */
  gravity?: number;
  /** 是否把控制器位置回写到 `entity.transform`，默认 true */
  syncTransform?: boolean;
}

/** 一次移动的结果 */
export interface CharacterMoveResult {
  /** 移动后控制器中心的位置 */
  position: Vec3;
  grounded: boolean;
  /** 水平方向被挡住（墙/斜坡） */
  hitWall: boolean;
  /** 头顶被挡住 */
  hitCeiling: boolean;
}

/**
 * 角色控制器：胶囊 + 滑动 + 台阶 + 地面检测。
 *
 * 两端实现不同（Rapier `KinematicCharacterController` / Unity `CharacterController`），
 * 参数语义相同但**数值不会一致** —— 需要精确复现的关卡应该用 `physics.kind` 区分参数。
 */
export interface ICharacterController {
  readonly handle: number;
  readonly entity: IEntity | null;
  /**
   * 移动一帧。
   *
   * @param horizontal 本帧的**水平位移**（已乘 dt），只有 x/z 生效；不传 y
   * @param dt 本帧时长，用于垂直速度积分
   */
  move(horizontal: Vec3Like, dt: number): CharacterMoveResult;
  /** 设置垂直速度（跳跃传正值；落地的清零由框架负责） */
  setVerticalVelocity(vy: number): void;
  getVerticalVelocity(): number;
  getPosition(out?: Vec3): Vec3;
  setPosition(v: Vec3Like): void;
  setEnabled(enabled: boolean): void;
  destroy(): void;
}

/**
 * 垂直速度积分（两端共用同一套算法）。
 *
 * 落地且没有向上速度时返回一个**向下的贴地探测位移**：斜坡与下坡时若不主动向下压，
 * 角色会「飘」在地面上方（Unity 的 CharacterController 没有 snap-to-ground）。
 * 这个位移会被碰撞体挡住，实际不会真的下沉。
 */
export function integrateCharacterVertical(
  vy: number,
  gravity: number,
  dt: number,
  grounded: boolean,
  groundProbe = 0.05,
): { vy: number; dy: number } {
  const step = Math.max(0, dt);
  if (grounded && vy <= 0) return { vy: 0, dy: -Math.max(0, groundProbe) };

  const nextVy = vy - gravity * step;
  return { vy: nextVy, dy: nextVy * step };
}

export interface IPhysicsWorld {
  readonly ready: boolean;
  /**
   * 当前实现：
   * - `rapier`：WASM 内核（浏览器端），固定步长，可复现；
   * - `unity-physics`：Unity 自带 PhysX（Unity 端**固定使用**，与平台/JS 后端无关），数值与 Rapier 不同；
   * - `none`：未启用物理。
   */
  readonly kind?: 'rapier' | 'unity-physics' | 'native-physics' | 'none';
  /** 由 EngineBase.boot() 调用，负责加载物理内核（Rapier WASM） */
  init(gravity?: Vec3Like): Promise<void>;
  createBody(entity: IEntity | null, shape: ShapeDesc, options?: BodyOptions): IPhysicsBody;
  /**
   * 创建角色控制器（胶囊 + 滑动 + 台阶）。
   *
   * 与 `createBody` 的区别：控制器不是刚体，位移由游戏每帧调用 `move()` 驱动，
   * 因此不受重力和求解器影响，手感可控。垂直速度（重力/跳跃）由框架积分。
   */
  createCharacter(entity: IEntity | null, options?: CharacterOptions): ICharacterController;
  step(dt: number): void;
  raycast(origin: Vec3Like, direction: Vec3Like, maxDistance: number): RaycastHit | null;
  dispose(): void;
}

/** 物理未就绪时的空实现，保证游戏逻辑不会因后端差异而崩溃 */
export class NullPhysicsWorld implements IPhysicsWorld {
  readonly kind = 'none' as const;
  readonly ready = false;
  async init(): Promise<void> {
    /* noop */
  }
  createBody(): IPhysicsBody {
    throw new Error('[HaoTSGame] 当前后端未启用物理');
  }
  createCharacter(): ICharacterController {
    throw new Error('[HaoTSGame] 当前后端未启用物理');
  }
  step(): void {
    /* noop */
  }
  raycast(): RaycastHit | null {
    return null;
  }
  dispose(): void {
    /* noop */
  }
}
