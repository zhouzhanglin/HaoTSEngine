import type { UGUIObject } from './object';
import type { UGUIRect, UGUIVector2 } from './types';

/**
 * RectTransform：UGUI 的布局变换。
 *
 * 与 Unity 语义对齐：
 * - anchorMin/anchorMax：锚点（相对父 rect 的比例，0..1）
 * - anchoredPosition：pivot 相对锚点参考点的偏移
 * - sizeDelta：相对锚点区间的尺寸增量（锚点拉伸时为增量，锚点重合时即自身尺寸）
 * - pivot：自身边界内的基准点（0..1）
 * - localScale：局部缩放（围绕 pivot，不影响 rect / worldRect 布局值，
 *   只在渲染端把节点连同子树一起缩放——对应 Unity 的 Transform.localScale）
 * - offsetMin/offsetMax：rect 边界相对锚点边界的偏移（推导属性）
 *
 * 坐标系约定：原点在父 rect 左上角，x 向右、y 向下。
 * 布局计算只在 core 做，后端拿到的就是最终 rect。
 */
export class RectTransform {
  readonly anchorMin: UGUIVector2 = { x: 0.5, y: 0.5 };
  readonly anchorMax: UGUIVector2 = { x: 0.5, y: 0.5 };
  readonly anchoredPosition: UGUIVector2 = { x: 0, y: 0 };
  readonly sizeDelta: UGUIVector2 = { x: 100, y: 100 };
  readonly pivot: UGUIVector2 = { x: 0.5, y: 0.5 };
  /**
   * 局部缩放，默认 (1,1)。刻意不参与 resolve() 的 rect/worldRect 解析：
   * 布局矩形永远保持未缩放值（与 Unity 的 RectTransform.rect 一致），
   * 缩放由渲染端围绕 pivot 应用，tween（scaleTo）直接改这里的字段即可。
   */
  readonly localScale: UGUIVector2 = { x: 1, y: 1 };
  /** 围绕 pivot 顺时针旋转的角度，单位为度。布局矩形保持不变。 */
  localRotation = 0;

  /** 归属元素（由 UGUIObject 构造时回填） */
  owner: UGUIObject | null = null;
  /** 父元素（null = 挂在 UGUIRoot 下） */
  parent: UGUIObject | null = null;

  /** 修改计数：后端可用来做脏检查，core 每帧重算 rect */
  version = 0;
  /** 渲染顺序（UGUIRoot 遍历时分配，越大越靠上），命中测试排序用 */
  renderOrder = 0;

  private readonly _children: UGUIObject[] = [];
  /** 最近一次解析出的局部 rect（相对自身 pivot，与 Unity rect 语义一致） */
  private readonly _rect: UGUIRect = { x: 0, y: 0, width: 0, height: 0 };
  /** 最近一次解析出的世界 rect（相对 UI 视口左上角） */
  private readonly _worldRect: UGUIRect = { x: 0, y: 0, width: 0, height: 0 };

  get children(): readonly UGUIObject[] {
    return this._children;
  }

  /** 自身 rect（相对 pivot，x/y 为左上角偏移） */
  get rect(): Readonly<UGUIRect> {
    return this._rect;
  }

  /** 世界 rect（相对 UI 视口左上角），布局解析后有效 */
  get worldRect(): Readonly<UGUIRect> {
    return this._worldRect;
  }

  /** 相对锚点最小边界的偏移（setter 会反写 anchoredPosition/sizeDelta） */
  get offsetMin(): UGUIVector2 {
    return {
      x: this.anchoredPosition.x - this.pivot.x * this.sizeDelta.x,
      y: this.anchoredPosition.y - this.pivot.y * this.sizeDelta.y,
    };
  }

  set offsetMin(value: Partial<UGUIVector2>) {
    const max = this.offsetMax;
    if (value.x !== undefined) this.sizeDelta.x = max.x - value.x;
    if (value.y !== undefined) this.sizeDelta.y = max.y - value.y;
    if (value.x !== undefined) this.anchoredPosition.x = value.x + this.pivot.x * this.sizeDelta.x;
    if (value.y !== undefined) this.anchoredPosition.y = value.y + this.pivot.y * this.sizeDelta.y;
    this.version++;
  }

  get offsetMax(): UGUIVector2 {
    return {
      x: this.anchoredPosition.x + (1 - this.pivot.x) * this.sizeDelta.x,
      y: this.anchoredPosition.y + (1 - this.pivot.y) * this.sizeDelta.y,
    };
  }

  set offsetMax(value: Partial<UGUIVector2>) {
    const min = this.offsetMin;
    if (value.x !== undefined) this.sizeDelta.x = value.x - min.x;
    if (value.y !== undefined) this.sizeDelta.y = value.y - min.y;
    if (value.x !== undefined) this.anchoredPosition.x = value.x - (1 - this.pivot.x) * this.sizeDelta.x;
    if (value.y !== undefined) this.anchoredPosition.y = value.y - (1 - this.pivot.y) * this.sizeDelta.y;
    this.version++;
  }

  get siblingIndex(): number {
    if (!this.parent) return 0;
    return this.parent.transform._children.indexOf(this.owner as UGUIObject);
  }

  /** 换父。worldPositionStays=true 时保持世界位置（P0 不含旋转/缩放，只平移补偿） */
  setParent(parent: UGUIObject | null, worldPositionStays = false): void {
    const next = parent ?? null;
    if (this.parent === next) return;

    if (worldPositionStays) {
      const oldPivot = this.getWorldPivot();
      this.detachFromParent();
      this.parent = next;
      if (next) next.transform._children.push(this.owner as UGUIObject);
      const predictedPivot = this.predictWorldPivot(next);
      if (predictedPivot) {
        this.anchoredPosition.x += oldPivot.x - predictedPivot.x;
        this.anchoredPosition.y += oldPivot.y - predictedPivot.y;
      }
      this.version++;
      return;
    }

    this.detachFromParent();
    this.parent = next;
    if (next) next.transform._children.push(this.owner as UGUIObject);
    this.version++;
  }

  /** 从父级移除（不递归子级） */
  detachFromParent(): void {
    if (!this.parent) return;
    const siblings = this.parent.transform._children;
    const index = siblings.indexOf(this.owner as UGUIObject);
    if (index >= 0) siblings.splice(index, 1);
    this.parent = null;
  }

  setSiblingIndex(index: number): void {
    if (!this.parent) return;
    const siblings = this.parent.transform._children;
    const current = siblings.indexOf(this.owner as UGUIObject);
    if (current < 0) return;
    siblings.splice(current, 1);
    const clamped = Math.max(0, Math.min(index, siblings.length));
    siblings.splice(clamped, 0, this.owner as UGUIObject);
    this.version++;
  }

  setAsFirstSibling(): void {
    this.setSiblingIndex(0);
  }

  setAsLastSibling(): void {
    this.setSiblingIndex(Number.MAX_SAFE_INTEGER);
  }

  /**
   * 自顶向下解析 rect（UGUIRoot 每帧调用）。
   * parentX/Y 为父 rect 的世界左上角，parentWidth/Height 为父 rect 尺寸。
   */
  resolve(parentX: number, parentY: number, parentWidth: number, parentHeight: number): void {
    const anchorMinX = this.anchorMin.x * parentWidth;
    const anchorMaxX = this.anchorMax.x * parentWidth;
    const anchorMinY = this.anchorMin.y * parentHeight;
    const anchorMaxY = this.anchorMax.y * parentHeight;

    const width = anchorMaxX - anchorMinX + this.sizeDelta.x;
    const height = anchorMaxY - anchorMinY + this.sizeDelta.y;

    // pivot 在父坐标系中的位置
    const pivotX = anchorMinX + (anchorMaxX - anchorMinX) * this.pivot.x + this.anchoredPosition.x;
    const pivotY = anchorMinY + (anchorMaxY - anchorMinY) * this.pivot.y + this.anchoredPosition.y;

    // rect 相对 pivot 的左上角
    this._rect.x = -this.pivot.x * width;
    this._rect.y = -this.pivot.y * height;
    this._rect.width = width;
    this._rect.height = height;

    this._worldRect.x = parentX + pivotX + this._rect.x;
    this._worldRect.y = parentY + pivotY + this._rect.y;
    this._worldRect.width = width;
    this._worldRect.height = height;
  }

  /** Overlay 根 Canvas 专用：尺寸由视口 / scaleFactor 驱动，忽略锚点 */
  applyDrivenRect(width: number, height: number): void {
    this._rect.x = 0;
    this._rect.y = 0;
    this._rect.width = width;
    this._rect.height = height;
    this._worldRect.x = 0;
    this._worldRect.y = 0;
    this._worldRect.width = width;
    this._worldRect.height = height;
  }

  /** pivot 的世界坐标（视口坐标系） */
  getWorldPivot(out?: UGUIVector2): UGUIVector2 {
    const result = out ?? { x: 0, y: 0 };
    result.x = this._worldRect.x + this.pivot.x * this._worldRect.width;
    result.y = this._worldRect.y + this.pivot.y * this._worldRect.height;
    return result;
  }

  /** 换父后、下一次解析前的 pivot 世界位置预测（基于父级最近一次解析结果） */
  private predictWorldPivot(parent: UGUIObject | null): UGUIVector2 | null {
    let baseX = 0;
    let baseY = 0;
    let width = 0;
    let height = 0;

    if (parent) {
      const rect = parent.transform.worldRect;
      baseX = rect.x;
      baseY = rect.y;
      width = rect.width;
      height = rect.height;
    } else {
      const viewport = this.owner?.root?.getViewport();
      if (!viewport) return null;
      width = viewport.width;
      height = viewport.height;
    }

    const anchorMinX = this.anchorMin.x * width;
    const anchorMaxX = this.anchorMax.x * width;
    const anchorMinY = this.anchorMin.y * height;
    const anchorMaxY = this.anchorMax.y * height;
    return {
      x: baseX + anchorMinX + (anchorMaxX - anchorMinX) * this.pivot.x + this.anchoredPosition.x,
      y: baseY + anchorMinY + (anchorMaxY - anchorMinY) * this.pivot.y + this.anchoredPosition.y,
    };
  }

  /**
   * 把 Canvas 局部（世界）坐标逆变换到节点未缩放局部坐标（原点在节点左上角，y 向下）。
   * 若任一轴 localScale 为 0 返回 null。
   */
  worldToLocalPoint(worldX: number, worldY: number): UGUIVector2 | null {
    // 先撤销祖先变换，再撤销自身变换。非均匀缩放与旋转的顺序不能交换。
    const chain: RectTransform[] = [];
    for (let t: RectTransform | null = this; t; t = t.parent?.transform ?? null) {
      if (t.localRotation !== 0 || t.localScale.x !== 1 || t.localScale.y !== 1) chain.push(t);
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      const t = chain[i];
      const sx = t.localScale.x, sy = t.localScale.y;
      if (!sx || !sy || !Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(t.localRotation)) return null;
      const px = t._worldRect.x + t.pivot.x * t._worldRect.width;
      const py = t._worldRect.y + t.pivot.y * t._worldRect.height;
      const angle = t.localRotation * Math.PI / 180;
      const c = Math.cos(angle), s = Math.sin(angle);
      const dx = worldX - px, dy = worldY - py;
      worldX = px + (c * dx + s * dy) / sx;
      worldY = py + (-s * dx + c * dy) / sy;
    }
    return { x: worldX - this._worldRect.x, y: worldY - this._worldRect.y };
  }

  /** 将节点左上角起算的局部坐标转换为 Canvas 坐标。 */
  localToWorldPoint(x: number, y: number): UGUIVector2 {
    x += this._worldRect.x;
    y += this._worldRect.y;
    for (let t: RectTransform | null = this; t; t = t.parent?.transform ?? null) {
      const px = t._worldRect.x + t.pivot.x * t._worldRect.width;
      const py = t._worldRect.y + t.pivot.y * t._worldRect.height;
      const dx = (x - px) * t.localScale.x, dy = (y - py) * t.localScale.y;
      const angle = t.localRotation * Math.PI / 180;
      const c = Math.cos(angle), s = Math.sin(angle);
      x = px + c * dx - s * dy;
      y = py + s * dx + c * dy;
    }
    return { x, y };
  }

  /**
   * 判断视口坐标是否落在世界 rect 内（命中测试用）。
   * localScale 围绕 pivot 缩放了视觉区域（渲染端行为），这里把指针点
   * 逆变换回未缩放空间再判边界，保证命中区域与看到的区域一致
   * （Unity 端 GraphicRaycaster 走真实变换，天然如此）。
   */
  contains(worldX: number, worldY: number): boolean {
    const local = this.worldToLocalPoint(worldX, worldY);
    if (!local) return false;
    const rect = this._worldRect;
    return local.x >= 0 && local.x <= rect.width && local.y >= 0 && local.y <= rect.height;
  }
}
