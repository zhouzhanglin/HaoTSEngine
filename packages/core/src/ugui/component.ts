import type { UGUIPointerEventData } from './types';

/**
 * UGUI 组件基类（Graphic / Selectable / Button 等都挂在这上面）。
 *
 * 与 Entity/Component 那套 3D 组件体系相互独立：
 * UI 元素的层级由 RectTransform 管理，不掺入 Transform 的 3D 矩阵。
 */
export abstract class UGUIComponent {
  /** 挂载后由 UGUIObject 回填 */
  element: import('./object').UGUIObject | null = null;
  enabled = true;

  onAttach(): void {
    /* 子类按需实现 */
  }

  onDetach(): void {
    /* 子类按需实现 */
  }

  /** 由 UGUIRoot 每帧驱动（Selectable 的颜色渐变等） */
  update(_dt: number): void {
    /* 子类按需实现 */
  }
}

/** 指针事件回调（对应 Unity 的 IPointerXXXHandler / IDragHandler / IScrollHandler） */
export interface IPointerEventComponent extends UGUIComponent {
  onPointerEnter?(data: UGUIPointerEventData): void;
  onPointerExit?(data: UGUIPointerEventData): void;
  onPointerDown?(data: UGUIPointerEventData): void;
  onPointerUp?(data: UGUIPointerEventData): void;
  onPointerClick?(data: UGUIPointerEventData): void;
  onPointerMove?(data: UGUIPointerEventData): void;
  /** 按下可拖拽元素时触发（Unity IInitializePotentialDragHandler） */
  onInitializePotentialDrag?(data: UGUIPointerEventData): void;
  onBeginDrag?(data: UGUIPointerEventData): void;
  onDrag?(data: UGUIPointerEventData): void;
  onEndDrag?(data: UGUIPointerEventData): void;
  /** 拖拽结束时指针下方的接收者（Unity IDropHandler） */
  onDrop?(data: UGUIPointerEventData): void;
  onScroll?(data: UGUIPointerEventData): void;
}

/** 全部事件名（EventSystem 派发用） */
export type UGUIPointerEventName =
  | 'onPointerEnter'
  | 'onPointerExit'
  | 'onPointerDown'
  | 'onPointerUp'
  | 'onPointerClick'
  | 'onPointerMove'
  | 'onInitializePotentialDrag'
  | 'onBeginDrag'
  | 'onDrag'
  | 'onEndDrag'
  | 'onDrop'
  | 'onScroll';

export function hasPointerHandler(
  component: UGUIComponent,
  event: UGUIPointerEventName,
): component is IPointerEventComponent {
  const handler = (component as unknown as Record<string, unknown>)[event];
  return typeof handler === 'function';
}
