import { UGUIComponent } from './component';
import { LayoutUtility, type ILayoutElement, type ILayoutGroup, type LayoutAxis } from './layout';
import { LayoutElement } from './layout-element';
import type { UGUIObject } from './object';
import type { UGUIAlignment } from './types';

/** 内边距（对应 Unity RectOffset 的四边 padding） */
export interface UGUIPadding {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** 单个子级在某一轴上的尺寸需求 */
interface ChildAxisSize {
  min: number;
  preferred: number;
  flexible: number;
}

/**
 * LayoutGroup 基类：线性布局组的公共实现。
 *
 * 尺寸分配算法与 Unity 对齐：
 * - 测量（calcAlongAxis）：子级 min/preferred/flexible 求和 + spacing + padding；
 * - 应用（setAlongAxis）：空间不足按 min 等比压缩；超出 preferred 的部分按 flexible
 *   权重分配；剩余空白按 childAlignment 对齐。
 *
 * 子级被控制的轴会被强制设为拉伸锚点（0..1），再用 offsetMin/offsetMax 写入位置与尺寸，
 * 与 Unity LayoutGroup.SetChildAlongAxis 的驱动方式一致。
 */
export abstract class LayoutGroup extends UGUIComponent implements ILayoutGroup, ILayoutElement {
  padding: UGUIPadding = { left: 0, right: 0, top: 0, bottom: 0 };
  childAlignment: UGUIAlignment = 'UpperLeft';
  /** 控制子级宽度（false 时子级保持自身宽度，只参与排列） */
  childControlWidth = true;
  childControlHeight = true;
  /** 把剩余空间按 flexible=1 分配给没有 flexible 的子级 */
  childForceExpandWidth = false;
  childForceExpandHeight = false;

  protected rectChildren: UGUIObject[] = [];
  private readonly childWidths: ChildAxisSize[] = [];
  private readonly childHeights: ChildAxisSize[] = [];
  protected totalWidth: ChildAxisSize = { min: 0, preferred: 0, flexible: 0 };
  protected totalHeight: ChildAxisSize = { min: 0, preferred: 0, flexible: 0 };

  get layoutPriority(): number {
    return 0;
  }

  get minWidth(): number {
    return this.totalWidth.min;
  }

  get preferredWidth(): number {
    return this.totalWidth.preferred;
  }

  get flexibleWidth(): number {
    return this.totalWidth.flexible;
  }

  get minHeight(): number {
    return this.totalHeight.min;
  }

  get preferredHeight(): number {
    return this.totalHeight.preferred;
  }

  get flexibleHeight(): number {
    return this.totalHeight.flexible;
  }

  calculateLayoutInputHorizontal(): void {
    this.calcAlongAxis(0);
  }

  calculateLayoutInputVertical(): void {
    this.calcAlongAxis(1);
  }

  setLayoutHorizontal(): void {
    this.setAlongAxis(0);
  }

  setLayoutVertical(): void {
    this.setAlongAxis(1);
  }

  /** 当前参与布局的子级（诊断/测试用） */
  get layoutChildren(): readonly UGUIObject[] {
    return this.rectChildren;
  }

  /** 主轴（Horizontal=0 / Vertical=1）；交叉轴不求 spacing、取子级 max */
  protected abstract mainAxis(): LayoutAxis;

  protected abstract spacingFor(axis: LayoutAxis): number;

  // ---------------------------------------------------------------- 线性布局通用实现

  protected refreshRectChildren(): void {
    const children = this.element?.transform.children ?? [];
    this.rectChildren = children.filter(
      (child) => child.activeInHierarchy && !LayoutGroup.childIgnoresLayout(child),
    );
  }

  private static childIgnoresLayout(child: UGUIObject): boolean {
    const layoutElement = child.getComponent(LayoutElement);
    return layoutElement !== null && layoutElement.ignoreLayout;
  }

  protected calcAlongAxis(axis: LayoutAxis): void {
    this.refreshRectChildren();
    const isMain = axis === this.mainAxis();
    const controlSize = axis === 0 ? this.childControlWidth : this.childControlHeight;
    const forceExpand = axis === 0 ? this.childForceExpandWidth : this.childForceExpandHeight;
    const spacing = isMain ? this.spacingFor(axis) : 0;
    const pad = axis === 0 ? this.padding.left + this.padding.right : this.padding.top + this.padding.bottom;

    const sizes = axis === 0 ? this.childWidths : this.childHeights;
    const total: ChildAxisSize = { min: pad, preferred: pad, flexible: 0 };

    for (let i = 0; i < this.rectChildren.length; i++) {
      const child = this.rectChildren[i];
      let values: ChildAxisSize;
      if (controlSize) {
        values = {
          min: LayoutUtility.getMinSize(child, axis),
          preferred: LayoutUtility.getPreferredSize(child, axis),
          flexible: LayoutUtility.getFlexibleSize(child, axis),
        };
        if (forceExpand && values.flexible < 1) values.flexible = 1;
      } else {
        const size = axis === 0 ? child.transform.rect.width : child.transform.rect.height;
        values = { min: size, preferred: size, flexible: 0 };
      }
      values.preferred = Math.max(values.preferred, values.min);

      if (isMain) {
        // 主轴：求和 + spacing
        if (i > 0) {
          total.min += spacing;
          total.preferred += spacing;
        }
        total.min += values.min;
        total.preferred += values.preferred;
        total.flexible += values.flexible;
      } else {
        // 交叉轴：子级相互重叠排列，取 max
        total.min = Math.max(total.min, pad + values.min);
        total.preferred = Math.max(total.preferred, pad + values.preferred);
        total.flexible = Math.max(total.flexible, values.flexible);
      }
      sizes[i] = values;
    }
    sizes.length = this.rectChildren.length;

    if (axis === 0) this.totalWidth = total;
    else this.totalHeight = total;
  }

  protected setAlongAxis(axis: LayoutAxis): void {
    const element = this.element;
    if (!element || this.rectChildren.length === 0) return;

    const sizes = axis === 0 ? this.childWidths : this.childHeights;
    const total = axis === 0 ? this.totalWidth : this.totalHeight;
    const controlSize = axis === 0 ? this.childControlWidth : this.childControlHeight;
    const forceExpand = axis === 0 ? this.childForceExpandWidth : this.childForceExpandHeight;
    const padStart = axis === 0 ? this.padding.left : this.padding.top;
    const padBoth = axis === 0 ? this.padding.left + this.padding.right : this.padding.top + this.padding.bottom;
    const inner = (axis === 0 ? element.transform.rect.width : element.transform.rect.height) - padBoth;

    if (axis !== this.mainAxis()) {
      // 交叉轴：子级互不挤占，各自按 preferred（或撑满）与 childAlignment 定位
      for (let i = 0; i < this.rectChildren.length; i++) {
        const child = this.rectChildren[i];
        const size = controlSize
          ? forceExpand || sizes[i].flexible > 0
            ? Math.max(inner, sizes[i].preferred)
            : Math.min(sizes[i].preferred, inner)
          : axis === 0
            ? child.transform.rect.width
            : child.transform.rect.height;
        const pos = padStart + LayoutGroup.alignmentOffset(this.childAlignment, axis, inner - size);
        this.setChildAlongAxis(child, axis, pos, size);
      }
      return;
    }

    // 主轴：复制测量值（压缩缩放不污染缓存）
    const spacing = this.spacingFor(axis);
    const mins = sizes.map((size) => size.min);
    const prefs = sizes.map((size) => size.preferred);
    const flexes = sizes.map((size) => size.flexible);
    let totalMin = total.min;
    let totalPreferred = total.preferred;
    let totalFlexible = total.flexible;

    // 空间不足：按 min 等比压缩（与 Unity 一致）
    if (totalMin > inner) {
      const scale = inner / totalMin;
      for (let i = 0; i < mins.length; i++) {
        mins[i] *= scale;
        prefs[i] = Math.max(mins[i], prefs[i] * scale);
        flexes[i] *= scale;
      }
      totalMin *= scale;
      totalPreferred = Math.max(totalMin, totalPreferred * scale);
      totalFlexible *= scale;
    }

    // 超出 preferred 的空间按 flexible 权重分配
    if (totalFlexible > 0 && inner > totalPreferred) {
      const perFlexible = (inner - totalPreferred) / totalFlexible;
      for (let i = 0; i < prefs.length; i++) {
        prefs[i] += flexes[i] * perFlexible;
      }
    }

    // 整块内容的对齐偏移
    const required = Math.max(totalMin, Math.min(inner, totalPreferred));
    const surplus = inner - required;
    let pos = padStart + LayoutGroup.alignmentOffset(this.childAlignment, axis, surplus);

    for (let i = 0; i < this.rectChildren.length; i++) {
      const child = this.rectChildren[i];
      const size = controlSize
        ? Math.max(mins[i], prefs[i])
        : axis === 0
          ? child.transform.rect.width
          : child.transform.rect.height;
      this.setChildAlongAxis(child, axis, pos, size);
      pos += size + (i < this.rectChildren.length - 1 ? spacing : 0);
    }
  }

  /** 对齐偏移：surplus 为布局块与内容区的差值 */
  protected static alignmentOffset(alignment: UGUIAlignment, axis: LayoutAxis, surplus: number): number {
    if (surplus <= 0) return 0;
    const level = LayoutGroup.alignmentLevel(alignment, axis);
    return level === 0 ? 0 : level === 1 ? surplus / 2 : surplus;
  }

  /** 0 = 左/上，1 = 中，2 = 右/下 */
  protected static alignmentLevel(alignment: UGUIAlignment, axis: LayoutAxis): number {
    if (axis === 0) {
      return alignment.endsWith('Left') ? 0 : alignment.endsWith('Right') ? 2 : 1;
    }
    return alignment.startsWith('Upper') ? 0 : alignment.startsWith('Lower') ? 2 : 1;
  }

  /**
   * 写子级在某轴上的位置与尺寸（对应 Unity LayoutGroup.SetChildAlongAxis）。
   * 该轴锚点强制拉伸（0..1），位置与尺寸通过 offsetMin/offsetMax 表达。
   */
  protected setChildAlongAxis(child: UGUIObject, axis: LayoutAxis, pos: number, size: number): void {
    const element = this.element;
    if (!element) return;
    const transform = child.transform;
    if (axis === 0) {
      transform.anchorMin.x = 0;
      transform.anchorMax.x = 1;
      transform.offsetMin = { x: pos };
      transform.offsetMax = { x: pos + size - element.transform.rect.width };
    } else {
      transform.anchorMin.y = 0;
      transform.anchorMax.y = 1;
      transform.offsetMin = { y: pos };
      transform.offsetMax = { y: pos + size - element.transform.rect.height };
    }
  }
}

/** 水平线性布局（对应 Unity HorizontalLayoutGroup） */
export class HorizontalLayoutGroup extends LayoutGroup {
  spacing = 0;

  protected override mainAxis(): LayoutAxis {
    return 0;
  }

  protected override spacingFor(): number {
    return this.spacing;
  }
}

/** 垂直线性布局（对应 Unity VerticalLayoutGroup） */
export class VerticalLayoutGroup extends LayoutGroup {
  spacing = 0;

  protected override mainAxis(): LayoutAxis {
    return 1;
  }

  protected override spacingFor(): number {
    return this.spacing;
  }
}

/** 网格起始角 */
export type GridStartCorner = 'UpperLeft' | 'UpperRight' | 'LowerLeft' | 'LowerRight';
export type GridStartAxis = 'Horizontal' | 'Vertical';
export type GridConstraint = 'Flexible' | 'FixedColumnCount' | 'FixedRowCount';

/**
 * 网格布局（对应 Unity GridLayoutGroup）。
 *
 * 子级一律使用 cellSize，childControl / forceExpand 对网格无效。
 * Flexible 约束下列数（或行数）由自身当前宽度（高度）能容纳多少单元格决定。
 */
export class GridLayoutGroup extends LayoutGroup {
  cellSize = { width: 100, height: 100 };
  cellSpacing = { x: 0, y: 0 };
  startCorner: GridStartCorner = 'UpperLeft';
  startAxis: GridStartAxis = 'Horizontal';
  constraint: GridConstraint = 'Flexible';
  constraintCount = 2;

  protected override mainAxis(): LayoutAxis {
    return this.startAxis === 'Horizontal' ? 0 : 1;
  }

  protected override spacingFor(axis: LayoutAxis): number {
    return axis === 0 ? this.cellSpacing.x : this.cellSpacing.y;
  }

  // ---------------------------------------------------------------- 网格：测量

  protected override calcAlongAxis(axis: LayoutAxis): void {
    this.refreshRectChildren();
    const cells = this.calcCells();
    const padWidth = this.padding.left + this.padding.right;
    const padHeight = this.padding.top + this.padding.bottom;
    const blockWidth = cells.cols * this.cellSize.width + (cells.cols - 1) * this.cellSpacing.x;
    const blockHeight = cells.rows * this.cellSize.height + (cells.rows - 1) * this.cellSpacing.y;

    if (axis === 0) {
      // min = 单列；preferred = 当前列数下的整块宽度
      this.totalWidth = {
        min: padWidth + this.cellSize.width,
        preferred: padWidth + blockWidth,
        flexible: 0,
      };
    } else {
      this.totalHeight = {
        min: padHeight + this.cellSize.height,
        preferred: padHeight + blockHeight,
        flexible: 0,
      };
    }
  }

  /** 计算列数 / 行数（Flexible 时按自身可用宽度/高度推导） */
  private calcCells(): { cols: number; rows: number } {
    const count = this.rectChildren.length;
    if (count === 0) return { cols: 0, rows: 0 };

    if (this.constraint === 'FixedColumnCount') {
      const cols = Math.max(1, this.constraintCount);
      return { cols, rows: Math.ceil(count / cols) };
    }
    if (this.constraint === 'FixedRowCount') {
      const rows = Math.max(1, this.constraintCount);
      return { cols: Math.ceil(count / rows), rows };
    }

    const rect = this.element?.transform.rect ?? { width: 0, height: 0 };
    if (this.startAxis === 'Horizontal') {
      const innerWidth = rect.width - this.padding.left - this.padding.right + this.cellSpacing.x;
      const step = this.cellSize.width + this.cellSpacing.x;
      const cols = Math.max(1, Math.floor(innerWidth / Math.max(step, 0.0001)));
      return { cols, rows: Math.ceil(count / cols) };
    }
    const innerHeight = rect.height - this.padding.top - this.padding.bottom + this.cellSpacing.y;
    const step = this.cellSize.height + this.cellSpacing.y;
    const rows = Math.max(1, Math.floor(innerHeight / Math.max(step, 0.0001)));
    return { cols: Math.ceil(count / rows), rows };
  }

  // ---------------------------------------------------------------- 网格：应用

  protected override setAlongAxis(axis: LayoutAxis): void {
    const element = this.element;
    if (!element || this.rectChildren.length === 0) return;

    const cells = this.calcCells();
    const stepX = this.cellSize.width + this.cellSpacing.x;
    const stepY = this.cellSize.height + this.cellSpacing.y;
    const blockWidth = cells.cols * this.cellSize.width + (cells.cols - 1) * this.cellSpacing.x;
    const blockHeight = cells.rows * this.cellSize.height + (cells.rows - 1) * this.cellSpacing.y;

    if (axis === 0) {
      const inner = element.transform.rect.width - this.padding.left - this.padding.right;
      const offsetX =
        this.padding.left + LayoutGroup.alignmentOffset(this.childAlignment, 0, inner - blockWidth);
      for (let i = 0; i < this.rectChildren.length; i++) {
        const { col } = this.cellIndex(i, cells);
        this.setChildAlongAxis(this.rectChildren[i], 0, offsetX + col * stepX, this.cellSize.width);
      }
    } else {
      const inner = element.transform.rect.height - this.padding.top - this.padding.bottom;
      const offsetY =
        this.padding.top + LayoutGroup.alignmentOffset(this.childAlignment, 1, inner - blockHeight);
      for (let i = 0; i < this.rectChildren.length; i++) {
        const { row } = this.cellIndex(i, cells);
        this.setChildAlongAxis(this.rectChildren[i], 1, offsetY + row * stepY, this.cellSize.height);
      }
    }
  }

  /** 第 index 个子级落在第几列/行（startAxis 决定填充方向，startCorner 决定起点角） */
  private cellIndex(index: number, cells: { cols: number; rows: number }): { col: number; row: number } {
    let along: number;
    let cross: number;
    if (this.startAxis === 'Horizontal') {
      along = index % cells.cols;
      cross = Math.floor(index / cells.cols);
    } else {
      along = Math.floor(index / cells.rows);
      cross = index % cells.rows;
    }
    const col = this.startCorner.endsWith('Right') ? cells.cols - 1 - along : along;
    const row = this.startCorner.startsWith('Lower') ? cells.rows - 1 - cross : cross;
    return { col, row };
  }
}
