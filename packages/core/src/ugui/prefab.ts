import type { IAssetManager } from '../assets';
import type { RGBA } from '../tween/interpolate';
import {
  Canvas,
  CanvasScaler,
  type CanvasScalerMode,
  type CanvasScreenMatchMode,
} from './canvas';
import { CanvasGroup } from './canvas-group';
import { Dropdown } from './dropdown';
import { Outline, Shadow } from './effects';
import { Graphic, Image, RawImage, Text, type HorizontalOverflow, type VerticalOverflow } from './graphic';
import { InputField, type InputFieldContentType, type InputFieldLineType } from './input-field';
import {
  AspectRatioFitter,
  ContentSizeFitter,
  LayoutElement,
  type AspectRatioMode,
  type FitMode,
} from './layout-element';
import {
  GridLayoutGroup,
  HorizontalLayoutGroup,
  VerticalLayoutGroup,
  type GridConstraint,
  type GridStartAxis,
  type GridStartCorner,
  type UGUIPadding,
} from './layout-group';
import { Mask, RectMask2D } from './mask';
import type { UGUIComponent } from './component';
import { UGUIObject, type UGUIComponentCtor } from './object';
import { GraphicRaycaster } from './raycaster';
import type { UGUIRoot } from './root';
import { ScrollRect, type ScrollRectMovementType } from './scroll-rect';
import { Scrollbar, type ScrollbarDirection } from './scrollbar';
import { Button, type ColorBlock, type SelectableTransition, type SpriteState } from './selectable';
import { Slider, type SliderDirection } from './slider';
import { Toggle, ToggleGroup } from './toggle';
import type {
  UGUIAlignment,
  UGUIFontStyle,
  UGUIImageBorder,
  UGUIImageFillMethod,
  UGUIImageFillOrigin,
  UGUIImageType,
  UGUIRect,
  UGUIRenderMode,
  UGUIVector2,
} from './types';

export const UGUI_CONFIG_FORMAT = 'haots-ugui' as const;
export const UGUI_CONFIG_VERSION = 1 as const;

/** 配置中允许的颜色写法：#RRGGBB / #RRGGBBAA / rgba(...) / { r, g, b, a } */
export type UGUIColorSpec = string | Partial<RGBA>;

export interface UGUIRectSpec {
  anchorMin?: Partial<UGUIVector2>;
  anchorMax?: Partial<UGUIVector2>;
  anchoredPosition?: Partial<UGUIVector2>;
  sizeDelta?: Partial<UGUIVector2>;
  pivot?: Partial<UGUIVector2>;
  localScale?: Partial<UGUIVector2>;
  localRotation?: number;
}

export interface UGUIComponentSpecBase {
  type: string;
  enabled?: boolean;
}

export interface UGUICanvasSpec extends UGUIComponentSpecBase {
  type: 'Canvas';
  renderMode?: UGUIRenderMode;
  sortOrder?: number;
  overrideSorting?: boolean;
  planeDistance?: number;
  worldPosition?: { x?: number; y?: number; z?: number };
  worldEuler?: { x?: number; y?: number; z?: number };
  worldSize?: { width?: number; height?: number };
  worldDepthTest?: boolean;
}

export interface UGUICanvasScalerSpec extends UGUIComponentSpecBase {
  type: 'CanvasScaler';
  uiScaleMode?: CanvasScalerMode;
  referenceResolution?: { width: number; height: number };
  matchWidthOrHeight?: number;
  screenMatchMode?: CanvasScreenMatchMode;
  scaleFactor?: number;
}

export interface UGUIGraphicRaycasterSpec extends UGUIComponentSpecBase {
  type: 'GraphicRaycaster';
  blockRaycasts?: boolean;
}

export interface UGUICanvasGroupSpec extends UGUIComponentSpecBase {
  type: 'CanvasGroup';
  alpha?: number;
  interactable?: boolean;
  blocksRaycasts?: boolean;
  ignoreParentGroups?: boolean;
}

export interface UGUIImageSpec extends UGUIComponentSpecBase {
  type: 'Image';
  sprite?: string | null;
  color?: UGUIColorSpec;
  imageType?: UGUIImageType;
  preserveAspect?: boolean;
  spriteBorder?: Partial<UGUIImageBorder>;
  fillMethod?: UGUIImageFillMethod;
  fillOrigin?: UGUIImageFillOrigin;
  fillAmount?: number;
  raycastTarget?: boolean;
  material?: string | null;
}

export interface UGUIRawImageSpec extends UGUIComponentSpecBase {
  type: 'RawImage';
  texture?: string | null;
  color?: UGUIColorSpec;
  uvRect?: Partial<UGUIRect>;
  raycastTarget?: boolean;
  material?: string | null;
}

export interface UGUITextSpec extends UGUIComponentSpecBase {
  type: 'Text';
  text?: string;
  fontSize?: number;
  color?: UGUIColorSpec;
  alignment?: UGUIAlignment;
  fontWeight?: 'normal' | 'bold';
  font?: string;
  fontStyle?: UGUIFontStyle;
  supportRichText?: boolean;
  horizontalOverflow?: HorizontalOverflow;
  verticalOverflow?: VerticalOverflow;
  lineSpacing?: number;
  outlineWidth?: number;
  outlineColor?: UGUIColorSpec;
  bestFit?: boolean;
  bestFitMinFontSize?: number;
  bestFitMaxFontSize?: number;
  raycastTarget?: boolean;
  material?: string | null;
}

export interface UGUIButtonSpec extends UGUIComponentSpecBase {
  type: 'Button';
  interactable?: boolean;
  transition?: SelectableTransition;
  colors?: Partial<Record<keyof Omit<ColorBlock, 'fadeDuration'>, UGUIColorSpec>> & {
    fadeDuration?: number;
  };
  spriteState?: Partial<SpriteState>;
}

export interface UGUIToggleSpec extends UGUIComponentSpecBase {
  type: 'Toggle';
  isOn?: boolean;
  interactable?: boolean;
  transition?: SelectableTransition;
  toggleTransition?: 'none' | 'fade';
  /** 指向勾选图形节点的路径/key/名称 */
  graphicRef?: string;
}

export interface UGUIToggleGroupSpec extends UGUIComponentSpecBase {
  type: 'ToggleGroup';
  allowSwitchOff?: boolean;
}

export interface UGUISliderSpec extends UGUIComponentSpecBase {
  type: 'Slider';
  minValue?: number;
  maxValue?: number;
  wholeNumbers?: boolean;
  value?: number;
  direction?: SliderDirection;
  interactable?: boolean;
  fillRectRef?: string;
  handleRectRef?: string;
}

export interface UGUIScrollbarSpec extends UGUIComponentSpecBase {
  type: 'Scrollbar';
  value?: number;
  size?: number;
  numberOfSteps?: number;
  direction?: ScrollbarDirection;
  interactable?: boolean;
  handleRectRef?: string;
}

export interface UGUIScrollRectSpec extends UGUIComponentSpecBase {
  type: 'ScrollRect';
  horizontal?: boolean;
  vertical?: boolean;
  movementType?: ScrollRectMovementType;
  elasticity?: number;
  inertia?: boolean;
  decelerationRate?: number;
  scrollSensitivity?: number;
  contentRef?: string;
  viewportRef?: string;
}

export interface UGUIInputFieldSpec extends UGUIComponentSpecBase {
  type: 'InputField';
  text?: string;
  characterLimit?: number;
  contentType?: InputFieldContentType;
  lineType?: InputFieldLineType;
  readOnly?: boolean;
  interactable?: boolean;
  textComponentRef?: string;
  placeholderRef?: string;
}

export interface UGUIDropdownSpec extends UGUIComponentSpecBase {
  type: 'Dropdown';
  options?: string[];
  value?: number;
  interactable?: boolean;
  labelRef?: string;
  optionHeight?: number;
  maxPopupHeight?: number;
  optionFontSize?: number;
}

export interface UGUIMaskSpec extends UGUIComponentSpecBase {
  type: 'Mask';
  showMaskGraphic?: boolean;
}

export interface UGUIRectMask2DSpec extends UGUIComponentSpecBase {
  type: 'RectMask2D';
}

export interface UGUIShadowSpec extends UGUIComponentSpecBase {
  type: 'Shadow' | 'Outline';
  effectColor?: UGUIColorSpec;
  effectDistance?: Partial<UGUIVector2>;
  useGraphicAlpha?: boolean;
}

export interface UGUILayoutElementSpec extends UGUIComponentSpecBase {
  type: 'LayoutElement';
  ignoreLayout?: boolean;
  minWidth?: number | null;
  minHeight?: number | null;
  preferredWidth?: number | null;
  preferredHeight?: number | null;
  flexibleWidth?: number | null;
  flexibleHeight?: number | null;
  layoutPriority?: number;
}

export interface UGUIBoxLayoutGroupSpec extends UGUIComponentSpecBase {
  type: 'HorizontalLayoutGroup' | 'VerticalLayoutGroup';
  padding?: Partial<UGUIPadding>;
  spacing?: number;
  childAlignment?: UGUIAlignment;
  childControlWidth?: boolean;
  childControlHeight?: boolean;
  childForceExpandWidth?: boolean;
  childForceExpandHeight?: boolean;
}

export interface UGUIGridLayoutGroupSpec extends UGUIComponentSpecBase {
  type: 'GridLayoutGroup';
  padding?: Partial<UGUIPadding>;
  cellSize?: { width?: number; height?: number; x?: number; y?: number };
  cellSpacing?: Partial<UGUIVector2>;
  spacing?: Partial<UGUIVector2>;
  startCorner?: GridStartCorner;
  startAxis?: GridStartAxis;
  childAlignment?: UGUIAlignment;
  constraint?: GridConstraint;
  constraintCount?: number;
}

export interface UGUIContentSizeFitterSpec extends UGUIComponentSpecBase {
  type: 'ContentSizeFitter';
  horizontalFit?: FitMode;
  verticalFit?: FitMode;
}

export interface UGUIAspectRatioFitterSpec extends UGUIComponentSpecBase {
  type: 'AspectRatioFitter';
  aspectMode?: AspectRatioMode;
  aspectRatio?: number;
}

export type UGUIComponentSpec =
  | UGUICanvasSpec
  | UGUICanvasScalerSpec
  | UGUIGraphicRaycasterSpec
  | UGUICanvasGroupSpec
  | UGUIImageSpec
  | UGUIRawImageSpec
  | UGUITextSpec
  | UGUIButtonSpec
  | UGUIToggleSpec
  | UGUIToggleGroupSpec
  | UGUISliderSpec
  | UGUIScrollbarSpec
  | UGUIScrollRectSpec
  | UGUIInputFieldSpec
  | UGUIDropdownSpec
  | UGUIMaskSpec
  | UGUIRectMask2DSpec
  | UGUIShadowSpec
  | UGUILayoutElementSpec
  | UGUIBoxLayoutGroupSpec
  | UGUIGridLayoutGroupSpec
  | UGUIContentSizeFitterSpec
  | UGUIAspectRatioFitterSpec;

export interface UGUINodeSpec {
  /** 节点名称（用于层级展示与路径查找） */
  name: string;
  /** 可选业务绑定键（如 'startBtn'），重命名节点不影响代码查找 */
  key?: string;
  active?: boolean;
  rect?: UGUIRectSpec;
  components?: UGUIComponentSpec[];
  children?: UGUINodeSpec[];
}

export interface UGUIPrefabDoc {
  format: typeof UGUI_CONFIG_FORMAT;
  version: number;
  designResolution?: { width: number; height: number };
  root: UGUINodeSpec;
}

/** 实例化后的 UGUI 界面句柄：提供按 key/路径/名称查找节点与组件的能力 */
export interface UGUIPrefabInstance {
  readonly root: UGUIObject;
  readonly byKey: ReadonlyMap<string, UGUIObject>;
  /** 按 key、相对路径（如 'Header/Title'）或节点名查找 */
  find(pathOrKeyOrName: string): UGUIObject | null;
  /** 同 find，但找不到时抛出明确错误 */
  require(pathOrKeyOrName: string): UGUIObject;
  getComponent<T extends UGUIComponent>(pathOrKeyOrName: string, type: UGUIComponentCtor<T>): T | null;
  requireComponent<T extends UGUIComponent>(pathOrKeyOrName: string, type: UGUIComponentCtor<T>): T;
  dispose(): void;
}

export interface UGUILoadPrefabOptions {
  parent?: UGUIObject | null;
  /**
   * 配置文件加载失败时的可选兜底构造器。
   * 正常流程优先读取配置文件；仅在文件缺失或损坏时回退。
   */
  fallback?: () => UGUIObject | UGUIPrefabDoc | UGUINodeSpec;
}

// ---------------------------------------------------------------- 颜色工具

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

export function parseUGUIColor(spec: UGUIColorSpec | undefined, fallback: RGBA = { r: 255, g: 255, b: 255, a: 1 }): RGBA {
  if (!spec) return { ...fallback };
  if (typeof spec === 'object') {
    return {
      r: spec.r !== undefined ? clampByte(spec.r) : fallback.r,
      g: spec.g !== undefined ? clampByte(spec.g) : fallback.g,
      b: spec.b !== undefined ? clampByte(spec.b) : fallback.b,
      a: spec.a !== undefined ? clamp01(spec.a) : fallback.a,
    };
  }
  const s = spec.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return { r, g, b, a: clamp01(a) };
      }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return { r, g, b, a: clamp01(a) };
      }
    }
  }
  const rgbaMatch = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgbaMatch) {
    return {
      r: clampByte(Number(rgbaMatch[1])),
      g: clampByte(Number(rgbaMatch[2])),
      b: clampByte(Number(rgbaMatch[3])),
      a: rgbaMatch[4] !== undefined ? clamp01(Number(rgbaMatch[4])) : 1,
    };
  }
  return { ...fallback };
}

export function formatUGUIColor(color: RGBA): string {
  const hex2 = (v: number) => clampByte(v).toString(16).padStart(2, '0');
  const base = `#${hex2(color.r)}${hex2(color.g)}${hex2(color.b)}`;
  if (color.a >= 0.999) return base;
  return `${base}${hex2(color.a * 255)}`;
}

// ---------------------------------------------------------------- 校验与解析

export function isUGUIPrefabDoc(value: unknown): value is UGUIPrefabDoc {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const doc = value as Record<string, unknown>;
  if (doc.format !== UGUI_CONFIG_FORMAT) return false;
  if (!doc.root || typeof doc.root !== 'object' || Array.isArray(doc.root)) return false;
  return typeof (doc.root as Record<string, unknown>).name === 'string';
}

export function parseUGUIPrefab(input: string | unknown): UGUIPrefabDoc {
  const parsed = typeof input === 'string' ? JSON.parse(input) : input;
  if (!isUGUIPrefabDoc(parsed)) {
    throw new Error(
      `[HaoTS UGUI] 无效的界面配置文件：必须包含 format="${UGUI_CONFIG_FORMAT}" 与 root 节点`,
    );
  }
  return parsed;
}

// ---------------------------------------------------------------- 实例化

interface DeferredRef {
  resolve: (find: (ref: string) => UGUIObject | null) => void;
}

function applyRect(obj: UGUIObject, rect?: UGUIRectSpec): void {
  if (!rect) return;
  const t = obj.transform;
  if (rect.anchorMin) {
    if (rect.anchorMin.x !== undefined) t.anchorMin.x = rect.anchorMin.x;
    if (rect.anchorMin.y !== undefined) t.anchorMin.y = rect.anchorMin.y;
  }
  if (rect.anchorMax) {
    if (rect.anchorMax.x !== undefined) t.anchorMax.x = rect.anchorMax.x;
    if (rect.anchorMax.y !== undefined) t.anchorMax.y = rect.anchorMax.y;
  }
  if (rect.anchoredPosition) {
    if (rect.anchoredPosition.x !== undefined) t.anchoredPosition.x = rect.anchoredPosition.x;
    if (rect.anchoredPosition.y !== undefined) t.anchoredPosition.y = rect.anchoredPosition.y;
  }
  if (rect.sizeDelta) {
    if (rect.sizeDelta.x !== undefined) t.sizeDelta.x = rect.sizeDelta.x;
    if (rect.sizeDelta.y !== undefined) t.sizeDelta.y = rect.sizeDelta.y;
  }
  if (rect.pivot) {
    if (rect.pivot.x !== undefined) t.pivot.x = rect.pivot.x;
    if (rect.pivot.y !== undefined) t.pivot.y = rect.pivot.y;
  }
  if (rect.localRotation !== undefined && Number.isFinite(rect.localRotation)) t.localRotation = rect.localRotation;
  if (rect.localScale) {
    if (rect.localScale.x !== undefined) t.localScale.x = rect.localScale.x;
    if (rect.localScale.y !== undefined) t.localScale.y = rect.localScale.y;
  }
  t.version++;
}

function applyPadding(target: UGUIPadding, src?: Partial<UGUIPadding>): void {
  if (!src) return;
  if (src.left !== undefined) target.left = src.left;
  if (src.right !== undefined) target.right = src.right;
  if (src.top !== undefined) target.top = src.top;
  if (src.bottom !== undefined) target.bottom = src.bottom;
}

function attachComponent(obj: UGUIObject, spec: UGUIComponentSpec, refs: DeferredRef[]): void {
  let created: UGUIComponent | null = null;

  switch (spec.type) {
    case 'Canvas': {
      const c = new Canvas();
      if (spec.renderMode !== undefined) c.renderMode = spec.renderMode;
      if (spec.sortOrder !== undefined) c.sortOrder = spec.sortOrder;
      if (spec.overrideSorting !== undefined) c.overrideSorting = spec.overrideSorting;
      if (spec.planeDistance !== undefined) c.planeDistance = spec.planeDistance;
      if (spec.worldPosition) {
        if (spec.worldPosition.x !== undefined) c.worldPosition.x = spec.worldPosition.x;
        if (spec.worldPosition.y !== undefined) c.worldPosition.y = spec.worldPosition.y;
        if (spec.worldPosition.z !== undefined) c.worldPosition.z = spec.worldPosition.z;
      }
      if (spec.worldEuler) {
        if (spec.worldEuler.x !== undefined) c.worldEuler.x = spec.worldEuler.x;
        if (spec.worldEuler.y !== undefined) c.worldEuler.y = spec.worldEuler.y;
        if (spec.worldEuler.z !== undefined) c.worldEuler.z = spec.worldEuler.z;
      }
      if (spec.worldSize) {
        if (spec.worldSize.width !== undefined) c.worldSize.width = spec.worldSize.width;
        if (spec.worldSize.height !== undefined) c.worldSize.height = spec.worldSize.height;
      }
      if (spec.worldDepthTest !== undefined) c.worldDepthTest = spec.worldDepthTest;
      created = obj.addComponent(c);
      break;
    }
    case 'CanvasScaler': {
      const c = new CanvasScaler();
      if (spec.uiScaleMode !== undefined) c.uiScaleMode = spec.uiScaleMode;
      if (spec.referenceResolution) {
        c.referenceResolution = {
          width: spec.referenceResolution.width,
          height: spec.referenceResolution.height,
        };
      }
      if (spec.matchWidthOrHeight !== undefined) c.matchWidthOrHeight = spec.matchWidthOrHeight;
      if (spec.screenMatchMode !== undefined) c.screenMatchMode = spec.screenMatchMode;
      if (spec.scaleFactor !== undefined) c.scaleFactor = spec.scaleFactor;
      created = obj.addComponent(c);
      break;
    }
    case 'GraphicRaycaster': {
      const c = new GraphicRaycaster();
      if (spec.blockRaycasts !== undefined) c.blockRaycasts = spec.blockRaycasts;
      created = obj.addComponent(c);
      break;
    }
    case 'CanvasGroup': {
      const c = new CanvasGroup();
      if (spec.alpha !== undefined) c.alpha = spec.alpha;
      if (spec.interactable !== undefined) c.interactable = spec.interactable;
      if (spec.blocksRaycasts !== undefined) c.blocksRaycasts = spec.blocksRaycasts;
      if (spec.ignoreParentGroups !== undefined) c.ignoreParentGroups = spec.ignoreParentGroups;
      created = obj.addComponent(c);
      break;
    }
    case 'Image': {
      const c = new Image();
      if (spec.sprite !== undefined) c.sprite = spec.sprite;
      if (spec.color !== undefined) c.color = parseUGUIColor(spec.color);
      if (spec.imageType !== undefined) c.type = spec.imageType;
      if (spec.preserveAspect !== undefined) c.preserveAspect = spec.preserveAspect;
      if (spec.spriteBorder) {
        c.spriteBorder = {
          left: spec.spriteBorder.left ?? 0,
          top: spec.spriteBorder.top ?? 0,
          right: spec.spriteBorder.right ?? 0,
          bottom: spec.spriteBorder.bottom ?? 0,
        };
      }
      if (spec.fillMethod !== undefined) c.fillMethod = spec.fillMethod;
      if (spec.fillOrigin !== undefined) c.fillOrigin = spec.fillOrigin;
      if (spec.fillAmount !== undefined) c.fillAmount = spec.fillAmount;
      if (spec.raycastTarget !== undefined) c.raycastTarget = spec.raycastTarget;
      if (spec.material !== undefined) c.material = spec.material;
      created = obj.addComponent(c);
      break;
    }
    case 'RawImage': {
      const c = new RawImage();
      if (spec.texture !== undefined) c.texture = spec.texture;
      if (spec.color !== undefined) c.color = parseUGUIColor(spec.color);
      if (spec.uvRect) {
        c.uvRect = {
          x: spec.uvRect.x ?? 0,
          y: spec.uvRect.y ?? 0,
          width: spec.uvRect.width ?? 1,
          height: spec.uvRect.height ?? 1,
        };
      }
      if (spec.raycastTarget !== undefined) c.raycastTarget = spec.raycastTarget;
      if (spec.material !== undefined) c.material = spec.material;
      created = obj.addComponent(c);
      break;
    }
    case 'Text': {
      const c = new Text();
      if (spec.text !== undefined) c.text = spec.text;
      if (spec.fontSize !== undefined) c.fontSize = spec.fontSize;
      if (spec.color !== undefined) c.color = parseUGUIColor(spec.color);
      if (spec.alignment !== undefined) c.alignment = spec.alignment;
      if (spec.fontWeight !== undefined) c.fontWeight = spec.fontWeight;
      if (spec.font !== undefined) c.font = spec.font;
      if (spec.fontStyle !== undefined) c.fontStyle = spec.fontStyle;
      if (spec.supportRichText !== undefined) c.supportRichText = spec.supportRichText;
      if (spec.horizontalOverflow !== undefined) c.horizontalOverflow = spec.horizontalOverflow;
      if (spec.verticalOverflow !== undefined) c.verticalOverflow = spec.verticalOverflow;
      if (spec.lineSpacing !== undefined) c.lineSpacing = spec.lineSpacing;
      if (spec.outlineWidth !== undefined) c.outlineWidth = spec.outlineWidth;
      if (spec.outlineColor !== undefined) c.outlineColor = parseUGUIColor(spec.outlineColor, { r: 0, g: 0, b: 0, a: 1 });
      if (spec.bestFit !== undefined) c.bestFit = spec.bestFit;
      if (spec.bestFitMinFontSize !== undefined) c.bestFitMinFontSize = spec.bestFitMinFontSize;
      if (spec.bestFitMaxFontSize !== undefined) c.bestFitMaxFontSize = spec.bestFitMaxFontSize;
      if (spec.raycastTarget !== undefined) c.raycastTarget = spec.raycastTarget;
      if (spec.material !== undefined) c.material = spec.material;
      created = obj.addComponent(c);
      break;
    }
    case 'Button': {
      const c = new Button();
      if (spec.interactable !== undefined) c.interactable = spec.interactable;
      if (spec.transition !== undefined) c.transition = spec.transition;
      if (spec.spriteState) {
        c.spriteState = { ...c.spriteState, ...spec.spriteState };
      }
      created = obj.addComponent(c);
      if (spec.colors) {
        if (spec.colors.normalColor !== undefined) c.colors.normalColor = parseUGUIColor(spec.colors.normalColor);
        if (spec.colors.highlightedColor !== undefined) c.colors.highlightedColor = parseUGUIColor(spec.colors.highlightedColor);
        if (spec.colors.pressedColor !== undefined) c.colors.pressedColor = parseUGUIColor(spec.colors.pressedColor);
        if (spec.colors.selectedColor !== undefined) c.colors.selectedColor = parseUGUIColor(spec.colors.selectedColor);
        if (spec.colors.disabledColor !== undefined) c.colors.disabledColor = parseUGUIColor(spec.colors.disabledColor);
        if (spec.colors.fadeDuration !== undefined) c.colors.fadeDuration = spec.colors.fadeDuration;
      }
      break;
    }
    case 'Toggle': {
      const c = new Toggle();
      if (spec.isOn !== undefined) c.isOn = spec.isOn;
      if (spec.interactable !== undefined) c.interactable = spec.interactable;
      if (spec.transition !== undefined) c.transition = spec.transition;
      if (spec.toggleTransition !== undefined) c.toggleTransition = spec.toggleTransition;
      created = obj.addComponent(c);
      if (spec.graphicRef) {
        const ref = spec.graphicRef;
        refs.push({
          resolve: (find) => {
            const target = find(ref);
            const g = target?.components.find((comp): comp is Graphic => comp instanceof Graphic) ?? null;
            if (g) c.graphic = g;
          },
        });
      }
      break;
    }
    case 'ToggleGroup': {
      const c = new ToggleGroup();
      if (spec.allowSwitchOff !== undefined) c.allowSwitchOff = spec.allowSwitchOff;
      created = obj.addComponent(c);
      break;
    }
    case 'Slider': {
      const c = new Slider();
      if (spec.minValue !== undefined) c.minValue = spec.minValue;
      if (spec.maxValue !== undefined) c.maxValue = spec.maxValue;
      if (spec.wholeNumbers !== undefined) c.wholeNumbers = spec.wholeNumbers;
      if (spec.direction !== undefined) c.direction = spec.direction;
      if (spec.interactable !== undefined) c.interactable = spec.interactable;
      if (spec.value !== undefined) c.setValueWithoutNotify(spec.value);
      created = obj.addComponent(c);
      if (spec.fillRectRef || spec.handleRectRef) {
        const fillRef = spec.fillRectRef;
        const handleRef = spec.handleRectRef;
        const val = spec.value;
        refs.push({
          resolve: (find) => {
            if (fillRef) c.fillRect = find(fillRef);
            if (handleRef) c.handleRect = find(handleRef);
            if (val !== undefined) c.setValueWithoutNotify(val);
          },
        });
      }
      break;
    }
    case 'Scrollbar': {
      const c = new Scrollbar();
      if (spec.size !== undefined) c.size = spec.size;
      if (spec.numberOfSteps !== undefined) c.numberOfSteps = spec.numberOfSteps;
      if (spec.direction !== undefined) c.direction = spec.direction;
      if (spec.interactable !== undefined) c.interactable = spec.interactable;
      if (spec.value !== undefined) c.setValueWithoutNotify(spec.value);
      created = obj.addComponent(c);
      if (spec.handleRectRef) {
        const handleRef = spec.handleRectRef;
        const val = spec.value;
        refs.push({
          resolve: (find) => {
            c.handleRect = find(handleRef);
            if (val !== undefined) c.setValueWithoutNotify(val);
          },
        });
      }
      break;
    }
    case 'ScrollRect': {
      const c = new ScrollRect();
      if (spec.horizontal !== undefined) c.horizontal = spec.horizontal;
      if (spec.vertical !== undefined) c.vertical = spec.vertical;
      if (spec.movementType !== undefined) c.movementType = spec.movementType;
      if (spec.elasticity !== undefined) c.elasticity = spec.elasticity;
      if (spec.inertia !== undefined) c.inertia = spec.inertia;
      if (spec.decelerationRate !== undefined) c.decelerationRate = spec.decelerationRate;
      if (spec.scrollSensitivity !== undefined) c.scrollSensitivity = spec.scrollSensitivity;
      created = obj.addComponent(c);
      if (spec.contentRef || spec.viewportRef) {
        const contentRef = spec.contentRef;
        const viewportRef = spec.viewportRef;
        refs.push({
          resolve: (find) => {
            if (contentRef) c.content = find(contentRef);
            if (viewportRef) c.viewport = find(viewportRef);
          },
        });
      }
      break;
    }
    case 'InputField': {
      const c = new InputField();
      if (spec.text !== undefined) c.text = spec.text;
      if (spec.characterLimit !== undefined) c.characterLimit = spec.characterLimit;
      if (spec.contentType !== undefined) c.contentType = spec.contentType;
      if (spec.lineType !== undefined) c.lineType = spec.lineType;
      if (spec.readOnly !== undefined) c.readOnly = spec.readOnly;
      if (spec.interactable !== undefined) c.interactable = spec.interactable;
      created = obj.addComponent(c);
      if (spec.textComponentRef || spec.placeholderRef) {
        const textRef = spec.textComponentRef;
        const placeholderRef = spec.placeholderRef;
        refs.push({
          resolve: (find) => {
            if (textRef) {
              const t = find(textRef)?.getComponent(Text) ?? null;
              if (t) c.textComponent = t;
            }
            if (placeholderRef) {
              const g = find(placeholderRef)?.components.find((comp): comp is Graphic => comp instanceof Graphic) ?? null;
              if (g) c.placeholder = g;
            }
            c.setTextWithoutNotify(c.text);
          },
        });
      }
      break;
    }
    case 'Dropdown': {
      const c = new Dropdown();
      if (spec.options) c.options = [...spec.options];
      if (spec.interactable !== undefined) c.interactable = spec.interactable;
      if (spec.optionHeight !== undefined) c.optionHeight = spec.optionHeight;
      if (spec.maxPopupHeight !== undefined) c.maxPopupHeight = spec.maxPopupHeight;
      if (spec.optionFontSize !== undefined) c.optionFontSize = spec.optionFontSize;
      if (spec.value !== undefined) c.setValueWithoutNotify(spec.value);
      created = obj.addComponent(c);
      if (spec.labelRef) {
        const labelRef = spec.labelRef;
        refs.push({
          resolve: (find) => {
            c.label = find(labelRef)?.getComponent(Text) ?? null;
          },
        });
      }
      break;
    }
    case 'Mask': {
      const c = new Mask();
      if (spec.showMaskGraphic !== undefined) c.showMaskGraphic = spec.showMaskGraphic;
      created = obj.addComponent(c);
      break;
    }
    case 'RectMask2D': {
      created = obj.addComponent(new RectMask2D());
      break;
    }
    case 'Shadow': {
      const c = new Shadow();
      if (spec.effectColor !== undefined) c.effectColor = parseUGUIColor(spec.effectColor, { r: 0, g: 0, b: 0, a: 0.5 });
      if (spec.effectDistance) {
        if (spec.effectDistance.x !== undefined) c.effectDistance.x = spec.effectDistance.x;
        if (spec.effectDistance.y !== undefined) c.effectDistance.y = spec.effectDistance.y;
      }
      if (spec.useGraphicAlpha !== undefined) c.useGraphicAlpha = spec.useGraphicAlpha;
      created = obj.addComponent(c);
      break;
    }
    case 'Outline': {
      const c = new Outline();
      if (spec.effectColor !== undefined) c.effectColor = parseUGUIColor(spec.effectColor, { r: 0, g: 0, b: 0, a: 0.5 });
      if (spec.effectDistance) {
        if (spec.effectDistance.x !== undefined) c.effectDistance.x = spec.effectDistance.x;
        if (spec.effectDistance.y !== undefined) c.effectDistance.y = spec.effectDistance.y;
      }
      if (spec.useGraphicAlpha !== undefined) c.useGraphicAlpha = spec.useGraphicAlpha;
      created = obj.addComponent(c);
      break;
    }
    case 'LayoutElement': {
      const c = new LayoutElement();
      if (spec.ignoreLayout !== undefined) c.ignoreLayout = spec.ignoreLayout;
      if (spec.minWidth !== undefined) c.minWidth = spec.minWidth;
      if (spec.minHeight !== undefined) c.minHeight = spec.minHeight;
      if (spec.preferredWidth !== undefined) c.preferredWidth = spec.preferredWidth;
      if (spec.preferredHeight !== undefined) c.preferredHeight = spec.preferredHeight;
      if (spec.flexibleWidth !== undefined) c.flexibleWidth = spec.flexibleWidth;
      if (spec.flexibleHeight !== undefined) c.flexibleHeight = spec.flexibleHeight;
      if (spec.layoutPriority !== undefined) c.layoutPriority = spec.layoutPriority;
      created = obj.addComponent(c);
      break;
    }
    case 'HorizontalLayoutGroup':
    case 'VerticalLayoutGroup': {
      const c = spec.type === 'HorizontalLayoutGroup' ? new HorizontalLayoutGroup() : new VerticalLayoutGroup();
      applyPadding(c.padding, spec.padding);
      if (spec.spacing !== undefined) c.spacing = spec.spacing;
      if (spec.childAlignment !== undefined) c.childAlignment = spec.childAlignment;
      if (spec.childControlWidth !== undefined) c.childControlWidth = spec.childControlWidth;
      if (spec.childControlHeight !== undefined) c.childControlHeight = spec.childControlHeight;
      if (spec.childForceExpandWidth !== undefined) c.childForceExpandWidth = spec.childForceExpandWidth;
      if (spec.childForceExpandHeight !== undefined) c.childForceExpandHeight = spec.childForceExpandHeight;
      created = obj.addComponent(c);
      break;
    }
    case 'GridLayoutGroup': {
      const c = new GridLayoutGroup();
      applyPadding(c.padding, spec.padding);
      if (spec.cellSize) {
        const w = spec.cellSize.width ?? spec.cellSize.x;
        const h = spec.cellSize.height ?? spec.cellSize.y;
        if (w !== undefined) c.cellSize.width = w;
        if (h !== undefined) c.cellSize.height = h;
      }
      const sp = spec.cellSpacing ?? spec.spacing;
      if (sp) {
        if (sp.x !== undefined) c.cellSpacing.x = sp.x;
        if (sp.y !== undefined) c.cellSpacing.y = sp.y;
      }
      if (spec.startCorner !== undefined) c.startCorner = spec.startCorner;
      if (spec.startAxis !== undefined) c.startAxis = spec.startAxis;
      if (spec.childAlignment !== undefined) c.childAlignment = spec.childAlignment;
      if (spec.constraint !== undefined) c.constraint = spec.constraint;
      if (spec.constraintCount !== undefined) c.constraintCount = spec.constraintCount;
      created = obj.addComponent(c);
      break;
    }
    case 'ContentSizeFitter': {
      const c = new ContentSizeFitter();
      if (spec.horizontalFit !== undefined) c.horizontalFit = spec.horizontalFit;
      if (spec.verticalFit !== undefined) c.verticalFit = spec.verticalFit;
      created = obj.addComponent(c);
      break;
    }
    case 'AspectRatioFitter': {
      const c = new AspectRatioFitter();
      if (spec.aspectMode !== undefined) c.aspectMode = spec.aspectMode;
      if (spec.aspectRatio !== undefined) c.aspectRatio = spec.aspectRatio;
      created = obj.addComponent(c);
      break;
    }
  }

  if (created && spec.enabled !== undefined) {
    created.enabled = spec.enabled;
  }
}

function findInSubtreeByPath(root: UGUIObject, path: string): UGUIObject | null {
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0) return root;
  let current: UGUIObject | null = root;
  const start = parts[0] === root.name && parts.length > 1 ? 1 : 0;
  for (let i = start; i < parts.length; i++) {
    const seg = parts[i];
    const next: UGUIObject | undefined = current.children.find((child) => child.name === seg);
    if (!next) return null;
    current = next;
  }
  return current;
}

function findInSubtreeByName(root: UGUIObject, name: string): UGUIObject | null {
  if (root.name === name) return root;
  for (const child of root.children) {
    const hit = findInSubtreeByName(child, name);
    if (hit) return hit;
  }
  return null;
}

function createInstanceHandle(root: UGUIObject, byKey: Map<string, UGUIObject>): UGUIPrefabInstance {
  const find = (pathOrKeyOrName: string): UGUIObject | null => {
    if (!pathOrKeyOrName) return root;
    const keyed = byKey.get(pathOrKeyOrName);
    if (keyed) return keyed;
    if (pathOrKeyOrName.includes('/')) {
      return findInSubtreeByPath(root, pathOrKeyOrName);
    }
    return findInSubtreeByName(root, pathOrKeyOrName);
  };

  const requireObj = (pathOrKeyOrName: string): UGUIObject => {
    const hit = find(pathOrKeyOrName);
    if (!hit) {
      throw new Error(`[HaoTS UGUI] 在界面 "${root.name}" 中找不到节点 "${pathOrKeyOrName}"`);
    }
    return hit;
  };

  return {
    root,
    byKey,
    find,
    require: requireObj,
    getComponent<T extends UGUIComponent>(pathOrKeyOrName: string, type: UGUIComponentCtor<T>): T | null {
      return find(pathOrKeyOrName)?.getComponent(type) ?? null;
    },
    requireComponent<T extends UGUIComponent>(pathOrKeyOrName: string, type: UGUIComponentCtor<T>): T {
      const obj = requireObj(pathOrKeyOrName);
      const comp = obj.getComponent(type);
      if (!comp) {
        throw new Error(
          `[HaoTS UGUI] 节点 "${obj.name}"（查找键 "${pathOrKeyOrName}"）缺少所需组件 ${type.name}`,
        );
      }
      return comp;
    },
    dispose(): void {
      root.destroy();
    },
  };
}

/** 根据 UGUI 配置文档（或节点配置）在 UGUIRoot 中实例化整棵 UI 树 */
export function buildUGUIFromConfig(
  ugui: UGUIRoot,
  input: UGUIPrefabDoc | UGUINodeSpec,
  parent: UGUIObject | null = null,
): UGUIPrefabInstance {
  const rootSpec: UGUINodeSpec = isUGUIPrefabDoc(input) ? input.root : input;
  const byKey = new Map<string, UGUIObject>();
  const deferredRefs: DeferredRef[] = [];

  const buildNode = (spec: UGUINodeSpec, nodeParent: UGUIObject | null): UGUIObject => {
    const obj = ugui.create(spec.name, nodeParent);
    if (spec.key) byKey.set(spec.key, obj);
    applyRect(obj, spec.rect);
    if (spec.active === false) obj.setActive(false);

    if (spec.components) {
      for (const compSpec of spec.components) {
        attachComponent(obj, compSpec, deferredRefs);
      }
    }
    if (spec.children) {
      for (const childSpec of spec.children) {
        buildNode(childSpec, obj);
      }
    }
    return obj;
  };

  const root = buildNode(rootSpec, parent);
  const handle = createInstanceHandle(root, byKey);
  for (const deferred of deferredRefs) {
    deferred.resolve(handle.find);
  }
  return handle;
}

/**
 * 优先从 `res://...` 配置文件加载并实例化 UGUI 界面。
 *
 * 游戏代码应优先通过此接口加载界面配置，再用返回的 `UGUIPrefabInstance`
 * 查找节点并绑定交互事件与动态数据更新。
 */
export async function loadUGUIPrefab(
  ugui: UGUIRoot,
  assets: IAssetManager,
  path: string,
  options: UGUILoadPrefabOptions = {},
): Promise<UGUIPrefabInstance> {
  const parent = options.parent ?? null;
  try {
    let raw: unknown;
    if (typeof assets.loadJson === 'function') {
      raw = await assets.loadJson(path);
    } else if (typeof assets.loadText === 'function') {
      raw = JSON.parse(await assets.loadText(path));
    } else {
      throw new Error(`[HaoTS UGUI] 当前资产管理器未实现 loadJson/loadText，无法加载 "${path}"`);
    }
    const doc = parseUGUIPrefab(raw);
    return buildUGUIFromConfig(ugui, doc, parent);
  } catch (error) {
    if (options.fallback) {
      console.warn(`[HaoTS UGUI] 加载界面配置 "${path}" 失败，使用 fallback：`, error);
      const fb = options.fallback();
      if (fb instanceof UGUIObject) {
        if (parent && fb.parent !== parent) fb.setParent(parent);
        return createInstanceHandle(fb, new Map());
      }
      return buildUGUIFromConfig(ugui, fb, parent);
    }
    throw error;
  }
}

// ---------------------------------------------------------------- 序列化（运行树 → JSON 配置）

function relativePath(root: UGUIObject, target: UGUIObject | null): string | undefined {
  if (!target) return undefined;
  if (target === root) return root.name;
  const parts: string[] = [];
  let cur: UGUIObject | null = target;
  while (cur && cur !== root) {
    parts.unshift(cur.name);
    cur = cur.parent;
  }
  return cur === root ? parts.join('/') : target.name;
}

function serializeComponent(comp: UGUIComponent, root: UGUIObject): UGUIComponentSpec | null {
  const base = comp.enabled ? {} : { enabled: false };

  if (comp instanceof Canvas) {
    const isWorld = comp.renderMode === 'WorldSpace';
    return {
      type: 'Canvas',
      ...base,
      renderMode: comp.renderMode,
      sortOrder: comp.sortOrder,
      ...(comp.overrideSorting ? { overrideSorting: true } : {}),
      ...(comp.planeDistance !== 100 ? { planeDistance: comp.planeDistance } : {}),
      ...(isWorld
        ? {
            worldPosition: { ...comp.worldPosition },
            worldEuler: { ...comp.worldEuler },
            worldSize: { ...comp.worldSize },
            ...(comp.worldDepthTest ? { worldDepthTest: true } : {}),
          }
        : {}),
    };
  }
  if (comp instanceof CanvasScaler) {
    return {
      type: 'CanvasScaler',
      ...base,
      uiScaleMode: comp.uiScaleMode,
      referenceResolution: { ...comp.referenceResolution },
      matchWidthOrHeight: comp.matchWidthOrHeight,
      screenMatchMode: comp.screenMatchMode,
      scaleFactor: comp.scaleFactor,
    };
  }
  if (comp instanceof GraphicRaycaster) {
    return { type: 'GraphicRaycaster', ...base, blockRaycasts: comp.blockRaycasts };
  }
  if (comp instanceof CanvasGroup) {
    return {
      type: 'CanvasGroup',
      ...base,
      alpha: comp.alpha,
      interactable: comp.interactable,
      blocksRaycasts: comp.blocksRaycasts,
      ignoreParentGroups: comp.ignoreParentGroups,
    };
  }
  if (comp instanceof Image) {
    return {
      type: 'Image',
      ...base,
      ...(comp.sprite ? { sprite: comp.sprite } : {}),
      color: formatUGUIColor(comp.color),
      ...(comp.type !== 'Simple' ? { imageType: comp.type } : {}),
      ...(comp.preserveAspect ? { preserveAspect: true } : {}),
      ...(comp.fillAmount !== 1 ? { fillAmount: comp.fillAmount, fillMethod: comp.fillMethod, fillOrigin: comp.fillOrigin } : {}),
      ...(!comp.raycastTarget ? { raycastTarget: false } : {}),
      ...(comp.material ? { material: comp.material } : {}),
    };
  }
  if (comp instanceof RawImage) {
    return {
      type: 'RawImage',
      ...base,
      ...(comp.texture ? { texture: comp.texture } : {}),
      color: formatUGUIColor(comp.color),
      uvRect: { ...comp.uvRect },
      ...(!comp.raycastTarget ? { raycastTarget: false } : {}),
      ...(comp.material ? { material: comp.material } : {}),
    };
  }
  if (comp instanceof Text) {
    return {
      type: 'Text',
      ...base,
      text: comp.text,
      fontSize: comp.fontSize,
      color: formatUGUIColor(comp.color),
      alignment: comp.alignment,
      ...(comp.fontWeight !== 'normal' ? { fontWeight: comp.fontWeight } : {}),
      ...(comp.font ? { font: comp.font } : {}),
      ...(comp.fontStyle !== 'Normal' ? { fontStyle: comp.fontStyle } : {}),
      ...(!comp.supportRichText ? { supportRichText: false } : {}),
      ...(comp.horizontalOverflow !== 'Wrap' ? { horizontalOverflow: comp.horizontalOverflow } : {}),
      ...(comp.verticalOverflow !== 'Truncate' ? { verticalOverflow: comp.verticalOverflow } : {}),
      ...(comp.lineSpacing !== 1 ? { lineSpacing: comp.lineSpacing } : {}),
      ...(comp.outlineWidth > 0 ? { outlineWidth: comp.outlineWidth, outlineColor: formatUGUIColor(comp.outlineColor) } : {}),
      ...(comp.bestFit ? { bestFit: true, bestFitMinFontSize: comp.bestFitMinFontSize, bestFitMaxFontSize: comp.bestFitMaxFontSize } : {}),
      ...(!comp.raycastTarget ? { raycastTarget: false } : {}),
    };
  }
  if (comp instanceof Button) {
    return {
      type: 'Button',
      ...base,
      interactable: comp.interactable,
      transition: comp.transition,
    };
  }
  if (comp instanceof Toggle) {
    return {
      type: 'Toggle',
      ...base,
      isOn: comp.isOn,
      interactable: comp.interactable,
      transition: comp.transition,
      toggleTransition: comp.toggleTransition,
      ...(comp.graphic?.element ? { graphicRef: relativePath(root, comp.graphic.element) } : {}),
    };
  }
  if (comp instanceof ToggleGroup) {
    return { type: 'ToggleGroup', ...base, allowSwitchOff: comp.allowSwitchOff };
  }
  if (comp instanceof Slider) {
    return {
      type: 'Slider',
      ...base,
      minValue: comp.minValue,
      maxValue: comp.maxValue,
      wholeNumbers: comp.wholeNumbers,
      value: comp.value,
      direction: comp.direction,
      interactable: comp.interactable,
      ...(comp.fillRect ? { fillRectRef: relativePath(root, comp.fillRect) } : {}),
      ...(comp.handleRect ? { handleRectRef: relativePath(root, comp.handleRect) } : {}),
    };
  }
  if (comp instanceof Scrollbar) {
    return {
      type: 'Scrollbar',
      ...base,
      value: comp.value,
      size: comp.size,
      numberOfSteps: comp.numberOfSteps,
      direction: comp.direction,
      interactable: comp.interactable,
      ...(comp.handleRect ? { handleRectRef: relativePath(root, comp.handleRect) } : {}),
    };
  }
  if (comp instanceof ScrollRect) {
    return {
      type: 'ScrollRect',
      ...base,
      horizontal: comp.horizontal,
      vertical: comp.vertical,
      movementType: comp.movementType,
      elasticity: comp.elasticity,
      inertia: comp.inertia,
      decelerationRate: comp.decelerationRate,
      scrollSensitivity: comp.scrollSensitivity,
      ...(comp.content ? { contentRef: relativePath(root, comp.content) } : {}),
      ...(comp.viewport ? { viewportRef: relativePath(root, comp.viewport) } : {}),
    };
  }
  if (comp instanceof InputField) {
    return {
      type: 'InputField',
      ...base,
      text: comp.text,
      characterLimit: comp.characterLimit,
      contentType: comp.contentType,
      lineType: comp.lineType,
      readOnly: comp.readOnly,
      interactable: comp.interactable,
      ...(comp.textComponent?.element ? { textComponentRef: relativePath(root, comp.textComponent.element) } : {}),
      ...(comp.placeholder?.element ? { placeholderRef: relativePath(root, comp.placeholder.element) } : {}),
    };
  }
  if (comp instanceof Dropdown) {
    return {
      type: 'Dropdown',
      ...base,
      options: [...comp.options],
      value: comp.value,
      interactable: comp.interactable,
      optionHeight: comp.optionHeight,
      maxPopupHeight: comp.maxPopupHeight,
      optionFontSize: comp.optionFontSize,
      ...(comp.label?.element ? { labelRef: relativePath(root, comp.label.element) } : {}),
    };
  }
  if (comp instanceof Mask) {
    return { type: 'Mask', ...base, showMaskGraphic: comp.showMaskGraphic };
  }
  if (comp instanceof RectMask2D) {
    return { type: 'RectMask2D', ...base };
  }
  if (comp instanceof Outline) {
    return {
      type: 'Outline',
      ...base,
      effectColor: formatUGUIColor(comp.effectColor),
      effectDistance: { ...comp.effectDistance },
      useGraphicAlpha: comp.useGraphicAlpha,
    };
  }
  if (comp instanceof Shadow) {
    return {
      type: 'Shadow',
      ...base,
      effectColor: formatUGUIColor(comp.effectColor),
      effectDistance: { ...comp.effectDistance },
      useGraphicAlpha: comp.useGraphicAlpha,
    };
  }
  if (comp instanceof LayoutElement) {
    return {
      type: 'LayoutElement',
      ...base,
      ignoreLayout: comp.ignoreLayout,
      minWidth: comp.minWidth,
      minHeight: comp.minHeight,
      preferredWidth: comp.preferredWidth,
      preferredHeight: comp.preferredHeight,
      flexibleWidth: comp.flexibleWidth,
      flexibleHeight: comp.flexibleHeight,
      layoutPriority: comp.layoutPriority,
    };
  }
  if (comp instanceof HorizontalLayoutGroup || comp instanceof VerticalLayoutGroup) {
    return {
      type: comp instanceof HorizontalLayoutGroup ? 'HorizontalLayoutGroup' : 'VerticalLayoutGroup',
      ...base,
      padding: { ...comp.padding },
      spacing: comp.spacing,
      childAlignment: comp.childAlignment,
      childControlWidth: comp.childControlWidth,
      childControlHeight: comp.childControlHeight,
      childForceExpandWidth: comp.childForceExpandWidth,
      childForceExpandHeight: comp.childForceExpandHeight,
    };
  }
  if (comp instanceof GridLayoutGroup) {
    return {
      type: 'GridLayoutGroup',
      ...base,
      padding: { ...comp.padding },
      cellSize: { ...comp.cellSize },
      cellSpacing: { ...comp.cellSpacing },
      startCorner: comp.startCorner,
      startAxis: comp.startAxis,
      childAlignment: comp.childAlignment,
      constraint: comp.constraint,
      constraintCount: comp.constraintCount,
    };
  }
  if (comp instanceof ContentSizeFitter) {
    return {
      type: 'ContentSizeFitter',
      ...base,
      horizontalFit: comp.horizontalFit,
      verticalFit: comp.verticalFit,
    };
  }
  if (comp instanceof AspectRatioFitter) {
    return {
      type: 'AspectRatioFitter',
      ...base,
      aspectMode: comp.aspectMode,
      aspectRatio: comp.aspectRatio,
    };
  }

  return null;
}

/** 将运行中的 UGUIObject 子树序列化为可持久化的 UGUIPrefabDoc */
export function serializeUGUI(
  root: UGUIObject,
  options: { designResolution?: { width: number; height: number } } = {},
): UGUIPrefabDoc {
  const serializeNode = (obj: UGUIObject): UGUINodeSpec => {
    const t = obj.transform;
    const node: UGUINodeSpec = {
      name: obj.name,
      ...(obj.activeSelf ? {} : { active: false }),
      rect: {
        anchorMin: { x: t.anchorMin.x, y: t.anchorMin.y },
        anchorMax: { x: t.anchorMax.x, y: t.anchorMax.y },
        anchoredPosition: { x: t.anchoredPosition.x, y: t.anchoredPosition.y },
        sizeDelta: { x: t.sizeDelta.x, y: t.sizeDelta.y },
        pivot: { x: t.pivot.x, y: t.pivot.y },
        ...(t.localRotation !== 0 ? { localRotation: t.localRotation } : {}),
        ...(t.localScale.x !== 1 || t.localScale.y !== 1
          ? { localScale: { x: t.localScale.x, y: t.localScale.y } }
          : {}),
      },
    };
    const components: UGUIComponentSpec[] = [];
    for (const comp of obj.components) {
      const spec = serializeComponent(comp, root);
      if (spec) components.push(spec);
    }
    if (components.length > 0) node.components = components;
    if (obj.children.length > 0) {
      node.children = obj.children.map((child) => serializeNode(child));
    }
    return node;
  };

  return {
    format: UGUI_CONFIG_FORMAT,
    version: UGUI_CONFIG_VERSION,
    designResolution: options.designResolution ?? { width: 1080, height: 1920 },
    root: serializeNode(root),
  };
}
