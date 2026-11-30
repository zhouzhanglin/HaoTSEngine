import type { UGUIRoot } from './root';
import { RectTransform } from './rect-transform';
import type { UGUIComponent } from './component';

export type UGUIComponentCtor<T extends UGUIComponent> = abstract new (...args: any[]) => T;

/**
 * UI 元素（对应 Unity 的 GameObject + RectTransform 组合）。
 *
 * 通过 `UGUIRoot.create()` 创建并注册；组件（Image/Text/Button...）
 * 挂在元素上，布局与交互状态机在 core 内驱动，后端只负责渲染。
 */
export class UGUIObject {
  private static nextId = 1;

  readonly id: number;
  readonly transform: RectTransform;
  private readonly _components: UGUIComponent[] = [];
  private _activeSelf = true;
  private _destroyed = false;
  private _root: UGUIRoot | null;

  constructor(
    public name: string,
    root: UGUIRoot | null = null,
  ) {
    this.id = UGUIObject.nextId++;
    this.transform = new RectTransform();
    this.transform.owner = this;
    this._root = root;
    root?.register(this);
  }

  get root(): UGUIRoot | null {
    return this._root;
  }

  get parent(): UGUIObject | null {
    return this.transform.parent;
  }

  get children(): readonly UGUIObject[] {
    return this.transform.children;
  }

  get activeSelf(): boolean {
    return this._activeSelf;
  }

  get activeInHierarchy(): boolean {
    if (!this._activeSelf) return false;
    return this.parent ? this.parent.activeInHierarchy : true;
  }

  get isDestroyed(): boolean {
    return this._destroyed;
  }

  get components(): readonly UGUIComponent[] {
    return this._components;
  }

  addComponent<T extends UGUIComponent>(component: T): T {
    if (this._destroyed) {
      throw new Error(`[HaoTS] 无法向已销毁的 UI 元素 "${this.name}" 添加组件`);
    }
    component.element = this;
    this._components.push(component);
    component.onAttach?.();
    // 迟挂到已注册树上时，把子树一并注册进 root
    if (this._root) this._root.registerSubtree(this);
    return component;
  }

  getComponent<T extends UGUIComponent>(type: UGUIComponentCtor<T>): T | null {
    for (const component of this._components) {
      if (component instanceof type) return component as T;
    }
    return null;
  }

  getComponents<T extends UGUIComponent>(type: UGUIComponentCtor<T>): T[] {
    return this._components.filter((c): c is T => c instanceof type);
  }

  removeComponent(component: UGUIComponent): void {
    const index = this._components.indexOf(component);
    if (index < 0) return;
    this._components.splice(index, 1);
    component.onDetach?.();
    component.element = null;
  }

  setActive(active: boolean): void {
    if (this._activeSelf === active) return;
    this._activeSelf = active;
    this.transform.version++;
  }

  setParent(parent: UGUIObject | null, worldPositionStays = false): void {
    if (this._destroyed) return;
    // 未注册的对象挂到已注册的父级下：随父级加入同一棵树
    if (!this._root && parent?._root) {
      this._root = parent._root;
      this._root.registerSubtree(this);
    }
    this.transform.setParent(parent, worldPositionStays);
  }

  setSiblingIndex(index: number): void {
    this.transform.setSiblingIndex(index);
  }

  setAsFirstSibling(): void {
    this.transform.setAsFirstSibling();
  }

  setAsLastSibling(): void {
    this.transform.setAsLastSibling();
  }

  /** 销毁自身与全部子元素，下一帧同步时通知渲染后端移除 */
  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    for (const child of [...this.transform.children]) {
      child.destroy();
    }
    for (const component of [...this._components]) {
      component.onDetach?.();
      component.element = null;
    }
    this._components.length = 0;
    this.transform.detachFromParent();
    this._root?.forget(this);
  }

  /** 内部：root 注册（构造时调用） */
  registerRoot(root: UGUIRoot): void {
    if (this._root) return;
    this._root = root;
  }
}
