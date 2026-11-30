import type { IComponent } from './component';
import type { EngineTime } from './lifecycle';
import { Transform } from './transform';

export type ComponentCtor<T> = abstract new (...args: any[]) => T;

/** 后端用于监听实体变化的钩子，由 SceneBase 提供 */
export interface EntityHooks {
  onComponentAdded(entity: Entity, component: IComponent): void;
  onComponentRemoved(entity: Entity, component: IComponent): void;
  onActiveChanged(entity: Entity, active: boolean): void;
  onDestroyed(entity: Entity): void;
}

export interface IEntity {
  readonly id: number;
  readonly name: string;
  readonly transform: Transform;
  readonly active: boolean;
  readonly components: readonly IComponent[];

  addComponent<T extends IComponent>(component: T): T;
  getComponent<T extends IComponent>(type: ComponentCtor<T>): T | null;
  getComponents<T extends IComponent>(type: ComponentCtor<T>): T[];
  removeComponent(component: IComponent): void;
  setActive(active: boolean): void;
  destroy(): void;
}

let nextEntityId = 1;

/** 场景中的一个对象（相当于 Unity 的 GameObject / three 的 Object3D） */
export class Entity implements IEntity {
  private readonly _components: IComponent[] = [];
  private _active = true;
  private destroyed = false;

  constructor(
    readonly id: number,
    public name: string,
    readonly transform: Transform,
    private readonly hooks: EntityHooks,
  ) {}

  static createId(): number {
    return nextEntityId++;
  }

  get active(): boolean {
    return this._active;
  }

  get components(): readonly IComponent[] {
    return this._components;
  }

  addComponent<T extends IComponent>(component: T): T {
    if (this.destroyed) {
      throw new Error(`[HaoTSGame] 无法向已销毁的实体 "${this.name}" 添加组件`);
    }
    component.entity = this;
    this._components.push(component);
    component.onAttach?.();
    this.hooks.onComponentAdded(this, component);
    return component;
  }

  getComponent<T extends IComponent>(type: ComponentCtor<T>): T | null {
    for (const component of this._components) {
      if (component instanceof type) return component as T;
    }
    return null;
  }

  getComponents<T extends IComponent>(type: ComponentCtor<T>): T[] {
    return this._components.filter((c): c is T => c instanceof type);
  }

  removeComponent(component: IComponent): void {
    const index = this._components.indexOf(component);
    if (index < 0) return;
    this._components.splice(index, 1);
    component.onDetach?.();
    component.entity = null;
    this.hooks.onComponentRemoved(this, component);
  }

  setActive(active: boolean): void {
    if (this._active === active) return;
    this._active = active;
    this.hooks.onActiveChanged(this, active);
  }

  update(time: EngineTime): void {
    if (!this._active) return;
    for (const component of this._components) {
      if (component.enabled) component.onUpdate?.(time);
    }
  }

  lateUpdate(time: EngineTime): void {
    if (!this._active) return;
    for (const component of this._components) {
      if (component.enabled) component.onLateUpdate?.(time);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const component of [...this._components]) {
      component.onDetach?.();
      component.entity = null;
    }
    this._components.length = 0;
    this.transform.detach();
    this.hooks.onDestroyed(this);
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }
}
