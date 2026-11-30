import type { IAssetManager } from './assets';
import type { IAudio } from './audio';
import type { IInput } from './input';
import { Lifecycle, type EngineTime, type UpdateCallback } from './lifecycle';
import type { IPhysicsWorld } from './physics';
import type { IScene } from './scene';
import type { IStorage } from './storage';
import type { IUIRoot } from './ui/root';
import type { Unsubscribe } from './events';

/**
 * 引擎对游戏代码暴露的全部能力。
 * 游戏代码只依赖这个接口，永远不知道自己在 Three.js 还是 Unity 里跑。
 */
export interface IEngine {
  readonly scene: IScene;
  readonly input: IInput;
  readonly assets: IAssetManager;
  readonly physics: IPhysicsWorld;
  readonly audio: IAudio;
  readonly ui: IUIRoot;
  readonly storage: IStorage;
  readonly time: EngineTime;

  /**
   * 视图是否水平镜像。
   *
   * Unity 用左手坐标系、相机前方为 +Z，而框架约定前方 -Z，
   * 桥接层只能通过 180° 偏航补偿，这会让相机 right 反号——画面水平镜像。
   * 逻辑层据此翻转相机水平基向量，保证「摇杆向右 = 角色向屏幕右侧移动」。
   */
  readonly viewMirrored: boolean;

  boot(): Promise<void>;
  /**
   * 等待首屏真正可显示：渲染资源全部就绪且至少完成一帧渲染。
   *
   * `bootGame()` 会在关闭启动 loading 前调用它。基类是空实现；
   * Three / 微信后端会等贴图 / 模型 / UGUI 图片和两帧渲染。
   */
  waitForFirstFrame?(): Promise<void>;
  onUpdate(callback: UpdateCallback): Unsubscribe;
  onLateUpdate(callback: UpdateCallback): Unsubscribe;
  dispose(): void;
}

export interface EngineParts {
  scene: IScene;
  input: IInput;
  assets: IAssetManager;
  physics: IPhysicsWorld;
  audio: IAudio;
  ui: IUIRoot;
  storage: IStorage;
  /** 后端渲染钩子：所有逻辑与同步完成后调用 */
  onFrame?: (time: EngineTime) => void;
  onDispose?: () => void;
  /** 该后端的画面是否水平镜像（Unity 为 true） */
  viewMirrored?: boolean;
  /**
   * 延迟物理初始化。
   *
   * `true` 时 `boot()` **不加载**物理内核（Rapier WASM 约 2MB，微信小游戏上
   * 是首屏最大的一笔开销），由游戏在真正需要时自行 `await engine.physics.init()`。
   * 没调用就始终不加载，`step()` 在未初始化时是 no-op。
   */
  deferPhysics?: boolean;
}

/**
 * 引擎基类：统一双端的帧调度顺序，这是"行为一致"的关键。
 *
 * 每帧顺序（两端完全相同）：
 *   1. 更新游戏组件 onUpdate
 *   2. 物理步进（回写位姿到 transform）
 *   3. lateUpdate 回调
 *   4. 场景 lateUpdate（后端在此批量同步 transform 到引擎）
 *   5. UI 数据刷新
 *   6. 后端渲染
 *   7. 输入帧末清理（pressed/released）
 */
export class EngineBase implements IEngine {
  readonly scene: IScene;
  readonly input: IInput;
  readonly assets: IAssetManager;
  readonly physics: IPhysicsWorld;
  readonly audio: IAudio;
  readonly ui: IUIRoot;
  readonly storage: IStorage;
  readonly time: EngineTime = { dt: 0, elapsed: 0, frame: 0 };
  readonly viewMirrored: boolean;

  private readonly lifecycle = new Lifecycle();
  private readonly parts: EngineParts;
  private booted = false;
  private disposed = false;
  /** 等「引擎真正渲染过 N 帧」的等待者；由 tick() 在 onFrame 之后结算 */
  private readonly frameWaiters = new Set<{ remaining: number; resolve: () => void }>();

  constructor(parts: EngineParts) {
    this.parts = parts;
    this.scene = parts.scene;
    this.input = parts.input;
    this.assets = parts.assets;
    this.physics = parts.physics;
    this.audio = parts.audio;
    this.ui = parts.ui;
    this.storage = parts.storage;
    this.viewMirrored = parts.viewMirrored ?? false;
  }

  async boot(): Promise<void> {
    if (this.booted) return;
    this.booted = true;
    if (this.parts.deferPhysics) return;
    await this.physics.init();
  }

  /** 基类不持有渲染资源，默认就绪；后端按需覆盖 */
  async waitForFirstFrame(): Promise<void> {
    /* 子类实现 */
  }

  /**
   * 等引擎实际执行并渲染完 N 帧。
   *
   * 不能直接用 `requestAnimationFrame` 计数：那个回调可能排在引擎帧之前，
   * 手机 WebView 上更容易出现「rAF 已过、WebGL 还没合成」的露白。
   */
  waitForRenderedFrames(count = 1): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return new Promise((resolve) => {
      this.frameWaiters.add({ remaining: Math.max(1, count), resolve });
    });
  }

  onUpdate(callback: UpdateCallback): Unsubscribe {
    return this.lifecycle.onUpdate(callback);
  }

  onLateUpdate(callback: UpdateCallback): Unsubscribe {
    return this.lifecycle.onLateUpdate(callback);
  }

  /** 由后端帧驱动调用（rAF / Unity Update） */
  tick(deltaSeconds: number): void {
    if (this.disposed) return;

    const time = this.time;
    // 上限保护：切换标签页/断点后 dt 可能极大，会导致物理穿透
    time.dt = Math.min(Math.max(deltaSeconds, 0), 0.1);
    time.elapsed += time.dt;
    time.frame++;

    this.lifecycle.runUpdates(time);
    this.scene.update(time);
    this.physics.step(time.dt);
    this.lifecycle.runLateUpdates(time);
    this.scene.lateUpdate(time);
    this.ui.update();
    this.parts.onFrame?.(time);
    this.flushFrameWaiters();
    this.input.endFrame();
  }

  private flushFrameWaiters(): void {
    if (this.frameWaiters.size === 0) return;
    for (const waiter of [...this.frameWaiters]) {
      this.frameWaiters.delete(waiter);
      waiter.remaining -= 1;
      if (waiter.remaining <= 0) waiter.resolve();
      else this.frameWaiters.add(waiter);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const waiter of this.frameWaiters) waiter.resolve();
    this.frameWaiters.clear();
    this.lifecycle.clear();
    this.scene.clear();
    this.physics.dispose();
    this.ui.unmount();
    this.parts.onDispose?.();
  }
}
