/**
 * UGUI 复刻模块（P0）。
 *
 * 架构约定：布局计算与交互状态机单份实现在 core，
 * 渲染后端（three 合批网格 / Unity RectTransform）只消费最终数值。
 */

export { RectTransform } from './rect-transform';
export { UGUIObject } from './object';
export type { UGUIComponentCtor } from './object';
export { UGUIComponent, hasPointerHandler } from './component';
export type { IPointerEventComponent, UGUIPointerEventName } from './component';
export {
  Canvas,
  CanvasScaler,
  CanvasPhysicalUnit,
  CanvasScalerMode,
  CanvasScreenMatchMode,
  findCanvas,
} from './canvas';
export {
  FallbackTextMeasurer,
  Graphic,
  Image,
  MeshGraphic,
  RawImage,
  Text,
} from './graphic';
export type {
  HorizontalOverflow,
  ITextMeasurer,
  MeshGraphicInput,
  MeshPolygonOptions,
  MeshRegularPolygonOptions,
  TextMeasureOptions,
  TextMeasureResult,
  VerticalOverflow,
} from './graphic';
export { GraphicRaycaster } from './raycaster';
export type { UGUIRaycastResult } from './raycaster';
export { fontBoldOf, fontItalicOf, parseRichText, stripRichTags } from './rich-text';
export type { RichTextRun } from './rich-text';
export { EventSystem } from './event-system';
export {
  Button,
  ButtonClickedEvent,
  Navigation,
  Selectable,
  defaultColorBlock,
  defaultSpriteState,
} from './selectable';
export type {
  ColorBlock,
  MoveDirection,
  NavigationMode,
  SelectableState,
  SelectableTransition,
  SpriteState,
} from './selectable';
export { Toggle, ToggleEvent, ToggleGroup } from './toggle';
export { FloatEvent, IntEvent, StringEvent, Vector2Event } from './events';
export { Dropdown } from './dropdown';
export { InputField } from './input-field';
export type { InputFieldContentType, InputFieldLineType } from './input-field';
export { Scrollbar } from './scrollbar';
export type { ScrollbarDirection } from './scrollbar';
export { Slider } from './slider';
export type { SliderDirection } from './slider';
export { ScrollRect } from './scroll-rect';
export type { ScrollRectMovementType } from './scroll-rect';
export { Mask, RectMask2D, clipRectFor, containsPoint, hiddenMaskGraphic, intersectRect } from './mask';
export { CanvasGroup, canvasGroupAlpha, canvasGroupInteractable, canvasGroups } from './canvas-group';
export type { ControlDirection } from './control-utils';
export { Outline, Shadow } from './effects';
export type { IEffectProvider } from './effects';
export type {
  ILayoutController,
  ILayoutElement,
  ILayoutGroup,
  ILayoutSelfController,
  LayoutAxis,
} from './layout';
export { LayoutRebuilder, LayoutUtility, collectLayoutRoots } from './layout';
export {
  GridLayoutGroup,
  HorizontalLayoutGroup,
  LayoutGroup,
  VerticalLayoutGroup,
} from './layout-group';
export type {
  GridConstraint,
  GridStartAxis,
  GridStartCorner,
  UGUIPadding,
} from './layout-group';
export {
  AspectRatioFitter,
  ContentSizeFitter,
  LayoutElement,
  setSizeWithCurrentAnchors,
} from './layout-element';
export type { AspectRatioMode, FitMode } from './layout-element';
export { UGUIRoot } from './root';
export type { UGUIRootOptions } from './root';
export {
  UGUI_CONFIG_FORMAT,
  UGUI_CONFIG_VERSION,
  buildUGUIFromConfig,
  formatUGUIColor,
  isUGUIPrefabDoc,
  loadUGUIPrefab,
  parseUGUIColor,
  parseUGUIPrefab,
  serializeUGUI,
} from './prefab';
export type {
  UGUIAspectRatioFitterSpec,
  UGUIBoxLayoutGroupSpec,
  UGUIButtonSpec,
  UGUICanvasGroupSpec,
  UGUICanvasScalerSpec,
  UGUICanvasSpec,
  UGUIColorSpec,
  UGUIComponentSpec,
  UGUIComponentSpecBase,
  UGUIContentSizeFitterSpec,
  UGUIDropdownSpec,
  UGUIGraphicRaycasterSpec,
  UGUIGridLayoutGroupSpec,
  UGUIImageSpec,
  UGUIInputFieldSpec,
  UGUILayoutElementSpec,
  UGUILoadPrefabOptions,
  UGUIMaskSpec,
  UGUINodeSpec,
  UGUIPrefabDoc,
  UGUIPrefabInstance,
  UGUIRawImageSpec,
  UGUIRectMask2DSpec,
  UGUIRectSpec,
  UGUIScrollRectSpec,
  UGUIScrollbarSpec,
  UGUIShadowSpec,
  UGUISliderSpec,
  UGUITextSpec,
  UGUIToggleGroupSpec,
  UGUIToggleSpec,
} from './prefab';
export { NullUGUIRenderer, UGUIRenderMode } from './types';
export type {
  UGUIAlignment,
  UGUIFontStyle,
  UGUIHorizontalOverflow,
  UGUIVerticalOverflow,
  UGUICanvasState,
  UGUIEffectParams,
  UGUIImageBorder,
  UGUIImageFillMethod,
  UGUIImageFillOrigin,
  UGUIImageType,
  UGUIMeshCoordinateSpace,
  UGUIMeshData,
  UGUIPointerEventData,
  UGUIPropertyDiff,
  UGUIRect,
  UGUIRenderNode,
  UGUIRenderNodeType,
  UGUITextOutline,
  UGUIVector2,
  IUGUIRenderer,
} from './types';
