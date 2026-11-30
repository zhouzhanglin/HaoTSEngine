import { Selectable, type MoveDirection } from './selectable';
import { FloatEvent } from './events';
import { anchorFraction, clamp, clamp01, directionAxis, type ControlDirection } from './control-utils';
import type { UGUIObject } from './object';
import type { UGUIPointerEventData, UGUIRect, UGUIVector2 } from './types';

export type SliderDirection = ControlDirection;

/**
 * Slider：滑条（minValue..maxValue）。
 *
 * fillRect / handleRect 的父级 rect 即拖动区域；按下时：
 * - 落在 handle 上 → 记录抓取偏移，拖动不跳变；
 * - 落在 fill 区域 → 立即跳到该位置（Unity 行为）。
 * 视觉上只改锚点（fill 从起点铺到归一化位置，handle 对齐归一化位置），
 * 实际 rect 由 core 的布局解析算出，两端后端无需特殊处理。
 */
export class Slider extends Selectable {
  fillRect: UGUIObject | null = null;
  handleRect: UGUIObject | null = null;
  direction: SliderDirection = 'LeftToRight';
  minValue = 0;
  maxValue = 1;
  wholeNumbers = false;
  readonly onValueChanged = new FloatEvent();

  private _value = 0;
  private dragOffset = 0;

  get value(): number {
    return this._value;
  }

  set value(next: number) {
    this.setValue(next);
  }

  /** 归一化值（0 = minValue，1 = maxValue） */
  get normalizedValue(): number {
    const range = this.maxValue - this.minValue;
    return range === 0 ? 0 : (this._value - this.minValue) / range;
  }

  set normalizedValue(next: number) {
    this.setValue(this.minValue + (this.maxValue - this.minValue) * clamp01(next));
  }

  override onAttach(): void {
    super.onAttach();
    this.updateVisuals();
  }

  /** 程序化设置（不触发回调） */
  setValueWithoutNotify(next: number): void {
    this._value = this.clampValue(next);
    this.updateVisuals();
  }

  setValue(next: number): void {
    const value = this.clampValue(next);
    if (value === this._value) return;
    this._value = value;
    this.updateVisuals();
    this.onValueChanged.invoke(value);
  }

  override onPointerDown(data: UGUIPointerEventData): void {
    super.onPointerDown(data);
    if (!this.interactableInHierarchy) return;

    this.dragOffset = 0;
    const handle = this.handleRect;
    if (handle && handle.transform.contains(data.position.x, data.position.y)) {
      // 按在 handle 上：锁定抓取点，避免拖动瞬间跳变
      this.dragOffset = this.pointerAlong(data.position) - this.normalizedValue * this.dragExtent();
      return;
    }
    this.applyDrag(data);
  }

  /** 拖拽由 EventSystem 按阈值触发；抓取偏移已在 onPointerDown 记录 */
  onBeginDrag(): void {
    /* 无额外处理，仅作为 IDragHandler 标记 */
  }

  onDrag(data: UGUIPointerEventData): void {
    if (!this.interactableInHierarchy) return;
    this.applyDrag(data);
  }

  onEndDrag(): void {
    this.dragOffset = 0;
  }

  /** 方向键在滑条轴上直接调值（每步 10% 量程；wholeNumbers 时步进 1） */
  override onMove(direction: MoveDirection): void {
    if (!this.interactableInHierarchy) return;
    const { axis, inverse } = directionAxis(this.direction);
    const horizontal = direction === 'Left' || direction === 'Right';
    if ((axis === 0) !== horizontal) return;

    const towardIncrease = direction === 'Right' || direction === 'Up';
    const step = this.wholeNumbers ? 1 : Math.max(0, (this.maxValue - this.minValue) * 0.1);
    const delta = (towardIncrease !== inverse ? 1 : -1) * step;
    this.setValue(this._value + delta);
  }

  // ---------------------------------------------------------------- 内部

  /** 拖动区域 rect：handle 的父级优先，其次 fill 的父级，最后自身 */
  private dragArea(): UGUIRect {
    const area = this.handleRect?.parent ?? this.fillRect?.parent ?? this.element;
    return area?.transform.worldRect ?? { x: 0, y: 0, width: 0, height: 0 };
  }

  private pointerAlong(position: UGUIVector2): number {
    const rect = this.dragArea();
    const { axis, inverse } = directionAxis(this.direction);
    const extent = axis === 0 ? rect.width : rect.height;
    const origin = axis === 0 ? rect.x : rect.y;
    const raw = (axis === 0 ? position.x : position.y) - origin;
    return inverse ? extent - raw : raw;
  }

  private dragExtent(): number {
    const rect = this.dragArea();
    const { axis } = directionAxis(this.direction);
    return axis === 0 ? rect.width : rect.height;
  }

  private applyDrag(data: UGUIPointerEventData): void {
    const extent = this.dragExtent();
    if (extent <= 0) return;
    const fraction = clamp01((this.pointerAlong(data.position) - this.dragOffset) / extent);
    this.normalizedValue = fraction;
  }

  private clampValue(value: number): number {
    const low = Math.min(this.minValue, this.maxValue);
    const high = Math.max(this.minValue, this.maxValue);
    let result = clamp(value, low, high);
    if (this.wholeNumbers) result = Math.round(result);
    return result;
  }

  /** fill 铺满到归一化位置，handle 对齐归一化位置 */
  private updateVisuals(): void {
    const { axis, inverse } = directionAxis(this.direction);
    const fraction = clamp01(this.normalizedValue);
    const anchor = anchorFraction(fraction, inverse);

    if (this.fillRect) {
      const start = anchorFraction(0, inverse);
      const fill = this.fillRect.transform;
      const min = Math.min(start, anchor);
      const max = Math.max(start, anchor);
      if (axis === 0) {
        fill.anchorMin.x = min;
        fill.anchorMax.x = max;
      } else {
        fill.anchorMin.y = min;
        fill.anchorMax.y = max;
      }
      fill.version++;
    }

    if (this.handleRect) {
      const handle = this.handleRect.transform;
      if (axis === 0) {
        handle.anchorMin.x = anchor;
        handle.anchorMax.x = anchor;
      } else {
        handle.anchorMin.y = anchor;
        handle.anchorMax.y = anchor;
      }
      handle.version++;
    }
  }
}
