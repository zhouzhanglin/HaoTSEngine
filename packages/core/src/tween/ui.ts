/**
 * UI 样式补间。
 *
 * 这里不直接操作 DOM 或 UI Toolkit，而是维护一份数字化的样式状态，
 * 再通过 `style()` 以「动态样式函数」的形式交给 UIRoot。UIRoot 每帧求值、
 * 浅比较后只把变化的字段同步到后端：
 * - three 端写 CSS；
 * - Unity 端走 `UISetStyles`（dynamic 模式，不写入样式表）。
 *
 * 因此同一段 UI 动画在两端表现一致，且不会污染 UI Toolkit 的样式缓存。
 */

import type { UIStyle } from '../ui/types';
import type { TweenSystem } from './system';
import type { Tween, TweenOptions } from './tween';

export interface UIStyleState {
  opacity: number;
  translateX: number;
  translateY: number;
  scaleX: number;
  scaleY: number;
  /** 角度（度），与 CSS / USS 的 rotate 一致 */
  rotate: number;
  backgroundColor?: string;
  color?: string;
  width?: number;
  height?: number;
  fontSize?: number;
  borderRadius?: number;
}

export interface UIColorOptions extends TweenOptions {
  /** 补间哪个颜色字段，默认 backgroundColor */
  property?: 'backgroundColor' | 'color';
}

function readLength(value: unknown, index: number): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const parts = value.split(/\s+/);
    const numeric = parseFloat(parts[index < parts.length ? index : 0]);
    return Number.isNaN(numeric) ? 0 : numeric;
  }
  if (Array.isArray(value) && typeof value[index] === 'number') return value[index];
  return 0;
}

function readScale(value: unknown, index: number): number {
  if (typeof value === 'number') return value;
  if (Array.isArray(value) && typeof value[index] === 'number') return value[index];
  return 1;
}

function readNumber(value: unknown, fallback?: number): number | undefined {
  return typeof value === 'number' ? value : fallback;
}

/**
 * 可补间的 UI 样式目标。
 *
 * ```ts
 * const hero = tweens.ui({ position: 'absolute' }, { opacity: 0 });
 * panel({ style: hero.style }, text('Hello'));
 * hero.fade(1, 0.3);
 * hero.moveTo(0, -40, 0.4);
 * ```
 */
export class UIStyleTween {
  readonly state: UIStyleState;
  private readonly base: UIStyle;

  /**
   * @param base 静态样式（会原样合并进 style()，不会被补间覆盖）
   * @param initial 补间的初始状态；未传时从 base 推断
   */
  constructor(
    private readonly system: TweenSystem,
    base: UIStyle = {},
    initial: Partial<UIStyleState> = {},
  ) {
    this.base = { ...base };

    const baseTranslate = base.translate;
    const baseTranslateX =
      Array.isArray(baseTranslate) ? readLength(baseTranslate[0], 0) : readLength(baseTranslate, 0);
    const baseTranslateY =
      Array.isArray(baseTranslate) ? readLength(baseTranslate[1], 1) : readLength(baseTranslate, 1);

    this.state = {
      opacity: initial.opacity ?? readNumber(base.opacity, 1)!,
      translateX: initial.translateX ?? baseTranslateX,
      translateY: initial.translateY ?? baseTranslateY,
      scaleX: initial.scaleX ?? readScale(base.scale, 0),
      scaleY: initial.scaleY ?? readScale(base.scale, 1),
      rotate: initial.rotate ?? (typeof base.rotate === 'number' ? base.rotate : 0),
      backgroundColor:
        initial.backgroundColor ??
        (typeof base.backgroundColor === 'string' ? base.backgroundColor : undefined),
      color: initial.color ?? (typeof base.color === 'string' ? base.color : undefined),
      width: initial.width ?? readNumber(base.width),
      height: initial.height ?? readNumber(base.height),
      fontSize: initial.fontSize ?? readNumber(base.fontSize),
      borderRadius: initial.borderRadius ?? readNumber(base.borderRadius),
    };
  }

  /** 交给 UINode.style 使用的动态样式函数（引用稳定，可重复 mount） */
  style = (): UIStyle => {
    const style: UIStyle = { ...this.base };
    style.opacity = this.state.opacity;
    style.translate = [this.state.translateX, this.state.translateY];
    style.scale =
      this.state.scaleX === this.state.scaleY
        ? this.state.scaleX
        : [this.state.scaleX, this.state.scaleY];
    style.rotate = this.state.rotate;

    if (this.state.backgroundColor !== undefined) style.backgroundColor = this.state.backgroundColor;
    if (this.state.color !== undefined) style.color = this.state.color;
    if (this.state.width !== undefined) style.width = this.state.width;
    if (this.state.height !== undefined) style.height = this.state.height;
    if (this.state.fontSize !== undefined) style.fontSize = this.state.fontSize;
    if (this.state.borderRadius !== undefined) style.borderRadius = this.state.borderRadius;

    return style;
  };

  /** 透明度：`DoFade` */
  fade(to: number, duration: number, options: TweenOptions = {}): Tween {
    return this.system.to(this.state, { opacity: to }, duration, options);
  }

  /** 位移：`DoMove`（以 px 为单位） */
  moveTo(x: number, y: number, duration: number, options: TweenOptions = {}): Tween {
    return this.system.to(this.state, { translateX: x, translateY: y }, duration, options);
  }

  /** 相对位移：`DoMove(..., relative: true)` */
  moveBy(dx: number, dy: number, duration: number, options: TweenOptions = {}): Tween {
    return this.system.to(this.state, { translateX: dx, translateY: dy }, duration, {
      relative: true,
      ...options,
    });
  }

  /** 缩放：`DoScale`，支持统一缩放或 XY 分别缩放 */
  scaleTo(scale: number | [number, number], duration: number, options: TweenOptions = {}): Tween {
    const x = Array.isArray(scale) ? scale[0] : scale;
    const y = Array.isArray(scale) ? scale[1] : scale;
    return this.system.to(this.state, { scaleX: x, scaleY: y }, duration, options);
  }

  /** 旋转：`DoRotate`，单位度 */
  rotateTo(degrees: number, duration: number, options: TweenOptions = {}): Tween {
    return this.system.to(this.state, { rotate: degrees }, duration, options);
  }

  /**
   * 颜色：`DoColor`。起始色缺失时按 transparent 处理，
   * 所以「从透明淡入」可以直接 `colorTo('#ff8800', 0.3)`。
   */
  colorTo(color: string, duration: number, options: UIColorOptions = {}): Tween {
    const property = options.property ?? 'backgroundColor';
    if (this.state[property] === undefined) this.state[property] = 'transparent';
    return this.system.to(this.state, { [property]: color }, duration, options);
  }

  /** 尺寸：`DoSize`，宽高同时补间 */
  sizeTo(width: number, height: number, duration: number, options: TweenOptions = {}): Tween {
    return this.system.to(this.state, { width, height }, duration, options);
  }
}
