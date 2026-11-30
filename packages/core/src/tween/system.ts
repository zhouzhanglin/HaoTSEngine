/**
 * TweenSystem：补间驱动器 + DOTween 风格的快捷方法。
 *
 * 用法（游戏代码里只需要一处接入）：
 * ```ts
 * const tweens = new TweenSystem();
 * tweens.attach(engine);                       // 跟着引擎每帧推进
 * tweens.doMove(entity, { x: 3, y: 0, z: 0 }, 0.4);
 * tweens.doJump(entity, { x: 2, y: 0, z: 0 }, 1.5, 1, 0.6);
 * ```
 *
 * 所有快捷方法都只写 `Transform` / UI 样式，不直接碰 three 或 UnityEngine，
 * 因此两端执行的是同一份补间代码。
 */

import type { IEngine } from '../engine';
import type { IEntity } from '../entity';
import type { Unsubscribe } from '../events';
import { Mat4 } from '../math/mat4';
import { Quat, type EulerOrder } from '../math/quat';
import type { Vec3Like } from '../math/types';
import { Vec3 } from '../math/vec3';
import { Transform } from '../transform';
import type { UIStyle } from '../ui/types';
import type { UGUIObject } from '../ugui/object';
import { ActionTween, Sequence, Tween, type TweenBase, type TweenOptions } from './tween';
import { UIStyleTween, type UIStyleState } from './ui';
import { UGUITweenHandle } from './ugui';

export type TransformTarget = Transform | IEntity;

export interface MoveOptions extends TweenOptions {
  /** 按世界坐标移动（默认按本地坐标，即 DOTween 的 DOLocalMove） */
  world?: boolean;
}

export interface JumpOptions extends TweenOptions {
  /** 按世界坐标起跳（默认本地坐标，即 DOLocalJump） */
  world?: boolean;
}

export interface RotateOptions extends TweenOptions {
  /** 欧拉角顺序，默认 YXZ（与 Transform.setRotationEuler 一致） */
  order?: EulerOrder;
}

export interface ShakeOptions extends TweenOptions {
  /** 每秒振动次数，默认 10（与 DOTween 的 vibrato 一致） */
  vibrato?: number;
  /** 是否随进度衰减，默认 true */
  fadeOut?: boolean;
  /** 随机种子：相同种子在两端产生完全相同的抖动轨迹，默认固定值 */
  seed?: number;
  /** 世界空间抖动（默认本地空间） */
  world?: boolean;
}

export interface PunchOptions extends TweenOptions {
  /** 冲量频率，默认 10 */
  vibrato?: number;
  /** 世界空间冲量（默认本地空间） */
  world?: boolean;
}

const DEFAULT_SEED = 0x9e3779b9;
const DEG2RAD = Math.PI / 180;

/** 确定性哈希随机：同一 (seed, index, axis) 在两端得到同一个值 */
function hash01(seed: number, index: number, axis: number): number {
  let h = (seed ^ Math.imul(index + 1, 0x9e3779b9) ^ Math.imul(axis + 1, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x21f0aaad);
  h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
  h = (h ^ (h >>> 15)) >>> 0;
  return h / 4294967296;
}

function resolveTransform(target: TransformTarget): Transform {
  return target instanceof Transform ? target : (target.transform as Transform);
}

function localToWorld(transform: Transform, local: Vec3Like, out: Vec3): Vec3 {
  out.set(local.x, local.y, local.z);
  if (transform.parent) out.applyMat4(transform.parent.getWorldMatrix());
  return out;
}

function worldToLocal(transform: Transform, world: Vec3Like, out: Vec3): Vec3 {
  out.set(world.x, world.y, world.z);
  if (transform.parent) out.applyMat4(transform.parent.getWorldMatrix().invert());
  return out;
}

function roundVec(v: Vec3): void {
  v.x = Math.round(v.x);
  v.y = Math.round(v.y);
  v.z = Math.round(v.z);
}

export class TweenSystem {
  private active: TweenBase[] = [];
  private _timeScale = 1;
  private _paused = false;

  /** 当前存活补间数 */
  get count(): number {
    return this.active.length;
  }

  get timeScale(): number {
    return this._timeScale;
  }

  set timeScale(value: number) {
    this._timeScale = value;
  }

  /**
   * 挂到引擎的 update 相位：此时补间写入 Transform，后端在 lateUpdate
   * 统一 diff 后同步到 three / Unity，UI 则在 ui.update() 里读取最新样式。
   */
  attach(engine: IEngine): Unsubscribe {
    return engine.onUpdate((time) => this.update(time.dt));
  }

  add<T extends TweenBase>(tween: T): T {
    if (tween.owner === this) return tween;
    this.active.push(tween);
    tween.owner = this;
    return tween;
  }

  /** @internal Sequence 接管补间时调用 */
  remove(tween: TweenBase): void {
    const index = this.active.indexOf(tween);
    if (index >= 0) this.active.splice(index, 1);
    if (tween.owner === this) tween.owner = null;
  }

  update(dt: number): void {
    if (this._paused) return;
    const step = Math.max(0, dt) * this._timeScale;
    if (step <= 0) return;

    const list = this.active;
    for (let i = list.length - 1; i >= 0; i--) {
      const tween = list[i];
      tween.update(step);
      if (tween.isKilled || tween.isComplete) {
        list.splice(i, 1);
        if (tween.owner === this) tween.owner = null;
      }
    }
  }

  pauseAll(): void {
    this._paused = true;
  }

  resumeAll(): void {
    this._paused = false;
  }

  /** 终止某个目标的全部补间（实体或 Transform），返回终止数量 */
  kill(target?: TransformTarget): number {
    let killed = 0;
    for (const tween of this.active) {
      if (target === undefined || matchesTarget(tween.target, target)) {
        tween.kill();
        if (tween.owner === this) tween.owner = null;
        killed++;
      }
    }
    if (target === undefined) this.active.length = 0;
    else this.active = this.active.filter((tween) => !tween.isKilled);
    return killed;
  }

  killAll(): void {
    this.kill();
  }

  sequence(options: TweenOptions = {}): Sequence {
    return this.add(new Sequence(options));
  }

  /**
   * 创建一个 UI 样式补间目标：
   * `const hero = tweens.ui(baseStyle, { opacity: 0 })`，再挂到 `UINode.style`。
   */
  ui(base: UIStyle = {}, initial: Partial<UIStyleState> = {}): UIStyleTween {
    return new UIStyleTween(this, base, initial);
  }

  /**
   * UGUI 补间：`tweens.ugui(panel).moveTo(0, -40, 0.4)` 等。
   * 直接补间 UGUI 组件状态（anchoredPosition/sizeDelta/CanvasGroup.alpha/Graphic.color），
   * UGUIRoot 每帧 diff 自动下发两端，无需任何后端代码。
   */
  ugui(object: UGUIObject): UGUITweenHandle {
    return new UGUITweenHandle(this, object);
  }

  to(
    target: object,
    props: Record<string, unknown>,
    duration: number,
    options: TweenOptions = {},
  ): Tween {
    return this.add(new Tween(target, props, duration, options));
  }

  // ------------------------------------------------------------ 游戏对象

  /** 移动到目标位置（本地坐标，等价 DOLocalMove；`world: true` 即 DOMove） */
  doMove(
    target: TransformTarget,
    to: Vec3Like,
    duration: number,
    options: MoveOptions = {},
  ): TweenBase {
    const transform = resolveTransform(target);
    const start = new Vec3();
    const end = new Vec3();
    const value = new Vec3();

    return this.action(
      target,
      duration,
      (p) => {
        value.lerpVectors(start, end, p);
        if (options.snapping) roundVec(value);
        transform.setPositionVec(value);
      },
      () => {
        start.copy(transform.position);
        if (options.world) worldToLocal(transform, to, end);
        else end.copy(to);
        if (options.relative) end.add(start);
      },
      options,
    );
  }

  /** DOTween 的 DOLocalMove：本框架 Transform 本身就是本地坐标 */
  doLocalMove(
    target: TransformTarget,
    to: Vec3Like,
    duration: number,
    options: TweenOptions = {},
  ): TweenBase {
    return this.doMove(target, to, duration, { ...options, world: false });
  }

  /**
   * DOTween 的 DOJump：在起点与终点之间移动，同时按抛物线跳 `numJumps` 次。
   * 跳跃高度使用「每个跳跃段一条抛物线」的确定性写法，双端完全一致。
   */
  doJump(
    target: TransformTarget,
    endValue: Vec3Like,
    jumpPower: number,
    numJumps: number,
    duration: number,
    options: JumpOptions = {},
  ): TweenBase {
    const transform = resolveTransform(target);
    const startWorld = new Vec3();
    const endWorld = new Vec3();
    const startLocal = new Vec3();
    const world = new Vec3();
    const local = new Vec3();
    const jumps = Math.max(1, Math.floor(numJumps));

    return this.action(
      target,
      duration,
      (p) => {
        const u = p * jumps;
        const hump = 4 * (u - Math.floor(u)) * (1 - (u - Math.floor(u))) * jumpPower;
        world.set(
          startWorld.x + (endWorld.x - startWorld.x) * p,
          startWorld.y + (endWorld.y - startWorld.y) * p + hump,
          startWorld.z + (endWorld.z - startWorld.z) * p,
        );
        worldToLocal(transform, world, local);
        if (options.snapping) roundVec(local);
        transform.setPositionVec(local);
      },
      () => {
        startLocal.copy(transform.position);
        localToWorld(transform, startLocal, startWorld);
        endWorld.copy(endValue);
      },
      { ease: 'OutQuad', ...options },
    );
  }

  /** DOTween 的 DOLocalJump：整段跳跃都在本地空间完成 */
  doLocalJump(
    target: TransformTarget,
    endValue: Vec3Like,
    jumpPower: number,
    numJumps: number,
    duration: number,
    options: TweenOptions = {},
  ): TweenBase {
    const transform = resolveTransform(target);
    const start = new Vec3();
    const end = new Vec3();
    const value = new Vec3();
    const jumps = Math.max(1, Math.floor(numJumps));

    return this.action(
      target,
      duration,
      (p) => {
        const u = p * jumps;
        const hump = 4 * (u - Math.floor(u)) * (1 - (u - Math.floor(u))) * jumpPower;
        value.set(
          start.x + (end.x - start.x) * p,
          start.y + (end.y - start.y) * p + hump,
          start.z + (end.z - start.z) * p,
        );
        if (options.snapping) roundVec(value);
        transform.setPositionVec(value);
      },
      () => {
        start.copy(transform.position);
        end.copy(endValue);
      },
      { ease: 'OutQuad', ...options },
    );
  }

  /** 缩放（DOScale） */
  doScale(
    target: TransformTarget,
    to: Vec3Like,
    duration: number,
    options: TweenOptions = {},
  ): TweenBase {
    const transform = resolveTransform(target);
    const start = new Vec3();
    const end = new Vec3();
    const value = new Vec3();

    return this.action(
      target,
      duration,
      (p) => {
        value.lerpVectors(start, end, p);
        transform.setScale(value.x, value.y, value.z);
      },
      () => {
        start.copy(transform.scale);
        end.copy(to);
        if (options.relative) end.add(start);
      },
      options,
    );
  }

  /**
   * 旋转（DORotate）。目标可以是欧拉角（度）或四元数；
   * 内部用四元数 slerp，避免欧拉插值在 180° 附近翻转。
   */
  doRotate(
    target: TransformTarget,
    to: Vec3Like | { x: number; y: number; z: number; w: number },
    duration: number,
    options: RotateOptions = {},
  ): TweenBase {
    const transform = resolveTransform(target);
    const startQ = new Quat();
    const endQ = new Quat();
    const deltaQ = new Quat();
    const valueQ = new Quat();

    return this.action(
      target,
      duration,
      (p) => {
        valueQ.copy(startQ).slerp(endQ, p);
        transform.rotation.copy(valueQ);
      },
      () => {
        startQ.copy(transform.rotation);
        if (isQuatLike(to)) {
          endQ.copy(to);
        } else {
          endQ.setFromEuler(to.x * DEG2RAD, to.y * DEG2RAD, to.z * DEG2RAD, options.order);
        }
        if (options.relative) {
          if (isQuatLike(to)) {
            endQ.copy(startQ).multiply(to);
          } else {
            deltaQ.setFromEuler(to.x * DEG2RAD, to.y * DEG2RAD, to.z * DEG2RAD, options.order);
            endQ.copy(startQ).multiply(deltaQ);
          }
        }
      },
      options,
    );
  }

  /** 朝向世界坐标中的一点（DOLookAt），返回的仍是本地旋转 */
  doLookAt(
    target: TransformTarget,
    worldPoint: Vec3Like,
    duration: number,
    options: TweenOptions = {},
  ): TweenBase {
    const transform = resolveTransform(target);
    const startQ = new Quat();
    const endQ = new Quat();
    const worldQ = new Quat();
    const valueQ = new Quat();
    const eye = new Vec3();

    return this.action(
      target,
      duration,
      (p) => {
        valueQ.copy(startQ).slerp(endQ, p);
        transform.rotation.copy(valueQ);
      },
      () => {
        startQ.copy(transform.rotation);
        transform.getWorldPosition(eye);
        worldQ.copy(new Mat4().lookAt(eye, worldPoint).toQuat());
        if (transform.parent) {
          const parentQ = transform.parent.getWorldMatrix().toQuat();
          endQ.copy(parentQ.invert()).multiply(worldQ);
        } else {
          endQ.copy(worldQ);
        }
      },
      options,
    );
  }

  /**
   * 位置抖动（DOShakePosition）。
   *
   * 随机数按 `(seed, 时间片, 轴)` 哈希，而不是按帧生成：
   * 这样即使两端帧率不同，抖动轨迹也逐帧一致，且不会出现「同一次抖动两边幅度不同」。
   */
  doShakePosition(
    target: TransformTarget,
    duration: number,
    amplitude: number | Vec3Like,
    options: ShakeOptions = {},
  ): TweenBase {
    const transform = resolveTransform(target);
    const base = new Vec3();
    const amp = new Vec3();
    const offset = new Vec3();
    const world = new Vec3();
    const local = new Vec3();
    const vibrato = Math.max(1, options.vibrato ?? 10);
    const fadeOut = options.fadeOut ?? true;
    const seed = options.seed ?? DEFAULT_SEED;

    return this.action(
      target,
      duration,
      (p) => {
        const index = Math.floor(p * duration * vibrato);
        const fade = fadeOut ? 1 - p : 1;
        // 每个时间片最多变化一次，帧率不同也取到同一组随机值
        offset.set(
          (hash01(seed, index, 0) * 2 - 1) * amp.x * fade,
          (hash01(seed, index, 1) * 2 - 1) * amp.y * fade,
          (hash01(seed, index, 2) * 2 - 1) * amp.z * fade,
        );

        if (options.world) {
          localToWorld(transform, base, world);
          world.add(offset);
          worldToLocal(transform, world, local);
          transform.setPositionVec(local);
        } else {
          local.copy(base).add(offset);
          if (options.snapping) roundVec(local);
          transform.setPositionVec(local);
        }
      },
      () => {
        base.copy(transform.position);
        if (typeof amplitude === 'number') amp.setScalar(amplitude);
        else amp.copy(amplitude);
      },
      { ease: 'Linear', ...options },
    );
  }

  /** 缩放抖动（DOShakeScale） */
  doShakeScale(
    target: TransformTarget,
    duration: number,
    amplitude: number | Vec3Like,
    options: ShakeOptions = {},
  ): TweenBase {
    const transform = resolveTransform(target);
    const base = new Vec3();
    const amp = new Vec3();
    const value = new Vec3();
    const vibrato = Math.max(1, options.vibrato ?? 10);
    const fadeOut = options.fadeOut ?? true;
    const seed = options.seed ?? DEFAULT_SEED;

    return this.action(
      target,
      duration,
      (p) => {
        const index = Math.floor(p * duration * vibrato);
        const fade = fadeOut ? 1 - p : 1;
        value.set(
          base.x + (hash01(seed, index, 0) * 2 - 1) * amp.x * fade,
          base.y + (hash01(seed, index, 1) * 2 - 1) * amp.y * fade,
          base.z + (hash01(seed, index, 2) * 2 - 1) * amp.z * fade,
        );
        transform.setScale(value.x, value.y, value.z);
      },
      () => {
        base.copy(transform.scale);
        if (typeof amplitude === 'number') amp.setScalar(amplitude);
        else amp.copy(amplitude);
      },
      { ease: 'Linear', ...options },
    );
  }

  /** 旋转抖动（DOShakeRotation），amplitude 单位为度 */
  doShakeRotation(
    target: TransformTarget,
    duration: number,
    amplitude: number | Vec3Like,
    options: ShakeOptions = {},
  ): TweenBase {
    const transform = resolveTransform(target);
    const baseQ = new Quat();
    const deltaQ = new Quat();
    const valueQ = new Quat();
    const amp = new Vec3();
    const vibrato = Math.max(1, options.vibrato ?? 10);
    const fadeOut = options.fadeOut ?? true;
    const seed = options.seed ?? DEFAULT_SEED;

    return this.action(
      target,
      duration,
      (p) => {
        const index = Math.floor(p * duration * vibrato);
        const fade = fadeOut ? 1 - p : 1;
        deltaQ.setFromEuler(
          (hash01(seed, index, 0) * 2 - 1) * amp.x * fade * DEG2RAD,
          (hash01(seed, index, 1) * 2 - 1) * amp.y * fade * DEG2RAD,
          (hash01(seed, index, 2) * 2 - 1) * amp.z * fade * DEG2RAD,
        );
        valueQ.copy(baseQ).multiply(deltaQ);
        transform.rotation.copy(valueQ);
      },
      () => {
        baseQ.copy(transform.rotation);
        if (typeof amplitude === 'number') amp.setScalar(amplitude);
        else amp.copy(amplitude);
      },
      { ease: 'Linear', ...options },
    );
  }

  /** 位置冲量（DOPunchPosition）：向目标方向弹一次再回位 */
  doPunchPosition(
    target: TransformTarget,
    duration: number,
    amplitude: number | Vec3Like,
    options: PunchOptions = {},
  ): TweenBase {
    const transform = resolveTransform(target);
    const base = new Vec3();
    const amp = new Vec3();
    const offset = new Vec3();
    const world = new Vec3();
    const local = new Vec3();
    const vibrato = Math.max(1, options.vibrato ?? 10);

    return this.action(
      target,
      duration,
      (p) => {
        const scale = Math.sin(p * Math.PI * vibrato) * (1 - p);
        offset.set(amp.x * scale, amp.y * scale, amp.z * scale);
        if (options.world) {
          localToWorld(transform, base, world);
          world.add(offset);
          worldToLocal(transform, world, local);
          transform.setPositionVec(local);
        } else {
          local.copy(base).add(offset);
          transform.setPositionVec(local);
        }
      },
      () => {
        base.copy(transform.position);
        if (typeof amplitude === 'number') amp.setScalar(amplitude);
        else amp.copy(amplitude);
      },
      { ease: 'Linear', ...options },
    );
  }

  /** 缩放冲量（DOPunchScale） */
  doPunchScale(
    target: TransformTarget,
    duration: number,
    amplitude: number | Vec3Like,
    options: PunchOptions = {},
  ): TweenBase {
    const transform = resolveTransform(target);
    const base = new Vec3();
    const amp = new Vec3();
    const value = new Vec3();
    const vibrato = Math.max(1, options.vibrato ?? 10);

    return this.action(
      target,
      duration,
      (p) => {
        const scale = Math.sin(p * Math.PI * vibrato) * (1 - p);
        value.set(
          base.x + amp.x * scale,
          base.y + amp.y * scale,
          base.z + amp.z * scale,
        );
        transform.setScale(value.x, value.y, value.z);
      },
      () => {
        base.copy(transform.scale);
        if (typeof amplitude === 'number') amp.setScalar(amplitude);
        else amp.copy(amplitude);
      },
      { ease: 'Linear', ...options },
    );
  }

  // ------------------------------------------------------------ 内部

  private action(
    target: unknown,
    duration: number,
    apply: (progress: number) => void,
    capture: () => void,
    options: TweenOptions,
  ): ActionTween {
    return this.add(new ActionTween(target, duration, apply, capture, options));
  }
}

function isQuatLike(value: unknown): value is { x: number; y: number; z: number; w: number } {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as { w?: unknown }).w === 'number'
  );
}

function matchesTarget(tweenTarget: unknown, target: TransformTarget): boolean {
  if (tweenTarget === target) return true;
  if (target instanceof Transform) {
    return tweenTarget === target || (tweenTarget as IEntity | null)?.transform === target;
  }
  return (tweenTarget as IEntity | null)?.transform === target.transform;
}
