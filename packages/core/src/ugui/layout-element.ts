import { UGUIComponent } from './component';
import { LayoutUtility, type ILayoutElement, type ILayoutSelfController, type LayoutAxis } from './layout';
import type { UGUIObject } from './object';

/**
 * LayoutElement：显式覆盖布局尺寸（对应 Unity 同名组件）。
 *
 * 值为 null 表示「不覆盖」，回落到同元素上更低优先级的 ILayoutElement
 * （通常是 Graphic，preferred = 当前 rect 尺寸）或 Text 的测量值。
 * ignoreLayout = true 时，父布局组直接跳过该子级。
 */
export class LayoutElement extends UGUIComponent implements ILayoutElement {
  ignoreLayout = false;
  minWidth: number | null = null;
  minHeight: number | null = null;
  preferredWidth: number | null = null;
  preferredHeight: number | null = null;
  flexibleWidth: number | null = null;
  flexibleHeight: number | null = null;
  layoutPriority = 1;

  calculateLayoutInputHorizontal(): void {
    /* 显式值无需测量 */
  }

  calculateLayoutInputVertical(): void {
    /* 显式值无需测量 */
  }
}

export type FitMode = 'Unset' | 'MinSize' | 'PreferredSize';

/**
 * ContentSizeFitter：按内容调节自身 rect 尺寸。
 *
 * 读取同元素上 ILayoutElement 的 min/preferred 尺寸并写入 sizeDelta
 * （自身不能是 ILayoutElement，否则自引用）。水平轴处理完才处理垂直轴，
 * 所以「按宽度换行的文本」高度是准的。
 */
export class ContentSizeFitter extends UGUIComponent implements ILayoutSelfController {
  readonly layoutSelfControlled = true as const;
  horizontalFit: FitMode = 'Unset';
  verticalFit: FitMode = 'Unset';

  setLayoutHorizontal(): void {
    this.applyFit(0, this.horizontalFit);
  }

  setLayoutVertical(): void {
    this.applyFit(1, this.verticalFit);
  }

  private applyFit(axis: LayoutAxis, mode: FitMode): void {
    if (mode === 'Unset' || !this.element) return;
    const size =
      mode === 'MinSize'
        ? LayoutUtility.getMinSize(this.element, axis)
        : LayoutUtility.getPreferredSize(this.element, axis);
    setSizeWithCurrentAnchors(this.element, axis, size);
  }
}

/**
 * AspectRatioFitter：锁定宽高比。
 *
 * WidthControlsHeight / HeightControlsWidth 按另一轴推算；
 * FitInParent / EnvelopeParent 相对父级（无父级则相对视口）取最小/最大适配。
 */
export type AspectRatioMode =
  | 'None'
  | 'WidthControlsHeight'
  | 'HeightControlsWidth'
  | 'FitInParent'
  | 'EnvelopeParent';

export class AspectRatioFitter extends UGUIComponent implements ILayoutSelfController {
  readonly layoutSelfControlled = true as const;
  aspectMode: AspectRatioMode = 'None';
  aspectRatio = 1;

  setLayoutHorizontal(): void {
    this.apply();
  }

  setLayoutVertical(): void {
    this.apply();
  }

  private apply(): void {
    if (!this.element || this.aspectMode === 'None' || this.aspectRatio <= 0) return;
    const rect = this.element.transform.rect;

    switch (this.aspectMode) {
      case 'WidthControlsHeight':
        setSizeWithCurrentAnchors(this.element, 1, rect.width / this.aspectRatio);
        break;
      case 'HeightControlsWidth':
        setSizeWithCurrentAnchors(this.element, 0, rect.height * this.aspectRatio);
        break;
      case 'FitInParent':
      case 'EnvelopeParent': {
        const parentSize = parentSizeFor(this.element);
        const parentRatio = parentSize.width / Math.max(parentSize.height, 0.0001);
        const takeWidth =
          this.aspectMode === 'FitInParent'
            ? parentRatio > this.aspectRatio
            : parentRatio < this.aspectRatio;
        if (takeWidth) {
          const height = parentSize.height;
          setSizeWithCurrentAnchors(this.element, 1, height);
          setSizeWithCurrentAnchors(this.element, 0, height * this.aspectRatio);
        } else {
          const width = parentSize.width;
          setSizeWithCurrentAnchors(this.element, 0, width);
          setSizeWithCurrentAnchors(this.element, 1, width / this.aspectRatio);
        }
        break;
      }
    }
  }
}

/**
 * 等价 Unity 的 SetSizeWithCurrentAnchors：
 * 让 rect 在指定轴上的最终尺寸等于 size（在当前锚点配置下反推 sizeDelta）。
 */
export function setSizeWithCurrentAnchors(object: UGUIObject, axis: LayoutAxis, size: number): void {
  const transform = object.transform;
  const parentSize = parentSizeFor(object);
  if (axis === 0) {
    const anchorRange = transform.anchorMax.x - transform.anchorMin.x;
    transform.sizeDelta.x = size - anchorRange * parentSize.width;
  } else {
    const anchorRange = transform.anchorMax.y - transform.anchorMin.y;
    transform.sizeDelta.y = size - anchorRange * parentSize.height;
  }
  transform.version++;
}

/** 父级参考尺寸（无父级时用视口，与 UGUIRoot 的根元素解析规则一致） */
function parentSizeFor(object: UGUIObject): { width: number; height: number } {
  if (object.parent) {
    const rect = object.parent.transform.worldRect;
    return { width: rect.width, height: rect.height };
  }
  const viewport = object.root?.getViewport();
  return { width: viewport?.width ?? 0, height: viewport?.height ?? 0 };
}
