import { UGUIComponent } from './component';
import { canvasGroupInteractable } from './canvas-group';
import { Vector2Event } from './events';
import { clamp, clamp01 } from './control-utils';
import type { Scrollbar } from './scrollbar';
import type { UGUIObject } from './object';
import type { UGUIPointerEventData, UGUIRect, UGUIVector2 } from './types';

export type ScrollRectMovementType = 'Unrestricted' | 'Elastic' | 'Clamped';

/** 内容可滚动区间（anchoredPosition 范围）与两轴是否真的溢出 */
interface ScrollBounds {
  min: UGUIVector2;
  max: UGUIVector2;
  canX: boolean;
  canY: boolean;
}

/**
 * ScrollRect：滚动视图（Unity ScrollRect 的核心子集）。
 *
 * content 由用户挂到 viewport 下并自行锚定（通常是左上锚点 + 布局组撑高），
 * ScrollRect 只驱动 content.anchoredPosition：
 * - 拖拽：内容跟随手指（Drag 阈值由 EventSystem 判定）；
 * - 惯性：抬手后按 decelerationRate 做指数衰减（Unity 同款曲线）；
 * - 弹性：Elastic 模式越界拖动有阻尼、抬手弹回；Clamped 直接硬夹；Unrestricted 不夹；
 * - 滚轮：onScroll 带动垂直/水平滚动。
 *
 * 边界由 content 与 viewport 的世界 rect 反推，不依赖具体锚点配置；
 * 且由「当前位置 + 当前 rect」推导出的边界与当前位置无关，因此可直接用于目标位置判界。
 */
export class ScrollRect extends UGUIComponent {
  content: UGUIObject | null = null;
  /** 缺省用自身 rect 作为视口 */
  viewport: UGUIObject | null = null;
  horizontal = true;
  vertical = true;
  movementType: ScrollRectMovementType = 'Elastic';
  /** 弹性系数（0.1 = Unity 默认手感，越大越"硬"） */
  elasticity = 0.1;
  inertia = true;
  decelerationRate = 0.135;
  scrollSensitivity = 1;
  readonly onValueChanged = new Vector2Event();

  private _verticalScrollbar: Scrollbar | null = null;
  private _horizontalScrollbar: Scrollbar | null = null;
  private verticalListener: ((value: number) => void) | null = null;
  private horizontalListener: ((value: number) => void) | null = null;

  private dragging = false;
  private dragPointerId = -1;
  private startPosition: UGUIVector2 = { x: 0, y: 0 };
  /** 内容位移速度（单位/秒），用于惯性 */
  private velocity: UGUIVector2 = { x: 0, y: 0 };
  private lastDt = 1 / 60;
  private lastNotified: UGUIVector2 | null = null;

  /** 是否具备滚动条件（挂载了 content、在激活链上，且祖先 CanvasGroup 允许交互） */
  isActive(): boolean {
    return (
      this.content !== null &&
      (this.element?.activeInHierarchy ?? false) &&
      canvasGroupInteractable(this.element)
    );
  }

  /** 垂直滚动条：赋值即双向绑定（value/size 自动同步） */
  get verticalScrollbar(): Scrollbar | null {
    return this._verticalScrollbar;
  }

  set verticalScrollbar(value: Scrollbar | null) {
    this.verticalListener = this.bindScrollbar(this._verticalScrollbar, value, this.verticalListener, 'vertical');
    this._verticalScrollbar = value;
  }

  /** 水平滚动条：赋值即双向绑定 */
  get horizontalScrollbar(): Scrollbar | null {
    return this._horizontalScrollbar;
  }

  set horizontalScrollbar(value: Scrollbar | null) {
    this.horizontalListener = this.bindScrollbar(
      this._horizontalScrollbar,
      value,
      this.horizontalListener,
      'horizontal',
    );
    this._horizontalScrollbar = value;
  }

  get normalizedPosition(): UGUIVector2 {
    const bounds = this.bounds();
    const content = this.content;
    if (!bounds || !content) return { x: 0, y: 1 };
    return this.normalizedAt(content.transform.anchoredPosition, bounds);
  }

  set normalizedPosition(value: UGUIVector2) {
    const bounds = this.bounds();
    const content = this.content;
    if (!bounds || !content) return;
    const current = content.transform.anchoredPosition;
    this.setPosition({
      x: bounds.canX ? bounds.max.x - clamp01(value.x) * (bounds.max.x - bounds.min.x) : current.x,
      y: bounds.canY ? bounds.min.y + clamp01(value.y) * (bounds.max.y - bounds.min.y) : current.y,
    });
  }

  onBeginDrag(data: UGUIPointerEventData): void {
    if (!this.isActive() || !this.content || this.dragging) return;
    this.dragging = true;
    this.dragPointerId = data.pointerId;
    this.velocity = { x: 0, y: 0 };
    this.startPosition = { ...this.content.transform.anchoredPosition };
  }

  onDrag(data: UGUIPointerEventData): void {
    if (!this.dragging || this.dragPointerId !== data.pointerId || !this.content) return;

    const target: UGUIVector2 = {
      x: this.startPosition.x + (data.position.x - data.pressPosition.x),
      y: this.startPosition.y + (data.position.y - data.pressPosition.y),
    };
    if (!this.horizontal) target.x = this.startPosition.x;
    if (!this.vertical) target.y = this.startPosition.y;

    const dt = Math.max(this.lastDt, 1e-4);
    // 禁用的轴不能留下速度：否则松手后惯性仍会推动该轴，且该轴 canX/canY=false
    // 时 clampPosition 保持原值，偏出去就再也回不来。
    this.velocity = {
      x: this.horizontal ? data.delta.x / dt : 0,
      y: this.vertical ? data.delta.y / dt : 0,
    };
    this.setPosition(this.constrain(target, true));
  }

  onEndDrag(): void {
    this.dragging = false;
    this.dragPointerId = -1;
    if (!this.inertia) this.velocity = { x: 0, y: 0 };
  }

  onScroll(data: UGUIPointerEventData): void {
    if (!this.isActive() || !this.content) return;
    const bounds = this.bounds();
    if (!bounds) return;

    const target = { ...this.content.transform.anchoredPosition };
    // scrollDelta.y > 0 = 向下滚动（看后续内容）→ 内容上移 → anchoredPosition.y 减少
    if (bounds.canY) target.y -= data.scrollDelta.y * this.scrollSensitivity;
    if (bounds.canX) target.x -= data.scrollDelta.x * this.scrollSensitivity;

    this.velocity = { x: 0, y: 0 };
    this.setPosition(this.constrain(target, false));
  }

  override update(dt: number): void {
    // dt 可能为 0（暂停帧），保留上一帧的步长给拖拽速度估算用
    if (dt > 0) this.lastDt = dt;
    const content = this.content;
    if (!content || this.dragging) return;

    const bounds = this.bounds();
    if (!bounds) return;
    this.syncScrollbars(bounds);

    const position = { ...content.transform.anchoredPosition };
    let moved = false;

    if (this.inertia && (this.velocity.x !== 0 || this.velocity.y !== 0)) {
      const decay = Math.pow(this.decelerationRate, dt);
      if (this.horizontal) position.x += this.velocity.x * dt;
      if (this.vertical) position.y += this.velocity.y * dt;
      this.velocity.x *= decay;
      this.velocity.y *= decay;
      if (Math.abs(this.velocity.x) < 2) this.velocity.x = 0;
      if (Math.abs(this.velocity.y) < 2) this.velocity.y = 0;
      moved = true;
    }

    if (this.movementType === 'Unrestricted') {
      if (moved) this.setPosition(position);
      return;
    }

    const clamped = this.clampPosition(position, bounds);
    const overshootX = position.x - clamped.x;
    const overshootY = position.y - clamped.y;

    if (Math.abs(overshootX) > 0.01 || Math.abs(overshootY) > 0.01) {
      if (this.movementType === 'Elastic') {
        // 越界：指数回弹，并吃掉该轴速度（避免弹回后又冲出去）
        const rate = Math.min(1, dt * 10);
        position.x = clamped.x + overshootX * (1 - rate);
        position.y = clamped.y + overshootY * (1 - rate);
        if (Math.abs(overshootX) > 0.01) this.velocity.x = 0;
        if (Math.abs(overshootY) > 0.01) this.velocity.y = 0;
      } else {
        position.x = clamped.x;
        position.y = clamped.y;
        this.velocity = { x: 0, y: 0 };
      }
    }

    this.setPosition(position);
  }

  // ---------------------------------------------------------------- 内部

  private bounds(): ScrollBounds | null {
    const content = this.content;
    const view = this.viewport ?? this.element;
    if (!content || !view) return null;

    const current = content.transform.anchoredPosition;
    const contentRect = this.contentRectAt(current);
    const viewRect = view.transform.worldRect;

    // current 与 contentRect 同步平移，因此这两个边界对任意目标位置都成立
    const maxX = current.x + (viewRect.x - contentRect.x);
    const maxY = current.y + (viewRect.y - contentRect.y);
    const overflowX = contentRect.width - viewRect.width;
    const overflowY = contentRect.height - viewRect.height;

    return {
      max: { x: maxX, y: maxY },
      min: { x: maxX - Math.max(0, overflowX), y: maxY - Math.max(0, overflowY) },
      canX: this.horizontal && overflowX > 0.01,
      canY: this.vertical && overflowY > 0.01,
    };
  }

  /**
   * 按 transform 参数直接算 content 在任意 anchoredPosition 下的世界 rect。
   * 不用 transform.worldRect：同一帧内连续改写 anchoredPosition 时它是旧值，
   * 会让边界推导错位。尺寸取 rect（与位置无关）。
   */
  private contentRectAt(anchoredPosition: UGUIVector2): UGUIRect {
    const content = this.content;
    if (!content) return { x: 0, y: 0, width: 0, height: 0 };

    const t = content.transform;
    const parentRect = content.parent
      ? content.parent.transform.worldRect
      : (this.viewport ?? this.element)!.transform.worldRect;

    const width = t.rect.width;
    const height = t.rect.height;
    const anchorMinX = t.anchorMin.x * parentRect.width;
    const anchorMaxX = t.anchorMax.x * parentRect.width;
    const anchorMinY = t.anchorMin.y * parentRect.height;
    const anchorMaxY = t.anchorMax.y * parentRect.height;

    return {
      x: parentRect.x + anchorMinX + (anchorMaxX - anchorMinX) * t.pivot.x + anchoredPosition.x - t.pivot.x * width,
      y: parentRect.y + anchorMinY + (anchorMaxY - anchorMinY) * t.pivot.y + anchoredPosition.y - t.pivot.y * height,
      width,
      height,
    };
  }

  /** 硬夹到边界内；该轴不溢出时保持原值（内容比视口小时不做对齐） */
  private clampPosition(position: UGUIVector2, bounds: ScrollBounds): UGUIVector2 {
    const result = { ...position };
    if (bounds.canX) result.x = clamp(position.x, bounds.min.x, bounds.max.x);
    if (bounds.canY) result.y = clamp(position.y, bounds.min.y, bounds.max.y);
    return result;
  }

  /** 拖拽/滚轮时的手感处理：Elastic 越界做阻尼，其余模式硬夹 */
  private constrain(position: UGUIVector2, dragging: boolean): UGUIVector2 {
    const bounds = this.bounds();
    if (!bounds) return position;
    if (this.movementType !== 'Elastic' || !dragging) return this.clampPosition(position, bounds);

    const clamped = this.clampPosition(position, bounds);
    return {
      x: clamped.x + this.rubberDelta(position.x - clamped.x, this.overflowSize(0)),
      y: clamped.y + this.rubberDelta(position.y - clamped.y, this.overflowSize(1)),
    };
  }

  /**
   * 越界阻尼（Unity RubberDelta 同款曲线，elasticity=0.1 时系数 0.55）。
   * 越界越多，能拖动的距离越少。
   */
  private rubberDelta(overStretching: number, viewSize: number): number {
    if (overStretching === 0 || viewSize <= 0) return 0;
    const factor = 0.55 * (Math.max(this.elasticity, 0.01) / 0.1);
    return (1 - 1 / ((Math.abs(overStretching) * factor) / viewSize + 1)) * viewSize * Math.sign(overStretching);
  }

  /** 该轴可滚动距离（内容 - 视口） */
  private overflowSize(axis: 0 | 1): number {
    const content = this.content;
    const view = this.viewport ?? this.element;
    if (!content || !view) return 0;
    const contentRect = this.contentRectAt(content.transform.anchoredPosition);
    const viewRect = view.transform.worldRect;
    return Math.max(
      1,
      axis === 0 ? contentRect.width - viewRect.width : contentRect.height - viewRect.height,
    );
  }

  private normalizedAt(position: UGUIVector2, bounds: ScrollBounds): UGUIVector2 {
    return {
      x: bounds.canX ? clamp01((bounds.max.x - position.x) / (bounds.max.x - bounds.min.x)) : 0,
      // core 的 y 轴向下：y = max 时内容贴顶 → 1，与 Unity 的 VerticalNormalizedPosition 同义
      y: bounds.canY ? clamp01((position.y - bounds.min.y) / (bounds.max.y - bounds.min.y)) : 1,
    };
  }

  private setPosition(position: UGUIVector2): void {
    const content = this.content;
    if (!content) return;

    const current = content.transform.anchoredPosition;
    if (Math.abs(current.x - position.x) > 1e-4 || Math.abs(current.y - position.y) > 1e-4) {
      content.transform.anchoredPosition.x = position.x;
      content.transform.anchoredPosition.y = position.y;
      content.transform.version++;
    }
    this.notify(position);
  }

  /** normalizedPosition 变化时触发 onValueChanged，并同步绑定的滚动条 */
  private notify(position: UGUIVector2): void {
    const bounds = this.bounds();
    if (!bounds) return;
    this.syncScrollbars(bounds);
    const next = this.normalizedAt(position, bounds);
    if (
      !this.lastNotified ||
      Math.abs(next.x - this.lastNotified.x) > 1e-4 ||
      Math.abs(next.y - this.lastNotified.y) > 1e-4
    ) {
      this.lastNotified = next;
      this.onValueChanged.invoke(next);
    }
  }

  // ---------------------------------------------------------------- 滚动条联动

  /** 绑定滚动条：接管其 onValueChanged，拖动滚动条即滚动内容 */
  private bindScrollbar(
    previous: Scrollbar | null,
    next: Scrollbar | null,
    previousListener: ((value: number) => void) | null,
    axis: 'vertical' | 'horizontal',
  ): ((value: number) => void) | null {
    if (previous && previousListener) previous.onValueChanged.removeListener(previousListener);

    const listener = (value: number) => this.applyScrollbar(axis, value);
    if (next) {
      next.onValueChanged.addListener(listener);
      const bounds = this.bounds();
      if (bounds) this.syncScrollbars(bounds);
    }
    return listener;
  }

  /** 滚动条拖动 → 反推内容位置（滚动条 value 与 normalizedPosition 同义） */
  private applyScrollbar(axis: 'vertical' | 'horizontal', value: number): void {
    const bounds = this.bounds();
    const content = this.content;
    if (!bounds || !content) return;

    const current = content.transform.anchoredPosition;
    const next = { ...current };
    if (axis === 'vertical') {
      if (!bounds.canY) return;
      next.y = bounds.min.y + clamp01(value) * (bounds.max.y - bounds.min.y);
    } else {
      if (!bounds.canX) return;
      next.x = bounds.max.x - clamp01(value) * (bounds.max.x - bounds.min.x);
    }
    this.setPosition(next);
  }

  /** 内容位置/尺寸变化 → 回写滚动条 value 与 size（size = 视口/内容） */
  private syncScrollbars(bounds: ScrollBounds): void {
    const content = this.content;
    const view = this.viewport ?? this.element;
    if (!content || !view) return;

    const contentRect = this.contentRectAt(content.transform.anchoredPosition);
    const viewRect = view.transform.worldRect;
    const normalized = this.normalizedAt(content.transform.anchoredPosition, bounds);

    if (this._verticalScrollbar) {
      this._verticalScrollbar.size = bounds.canY ? clamp01(viewRect.height / contentRect.height) : 1;
      this._verticalScrollbar.setValueWithoutNotify(normalized.y);
    }
    if (this._horizontalScrollbar) {
      this._horizontalScrollbar.size = bounds.canX ? clamp01(viewRect.width / contentRect.width) : 1;
      this._horizontalScrollbar.setValueWithoutNotify(normalized.x);
    }
  }
}
