import { UGUIComponent } from './component';
import { Canvas } from './canvas';
import { CanvasGroup } from './canvas-group';
import { Graphic, MeshGraphic } from './graphic';
import { containsPoint, intersectRect, Mask, RectMask2D } from './mask';
import type { UGUIObject } from './object';
import type { UGUIRect, UGUIVector2 } from './types';

export interface UGUIRaycastResult {
  /** 命中的 Graphic */
  graphic: Graphic;
  /** 命中元素 */
  element: UGUIObject;
  /** 命中点在 Canvas 局部坐标系中的位置 */
  localPoint: UGUIVector2;
}

/**
 * GraphicRaycaster：Canvas 下的命中测试。
 *
 * 只做几何过滤（raycastTarget + 世界 rect 包含 + RectMask2D/Mask 裁剪），
 * 事件是否可派发（interactable 等）由 Selectable 自己判断。
 */
export class GraphicRaycaster extends UGUIComponent {
  /** 本射线检测器是否启用（Graphic 自身的 raycastTarget 决定单个元素） */
  blockRaycasts = true;

  raycast(screenPoint: UGUIVector2): UGUIRaycastResult[] {
    const element = this.element;
    const canvas = element?.getComponent(Canvas);
    if (!element || !canvas) return [];

    // 视口坐标 -> Canvas 局部坐标（Canvas 世界 rect 左上角为原点）
    const localPoint: UGUIVector2 = {
      x: screenPoint.x / canvas.scaleFactor,
      y: screenPoint.y / canvas.scaleFactor,
    };

    const hits: UGUIRaycastResult[] = [];
    this.collect(element, localPoint, hits, null, false);
    // renderOrder 大者后绘制、显示在上层，命中优先
    hits.sort((a, b) => b.element.transform.renderOrder - a.element.transform.renderOrder);
    return hits;
  }

  private collect(
    element: UGUIObject,
    point: UGUIVector2,
    hits: UGUIRaycastResult[],
    inheritedClip: UGUIRect | null,
    inheritedBlocked: boolean,
  ): void {
    if (!element.activeInHierarchy) return;

    // CanvasGroup.blocksRaycasts=false：该组及其后代不阻挡射线（穿透到下层元素）
    const group = element.getComponent(CanvasGroup);
    const groupEnabled = group !== null && group.enabled;
    const blocked = groupEnabled
      ? (group.ignoreParentGroups ? false : inheritedBlocked) || !group.blocksRaycasts
      : inheritedBlocked;

    // RectMask2D / Mask 同时裁剪自身与后代（与 Unity 一致）
    const mask = element.getComponent(RectMask2D) ?? element.getComponent(Mask);
    let clip = inheritedClip;
    if (mask && mask.enabled) {
      const rect = element.transform.worldRect;
      clip = clip ? intersectRect(clip, rect) : { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }

    const insideClip = !clip || containsPoint(clip, point.x, point.y);
    const graphic = element.components.find((c): c is Graphic => c instanceof Graphic && c.raycastTarget);
    if (graphic && !blocked && insideClip) {
      let hit = false;
      if (graphic instanceof MeshGraphic && graphic.raycastMesh) {
        const local = element.transform.worldToLocalPoint(point.x, point.y);
        if (local) {
          const rect = element.transform.worldRect;
          hit = graphic.containsLocalPoint(local.x, local.y, rect.width, rect.height);
        }
      } else {
        hit = element.transform.contains(point.x, point.y);
      }
      if (hit) {
        hits.push({ graphic, element, localPoint: point });
      }
    }

    for (const child of element.transform.children) {
      this.collect(child, point, hits, clip, blocked);
    }
  }
}
