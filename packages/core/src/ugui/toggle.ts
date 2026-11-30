import { UGUIComponent } from './component';
import { Graphic } from './graphic';
import type { UGUIObject } from './object';
import { Selectable } from './selectable';
import type { UGUIPointerEventData } from './types';
import type { RGBA } from '../tween/interpolate';

/** Toggle.onValueChanged 的事件容器（Unity 风格 AddListener/RemoveListener） */
export class ToggleEvent {
  private readonly handlers: ((isOn: boolean) => void)[] = [];

  addListener(handler: (isOn: boolean) => void): void {
    this.handlers.push(handler);
  }

  removeListener(handler: (isOn: boolean) => void): void {
    const index = this.handlers.indexOf(handler);
    if (index >= 0) this.handlers.splice(index, 1);
  }

  removeAllListeners(): void {
    this.handlers.length = 0;
  }

  invoke(isOn: boolean): void {
    for (const handler of [...this.handlers]) handler(isOn);
  }

  get listenerCount(): number {
    return this.handlers.length;
  }
}

/**
 * Toggle：开关控件（勾选图形 + 状态回调）。
 *
 * 状态机在 core 单份实现：点击翻转 isOn、通知 ToggleGroup 排他、
 * 淡入淡出勾选图形；渲染层只消费最终 active/alpha。
 */
export class Toggle extends Selectable {
  isOn = false;
  toggleTransition: 'none' | 'fade' = 'fade';
  /** 勾选图形（缺省取子级第一个 Graphic，对应 Unity 的 Checkmark） */
  graphic: Graphic | null = null;
  readonly onValueChanged = new ToggleEvent();

  private _group: ToggleGroup | null = null;
  private fadeTarget = 0;
  private fadeCurrent = 0;
  private baseGraphicColor: RGBA = { r: 255, g: 255, b: 255, a: 1 };

  override onAttach(): void {
    super.onAttach();
    if (!this.graphic) this.graphic = Toggle.findDefaultGraphic(this.element ?? null);
    if (this.graphic) this.baseGraphicColor = { ...this.graphic.color };
    this.fadeTarget = this.isOn ? 1 : 0;
    this.fadeCurrent = this.fadeTarget;
    this.applyGraphicVisibility(true);
  }

  override onDetach(): void {
    this.group = null;
    super.onDetach();
  }

  /** 所属 ToggleGroup（赋值即注册/注销） */
  get group(): ToggleGroup | null {
    return this._group;
  }

  set group(value: ToggleGroup | null) {
    this._group?.unregisterToggle(this);
    this._group = value;
    value?.registerToggle(this);
  }

  /** 设置状态（触发 onValueChanged 与组内排他） */
  set(value: boolean): void {
    this.setValue(value, true);
  }

  /** 设置状态但不触发 onValueChanged */
  setIsOnWithoutNotify(value: boolean): void {
    this.setValue(value, false);
  }

  private setValue(value: boolean, notify: boolean): void {
    if (this.isOn === value) return;
    this.isOn = value;
    if (value) this._group?.notifyToggleOn(this);
    this.fadeTarget = value ? 1 : 0;
    if (this.toggleTransition === 'none') {
      this.fadeCurrent = this.fadeTarget;
      this.applyGraphicVisibility(true);
    }
    if (notify) this.onValueChanged.invoke(value);
  }

  onPointerClick(data: UGUIPointerEventData): void {
    if (!this.interactableInHierarchy) return;
    void data;
    this.set(!this.isOn);
  }

  /** 键盘/手柄 Submit：等同一次点击 */
  override onSubmit(): void {
    this.click();
  }

  /** 程序化触发点击（等价用户点按） */
  click(): void {
    this.onPointerClick({
      pointerId: -1,
      position: { x: 0, y: 0 },
      pressPosition: { x: 0, y: 0 },
      delta: { x: 0, y: 0 },
      scrollDelta: { x: 0, y: 0 },
      pressed: false,
      released: false,
    });
  }

  override update(dt: number): void {
    super.update(dt);
    if (this.toggleTransition !== 'fade' || !this.graphic) return;
    if (this.fadeCurrent === this.fadeTarget) return;

    const duration = 0.1;
    const step = dt / duration;
    if (this.fadeCurrent < this.fadeTarget) {
      this.fadeCurrent = Math.min(this.fadeTarget, this.fadeCurrent + step);
    } else {
      this.fadeCurrent = Math.max(this.fadeTarget, this.fadeCurrent - step);
    }
    this.applyGraphicVisibility(false);
  }

  private applyGraphicVisibility(instant: boolean): void {
    const graphic = this.graphic;
    if (!graphic?.element) return;
    const visible = instant ? this.isOn : this.fadeCurrent > 0.001;
    graphic.element.setActive(visible);
    if (graphic.element.activeSelf) {
      graphic.color = {
        r: this.baseGraphicColor.r,
        g: this.baseGraphicColor.g,
        b: this.baseGraphicColor.b,
        a: this.baseGraphicColor.a * (instant ? 1 : this.fadeCurrent),
      };
    }
  }

  /** 深度优先找子级第一个 Graphic（Unity 默认 Checkmark 的行为） */
  private static findDefaultGraphic(object: UGUIObject | null): Graphic | null {
    if (!object) return null;
    for (const child of object.children) {
      const graphic = child.components.find((c): c is Graphic => c instanceof Graphic);
      if (graphic) return graphic;
      const nested = Toggle.findDefaultGraphic(child);
      if (nested) return nested;
    }
    return null;
  }
}

/**
 * ToggleGroup：组内互斥（同一时刻至多一个 Toggle 开启）。
 * 挂在任意容器元素上，通过 `toggle.group = groupComponent` 注册成员。
 */
export class ToggleGroup extends UGUIComponent {
  allowSwitchOff = false;

  private readonly toggles = new Set<Toggle>();

  registerToggle(toggle: Toggle): void {
    this.toggles.add(toggle);
  }

  unregisterToggle(toggle: Toggle): void {
    this.toggles.delete(toggle);
  }

  /** 某成员开启时把其余成员关掉（不触发 onValueChanged） */
  notifyToggleOn(toggle: Toggle): void {
    for (const member of this.toggles) {
      if (member !== toggle && member.isOn) member.setIsOnWithoutNotify(false);
    }
  }

  /** 组内是否有开启的成员 */
  anyTogglesOn(): boolean {
    for (const member of this.toggles) {
      if (member.isOn) return true;
    }
    return false;
  }

  /** 当前开启的成员列表 */
  activeToggles(): Toggle[] {
    return [...this.toggles].filter((member) => member.isOn);
  }
}
