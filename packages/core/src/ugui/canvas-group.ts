import { UGUIComponent } from './component';
import type { UGUIObject } from './object';

/**
 * CanvasGroup：把一组 UI 元素当成整体控制（Unity CanvasGroup 的核心子集）。
 *
 * - alpha：整组透明度，累乘进组内每个 Graphic 的 color.a（含 Shadow/Outline 特效副本）。
 *   由 core 在生成渲染节点时算好，后端只看到最终颜色，不需要感知 CanvasGroup。
 * - interactable：false 时组内 Selectable 全部进入 disabled 且不响应交互。
 * - blocksRaycasts：false 时组内元素不参与命中测试，事件穿透到下层元素。
 * - ignoreParentGroups：true 时该组不再受父级 CanvasGroup 影响。
 */
export class CanvasGroup extends UGUIComponent {
  alpha = 1;
  interactable = true;
  blocksRaycasts = true;
  ignoreParentGroups = false;
}

/**
 * 沿祖先链收集生效的 CanvasGroup（自身 → 父级）。
 * 遇到 ignoreParentGroups 的组即停止向上，与 Unity 的「忽略父组」语义一致。
 */
export function canvasGroups(element: UGUIObject | null): CanvasGroup[] {
  const groups: CanvasGroup[] = [];
  let current = element;
  while (current) {
    const group = current.getComponent(CanvasGroup);
    if (group && group.enabled) {
      groups.push(group);
      if (group.ignoreParentGroups) break;
    }
    current = current.parent;
  }
  return groups;
}

/** 祖先链 alpha 累乘结果（0~1） */
export function canvasGroupAlpha(element: UGUIObject | null): number {
  let alpha = 1;
  for (const group of canvasGroups(element)) alpha *= group.alpha;
  return Math.max(0, Math.min(1, alpha));
}

/** 祖先链上的 CanvasGroup 是否都允许交互 */
export function canvasGroupInteractable(element: UGUIObject | null): boolean {
  for (const group of canvasGroups(element)) {
    if (!group.interactable) return false;
  }
  return true;
}
