/**
 * 补间时间轴：Tween（属性补间）、Sequence（时间线）、TweenBase（公共时序）。
 *
 * 时序语义对齐 DOTween：
 * - `delay` 结束后才开始计时；
 * - `loops` 默认 1，`-1` 表示无限循环；
 * - 循环类型 `restart` / `yoyo` / `incremental`（`incremental` 仅对相对补间生效）；
 * - `autoKill` 完成后自动移出驱动器。
 *
 * 时间基准统一用引擎传入的 dt（与 Unity/three 同一份），
 * 因此同一帧序列在两端产生完全相同的插值结果。
 */

import {
  resolveEase,
  type EaseFunction,
  type EaseName,
  type EaseParams,
} from './ease';
import { addValue, cloneValue, lerpValue } from './interpolate';

/** 循环方式 */
export type LoopType = 'restart' | 'yoyo' | 'incremental';

export interface TweenOptions {
  /** 延迟（秒），默认 0 */
  delay?: number;
  /** 缓动曲线，默认 OutQuad（与 DOTween 一致） */
  ease?: EaseName | string;
  /** Back/Elastic 的参数 */
  easeParams?: EaseParams;
  /** 循环次数：默认 1，-1 无限 */
  loops?: number;
  /** 循环方式，默认 restart */
  loopType?: LoopType;
  /** 相对补间：目标值解释为增量 */
  relative?: boolean;
  /** 每帧取整（像素级移动） */
  snapping?: boolean;
  /** 完成后自动销毁，默认 true */
  autoKill?: boolean;
  /** 创建时是否暂停 */
  paused?: boolean;
  /** 播放速度倍率，默认 1 */
  timeScale?: number;
  /** 调试标识 */
  tweenId?: string;
  onStart?: () => void;
  onUpdate?: (progress: number) => void;
  onComplete?: () => void;
  onLoop?: (loop: number) => void;
  onKill?: () => void;
}

const EPSILON = 1e-9;

let nextTweenId = 1;

/**
 * 补间基类：只关心时间与回调，具体「补什么」由子类实现。
 */
export abstract class TweenBase {
  readonly id = nextTweenId++;
  readonly target: unknown;
  readonly tweenId?: string;

  /**
   * @internal 当前驱动器。由 TweenSystem.add 写入，
   * Sequence 接管一个已经在播放的补间时会先把它从驱动器摘掉（与 DOTween 行为一致）。
   */
  owner: { remove(tween: TweenBase): void } | null = null;

  duration: number;
  delay: number;
  loops: number;
  loopType: LoopType;
  autoKill: boolean;
  relative: boolean;
  snapping: boolean;
  timeScale: number;
  paused: boolean;

  protected readonly options: TweenOptions;
  protected easeFn: EaseFunction;

  /** 本地活动时间（秒，不含 delay） */
  protected time = 0;
  protected delayLeft: number;
  protected loopIndex = 0;
  protected started = false;
  protected completed = false;
  protected killed = false;

  constructor(target: unknown, duration: number, options: TweenOptions = {}) {
    this.target = target;
    this.options = options;
    this.duration = Math.max(0, duration);
    this.delay = Math.max(0, options.delay ?? 0);
    this.delayLeft = this.delay;
    this.loops = options.loops ?? 1;
    this.loopType = options.loopType ?? 'restart';
    this.autoKill = options.autoKill ?? true;
    this.relative = options.relative ?? false;
    this.snapping = options.snapping ?? false;
    this.timeScale = options.timeScale ?? 1;
    this.paused = options.paused ?? false;
    this.tweenId = options.tweenId;
    this.easeFn = resolveEase(options.ease ?? 'OutQuad');
    if (options.easeParams) {
      const params = options.easeParams;
      const base = this.easeFn;
      this.easeFn = (t) => base(t, params);
    }
  }

  /** 活跃总时长（不含 delay）；无限循环返回 Infinity */
  get activeTotal(): number {
    if (this.loops < 0) return Infinity;
    return this.duration * Math.max(this.loops, 0);
  }

  /** 含 delay 的总时长 */
  get totalDuration(): number {
    const active = this.activeTotal;
    return active === Infinity ? Infinity : this.delay + active;
  }

  get isPlaying(): boolean {
    return !this.paused && !this.completed && !this.killed;
  }

  get isComplete(): boolean {
    return this.completed;
  }

  get isKilled(): boolean {
    return this.killed;
  }

  /** 线性进度 0~1（yoyo 循环内按单圈计） */
  get progress(): number {
    const total = this.activeTotal;
    if (total === Infinity) {
      return this.duration > 0 ? (this.time % this.duration) / this.duration : 1;
    }
    return total <= 0 ? 1 : Math.min(this.time / total, 1);
  }

  /** 由 TweenSystem 每帧驱动 */
  update(dt: number): void {
    if (this.paused || this.killed || this.completed) return;

    let step = Math.max(dt, 0) * this.timeScale;
    if (step <= 0) return;

    if (this.delayLeft > 0) {
      const use = Math.min(this.delayLeft, step);
      this.delayLeft -= use;
      step -= use;
      if (this.delayLeft > EPSILON) return;
    }

    if (!this.started) this.start();
    if (this.completed) return;

    this.time += step;
    this.seek(this.time);
  }

  /**
   * 由 Sequence 驱动：`t` 为从该补间起始算起的绝对秒数（含 delay）。
   * 只向前推进，序列的 yoyo 通过整段 restart 实现（见 Sequence 注释）。
   */
  drive(t: number): void {
    if (this.killed || this.completed) return;
    if (t < this.delay - EPSILON) return;
    if (!this.started) this.start();
    this.time = Math.max(this.time, (t - this.delay) * this.timeScale);
    this.seek(this.time);
  }

  pause(): this {
    this.paused = true;
    return this;
  }

  play(): this {
    if (this.completed || this.killed) return this;
    this.paused = false;
    return this;
  }

  togglePause(): this {
    this.paused = !this.paused;
    return this;
  }

  /** 从头播放（保留暂停状态与回调） */
  restart(): this {
    this.time = 0;
    this.delayLeft = this.delay;
    this.loopIndex = 0;
    this.started = false;
    this.completed = false;
    this.killed = false;
    this.onRestart();
    return this;
  }

  /** 回到起点并暂停 */
  rewind(): this {
    this.restart();
    this.paused = true;
    return this;
  }

  /** 立即跳到终点并触发 onComplete */
  complete(): this {
    if (this.completed || this.killed) return this;
    if (!this.started) this.start();
    if (this.completed) return this;

    const total = this.activeTotal;
    const lastLoop = this.loops < 0 ? this.loopIndex : Math.max(this.loops - 1, 0);
    this.loopIndex = lastLoop;
    this.time = total === Infinity ? (lastLoop + 1) * this.duration : total;
    this.onSeek(this.duration, lastLoop, true);
    this.finish();
    return this;
  }

  /** 销毁：不再更新，触发 onKill */
  kill(): this {
    if (this.killed) return this;
    this.killed = true;
    this.options.onKill?.();
    return this;
  }

  /**
   * 跳转到某个时间点（含 delay 的绝对秒数）。
   * 默认跳转后继续播放，`andPlay = false` 时停在那一帧。
   */
  goto(seconds: number, andPlay = true): this {
    const target = Math.max(0, seconds);
    if (target < this.delay) {
      this.delayLeft = this.delay - target;
      this.time = 0;
      this.started = false;
    } else {
      this.delayLeft = 0;
      if (!this.started) this.start();
      this.time = target - this.delay;
      this.seek(this.time);
    }
    this.paused = !andPlay;
    return this;
  }

  setEase(name: EaseName | string, params?: EaseParams): this {
    const base = resolveEase(name);
    this.easeFn = params ? (t) => base(t, params) : base;
    return this;
  }

  setLoops(loops: number, loopType: LoopType = this.loopType): this {
    this.loops = loops;
    this.loopType = loopType;
    return this;
  }

  // ---------------------------------------------------------------- 内部

  protected start(): void {
    if (this.started) return;
    this.started = true;
    this.onStart();
    this.options.onStart?.();
  }

  protected seek(active: number): void {
    const total = this.activeTotal;
    const done = total !== Infinity && active >= total - EPSILON;
    const at = done ? total : Math.max(active, 0);

    let loop: number;
    if (this.duration <= EPSILON) {
      loop = Math.max(this.loops - 1, 0);
    } else if (this.loops < 0) {
      loop = Math.floor(at / this.duration);
    } else {
      loop = Math.min(Math.floor(at / this.duration), Math.max(this.loops - 1, 0));
    }

    if (loop > this.loopIndex) {
      this.loopIndex = loop;
      this.onLoop(loop);
      this.options.onLoop?.(loop);
    }

    const local =
      this.duration <= EPSILON ? this.duration : Math.min(at - loop * this.duration, this.duration);
    this.onSeek(local, loop, done);
    this.options.onUpdate?.(this.progress);

    if (done) this.finish();
  }

  protected finish(): void {
    if (this.completed) return;
    this.completed = true;
    this.options.onComplete?.();
    if (this.autoKill) this.kill();
  }

  /** 首次开始（delay 结束）时捕获起始值 */
  protected onStart(): void {}

  /** 循环边界（进入第 loop 圈） */
  protected onLoop(_loop: number): void {}

  /**
   * 应用某一时刻的数值。
   * @param local 当前循环内的本地时间（0~duration）
   * @param loop 当前循环序号（0 起）
   * @param done 是否已到整体终点
   */
  protected abstract onSeek(local: number, loop: number, done: boolean): void;

  /** restart 时清理子类状态 */
  protected onRestart(): void {}
}

/** 属性补间：把目标对象的若干字段插值到指定值 */
export class Tween extends TweenBase {
  private readonly props: Record<string, unknown>;
  private readonly starts: Record<string, unknown> = {};
  private readonly ends: Record<string, unknown> = {};
  private readonly deltas: Record<string, unknown> = {};
  private captured = false;

  constructor(
    target: object,
    props: Record<string, unknown>,
    duration: number,
    options: TweenOptions = {},
  ) {
    super(target, duration, options);
    this.props = props;
  }

  /** `Tween.to(state, { x: 10 }, 0.3)` */
  static to(
    target: object,
    props: Record<string, unknown>,
    duration: number,
    options: TweenOptions = {},
  ): Tween {
    return new Tween(target, props, duration, options);
  }

  protected override onStart(): void {
    // 起始值只在第一次开始时捕获：restart（含序列循环重置）必须回到原始起点，
    // 而不是把动画中途的值当成新起点。
    if (this.captured) return;
    this.captured = true;
    const target = this.target as Record<string, unknown>;
    for (const key of Object.keys(this.props)) {
      const from = target[key];
      const to = this.props[key];
      this.starts[key] = cloneValue(from);
      if (this.relative) {
        this.ends[key] = addValue(from, to);
        this.deltas[key] = cloneValue(to);
      } else {
        this.ends[key] = cloneValue(to);
      }
    }
  }

  protected override onLoop(): void {
    if (this.loopType !== 'incremental' || !this.relative) return;
    for (const key of Object.keys(this.props)) {
      this.starts[key] = addValue(this.starts[key], this.deltas[key]);
      this.ends[key] = addValue(this.ends[key], this.deltas[key]);
    }
  }

  protected override onSeek(local: number, loop: number, _done: boolean): void {
    const raw = this.duration <= EPSILON ? 1 : Math.min(local / this.duration, 1);
    const yoyo = this.loopType === 'yoyo' && loop % 2 === 1;
    const eased = this.easeFn(yoyo ? 1 - raw : raw);
    const target = this.target as Record<string, unknown>;

    for (const key of Object.keys(this.props)) {
      target[key] = lerpValue(this.starts[key], this.ends[key], eased, this.snapping);
    }
  }
}

/** 回调式补间：DoJump / DoShake 这类没有「属性名」的动画靠它实现 */
export class ActionTween extends TweenBase {
  constructor(
    target: unknown,
    duration: number,
    private readonly apply: (progress: number) => void,
    private readonly capture?: () => void,
    options: TweenOptions = {},
  ) {
    super(target, duration, options);
  }

  private captured = false;

  protected override onStart(): void {
    if (this.captured) return;
    this.captured = true;
    this.capture?.();
  }

  protected override onSeek(local: number, _loop: number, _done: boolean): void {
    const raw = this.duration <= EPSILON ? 1 : Math.min(local / this.duration, 1);
    this.apply(this.easeFn(raw));
  }
}

interface SequenceItem {
  start: number;
  tween: TweenBase;
}

/**
 * 时间线：把多个补间按时间拼接。
 *
 * 与 DOTween 的对应关系：
 * - `append` → 接在末尾；
 * - `join` → 与最后一个 append 的补间同时开始；
 * - `insert` → 指定时间点；
 * - `appendInterval` / `insertCallback` → 间隔与回调。
 *
 * 注意：序列自身的 yoyo 会按整段重播（restart）实现，不做倒放，
 * 因为回调类子补间倒放会产生反直觉的事件顺序。
 */
export class Sequence extends TweenBase {
  private readonly items: SequenceItem[] = [];
  private cursor = 0;

  constructor(options: TweenOptions = {}) {
    super(null, 0, options);
  }

  get itemCount(): number {
    return this.items.length;
  }

  append(tween: TweenBase): this {
    return this.insert(tween, this.cursor);
  }

  join(tween: TweenBase): this {
    const start = this.items.length > 0 ? this.items[this.items.length - 1].start : 0;
    return this.insert(tween, start);
  }

  insert(tween: TweenBase, at: number): this {
    // 已经在某个驱动器里播放的补间，交给序列接管，避免被驱动两次
    if (tween.owner) {
      tween.owner.remove(tween);
      tween.owner = null;
    }
    const start = Math.max(0, at);
    this.items.push({ start, tween });
    this.cursor = Math.max(this.cursor, start + tween.totalDuration);
    this.duration = this.cursor;
    return this;
  }

  appendInterval(seconds: number): this {
    this.cursor += Math.max(0, seconds);
    this.duration = this.cursor;
    return this;
  }

  appendCallback(callback: () => void): this {
    return this.insert(
      new ActionTween(null, 0, () => callback(), undefined, { autoKill: false }),
      this.cursor,
    );
  }

  insertCallback(callback: () => void, at: number): this {
    return this.insert(
      new ActionTween(null, 0, () => callback(), undefined, { autoKill: false }),
      at,
    );
  }

  protected override onSeek(local: number): void {
    for (const item of this.items) {
      if (local + EPSILON < item.start) continue;
      item.tween.drive(Math.min(local - item.start, item.tween.totalDuration));
    }
  }

  protected override onLoop(): void {
    this.resetItems();
  }

  protected override onRestart(): void {
    this.resetItems();
  }

  private resetItems(): void {
    for (const item of this.items) item.tween.restart();
  }
}

/** 便捷入口：创建属性补间 */
export function tweenTo(
  target: object,
  props: Record<string, unknown>,
  duration: number,
  options: TweenOptions = {},
): Tween {
  return new Tween(target, props, duration, options);
}
