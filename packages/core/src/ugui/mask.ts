import { UGUIComponent } from './component';
import { Graphic } from './graphic';
import type { UGUIObject } from './object';
import type { UGUIRect } from './types';

/**
 * RectMask2D：矩形裁剪（对应 Unity 同名组件）。
 *
 * 只做矩形裁剪：裁剪自身 Graphic 与全部后代的绘制，
 * 也参与命中测试（溢出部分不可点）。
 *
 * 裁剪结果由 core 在生成渲染节点时沿祖先链求交集，作为 clipRect 下发，
 * 两端后端只需按该矩形裁剪，不做任何层级推理。
 */
export class RectMask2D extends UGUIComponent {}

/**
 * Mask：以自身 Graphic 的形状作为遮罩（对应 Unity 同名组件）。
 *
 * Unity 端节点是扁平挂载（原生 stencil 无法跨兄弟生效），因此这里与
 * RectMask2D 共用「祖先链矩形交集」管道，按矩形近似裁剪；
 * 与 Unity 的差异仅在于不按贴图 alpha 精确裁剪（圆角等会按整块矩形处理）。
 *
 * showMaskGraphic = false 时遮罩图形本身不绘制（Unity 会只写入 stencil）。
 */
export class Mask extends UGUIComponent {
  showMaskGraphic = true;
  /** 遮罩依据的图形，缺省取同元素上的第一个 Graphic */
  graphic: Graphic | null = null;

  override onAttach(): void {
    if (!this.graphic) {
      this.graphic = this.element?.components.find((c): c is Graphic => c instanceof Graphic) ?? null;
    }
  }
}

/** 该元素上的 Mask 是否要求隐藏自身图形（不绘制，但仍参与命中） */
export function hiddenMaskGraphic(element: UGUIObject | null): boolean {
  const mask = element?.getComponent(Mask);
  return !!mask && mask.enabled && !mask.showMaskGraphic;
}

/** 沿祖先链（含自身）求 RectMask2D / Mask 的裁剪交集；无裁剪返回 null */
export function clipRectFor(element: UGUIObject | null): UGUIRect | null {
  let result: UGUIRect | null = null;
  let current = element;

  while (current) {
    const mask = current.getComponent(RectMask2D) ?? current.getComponent(Mask);
    if (mask && mask.enabled && current.activeInHierarchy) {
      const rect = current.transform.worldRect;
      result = result ? intersectRect(result, rect) : { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }
    current = current.parent;
  }

  return result;
}

/**
 * 裁剪来源标识：参与裁剪的 Mask / RectMask2D 元素 id（自内向外）。
 *
 * 后端据此共享材质（同一来源的节点裁剪矩形必相同），滚动时只更新裁剪平面，
 * 不重新生成材质。与 clipRectFor 同一条祖先链，二者必须配套使用。
 */
export function clipKeyFor(element: UGUIObject | null): string | null {
  const sources: number[] = [];
  let current = element;

  while (current) {
    const mask = current.getComponent(RectMask2D) ?? current.getComponent(Mask);
    if (mask && mask.enabled && current.activeInHierarchy) sources.push(current.id);
    current = current.parent;
  }

  return sources.length > 0 ? sources.join(',') : null;
}

/** 矩形交集（可能得到 0 尺寸，表示完全裁掉） */
export function intersectRect(a: UGUIRect, b: UGUIRect): UGUIRect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

/** 点是否落在裁剪矩形内 */
export function containsPoint(rect: UGUIRect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}
