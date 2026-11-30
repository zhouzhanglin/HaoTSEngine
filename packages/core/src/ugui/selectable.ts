import { UGUIComponent } from './component';
import { canvasGroupInteractable } from './canvas-group';
import { Graphic, Image } from './graphic';
import type { UGUIPointerEventData } from './types';
import type { IInput } from '../input';
import type { RGBA } from '../tween/interpolate';

export type SelectableState = 'normal' | 'highlighted' | 'pressed' | 'selected' | 'disabled';
export type SelectableTransition = 'none' | 'colorTint' | 'spriteSwap';
/** 键盘/手柄方向键移动方向 */
export type MoveDirection = 'Up' | 'Down' | 'Left' | 'Right';
/** 导航模式（对齐 Unity Navigation.Mode） */
export type NavigationMode = 'Automatic' | 'Horizontal' | 'Vertical' | 'Explicit' | 'None';

/** 焦点导航配置：方向键从当前选中项跳到哪个 Selectable */
export class Navigation {
  mode: NavigationMode = 'Automatic';
  selectOnUp: Selectable | null = null;
  selectOnDown: Selectable | null = null;
  selectOnLeft: Selectable | null = null;
  selectOnRight: Selectable | null = null;

  /** Explicit 模式下取对应方向的目标 */
  target(direction: MoveDirection): Selectable | null {
    switch (direction) {
      case 'Up':
        return this.selectOnUp;
      case 'Down':
        return this.selectOnDown;
      case 'Left':
        return this.selectOnLeft;
      default:
        return this.selectOnRight;
    }
  }
}

export interface ColorBlock {
  normalColor: RGBA;
  highlightedColor: RGBA;
  pressedColor: RGBA;
  selectedColor: RGBA;
  disabledColor: RGBA;
  colorMultiplier: number;
  fadeDuration: number;
}

/** SpriteSwap 的四态 sprite（null = 回落 normal 的 baseSprite） */
export interface SpriteState {
  highlightedSprite: string | null;
  pressedSprite: string | null;
  selectedSprite: string | null;
  disabledSprite: string | null;
}

export function defaultSpriteState(): SpriteState {
  return {
    highlightedSprite: null,
    pressedSprite: null,
    selectedSprite: null,
    disabledSprite: null,
  };
}

export function defaultColorBlock(): ColorBlock {
  return {
    normalColor: { r: 255, g: 255, b: 255, a: 1 },
    highlightedColor: { r: 245, g: 245, b: 245, a: 1 },
    pressedColor: { r: 200, g: 200, b: 200, a: 1 },
    selectedColor: { r: 255, g: 255, b: 255, a: 1 },
    disabledColor: { r: 128, g: 128, b: 128, a: 1 },
    colorMultiplier: 1,
    fadeDuration: 0.1,
  };
}

interface PointerFlags {
  hover: boolean;
  press: boolean;
}

function lerpColor(a: RGBA, b: RGBA, t: number): RGBA {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
    a: a.a + (b.a - a.a) * t,
  };
}

function sameColor(a: RGBA, b: RGBA): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
}

/**
 * Selectable：可交互组件基类（P0 仅 ColorTint 过渡）。
 *
 * 状态机在 core 单份实现，多指各自维护 hover/press 标记：
 * 任一指按下 → pressed，任一指悬停 → highlighted，点击后 → selected。
 */
export class Selectable extends UGUIComponent {
  interactable = true;
  transition: SelectableTransition = 'colorTint';
  colors = defaultColorBlock();
  spriteState = defaultSpriteState();
  targetGraphic: Graphic | null = null;
  selected = false;
  /** 键盘/手柄焦点导航配置 */
  readonly navigation = new Navigation();

  private readonly pointerFlags = new Map<number, PointerFlags>();
  private currentState: SelectableState = 'normal';
  private fromColor: RGBA = this.colors.normalColor;
  private toColor: RGBA = this.colors.normalColor;
  private currentColor: RGBA = this.colors.normalColor;
  private fadeElapsed = 0;
  private fading = false;
  /** SpriteSwap 用：onAttach 时记录 targetGraphic(Image) 的原始 sprite */
  private baseSprite: string | null = null;

  override onAttach(): void {
    // 未显式指定时，默认作用于同元素上的第一个 Graphic
    if (!this.targetGraphic) {
      this.targetGraphic = this.element?.components.find((c): c is Graphic => c instanceof Graphic) ?? null;
    }
    if (this.targetGraphic instanceof Image) {
      this.baseSprite = this.targetGraphic.sprite;
    }
    // 颜色由 core 驱动：未显式自定义 ColorBlock 时，以业务已设好的 Graphic.color
    // 作为基准，避免默认白覆盖底色；显式改过 colors 的场景仍按 ColorBlock 走。
    if (this.targetGraphic && this.usesDefaultColors()) {
      const base = this.targetGraphic.color;
      this.colors = {
        ...this.colors,
        normalColor: { ...base },
        highlightedColor: { ...base },
        pressedColor: { ...base },
        selectedColor: { ...base },
        disabledColor: { ...base },
      };
    }
    this.currentState = this.evaluateState();
    this.toColor = this.stateColor(this.currentState);
    this.fromColor = this.toColor;
    this.currentColor = this.toColor;
    this.applyColor();
    this.applySprite();
  }

  onPointerEnter(data: UGUIPointerEventData): void {
    this.flags(data.pointerId).hover = true;
    this.refreshState();
  }

  onPointerExit(data: UGUIPointerEventData): void {
    this.flags(data.pointerId).hover = false;
    this.refreshState();
  }

  onPointerDown(data: UGUIPointerEventData): void {
    this.flags(data.pointerId).press = true;
    this.refreshState();
  }

  onPointerUp(data: UGUIPointerEventData): void {
    this.flags(data.pointerId).press = false;
    this.refreshState();
  }

  override update(dt: number): void {
    // CanvasGroup.interactable 等外部状态可能随时改写，每帧兜底重算一次
    // （状态未变时 refreshState 内部直接返回）
    this.refreshState();

    if (this.transition !== 'colorTint' || !this.targetGraphic) return;

    if (this.fading) {
      const duration = this.colors.fadeDuration;
      if (duration <= 0) {
        this.currentColor = this.toColor;
        this.fading = false;
      } else {
        this.fadeElapsed += dt;
        const t = Math.min(1, this.fadeElapsed / duration);
        this.currentColor = lerpColor(this.fromColor, this.toColor, t);
        if (t >= 1) this.fading = false;
      }
      this.applyColor();
    }
  }

  /** 强制立即刷新状态（外部改 interactable / selected 后调用） */
  refreshState(): void {
    const next = this.evaluateState();
    if (next === this.currentState) return;
    this.currentState = next;

    const target = this.stateColor(next);
    if (!sameColor(target, this.toColor)) {
      this.fromColor = this.currentColor;
      this.toColor = target;
      this.fadeElapsed = 0;
      this.fading = this.transition === 'colorTint';
      if (!this.fading) {
        this.currentColor = target;
        this.applyColor();
      }
    }
    this.applySprite();
  }

  get state(): SelectableState {
    return this.currentState;
  }

  /** 自身 interactable 且祖先链上的 CanvasGroup 都允许交互 */
  get interactableInHierarchy(): boolean {
    return this.interactable && canvasGroupInteractable(this.element);
  }

  /** 通过事件系统取得焦点（等价 Unity Selectable.Select()） */
  select(): void {
    this.element?.root?.eventSystem.setSelected(this);
  }

  /** EventSystem 在获得焦点时调用（ISelectHandler） */
  onSelect(): void {
    this.selected = true;
    this.refreshState();
  }

  /** EventSystem 在失去焦点时调用（IDeselectHandler） */
  onDeselect(): void {
    this.selected = false;
    this.refreshState();
  }

  /** 键盘/手柄 Submit（Button 点击、Toggle 切换） */
  onSubmit(): void {
    /* 子类按需实现 */
  }

  /** 键盘/手柄方向键（Slider/Scrollbar 调值） */
  onMove(_direction: MoveDirection): void {
    /* 子类按需实现 */
  }

  /**
   * 本帧输入更新（等价 Unity IUpdateSelectedHandler.onUpdateSelected）。
   * 返回 true 表示已消费本帧输入，EventSystem 将跳过导航/Submit。
   */
  onUpdateSelected(_input: IInput): boolean {
    return false;
  }

  /** 取消（Escape；等价 Unity ICancelHandler.onCancel） */
  onCancel(): void {
    /* 子类按需实现 */
  }

  private flags(pointerId: number): PointerFlags {
    let flags = this.pointerFlags.get(pointerId);
    if (!flags) {
      flags = { hover: false, press: false };
      this.pointerFlags.set(pointerId, flags);
    }
    return flags;
  }

  private evaluateState(): SelectableState {
    if (!this.interactableInHierarchy) return 'disabled';
    let hovering = false;
    for (const flags of this.pointerFlags.values()) {
      if (flags.press) return 'pressed';
      if (flags.hover) hovering = true;
    }
    if (this.selected) return 'selected';
    return hovering ? 'highlighted' : 'normal';
  }

  /** ColorBlock 仍是 defaultColorBlock() 的原值（业务未自定义状态色） */
  private usesDefaultColors(): boolean {
    const c = this.colors;
    const d = defaultColorBlock();
    return (
      sameColor(c.normalColor, d.normalColor) &&
      sameColor(c.highlightedColor, d.highlightedColor) &&
      sameColor(c.pressedColor, d.pressedColor) &&
      sameColor(c.selectedColor, d.selectedColor) &&
      sameColor(c.disabledColor, d.disabledColor) &&
      c.colorMultiplier === d.colorMultiplier &&
      c.fadeDuration === d.fadeDuration
    );
  }

  private stateColor(state: SelectableState): RGBA {
    const colors = this.colors;
    const base =
      state === 'normal'
        ? colors.normalColor
        : state === 'highlighted'
          ? colors.highlightedColor
          : state === 'pressed'
            ? colors.pressedColor
            : state === 'selected'
              ? colors.selectedColor
              : colors.disabledColor;

    const m = colors.colorMultiplier;
    return {
      r: Math.min(255, base.r * m),
      g: Math.min(255, base.g * m),
      b: Math.min(255, base.b * m),
      a: base.a,
    };
  }

  private applyColor(): void {
    if (this.targetGraphic) this.targetGraphic.color = this.currentColor;
  }

  /** SpriteSwap：按状态切换 targetGraphic(Image) 的 sprite */
  private applySprite(): void {
    if (this.transition !== 'spriteSwap' || !(this.targetGraphic instanceof Image)) return;
    const state = this.currentState;
    const override =
      state === 'normal'
        ? null
        : state === 'highlighted'
          ? this.spriteState.highlightedSprite
          : state === 'pressed'
            ? this.spriteState.pressedSprite
            : state === 'selected'
              ? this.spriteState.selectedSprite
              : this.spriteState.disabledSprite;
    this.targetGraphic.sprite = override ?? this.baseSprite;
  }
}

/** Button.onClick 的事件容器（Unity 风格 AddListener/RemoveListener） */
export class ButtonClickedEvent {
  private readonly handlers: ((data: UGUIPointerEventData) => void)[] = [];

  addListener(handler: (data: UGUIPointerEventData) => void): void {
    this.handlers.push(handler);
  }

  removeListener(handler: (data: UGUIPointerEventData) => void): void {
    const index = this.handlers.indexOf(handler);
    if (index >= 0) this.handlers.splice(index, 1);
  }

  removeAllListeners(): void {
    this.handlers.length = 0;
  }

  invoke(data: UGUIPointerEventData): void {
    for (const handler of [...this.handlers]) handler(data);
  }

  get listenerCount(): number {
    return this.handlers.length;
  }
}

/**
 * Button：点击控件。
 * 点击判定在 EventSystem（同指按下/抬起命中同一元素），这里只消费 onPointerClick。
 */
export class Button extends Selectable {
  readonly onClick = new ButtonClickedEvent();

  onPointerClick(data: UGUIPointerEventData): void {
    // 只响应左键（对齐 Unity Button.OnPointerClick 的 button 检查）
    if ((data.button ?? 0) !== 0) return;
    if (!this.interactableInHierarchy) return;
    // 焦点由 EventSystem 在按下时设置，这里只消费点击
    this.onClick.invoke(data);
  }

  /** 键盘/手柄 Submit：等同一次点击 */
  override onSubmit(): void {
    this.click();
  }

  /** 程序化触发（等价 Unity 的 Button.onClick.Invoke()） */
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
}
