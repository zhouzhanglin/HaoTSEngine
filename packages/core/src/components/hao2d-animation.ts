import { Component } from '../component';
import { Emitter, type Unsubscribe } from '../events';

/**
 * 后端待执行的一条命令。
 *
 * Hao2D 的播放控制是离散操作（切动画 / 换装 / 显隐 / 跳转），不是逐帧状态，
 * 所以组件把每次调用攒进队列，后端在版本号变化时 `drainPending()` 逐条下发 ——
 * 每条一次跨语言/一次运行库调用，量级是"玩家操作"而不是"每帧"。
 */
export type Hao2dPendingOp =
  | { type: 'play'; clip: string; loop: boolean }
  | { type: 'crossFade'; clip: string; duration: number; loop: boolean }
  | { type: 'paused'; value: boolean }
  | { type: 'seek'; time: number }
  | { type: 'skin'; name: string }
  | { type: 'slotAttachment'; slot: string; attachment: string }
  | { type: 'slotVisible'; slot: string; visible: boolean }
  | { type: 'slotDisplayIndex'; slot: string; displayIndex: number; force: boolean };

export interface Hao2dAnimationDesc {
  /**
   * `res://hao2d/<项目名>/<骨架名>`（不带扩展名）。
   *
   * 同一虚拟路径，两端各自解析：
   * - Web：`/assets/hao2d/<项目名>/<骨架名>_ske.json`（图集取同目录 `<项目名>_atlas.json`）
   * - Unity：`Resources.Load<Hao2DAsset>("haots/hao2d/<项目名>/<骨架名>")`（.hao2d 由
   *   `npm run hao2d:convert` 从同一份运行时数据转出）
   */
  path: string;
  /**
   * 创建后自动播放的动画名。
   * 不传 = 只显示 setup pose。Unity 端没有「默认动画」元数据，请显式传名保证双端一致。
   */
  clip?: string;
  /** 初始动画是否循环，默认 true */
  loop?: boolean;
  /** 初始皮肤（与默认皮肤叠加；不传 = 只用默认皮肤） */
  skin?: string;
  /** 骨架单位 → 世界单位缩放（Unity 端 unitScale；Web 端骨架数据自带 ppu，一般不用传） */
  unitScale?: number;
}

export interface Hao2dAnimationEvents extends Record<string, unknown> {
  event: { name: string };
  finished: { name: string };
}

const EMPTY_OPS: readonly Hao2dPendingOp[] = [];

/**
 * Hao2D（2D 骨骼动画）播放组件。
 *
 * 数据链路：Hao2DEditor「导出运行时」（⌘E）→ `assets/hao2d/<项目名>/` →
 * `npm run assets`（双端同步）+ `npm run hao2d:convert`（Unity 内转 .hao2d）。
 *
 * 双端实现：
 * - Web：`hao2d-three.js` 运行库（`createView` 后每帧 `update(dt)` 推进）
 * - Unity：`Hao2DRenderer` 组件（自带 Update 推进，桥只下发离散命令）
 *
 * 与 `Animation`（3D 骨骼）一样：组件不持有播放进度，时间由端内推进，
 * 这里只表达「播什么、怎么换装、什么时候触发事件」。
 */
export class Hao2dAnimation extends Component {
  /** 命令版本号：任何操作都会推进，后端据此发现「有命令要下发」 */
  version = 0;

  readonly path: string;
  /** 初始动画名（创建命令用；空串 = 不自动播放） */
  readonly initialClip: string;
  readonly initialSkin: string;
  readonly unitScale: number;
  /** 当前循环设置（play / crossFade 可改） */
  loop: boolean;

  private readonly pending: Hao2dPendingOp[] = [];
  private readonly emitter = new Emitter<Hao2dAnimationEvents>();

  constructor(desc: Hao2dAnimationDesc) {
    super();
    if (!desc?.path) {
      throw new Error('[HaoTSGame] Hao2dAnimation 需要 path（res://hao2d/<项目名>/<骨架名>）');
    }
    this.path = desc.path;
    this.loop = desc.loop ?? true;
    this.initialClip = desc.clip ?? '';
    this.initialSkin = desc.skin ?? '';
    this.unitScale = desc.unitScale ?? 1;
  }

  /**
   * 播放指定动画。重复传同一个名字是安全的（后端会恢复播放而不是从头重播）。
   */
  play(clip: string, options: { loop?: boolean } = {}): void {
    if (!clip) return;
    this.loop = options.loop ?? this.loop;
    this.pending.push({ type: 'play', clip, loop: this.loop });
    this.version++;
  }

  /** 交叉淡化到目标动画 */
  crossFade(clip: string, duration: number, options: { loop?: boolean } = {}): void {
    if (!clip) return;
    this.loop = options.loop ?? this.loop;
    this.pending.push({ type: 'crossFade', clip, duration: Math.max(0, duration), loop: this.loop });
    this.version++;
  }

  /** 暂停在当前帧（不重置进度） */
  pause(): void {
    this.pending.push({ type: 'paused', value: true });
    this.version++;
  }

  /** 继续播放 */
  resume(): void {
    this.pending.push({ type: 'paused', value: false });
    this.version++;
  }

  /** 跳转到指定秒数并刷新显示 */
  seek(time: number): void {
    this.pending.push({ type: 'seek', time: Math.max(0, time) });
    this.version++;
  }

  /** 切换皮肤（与默认皮肤叠加；名字不存在时后端返回 false 并保持当前皮肤） */
  setSkin(name: string): void {
    this.pending.push({ type: 'skin', name: name ?? '' });
    this.version++;
  }

  /** 换装：插槽与附件都传名字（与 IHao2DView 的名字重载一致） */
  setSlotAttachment(slot: string, attachment: string): void {
    if (!slot) return;
    this.pending.push({ type: 'slotAttachment', slot, attachment: attachment ?? '' });
    this.version++;
  }

  /** 插槽显隐 */
  setSlotVisible(slot: string, visible: boolean): void {
    if (!slot) return;
    this.pending.push({ type: 'slotVisible', slot, visible });
    this.version++;
  }

  /** 插槽显示下标（-1 = 不显示；force = 压过动画的 attachment 轨道） */
  setSlotDisplayIndex(slot: string, displayIndex: number, force = false): void {
    if (!slot) return;
    this.pending.push({ type: 'slotDisplayIndex', slot, displayIndex, force });
    this.version++;
  }

  /**
   * 后端专用：取走积压命令（取走后清空）。
   * 创建命令不在这里 —— 它走创建参数（`initialClip` / `initialSkin`）。
   */
  drainPending(): readonly Hao2dPendingOp[] {
    if (this.pending.length === 0) return EMPTY_OPS;
    const ops = [...this.pending];
    this.pending.length = 0;
    return ops;
  }

  /** 订阅帧事件（事件名由 Hao2DEditor 的时间轴事件帧决定） */
  onEvent(handler: (name: string) => void): Unsubscribe {
    return this.emitter.on('event', (event) => handler(event.name));
  }

  /** 订阅「非循环动画播放结束」 */
  onFinished(handler: (name: string) => void): Unsubscribe {
    return this.emitter.on('finished', (event) => handler(event.name));
  }

  /** 后端调用：帧事件触发 */
  emitEvent(name: string): void {
    this.emitter.emit('event', { name });
  }

  /** 后端调用：非循环动画播放结束 */
  emitFinished(name: string): void {
    this.emitter.emit('finished', { name });
  }

  override onDetach(): void {
    this.emitter.clear();
  }
}
