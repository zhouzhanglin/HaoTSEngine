/**
 * @haots/core —— HaoTSGame 核心抽象层
 *
 * 硬性约束：本包不得依赖任何引擎（three / UnityEngine），也不得触碰 DOM。
 * 游戏代码只允许 import 这个包，这是"一份代码双端运行"的唯一前提。
 */

export { GameHttp, GameHttpError, HttpErrorCode, makeHttpResponse, setHttpTransport } from './http';
export type { HttpOptions, HttpProgress, HttpResponse, HttpTask, HttpTransport } from './http';
export { GameFiles, setGameFileStorage } from './files';
export type { GameFileStorage } from './files';

// 数学
export type { Vec3Like, QuatLike, Mat4Like } from './math/types';
export { Vec3 } from './math/vec3';
export { Quat } from './math/quat';
export type { EulerOrder } from './math/quat';
export { Mat4 } from './math/mat4';

// 基础
export { Emitter } from './events';
export type { Unsubscribe } from './events';
export { Lifecycle } from './lifecycle';
export type { EngineTime, UpdateCallback } from './lifecycle';
export { Transform } from './transform';
export type { ITransform } from './transform';
export { Component } from './component';
export type { IComponent } from './component';
export { Entity } from './entity';
export type { IEntity, EntityHooks, ComponentCtor } from './entity';
export { SceneBase, SceneScope } from './scene';
export type { EnvironmentOptions, IScene, ISceneScope, SceneCapabilities } from './scene';

// 子系统接口
export { KeyCode, InputState, isMousePointerId, mousePointerId } from './input';
export type {
  ICompositionState,
  IInput,
  IMouseState,
  IPointerState,
  IViewport,
  KeyCodeName,
  TextCaptureOptions,
} from './input';
export { RES_PREFIX, isValidResPath, assertResPath, stripExtension } from './assets';
export type {
  IAssetManager,
  AssetHandle,
  ModelHandle,
  TextureHandle,
  AudioHandle,
  AssetPreloadOptions,
  AssetPreloadProgress,
  AssetUnloadReport,
} from './assets';
export { NullPhysicsWorld, integrateCharacterVertical } from './physics';
export type {
  IPhysicsWorld,
  IPhysicsBody,
  ICharacterController,
  ShapeDesc,
  BodyOptions,
  BodyType,
  CharacterMoveResult,
  CharacterOptions,
  RaycastHit,
} from './physics';
export { NullAudio } from './audio';
export type { IAudio, PlayOptions } from './audio';
export { MemoryStorage, readJson, writeJson } from './storage';
export type { IStorage, StorageKind } from './storage';

// 引擎
export { EngineBase } from './engine';
export type { IEngine, EngineParts } from './engine';
export { bootGame } from './startup';
export type { GameStartupOptions, GameStartupProgress, GameStartupStage } from './startup';

// 内置组件
export { MeshRenderer } from './components/mesh';
export type {
  BlendingMode,
  CustomGeometry,
  MeshDesc,
  MeshInstances,
  PrimitiveType,
} from './components/mesh';
export { LineSet } from './components/line';
export type { LineDesc, LineTopology, ResolvedLineDesc } from './components/line';
export { Sprite } from './components/sprite';
export type { SpriteDesc } from './components/sprite';
export { TrailRenderer } from './components/trail';
export type { TrailDesc } from './components/trail';
export { ParticleSystem, PARTICLE_STRIDE } from './components/particle-system';
export type { ParticleDesc } from './components/particle-system';
export { Camera } from './components/camera';
export type { CameraDesc, CameraRenderTexture } from './components/camera';
export { Light, SHADOW_DISTANCE, SHADOW_MAP_SIZE } from './components/light';
export type { LightDesc, LightType } from './components/light';
export {
  DEFAULT_CULLING_MASK,
  UI_MODEL_PREVIEW_LAYER,
  UI_MODEL_PREVIEW_MASK,
} from './layers';
export {
  Animation,
  advanceClipTime,
  approachWeight,
  eventsCrossed,
  normalizeEvents,
} from './components/animation';
export type {
  AnimationClipEvent,
  AnimationDesc,
  AnimationEvents,
  AnimationLayer,
  ResolvedAnimationLayer,
} from './components/animation';
export { Hao2dAnimation } from './components/hao2d-animation';
export type {
  Hao2dAnimationDesc,
  Hao2dAnimationEvents,
  Hao2dPendingOp,
} from './components/hao2d-animation';

// 补间（DOTween 风格）
export {
  Ease,
  Tween,
  TweenBase,
  Sequence,
  ActionTween,
  TweenSystem,
  UIStyleTween,
  tweenTo,
  easeWith,
  evaluateEase,
  resolveEase,
  lerpValue,
  parseColor,
  formatColor,
} from './tween';
export type {
  EaseName,
  EaseParams,
  EaseFunction,
  TweenOptions,
  LoopType,
  TransformTarget,
  MoveOptions,
  JumpOptions,
  RotateOptions,
  ShakeOptions,
  PunchOptions,
  UIStyleState,
  UIColorOptions,
} from './tween';

// 声明式 UI
export { DESIGN_RESOLUTION } from './ui/design';
export { UIRoot, NullUIRenderer } from './ui/root';
export type { IUIRoot, IUIRenderer } from './ui/root';
export { panel, text, button, image } from './ui/types';
export type { UINode, UINodeType, UIStyle, UIStyleSource, UILength } from './ui/types';

// UGUI 复刻（P0：布局/状态机在 core，后端纯渲染）
export {
  AspectRatioFitter,
  Button,
  ButtonClickedEvent,
  Canvas,
  CanvasGroup,
  Dropdown,
  CanvasScaler,
  CanvasPhysicalUnit,
  CanvasScalerMode,
  CanvasScreenMatchMode,
  ContentSizeFitter,
  EventSystem,
  FallbackTextMeasurer,
  FloatEvent,
  Graphic,
  GraphicRaycaster,
  GridLayoutGroup,
  HorizontalLayoutGroup,
  Image,
  InputField,
  IntEvent,
  LayoutElement,
  LayoutGroup,
  LayoutRebuilder,
  LayoutUtility,
  Mask,
  MeshGraphic,
  Navigation,
  NullUGUIRenderer,
  RawImage,
  Outline,
  RectMask2D,
  RectTransform,
  Scrollbar,
  ScrollRect,
  Selectable,
  Shadow,
  Slider,
  Text,
  Toggle,
  ToggleEvent,
  ToggleGroup,
  UGUIComponent,
  UGUIObject,
  UGUIRenderMode,
  UGUIRoot,
  UGUI_CONFIG_FORMAT,
  UGUI_CONFIG_VERSION,
  buildUGUIFromConfig,
  formatUGUIColor,
  isUGUIPrefabDoc,
  loadUGUIPrefab,
  parseUGUIColor,
  parseUGUIPrefab,
  serializeUGUI,
  StringEvent,
  Vector2Event,
  VerticalLayoutGroup,
  canvasGroupAlpha,
  canvasGroupInteractable,
  canvasGroups,
  clipRectFor,
  collectLayoutRoots,
  containsPoint,
  defaultColorBlock,
  defaultSpriteState,
  findCanvas,
  fontBoldOf,
  fontItalicOf,
  hasPointerHandler,
  hiddenMaskGraphic,
  intersectRect,
  parseRichText,
  setSizeWithCurrentAnchors,
  stripRichTags,
} from './ugui';
export type {
  AspectRatioMode,
  ColorBlock,
  ControlDirection,
  FitMode,
  GridConstraint,
  GridStartAxis,
  GridStartCorner,
  HorizontalOverflow,
  IEffectProvider,
  ILayoutController,
  ILayoutElement,
  ILayoutGroup,
  ILayoutSelfController,
  InputFieldContentType,
  InputFieldLineType,
  IPointerEventComponent,
  ITextMeasurer,
  IUGUIRenderer,
  LayoutAxis,
  MeshGraphicInput,
  MeshPolygonOptions,
  MeshRegularPolygonOptions,
  MoveDirection,
  NavigationMode,
  RichTextRun,
  ScrollRectMovementType,
  ScrollbarDirection,
  SelectableState,
  SelectableTransition,
  SliderDirection,
  SpriteState,
  TextMeasureOptions,
  TextMeasureResult,
  UGUIAlignment,
  UGUIComponentCtor,
  UGUICanvasState,
  UGUIEffectParams,
  UGUIFontStyle,
  UGUIHorizontalOverflow,
  UGUIVerticalOverflow,
  UGUIImageBorder,
  UGUIImageFillMethod,
  UGUIImageFillOrigin,
  UGUIImageType,
  UGUIMeshCoordinateSpace,
  UGUIMeshData,
  UGUIPadding,
  UGUIPointerEventData,
  UGUIPointerEventName,
  UGUIPropertyDiff,
  UGUIRect,
  UGUIRenderNode,
  UGUIRenderNodeType,
  UGUIRootOptions,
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
  UGUIVector2,
  UGUIRaycastResult,
  VerticalOverflow,
} from './ugui';

export { getRuntimePlatform, setRuntimePlatform, normalizeOS } from './runtime-platform';
export type { RuntimePlatform, RuntimeKind, OperatingSystem } from './runtime-platform';
