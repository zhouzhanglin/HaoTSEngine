import {
  NullPhysicsWorld,
  type BodyOptions,
  type CharacterOptions,
  type ICharacterController,
  type IEntity,
  type IPhysicsBody,
  type IPhysicsWorld,
  type RaycastHit,
  type ShapeDesc,
  type Vec3Like,
} from '@haots/core';
import { installWXWebAssemblyShim, loadSubpackage } from './wasm';
import { runtimeRequire } from './wx';

/**
 * 微信端物理：Rapier 仍然保留，但**按需加载**。
 *
 * 主包只带这个「代理」（几百字节）；真正的 Rapier + wasm（base64 内嵌约 2.6MB）
 * 在物理分包 `physics/` 里，第一次 `await engine.physics.init()` 时才下载并实例化。
 * 游戏全程不碰物理 → 永远不会下载这个分包。
 *
 * 用法（游戏侧）：
 * ```ts
 * await engine.boot();                  // 不加载物理
 * await engine.physics.init();          // 真正用到物理时才加载
 * const body = engine.physics.createBody(entity, { type: 'box', halfExtents: { x: 1, y: 1, z: 1 } });
 * ```
 */

/** 物理子包入口导出的东西（`@haots/backend-weixin/rapier-entry`） */
export interface WeixinRapierModule {
  createRapierPhysics(options?: { gravity?: Vec3Like; fixedTimestep?: number }): IPhysicsWorld;
  preloadRapier(): Promise<void>;
}

export interface WeixinPhysicsOptions {
  /** 物理分包名，默认 `physics`（与 `game.json` 的 subpackages 一致） */
  subpackage?: string;
  /** 分包内入口文件，默认 `physics/rapier.js`（相对小游戏根目录） */
  entry?: string;
  /** 自定义加载器（单测 / 自定义分包布局时覆盖） */
  loadModule?: () => Promise<WeixinRapierModule>;
}

const DEFAULT_SUBPACKAGE = 'physics';
const DEFAULT_ENTRY = 'physics/rapier.js';

/** 从物理分包加载 Rapier 模块（幂等由调用方保证） */
async function loadRapierModule(options: WeixinPhysicsOptions): Promise<WeixinRapierModule> {
  if (options.loadModule) return options.loadModule();

  // 必须在 rapier 初始化之前把 WebAssembly 指到 WXWebAssembly
  installWXWebAssemblyShim();
  await loadSubpackage(options.subpackage ?? DEFAULT_SUBPACKAGE);

  const mod = runtimeRequire(options.entry ?? DEFAULT_ENTRY) as WeixinRapierModule | undefined;
  if (!mod?.createRapierPhysics) {
    throw new Error(
      `[HaoTSGame] 物理分包入口 ${options.entry ?? DEFAULT_ENTRY} 没有导出 createRapierPhysics；` +
        '请用 npm run build:weixin 重新生成。',
    );
  }
  return mod;
}

/**
 * 延迟物理世界：方法调用转发给真正的 Rapier 世界。
 *
 * - `init()` 之前：`step` / `raycast` 是 no-op，`createBody` / `createCharacter` 抛出可操作的错误；
 * - `init()` 并发调用只加载一次；
 * - 加载失败会把内部 Promise 清掉，允许重试（弱网第一下失败的情况）。
 */
export class DeferredRapierPhysics implements IPhysicsWorld {
  readonly kind = 'rapier' as const;

  private inner: IPhysicsWorld | null = null;
  private loading: Promise<void> | null = null;
  private disposed = false;

  constructor(
    private readonly options: WeixinPhysicsOptions = {},
    private readonly gravity?: Vec3Like,
  ) {}

  get ready(): boolean {
    return this.inner?.ready ?? false;
  }

  /** 加载物理分包并初始化内核；已初始化时是 no-op */
  async init(gravity?: Vec3Like): Promise<void> {
    if (this.disposed) return;
    if (!this.inner) {
      this.loading ??= this.load(gravity ?? this.gravity).catch((error) => {
        // 允许重试：弱网 / 分包下载失败后游戏可以再调一次 init()
        this.loading = null;
        throw error;
      });
      await this.loading;
    }
    await this.inner!.init(gravity ?? this.gravity);
  }

  private async load(gravity?: Vec3Like): Promise<void> {
    const startedAt = Date.now();
    const module = await loadRapierModule(this.options);
    await module.preloadRapier();
    const world = module.createRapierPhysics({ gravity });
    this.inner = world;
    console.info(`[HaoTSGame] 物理内核已加载（${Date.now() - startedAt}ms）`);
  }

  createBody(entity: IEntity | null, shape: ShapeDesc, options?: BodyOptions): IPhysicsBody {
    return this.require('createBody').createBody(entity, shape, options);
  }

  createCharacter(entity: IEntity | null, options?: CharacterOptions): ICharacterController {
    return this.require('createCharacter').createCharacter(entity, options);
  }

  step(dt: number): void {
    // 没初始化就什么都不做：没用到物理的游戏每帧零开销
    this.inner?.step(dt);
  }

  raycast(origin: Vec3Like, direction: Vec3Like, maxDistance: number): RaycastHit | null {
    return this.inner?.raycast(origin, direction, maxDistance) ?? null;
  }

  dispose(): void {
    this.disposed = true;
    this.inner?.dispose();
    this.inner = null;
    this.loading = null;
  }

  private require(action: string): IPhysicsWorld {
    if (this.inner) return this.inner;
    throw new Error(
      `[HaoTSGame] 物理内核尚未加载，无法执行 ${action}。` +
        '微信小游戏默认懒加载物理：先 await engine.boot()，再 await engine.physics.init()。',
    );
  }
}

/** 按模式创建物理实现：`off` 为空实现，其余为延迟加载的 Rapier */
export function createWeixinPhysics(
  mode: 'lazy' | 'eager' | 'off',
  options: WeixinPhysicsOptions = {},
  gravity?: Vec3Like,
): IPhysicsWorld {
  if (mode === 'off') return new NullPhysicsWorld();
  return new DeferredRapierPhysics(options, gravity);
}
