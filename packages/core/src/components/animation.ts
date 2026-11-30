import { Component } from '../component';
import { Emitter, type Unsubscribe } from '../events';

/**
 * 一个动画层：同一骨架上的一个片段 + 目标权重。
 *
 * 多层同时播放用于「上/下半身混合」「走路→奔跑的连续过渡」这类需求。
 * 权重是**相对值**：后端会把当前所有层的权重归一化后再混合，
 * 因此 `[Idle 1, Wave 1]` 与 `[Idle 0.5, Wave 0.5]` 结果相同。
 */
export interface AnimationLayer {
  /** 片段名，对应 glTF 里 `animations[].name`，例如 `Running` */
  clip: string;
  /** 目标权重，默认 1 */
  weight?: number;
  /** 循环播放，默认 true */
  loop?: boolean;
  /** 本层速度倍数，默认 1 */
  speed?: number;
  /** 起始播放位置（秒），让同一片段的不同实体错开相位 */
  offset?: number;
}

/**
 * 片段内事件：播到 `time` 秒时触发一次（循环时每圈都触发）。
 *
 * 典型用法是动作游戏的「脚步声 / 攻击判定帧 / 特效挂点」：
 * 由动画时间驱动，比在游戏逻辑里按帧计数可靠。
 */
export interface AnimationClipEvent {
  time: number;
  name: string;
}

/** 骨骼动画播放描述 */
export interface AnimationDesc {
  /** 主层片段（等价于 `layers[0]`） */
  clip: string;
  /** 主层循环，默认 true */
  loop?: boolean;
  /** 全局速度倍数（乘到每一层上），默认 1 */
  speed?: number;
  /** 是否播放，默认 true */
  playing?: boolean;
  /** 与主层一起混合的附加层 */
  layers?: AnimationLayer[];
  /**
   * 切换层时的交叉淡化时长（秒），默认 0（立即切换）。
   *
   * 淡化期间旧层权重线性降到 0、新层从 0 升到目标权重，两者之和保持为 1，
   * 所以过渡中不会塌向 bind pose（T-pose）。
   */
  fade?: number;
  /** 主层片段内的事件 */
  events?: AnimationClipEvent[];
}

/**
 * 解析后交给后端的层描述（只读）。
 *
 * 与 `AnimationLayer` 的区别：字段都有确定值，且带 `removing` ——
 * 交叉淡化中「正在淡出」的旧层会留在列表里，`removing: true` 表示目标权重为 0。
 */
export interface ResolvedAnimationLayer {
  readonly clip: string;
  readonly weight: number;
  readonly loop: boolean;
  readonly speed: number;
  readonly offset: number;
  readonly removing: boolean;
  readonly events: readonly AnimationClipEvent[];
}

/** 事件总线类型（后端通过 `emitEvent` / `emitFinished` 推送） */
export interface AnimationEvents extends Record<string, unknown> {
  event: { clip: string; name: string };
  finished: { clip: string };
}

const EMPTY_EVENTS: readonly AnimationClipEvent[] = [];

/** 按时间排序并去掉非法项：两端触发顺序必须一致 */
export function normalizeEvents(events: readonly AnimationClipEvent[] | undefined): AnimationClipEvent[] {
  if (!events || events.length === 0) return [];
  return events
    .filter((event) => Number.isFinite(event.time) && event.time >= 0 && typeof event.name === 'string' && event.name.length > 0)
    .map((event) => ({ time: event.time, name: event.name }))
    .sort((a, b) => a.time - b.time);
}

/**
 * 推进片段内时间。
 *
 * 循环时取模、非循环时钳到时长 —— 两端（three 后端与 C# 侧）用同一套算法，
 * 保证「同一段代码在 Web 与 Unity 里播到同一帧」。
 */
export function advanceClipTime(time: number, delta: number, duration: number, loop: boolean): number {
  if (!(duration > 0) || !Number.isFinite(duration)) return 0;
  if (!Number.isFinite(time) || time < 0) time = 0;
  if (!Number.isFinite(delta) || delta === 0) return loop ? wrapTime(time, duration) : Math.min(time, duration);

  const next = time + delta;
  if (loop) return wrapTime(next, duration);
  return next < 0 ? 0 : Math.min(next, duration);
}

function wrapTime(time: number, duration: number): number {
  if (!(duration > 0)) return 0;
  const wrapped = time % duration;
  return wrapped < 0 ? wrapped + duration : wrapped;
}

/**
 * 本帧跨越了哪些事件（`from` 到 `to`，左开右闭）。
 *
 * 循环回绕（`to < from`）时拆成两段：`(from, duration]` 与 `[0, to]`，
 * 否则每圈开头的事件会漏触发、结尾的事件会触发两次。
 */
export function eventsCrossed(
  events: readonly AnimationClipEvent[],
  from: number,
  to: number,
  duration: number,
  loop: boolean,
): AnimationClipEvent[] {
  if (!events || events.length === 0) return [];
  if (!(duration > 0)) return [];

  const hit: AnimationClipEvent[] = [];
  if (loop && to < from) {
    for (const event of events) {
      if (event.time > from && event.time <= duration) hit.push(event);
    }
    for (const event of events) {
      if (event.time >= 0 && event.time <= to) hit.push(event);
    }
    return hit;
  }

  for (const event of events) {
    if (event.time > from && event.time <= to) hit.push(event);
  }
  return hit;
}

/**
 * 权重向目标值线性逼近。
 *
 * `fade` 是「从 0 走到 1 需要多久」，所以每帧步进 `dt / fade`。
 * `fade <= 0` 立即到位；`dt <= 0`（暂停帧）保持不动 —— 不能因为暂停就瞬间完成过渡。
 */
export function approachWeight(current: number, target: number, fade: number, dt: number): number {
  if (!(fade > 0)) return target;
  if (!(dt > 0)) return current;
  const step = dt / fade;
  const diff = target - current;
  if (Math.abs(diff) <= step) return target;
  return current + Math.sign(diff) * step;
}

/**
 * 骨骼动画组件。
 *
 * 只表达「播哪些片段、怎么混合、什么时候触发事件」，不含任何渲染实现：
 * - Web：`THREE.AnimationMixer`（片段来自 GLTFLoader 的 `gltf.animations`）
 * - Unity：`PlayableGraph` + `AnimationMixerPlayable`（片段来自 glTFast 导入的子资产）
 *
 * 时间推进与权重逼近由**两端各自的实现**按同一套算法完成（见 `advanceClipTime` /
 * `approachWeight`），所以本组件不持有播放进度，也不产生逐帧跨语言调用。
 *
 * 前提：模型必须走 **Prefab / glb 路线**（`npm run build:unity` 默认），OBJ 路线会丢弃蒙皮与动画。
 */
export class Animation extends Component {
  /** 结构/参数版本号：层、权重、淡化、播放状态变化时推进，后端据此重新下发 */
  version = 0;

  private readonly emitter = new Emitter<AnimationEvents>();
  private resolved: ResolvedAnimationLayer[] = [];
  private fadeSeconds = 0;
  private playing = true;
  private speedScale = 1;

  constructor(desc: AnimationDesc) {
    super();

    this.fadeSeconds = Math.max(0, desc.fade ?? 0);
    this.playing = desc.playing ?? true;
    this.speedScale = desc.speed ?? 1;

    const events = normalizeEvents(desc.events);
    const primary: ResolvedAnimationLayer = {
      clip: desc.clip,
      weight: 1,
      loop: desc.loop ?? true,
      speed: 1,
      offset: 0,
      removing: false,
      events,
    };

    const extra: ResolvedAnimationLayer[] = [];
    for (const layer of desc.layers ?? []) {
      if (!layer?.clip || layer.clip === desc.clip) continue;
      extra.push({
        clip: layer.clip,
        weight: Math.max(0, layer.weight ?? 1),
        loop: layer.loop ?? true,
        speed: layer.speed ?? 1,
        offset: Math.max(0, layer.offset ?? 0),
        removing: false,
        events: EMPTY_EVENTS,
      });
    }

    this.resolved = [primary, ...extra];
  }

  /** 兼容旧写法的只读视图（`clip` / `loop` / `speed` 指向主层） */
  get desc(): AnimationDesc {
    const primary = this.primaryLayer();
    return {
      clip: primary?.clip ?? '',
      loop: primary?.loop ?? true,
      speed: this.speedScale,
      playing: this.playing,
      layers: this.resolved.map((layer) => ({
        clip: layer.clip,
        weight: layer.weight,
        loop: layer.loop,
        speed: layer.speed,
        offset: layer.offset,
      })),
      fade: this.fadeSeconds,
      events: primary ? [...primary.events] : [],
    };
  }

  /** 交给后端的层列表（含交叉淡化中目标权重为 0 的旧层） */
  get layers(): readonly ResolvedAnimationLayer[] {
    return this.resolved;
  }

  /** 交叉淡化时长（秒） */
  get fade(): number {
    return this.fadeSeconds;
  }

  /** 全局速度倍数（后端把它乘到每层的 speed 上） */
  get speed(): number {
    return this.speedScale;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  /**
   * 当前生效的主层（最近一次 play 的目标层，不含正在淡出的旧层）。
   *
   * 主层恒在数组首位：`play()` 把新层放到前面、淡出层与附加层排在后面，
   * 这样 `layers[0]` 与 `primaryLayer()` 始终一致，后端按数组顺序建输入也不会错位。
   */
  primaryLayer(): ResolvedAnimationLayer | null {
    for (const layer of this.resolved) {
      if (!layer.removing) return layer;
    }
    return this.resolved[0] ?? null;
  }

  /**
   * 切到另一个片段。
   *
   * - 同片段重复调用只恢复播放，不重置进度（动作游戏里每帧调也安全）；
   * - 传了 `fade`（或组件本身有 `fade`）时走交叉淡化，旧层保留到权重降到 0。
   */
  play(clip: string, options: { loop?: boolean; speed?: number; fade?: number; events?: AnimationClipEvent[] } = {}): void {
    const primary = this.primaryLayer();

    if (primary?.clip === clip) {
      const loop = options.loop ?? primary.loop;
      const speed = options.speed ?? primary.speed;
      const events = options.events ? normalizeEvents(options.events) : primary.events;
      if (loop !== primary.loop || speed !== primary.speed || events !== primary.events) {
        this.replaceLayer(primary.clip, { loop, speed, events });
        this.version++;
      }
      if (options.fade !== undefined && options.fade !== this.fadeSeconds) this.setFade(options.fade);
      if (!this.playing) this.resume();
      return;
    }

    const fade = Math.max(0, options.fade ?? this.fadeSeconds);
    const incoming: ResolvedAnimationLayer = {
      clip,
      weight: 1,
      loop: options.loop ?? primary?.loop ?? true,
      speed: options.speed ?? primary?.speed ?? 1,
      offset: 0,
      removing: false,
      events: normalizeEvents(options.events),
    };

    // 旧主层降权保留：淡出期间它还要参与混合，否则过渡会塌向 bind pose
    const carried: ResolvedAnimationLayer[] = [];
    if (fade > 0 && primary && primary.weight > 0) {
      carried.push({ ...primary, weight: 0, removing: true });
    }

    // 附加层（非主层）保留，切主层不应该打断上/下半身的叠加
    const extra = this.resolved.filter((layer) => layer !== primary && !layer.removing && layer.clip !== clip);

    // 主层放首位：`primaryLayer()` 与 `layers[0]` 必须是同一层
    this.resolved = [incoming, ...carried, ...extra];
    this.fadeSeconds = fade;
    this.playing = true;
    this.version++;
  }

  /** 显式交叉淡化到目标片段 */
  crossFade(clip: string, duration: number, options: { loop?: boolean; speed?: number; events?: AnimationClipEvent[] } = {}): void {
    this.play(clip, { ...options, fade: Math.max(0, duration) });
  }

  /**
   * 全量设置层列表（第一层是主层）。
   * 适合「走路→奔跑」这种权重连续变化的混合，或者固定姿势的上/下半身分层。
   */
  setLayers(layers: AnimationLayer[]): void {
    if (!layers || layers.length === 0) {
      throw new Error('[HaoTSGame] Animation.setLayers 至少需要一个层');
    }

    const seen = new Set<string>();
    const next: ResolvedAnimationLayer[] = [];
    for (const layer of layers) {
      if (!layer?.clip) continue;
      // 同一片段在同一组件里只能有一层：后端用 clip 名做层的身份
      if (seen.has(layer.clip)) continue;
      seen.add(layer.clip);
      next.push({
        clip: layer.clip,
        weight: Math.max(0, layer.weight ?? 1),
        loop: layer.loop ?? true,
        speed: layer.speed ?? 1,
        offset: Math.max(0, layer.offset ?? 0),
        removing: false,
        events: EMPTY_EVENTS,
      });
    }

    if (next.length === 0) return;
    this.resolved = next;
    this.version++;
  }

  /** 调整某一层的目标权重（`fade > 0` 时由后端逐帧逼近） */
  setWeight(clip: string, weight: number): void {
    const index = this.resolved.findIndex((layer) => layer.clip === clip);
    if (index < 0) return;
    const target = Math.max(0, weight);
    const layer = this.resolved[index]!;
    if (layer.weight === target && !layer.removing) return;
    this.resolved[index] = { ...layer, weight: target, removing: false };
    this.version++;
  }

  /** 设置交叉淡化时长（秒），影响之后的 `play` / `setWeight` */
  setFade(seconds: number): void {
    const next = Math.max(0, seconds);
    if (next === this.fadeSeconds) return;
    this.fadeSeconds = next;
    this.version++;
  }

  /** 暂停在当前帧（不重置进度） */
  stop(): void {
    if (!this.playing) return;
    this.playing = false;
    this.version++;
  }

  /** 继续播放 */
  resume(): void {
    if (this.playing) return;
    this.playing = true;
    this.version++;
  }

  /** 全局速度倍数 */
  setSpeed(speed: number): void {
    if (this.speedScale === speed) return;
    this.speedScale = speed;
    this.version++;
  }

  /** 订阅片段事件，回调参数是事件名与所属片段 */
  onEvent(handler: (name: string, clip: string) => void): Unsubscribe {
    return this.emitter.on('event', (event) => handler(event.name, event.clip));
  }

  /** 订阅「非循环片段播完」 */
  onFinished(handler: (clip: string) => void): Unsubscribe {
    return this.emitter.on('finished', (event) => handler(event.clip));
  }

  /** 后端调用：片段事件触发 */
  emitEvent(name: string, clip: string): void {
    this.emitter.emit('event', { name, clip });
  }

  /** 后端调用：非循环片段播放结束 */
  emitFinished(clip: string): void {
    this.emitter.emit('finished', { clip });
  }

  override onDetach(): void {
    this.emitter.clear();
  }

  private replaceLayer(
    clip: string,
    patch: { loop: boolean; speed: number; events: readonly AnimationClipEvent[] },
  ): void {
    const index = this.resolved.findIndex((layer) => layer.clip === clip);
    if (index < 0) return;
    this.resolved[index] = { ...this.resolved[index]!, ...patch };
  }
}
