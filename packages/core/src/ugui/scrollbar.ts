import { Selectable, type MoveDirection } from './selectable';
import { FloatEvent } from './events';
import { anchorFraction, clamp01, directionAxis, type ControlDirection } from './control-utils';
import type { UGUIObject } from './object';
import type { UGUIPointerEventData, UGUIRect, UGUIVector2 } from './types';

export type ScrollbarDirection = ControlDirection;

/**
 * Scrollbar：滚动条（value ∈ [0,1]）。
 *
 * handleRect 的父级 rect 即「滑轨」：handle 的锚点在轨内按 value 摆位，
 * 拖拽时把指针沿轴位置换算回 value（抓取点相对 handle 的偏移在 BeginDrag 时锁定，
 * 所以按住 handle 任意位置都不会跳变）。
 */
export class Scrollbar extends Selectable {
  handleRect: UGUIObject | null = null;
  direction: ScrollbarDirection = 'LeftToRight';
  numberOfSteps = 0;
  readonly onValueChanged = new FloatEvent();

  private _value = 0;
  private _size = 0.2;
  /** 抓取点沿轴位置与 value 对应位置的差（BeginDrag 时锁定） */
  private dragOffset = 0;

  get value(): number {
    return this._value;
  }

  set value(next: number) {
    this.setValue(next);
  }

  get size(): number {
    return this._size;
  }

  set size(next: number) {
    const size = clamp01(next);
    if (size === this._size) return;
    this._size = size;
    this.updateVisuals();
  }

  override onAttach(): void {
    super.onAttach();
    if (!this.handleRect) {
      this.handleRect = this.element?.children[0] ?? null;
    }
    this.updateVisuals();
  }

  /** 程序化设置（不触发回调） */
  setValueWithoutNotify(next: number): void {
    this._value = this.snapValue(clamp01(next));
    this.updateVisuals();
  }

  setValue(next: number): void {
    const value = this.snapValue(clamp01(next));
    if (value === this._value) return;
    this._value = value;
    this.updateVisuals();
    this.onValueChanged.invoke(value);
  }

  /**
   * 按下即锁定抓取偏移（Unity 同款时序）：拖拽阈值会让 onBeginDrag
   * 在指针已移动若干像素后才到达，此时再取偏移会算错。
   */
  override onPointerDown(data: UGUIPointerEventData): void {
    super.onPointerDown(data);
    if (!this.interactableInHierarchy || !this.handleRect) return;

    const handle = this.handleRect;
    const travel = this.travel();
    if (handle.transform.contains(data.position.x, data.position.y)) {
      this.dragOffset = travel > 0 ? this.pointerAlong(data.position) - this._value * travel : 0;
      return;
    }
    // 轨道上按下：直接跳到该位置（Unity 行为）
    this.dragOffset = 0;
    if (travel > 0) this.setValue((this.pointerAlong(data.position) - this.dragOffset) / travel);
  }

  /** 拖拽由 EventSystem 按阈值触发；抓取偏移已在 onPointerDown 记录 */
  onBeginDrag(): void {
    /* 无额外处理，仅作为 IDragHandler 标记 */
  }

  onDrag(data: UGUIPointerEventData): void {
    if (!this.interactableInHierarchy || !this.handleRect) return;
    const travel = this.travel();
    if (travel <= 0) return;
    this.setValue((this.pointerAlong(data.position) - this.dragOffset) / travel);
  }

  onEndDrag(): void {
    this.dragOffset = 0;
  }

  /** 方向键在滑条轴上直接调值（numberOfSteps 生效时按等分步进，否则 0.1） */
  override onMove(direction: MoveDirection): void {
    if (!this.interactableInHierarchy) return;
    const { axis, inverse } = directionAxis(this.direction);
    const horizontal = direction === 'Left' || direction === 'Right';
    if ((axis === 0) !== horizontal) return;

    const towardIncrease = direction === 'Right' || direction === 'Up';
    const increase = towardIncrease !== inverse;
    const step = this.numberOfSteps > 1 ? 1 / (this.numberOfSteps - 1) : 0.1;
    this.setValue(this._value + (increase ? step : -step));
  }

  // ---------------------------------------------------------------- 内部

  /** 滑轨 rect：handle 的父级（无父级时退回自身） */
  private track(): UGUIRect {
    const area = this.handleRect?.parent ?? this.element;
    return area?.transform.worldRect ?? { x: 0, y: 0, width: 0, height: 0 };
  }

  /** 指针沿「值增大方向」相对滑轨起点的距离 */
  private pointerAlong(position: UGUIVector2): number {
    const rect = this.track();
    const { axis, inverse } = directionAxis(this.direction);
    const extent = axis === 0 ? rect.width : rect.height;
    const origin = axis === 0 ? rect.x : rect.y;
    const raw = (axis === 0 ? position.x : position.y) - origin;
    return inverse ? extent - raw : raw;
  }

  /** handle 可移动行程 = 滑轨长度 - handle 长度 */
  private travel(): number {
    const rect = this.track();
    const { axis } = directionAxis(this.direction);
    const extent = axis === 0 ? rect.width : rect.height;
    const handleExtent = this._size * extent;
    return Math.max(0, extent - handleExtent);
  }

  private snapValue(value: number): number {
    if (this.numberOfSteps > 1) {
      const steps = this.numberOfSteps - 1;
      return Math.round(value * steps) / steps;
    }
    return value;
  }

  /**
   * handle 锚点：必须和 travel() 用同一个口径。
   * handle 的可移动行程是「轨道宽 − handle 宽」，所以锚点起点是 value*(1-size)，
   * 而不是 value —— 否则 value=1 时 handle 会整块跑出轨道，拖动也追不上指针。
   */
  private updateVisuals(): void {
    const handle = this.handleRect;
    if (!handle) return;
    const { axis, inverse } = directionAxis(this.direction);
    const span = 1 - clamp01(this._size);
    const start = anchorFraction(clamp01(this._value) * span, inverse);
    const end = anchorFraction(clamp01(this._value) * span + clamp01(this._size), inverse);
    const min = Math.min(start, end);
    const max = Math.max(start, end);

    const transform = handle.transform;
    if (axis === 0) {
      transform.anchorMin.x = min;
      transform.anchorMax.x = max;
    } else {
      transform.anchorMin.y = min;
      transform.anchorMax.y = max;
    }
    transform.version++;
  }
}
