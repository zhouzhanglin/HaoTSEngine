import { Canvas } from './canvas';
import type { UGUIComponent } from './component';
import type { UGUIObject } from './object';
import type { IViewport } from '../input';

/**
 * 布局引擎（P1）。
 *
 * 与 Unity UGUI 的 Layout 体系语义对齐，但单份实现在 core：
 * - ILayoutElement：向父级声明 min/preferred/flexible 尺寸（Graphic / Text / LayoutElement / LayoutGroup 实现）；
 * - ILayoutGroup：控制子级 rect（Horizontal / Vertical / GridLayoutGroup）；
 * - ILayoutSelfController：只控制自身 rect（ContentSizeFitter / AspectRatioFitter）；
 * - LayoutRebuilder：两遍处理——每个轴先自底向上测量、再自顶向下应用（水平全部完成后才做垂直，
 *   这样 Text 的换行高度能用上本帧的新宽度，与 Unity 行为一致）。
 *
 * 与 Unity 的差异（有意为之）：不做跨帧脏标记。组件属性（spacing/text/fontSize…）
 * 都是公共可变字段，字段级脏检测需要 Proxy 之类的侵入手段；而 P0 的架构本就是
 * 「每帧重算 + 渲染层 diff」，布局树每帧全量重算的代价是 O(布局节点数) 的纯数值计算，
 * 换来的是永远新鲜、无脏漏报的状态。UGUIRoot.update 每帧调用一次即可。
 */

/** 布局元素：向父布局组声明自身尺寸需求（null = 未声明，取下一优先级组件的值） */
export interface ILayoutElement {
  /** 测量阶段调用（水平）：准备 minWidth / preferredWidth / flexibleWidth */
  calculateLayoutInputHorizontal(): void;
  /** 测量阶段调用（垂直）：准备 minHeight / preferredHeight / flexibleHeight */
  calculateLayoutInputVertical(): void;

  readonly minWidth: number | null;
  readonly minHeight: number | null;
  readonly preferredWidth: number | null;
  readonly preferredHeight: number | null;
  readonly flexibleWidth: number | null;
  readonly flexibleHeight: number | null;
  /** 同元素多个 ILayoutElement 时，高优先级的值生效（Graphic=0、LayoutElement=1） */
  readonly layoutPriority: number;
}

/** 布局控制器：改写 rect（子级或自身） */
export interface ILayoutController {
  setLayoutHorizontal(): void;
  setLayoutVertical(): void;
}

/** 控制子级的布局组（Horizontal / Vertical / GridLayoutGroup），标记接口 */
export type ILayoutGroup = ILayoutController;

/** 只控制自身 RectTransform 的控制器（ContentSizeFitter / AspectRatioFitter） */
export interface ILayoutSelfController extends ILayoutController {
  /**
   * 排序标记：同一元素上先跑 self-controller（改自身尺寸），
   * 再跑 LayoutGroup（按新尺寸摆子级）。用属性而不是 instanceof 区分，
   * 避免与 layout-group 模块形成运行时循环依赖。
   */
  readonly layoutSelfControlled?: boolean;
}

/** 轴编号：0 = 水平（x），1 = 垂直（y） */
export type LayoutAxis = 0 | 1;

function asLayoutElement(component: UGUIComponent): ILayoutElement | null {
  const candidate = component as unknown as ILayoutElement;
  return typeof candidate.calculateLayoutInputHorizontal === 'function' ? candidate : null;
}

function asLayoutController(component: UGUIComponent): ILayoutController | null {
  const candidate = component as unknown as ILayoutController;
  return typeof candidate.setLayoutHorizontal === 'function' ? candidate : null;
}

/** 元素是否带有布局控制器（LayoutGroup / ContentSizeFitter 等） */
export function hasLayoutController(object: UGUIObject): boolean {
  return object.components.some((component) => asLayoutController(component) !== null);
}

/** 祖先链（不含自身）上是否存在布局控制器 */
function hasLayoutControllerAncestor(object: UGUIObject): boolean {
  let current: UGUIObject | null = object.parent;
  while (current) {
    if (hasLayoutController(current)) return true;
    current = current.parent;
  }
  return false;
}

/**
 * 按需重解析子树 rect。
 *
 * 布局控制器写入 anchoredPosition / sizeDelta / 锚点后立即调用，
 * 保证后续（同帧内）嵌套布局组读到的是新鲜尺寸。
 * 根级 Canvas 保持 UGUIRoot 驱动的 rect 不动。
 */
export function resolveSubtree(object: UGUIObject, viewport: IViewport): void {
  const transform = object.transform;
  if (object.parent) {
    const parentRect = object.parent.transform.worldRect;
    transform.resolve(parentRect.x, parentRect.y, parentRect.width, parentRect.height);
  } else if (object.getComponent(Canvas) === null) {
    transform.resolve(0, 0, viewport.width, viewport.height);
  }
  for (const child of transform.children) {
    resolveSubtree(child, viewport);
  }
}

/**
 * LayoutUtility：读取元素的布局尺寸（对应 Unity LayoutUtility）。
 *
 * 同元素多个 ILayoutElement 时按 layoutPriority 降序取第一个有效值；
 * 都没实现时回退到当前 rect 尺寸（preferred）/ 0（min、flexible）。
 */
export class LayoutUtility {
  static getMinWidth(object: UGUIObject): number {
    return LayoutUtility.getLayoutSize(object, 0, 'min');
  }

  static getPreferredWidth(object: UGUIObject): number {
    return LayoutUtility.getLayoutSize(object, 0, 'preferred');
  }

  static getFlexibleWidth(object: UGUIObject): number {
    return LayoutUtility.getLayoutSize(object, 0, 'flexible');
  }

  static getMinHeight(object: UGUIObject): number {
    return LayoutUtility.getLayoutSize(object, 1, 'min');
  }

  static getPreferredHeight(object: UGUIObject): number {
    return LayoutUtility.getLayoutSize(object, 1, 'preferred');
  }

  static getFlexibleHeight(object: UGUIObject): number {
    return LayoutUtility.getLayoutSize(object, 1, 'flexible');
  }

  /** 按轴取值（0=宽 1=高），布局组与 fitter 内部用 */
  static getMinSize(object: UGUIObject, axis: LayoutAxis): number {
    return LayoutUtility.getLayoutSize(object, axis, 'min');
  }

  static getPreferredSize(object: UGUIObject, axis: LayoutAxis): number {
    return LayoutUtility.getLayoutSize(object, axis, 'preferred');
  }

  static getFlexibleSize(object: UGUIObject, axis: LayoutAxis): number {
    return LayoutUtility.getLayoutSize(object, axis, 'flexible');
  }

  private static getLayoutSize(object: UGUIObject, axis: LayoutAxis, kind: 'min' | 'preferred' | 'flexible'): number {
    const candidates = object.components
      .map((component) => asLayoutElement(component))
      .filter((element): element is ILayoutElement => element !== null)
      .sort((a, b) => b.layoutPriority - a.layoutPriority);

    for (const candidate of candidates) {
      const value =
        axis === 0
          ? kind === 'min'
            ? candidate.minWidth
            : kind === 'preferred'
              ? candidate.preferredWidth
              : candidate.flexibleWidth
          : kind === 'min'
            ? candidate.minHeight
            : kind === 'preferred'
              ? candidate.preferredHeight
              : candidate.flexibleHeight;
      if (value !== null && value !== undefined) return value;
    }

    // 没有任何 ILayoutElement：preferred 回退当前尺寸，min/flexible 为 0
    if (kind === 'preferred') {
      return axis === 0 ? object.transform.rect.width : object.transform.rect.height;
    }
    return 0;
  }
}

/**
 * LayoutRebuilder：对一棵布局子树执行「测量 → 应用」两遍处理。
 *
 * 每个轴的处理顺序：
 *   1. 测量（自底向上）：所有 ILayoutElement.calculateLayoutInput{Horizontal|Vertical}；
 *   2. 应用（自顶向下）：同一元素上先 ILayoutSelfController（改自身尺寸）再 ILayoutGroup（摆子级），
 *      每个被改写的元素立即重解析子树。
 */
export class LayoutRebuilder {
  /** 处理多棵互不嵌套的布局树（UGUIRoot 每帧调用） */
  static processLayoutTrees(roots: Iterable<UGUIObject>, viewport: IViewport): void {
    for (const root of roots) {
      LayoutRebuilder.performLayout(root, viewport);
    }
  }

  /** 对单个布局根执行完整两遍处理 */
  static performLayout(rootObject: UGUIObject, viewport: IViewport): void {
    if (rootObject.isDestroyed || !rootObject.activeInHierarchy) return;

    // 前序收集子树（父在子前），逆序遍历即近似后序（子在父前）
    const nodes: UGUIObject[] = [];
    LayoutRebuilder.collect(rootObject, nodes);

    // 水平：测量（自底向上）→ 应用（自顶向下）
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (!nodes[i].activeInHierarchy) continue;
      for (const component of nodes[i].components) {
        asLayoutElement(component)?.calculateLayoutInputHorizontal();
      }
    }
    LayoutRebuilder.applyAxis(nodes, viewport, 0);

    // 垂直：此时水平尺寸已应用，换行文本的高度能拿到本帧新宽度
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (!nodes[i].activeInHierarchy) continue;
      for (const component of nodes[i].components) {
        asLayoutElement(component)?.calculateLayoutInputVertical();
      }
    }
    LayoutRebuilder.applyAxis(nodes, viewport, 1);
  }

  private static applyAxis(nodes: UGUIObject[], viewport: IViewport, axis: LayoutAxis): void {
    for (const node of nodes) {
      if (!node.activeInHierarchy) continue;

      const selfControllers: ILayoutSelfController[] = [];
      const groups: ILayoutController[] = [];
      for (const component of node.components) {
        const controller = asLayoutController(component);
        if (!controller) continue;
        if ((controller as ILayoutSelfController).layoutSelfControlled === true) {
          selfControllers.push(controller as ILayoutSelfController);
        } else {
          groups.push(controller);
        }
      }
      if (selfControllers.length === 0 && groups.length === 0) continue;

      // 先改自身尺寸（fitter），再按新尺寸摆子级（group）
      for (const controller of selfControllers) {
        if (axis === 0) controller.setLayoutHorizontal();
        else controller.setLayoutVertical();
      }
      for (const controller of groups) {
        if (axis === 0) controller.setLayoutHorizontal();
        else controller.setLayoutVertical();
      }
      resolveSubtree(node, viewport);
    }
  }

  private static collect(object: UGUIObject, out: UGUIObject[]): void {
    if (object.isDestroyed) return;
    out.push(object);
    for (const child of object.transform.children) {
      LayoutRebuilder.collect(child, out);
    }
  }

  /** 找出对象所属布局树的根（祖先链上最高层的布局控制器节点）；不在任何布局树中返回 null */
  static findLayoutRoot(object: UGUIObject): UGUIObject | null {
    let current: UGUIObject | null = object;
    let root: UGUIObject | null = null;
    while (current) {
      if (hasLayoutController(current)) root = current;
      current = current.parent;
    }
    return root;
  }
}

/** 供 UGUIRoot 收集布局树根：带布局控制器、且祖先链上没有更上层控制器的元素 */
export function collectLayoutRoots(objects: Iterable<UGUIObject>): UGUIObject[] {
  const roots: UGUIObject[] = [];
  for (const object of objects) {
    if (object.isDestroyed || !object.activeInHierarchy) continue;
    if (!hasLayoutController(object)) continue;
    if (hasLayoutControllerAncestor(object)) continue;
    roots.push(object);
  }
  return roots;
}
