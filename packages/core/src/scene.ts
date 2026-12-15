import type { AssetHandle } from './assets';
import type { IComponent } from './component';
import { Entity, type EntityHooks } from './entity';
import type { EngineTime } from './lifecycle';
import { Transform } from './transform';

/** 后端能力表：游戏侧据此决定「能不能用某项优化」 */
export interface SceneCapabilities {
  /** 支持 MeshDesc.customGeometry（自建顶点缓冲，用于静态合批） */
  customGeometry?: boolean;
  /** 支持 MeshDesc.textureRepeat（贴图平铺） */
  textureRepeat?: boolean;
  /** 支持 customGeometry.dynamic 的就地更新（布料这类每帧变形的网格） */
  dynamicGeometry?: boolean;
  /**
   * 支持 `scene.setEnvironment()`（环境贴图 / IBL）。
   * three 端要求引擎带 WebGLRenderer；Unity 端要求贴图在 `Resources/haots/env/` 下。
   */
  environment?: boolean;
  /**
   * 物理走的是后端自带引擎（Unity 端的 PhysX），而不是框架的 Rapier WASM。
   * Unity 后端恒为 `true`（全平台统一），与 Web 端的物理数值会有差异。
   */
  nativePhysics?: boolean;
}

/** 环境贴图（IBL）选项 */
export interface EnvironmentOptions {
  /**
   * 环境光 / 反射强度，默认 1。
   * three 端映射到 `scene.environmentIntensity`，Unity 端乘到环境色与反射强度上。
   */
  intensity?: number;
}

export interface IScene {
  readonly entities: readonly Entity[];
  /** 当前后端支持的可选能力（缺省视为不支持） */
  readonly capabilities?: SceneCapabilities;
  createEntity(name?: string): Entity;
  getEntity(id: number): Entity | null;
  find(name: string): Entity | null;
  /**
   * 销毁实体及其**整棵子树**。
   *
   * `entity.destroy()` 只解绑自身，不会级联子节点（子节点的 Transform 会留在父节点下成为孤儿），
   * 卸载一个场景区块时必须走这个方法。
   */
  destroyEntity(entity: Entity): void;
  /**
   * 创建一个实体作用域：`dispose()` 时把作用域内创建的实体整棵回收。
   *
   * 典型用法是「一个区域/关卡一个作用域」，切场景时 `dispose()` 旧作用域、`createScope()` 新的；
   * 作用域只碰实体，**不会动 UI 树**，所以切换后 HUD / 面板照常工作。
   */
  createScope(name?: string): ISceneScope;
  /**
   * 设置环境贴图（IBL）：同时影响漫反射环境光与镜面反射。
   *
   * - `path` 为 `res://env/xxx.hdr`（HDR/EXR 等距柱状投影）或 `res://env/xxx.png`；
   * - `null` 表示清除，退回框架的常量环境光；
   * - 返回值表示后端是否真的加载成功（不支持或资源缺失时返回 `false`，游戏可据此降级）。
   *
   * 两端都是**近似**：three 走 `PMREMGenerator`（真实的预卷积辐照度），
   * Unity 走运行时 Cubemap + 半球环境光近似，数值不会逐像素一致。
   */
  setEnvironment(path: string | null, options?: EnvironmentOptions): Promise<boolean>;
  update(time: EngineTime): void;
  lateUpdate(time: EngineTime): void;
  clear(): void;
}

/** 实体作用域：一组实体的生命周期容器（场景加载/卸载的最小单位） */
export interface ISceneScope {
  readonly name: string;
  /** 是否已 dispose */
  readonly disposed: boolean;
  /** 累计创建的实体数（含已销毁的） */
  readonly created: number;
  /** 仍然存活的实体数 */
  readonly alive: number;
  /** 在作用域内创建实体（场景根级） */
  createEntity(name?: string): Entity;
  /** 收养一个已在别处创建好的实体（例如工具函数内部创建的），dispose 时一并回收 */
  adopt(entity: Entity): Entity;
  /** 登记一个资产句柄，在 scope.dispose() 时自动调用 handle.dispose() 递减引用计数 */
  trackAsset<T extends AssetHandle>(handle: T): T;
  /** 回收作用域内的全部实体（含子树）及登记的资产句柄；重复调用安全 */
  dispose(): void;
}

/**
 * 场景基类：负责实体的创建/销毁/更新调度，与具体引擎无关。
 *
 * 后端只需实现 protected 的 handle* 钩子，即可把实体变化映射到自己的引擎对象
 * （three 的 Object3D / Unity 的 GameObject），避免两端重复实现同一套调度逻辑。
 */
export abstract class SceneBase implements IScene, EntityHooks {
  protected readonly _entities: Entity[] = [];
  private readonly entityMap = new Map<number, Entity>();
  /** Transform → Entity：级联销毁时靠它从 Transform 找回实体 */
  private readonly entityByTransform = new Map<Transform, Entity>();
  private nextId = 1;
  private scopeCount = 0;

  get entities(): readonly Entity[] {
    return this._entities;
  }

  createEntity(name?: string): Entity {
    const id = this.nextId++;
    const entity = new Entity(id, name ?? `Entity_${id}`, new Transform(), this);
    this._entities.push(entity);
    this.entityMap.set(id, entity);
    this.entityByTransform.set(entity.transform, entity);
    this.handleEntityCreated(entity);
    return entity;
  }

  /** 销毁实体及子树（后序遍历，先子后父） */
  destroyEntity(entity: Entity): void {
    if (!this.entityMap.has(entity.id)) return;

    for (const child of [...entity.transform.children]) {
      const childEntity = this.entityByTransform.get(child as Transform);
      if (childEntity) this.destroyEntity(childEntity);
    }
    entity.destroy();
  }

  createScope(name?: string): ISceneScope {
    return new SceneScope(this, name ?? `Scope_${++this.scopeCount}`);
  }

  getEntity(id: number): Entity | null {
    return this.entityMap.get(id) ?? null;
  }

  find(name: string): Entity | null {
    for (const entity of this._entities) {
      if (entity.name === name) return entity;
    }
    return null;
  }

  update(time: EngineTime): void {
    for (const entity of this._entities) entity.update(time);
    this.handleUpdate(time);
  }

  lateUpdate(time: EngineTime): void {
    for (const entity of this._entities) entity.lateUpdate(time);
    this.handleLateUpdate(time);
  }

  clear(): void {
    for (const entity of [...this._entities]) entity.destroy();
    this.entityMap.clear();
  }

  /**
   * 默认实现：后端不支持环境贴图（返回 `false`，游戏据此降级）。
   * 支持的后端覆写它，并在加载失败时同样返回 `false`。
   */
  async setEnvironment(_path: string | null, _options?: EnvironmentOptions): Promise<boolean> {
    return false;
  }

  // ---- EntityHooks 实现（由 Entity 回调） ----

  onComponentAdded(entity: Entity, component: IComponent): void {
    this.handleComponentAdded(entity, component);
  }

  onComponentRemoved(entity: Entity, component: IComponent): void {
    this.handleComponentRemoved(entity, component);
  }

  onActiveChanged(entity: Entity, active: boolean): void {
    this.handleActiveChanged(entity, active);
  }

  onDestroyed(entity: Entity): void {
    const index = this._entities.indexOf(entity);
    if (index >= 0) this._entities.splice(index, 1);
    this.entityMap.delete(entity.id);
    this.entityByTransform.delete(entity.transform);
    this.handleEntityDestroyed(entity);
  }

  // ---- 后端实现的钩子 ----

  protected handleEntityCreated(_entity: Entity): void {
    /* 后端实现 */
  }

  protected handleEntityDestroyed(_entity: Entity): void {
    /* 后端实现 */
  }

  protected handleComponentAdded(_entity: Entity, _component: IComponent): void {
    /* 后端实现 */
  }

  protected handleComponentRemoved(_entity: Entity, _component: IComponent): void {
    /* 后端实现 */
  }

  protected handleActiveChanged(_entity: Entity, _active: boolean): void {
    /* 后端实现 */
  }

  protected handleUpdate(_time: EngineTime): void {
    /* 后端实现 */
  }

  protected handleLateUpdate(_time: EngineTime): void {
    /* 后端实现 */
  }
}

/**
 * 实体作用域的实现：只记录「自己创建/收养」的实体，dispose 时逐个级联销毁。
 *
 * 刻意不碰 UI、不碰引擎：切场景后 UI 树仍在，HUD/面板不受影响。
 */
export class SceneScope implements ISceneScope {
  private readonly tracked = new Set<Entity>();
  private readonly trackedAssets = new Set<AssetHandle>();
  private _disposed = false;
  private _created = 0;

  constructor(
    private readonly scene: SceneBase,
    readonly name: string,
  ) {}

  get disposed(): boolean {
    return this._disposed;
  }

  get created(): number {
    return this._created;
  }

  get alive(): number {
    return this.tracked.size;
  }

  createEntity(name?: string): Entity {
    this.assertAlive();
    const entity = this.scene.createEntity(name);
    this._created++;
    this.tracked.add(entity);
    return entity;
  }

  adopt(entity: Entity): Entity {
    this.assertAlive();
    this.tracked.add(entity);
    return entity;
  }

  trackAsset<T extends AssetHandle>(handle: T): T {
    this.assertAlive();
    this.trackedAssets.add(handle);
    return handle;
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;

    // 后进先出：先销毁后创建的（通常是子节点），父节点级联时已经没了，不会重复销毁
    const list = [...this.tracked].reverse();
    this.tracked.clear();
    for (const entity of list) this.scene.destroyEntity(entity);

    // 释放本作用域登记的资产句柄（递减引用计数；实际显存由 engine.assets.unloadUnused() 统一回收）
    const handles = [...this.trackedAssets];
    this.trackedAssets.clear();
    for (const handle of handles) handle.dispose();
  }

  private assertAlive(): void {
    if (this._disposed) throw new Error(`场景作用域 "${this.name}" 已销毁，不能再创建实体`);
  }
}
