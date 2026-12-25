import type { RGBA } from '../tween/interpolate';

/** 二维点 / 向量（UI 坐标系：原点在左上角，x 向右、y 向下） */
export interface UGUIVector2 {
  x: number;
  y: number;
}

/** 矩形：x/y 为左上角，width/height 为尺寸 */
export interface UGUIRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 对齐（对应 Unity TextAnchor 九宫格） */
export type UGUIAlignment =
  | 'UpperLeft'
  | 'UpperCenter'
  | 'UpperRight'
  | 'MiddleLeft'
  | 'MiddleCenter'
  | 'MiddleRight'
  | 'LowerLeft'
  | 'LowerCenter'
  | 'LowerRight';

/** 字体样式（对齐 Unity FontStyle，枚举顺序一致） */
export type UGUIFontStyle = 'Normal' | 'Bold' | 'Italic' | 'BoldAndItalic';

/** 水平溢出（对齐 Unity HorizontalWrapMode）：Wrap 按宽度换行 / Overflow 不换行 */
export type UGUIHorizontalOverflow = 'Wrap' | 'Overflow';

/** 垂直溢出（对齐 Unity VerticalWrapMode）：Truncate 超出裁掉 / Overflow 不裁 */
export type UGUIVerticalOverflow = 'Truncate' | 'Overflow';

/** 叠加绘制效果参数（Shadow 一份、Outline 四份），后端按 x/y 偏移复制绘制 */
export interface UGUIEffectParams {
  x: number;
  y: number;
  color: RGBA;
}

/**
 * 文本描边（真描边通道，**不是**偏移复制）。
 *
 * 后端各用自己的最优实现：Web 端在光栅画布上 `strokeText`（同一字号度量，
 * 天然贴合字形），Unity 端走 TMP 的 SDF 材质（`_OutlineWidth / _OutlineColor`）。
 * 因此它不改变 advance 与行高，只向外扩张，不影响排版对齐。
 */
export interface UGUITextOutline {
  /** 向外扩张的宽度，UI 像素（笔宽 = 2 × width；0 或缺省 = 关闭） */
  width: number;
  /** 描边颜色（绝对值，语义同 Shadow/Outline 的 effectColor；不随主色变化） */
  color: RGBA;
}

/** Image 绘制类型（对齐 Unity Image.Type） */
export type UGUIImageType = 'Simple' | 'Sliced' | 'Tiled' | 'Filled';
/** 填充方向（对齐 Unity Image.FillMethod；Radial 只实现 360° 环形，覆盖血条/冷却场景） */
export type UGUIImageFillMethod = 'Horizontal' | 'Vertical' | 'Radial360';
/** 填充起点 */
export type UGUIImageFillOrigin = 'Left' | 'Right' | 'Bottom' | 'Top';
/** 九宫格边框（贴图像素，与 Unity Sprite.border 同义） */
export interface UGUIImageBorder {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * 渲染模式：
 * - Overlay：屏幕空间叠加（P0）；
 * - ScreenSpaceCamera：屏幕空间但由指定相机渲染（three 端用透视相机在
 *   planeDistance 处对准画布，fov 反推使画布恰好铺满视口；Unity 端原生）；
 * - WorldSpace：3D 世界中的面板（three 端按 world 摆放，可用 setWorldCamera
 *   注入游戏相机渲染；指针命中由 hitTestWorld 射线求交支持，Unity 端原生）。
 */
export const UGUIRenderMode = {
  Overlay: 'Overlay',
  ScreenSpaceCamera: 'ScreenSpaceCamera',
  WorldSpace: 'WorldSpace',
} as const;
export type UGUIRenderMode = (typeof UGUIRenderMode)[keyof typeof UGUIRenderMode];

/** 渲染节点类型：由元素上挂的组件推导（Canvas / Image / RawImage / Text / Mesh / 空容器） */
export type UGUIRenderNodeType = 'canvas' | 'image' | 'rawImage' | 'text' | 'mesh' | 'empty';

/** 自定义 UI Mesh 的顶点坐标空间 */
export type UGUIMeshCoordinateSpace = 'pixel' | 'normalized';

/**
 * 自定义 UI 网格数据（MeshGraphic 下发给渲染后端）。
 *
 * - positions: `[x0, y0, x1, y1, ...]`，原点在节点左上角，x 向右、y 向下；
 *   `coordinateSpace === 'normalized'` 时按 `(0..1, 0..1)` 映射到 `(0..rect.width, 0..rect.height)`。
 * - indices: `[i0, i1, i2, ...]`，三角形索引列表（3 的倍数）。
 * - uvs: 可选 `[u0, v0, u1, v1, ...]`，UV 原点左下（与 OpenGL / Three / Unity 一致）。
 * - colors: 可选 `[r0, g0, b0, a0, ...]`，0..1 归一化逐顶点 RGBA（与 Graphic.color 相乘）。
 */
export interface UGUIMeshData {
  positions: number[];
  indices: number[];
  uvs?: number[];
  colors?: number[];
  coordinateSpace?: UGUIMeshCoordinateSpace;
  /** 几何版本号：变更时递增，供 diff 与后端缓存快速判脏 */
  version: number;
}

/** WorldSpace 画布的 3D 摆放 */
export interface UGUICanvasWorldState {
  position: { x: number; y: number; z: number };
  /** 欧拉角（度） */
  rotation: { x: number; y: number; z: number };
  /** 世界尺寸；宽或高为 0 时不额外缩放（1 UI 单位 = 1 世界单位 × scaleFactor） */
  size: { width: number; height: number };
}

export interface UGUICanvasState {
  renderMode: UGUIRenderMode;
  scaleFactor: number;
  sortOrder: number;
  /** 嵌套画布脱离父排序、用 sortOrder 参与全局排序（对齐 Unity Canvas.overrideSorting） */
  overrideSorting?: boolean;
  /** ScreenSpaceCamera：相机到画布平面的距离（缺省 100） */
  planeDistance?: number;
  /** WorldSpace：画布的 3D 摆放 */
  world?: UGUICanvasWorldState;
  /** WorldSpace：是否参与 3D 场景深度测试（true = 可被 3D 物体遮挡；默认 false = 始终置顶叠加） */
  worldDepthTest?: boolean;
}

/**
 * 下发给渲染后端的完整节点快照。
 * 结构一次性创建时携带全量数据，之后每帧只发 diff。
 */
export interface UGUIRenderNode {
  id: number;
  parentId: number;
  type: UGUIRenderNodeType;
  rect: UGUIRect;
  /**
   * 节点 pivot（0..1，y 向下）：localScale 的缩放中心。
   * 布局 rect 恒为未缩放值，渲染端按 pivot × localScale 应用变换。
   */
  pivot?: UGUIVector2;
  /**
   * 局部缩放（围绕 pivot），默认 (1,1)。影响渲染与命中（子树级联缩放），
   * 不影响 rect —— 对应 Unity 的 Transform.localScale。
   */
  scale?: UGUIVector2;
  /** 围绕 pivot 顺时针旋转，单位为度。 */
  rotation?: number;
  /** activeInHierarchy：后端无需再沿父链计算 */
  active: boolean;
  /** UGUIRoot 分配的渲染顺序（越大越靠上），后端直接用于排序 */
  renderOrder: number;
  color?: RGBA;
  sprite?: string | null;
  /** false = 不绘制图形（Mask.showMaskGraphic=false），仍参与命中测试 */
  graphicVisible?: boolean;
  /** 材质预设名（three 端注册的预设 / Unity 端 Resources/UI/<name>），null = 恢复默认 */
  material?: string | null;
  /** RawImage 的贴图路径（非 sprite，不做九宫格/填充） */
  texture?: string | null;
  /** RawImage 的 UV 区域（Unity 约定：UV 空间，原点左下） */
  uvRect?: UGUIRect;
  /** Image 绘制类型，缺省 Simple */
  imageType?: UGUIImageType;
  preserveAspect?: boolean;
  spriteBorder?: UGUIImageBorder;
  fillMethod?: UGUIImageFillMethod;
  fillOrigin?: UGUIImageFillOrigin;
  fillAmount?: number;
  text?: string;
  fontSize?: number;
  alignment?: UGUIAlignment;
  /** 字体族（空 = 默认字体；Web 端是 CSS font-family，Unity 端优先按系统字体名加载） */
  font?: string;
  /** 字体样式（对齐 Unity FontStyle，枚举序号 0-3 可直接转 FontStyle） */
  fontStyle?: UGUIFontStyle;
  /** 是否解析富文本标签（对齐 Unity Text.supportRichText，默认 true） */
  supportRichText?: boolean;
  /** 水平溢出（对齐 Unity Text.horizontalOverflow，默认 Wrap） */
  horizontalOverflow?: UGUIHorizontalOverflow;
  /** 垂直溢出（对齐 Unity Text.verticalOverflow，默认 Truncate） */
  verticalOverflow?: UGUIVerticalOverflow;
  /** 文本描边（仅 text 节点；null/缺省 = 无描边） */
  textOutline?: UGUITextOutline | null;
  /** 自定义网格数据（仅 mesh 节点） */
  mesh?: UGUIMeshData | null;
  canvas?: UGUICanvasState;
  effects?: UGUIEffectParams[];
  /** 祖先链上 RectMask2D 的裁剪交集；null/缺省 = 不裁剪 */
  clipRect?: UGUIRect | null;
  /** 各级遮罩变换后的四角，按顺时针顺序排列，坐标为 Canvas 像素。 */
  clipQuads?: UGUIVector2[][] | null;
  /**
   * 裁剪来源标识（参与裁剪的 Mask / RectMask2D 元素 id 组合）。
   *
   * 后端用它作为材质缓存键：**同一裁剪源下的节点共享一份材质**，
   * 滚动时裁剪矩形平移只更新材质的裁剪平面，不会换材质 ——
   * 否则每次滚动都会因「裁剪平面变化」重新生成材质并打断合批。
   */
  clipKey?: string | null;
}

/** 指针事件数据（每个 pointerId 一条独立事件流） */
export interface UGUIPointerEventData {
  pointerId: number;
  /** 发起本次按下的鼠标键：0=左 1=右 2=中（触摸恒为 0；缺省按 0 处理） */
  button?: number;
  /** 当前位置（UI 视口坐标） */
  position: UGUIVector2;
  /** 按下时的位置 */
  pressPosition: UGUIVector2;
  /** 本帧相对上一帧的位置增量 */
  delta: UGUIVector2;
  /** 滚轮增量：y > 0 = 向下滚动（与 Web wheel 一致），仅 onScroll 有意义 */
  scrollDelta: UGUIVector2;
  /** 是否处于按下状态 */
  pressed: boolean;
  /** 是否在本帧抬起 */
  released: boolean;
}

/** 每帧属性 diff：只包含发生变化的字段 */
export interface UGUIPropertyDiff {
  rect?: UGUIRect;
  /** pivot 变化（localScale 的缩放中心随之移动） */
  pivot?: UGUIVector2;
  /** localScale 变化（渲染端围绕 pivot 应用） */
  scale?: UGUIVector2;
  /** 围绕 pivot 顺时针旋转，单位为度。 */
  rotation?: number;
  active?: boolean;
  renderOrder?: number;
  color?: RGBA;
  sprite?: string | null;
  graphicVisible?: boolean;
  material?: string | null;
  texture?: string | null;
  uvRect?: UGUIRect;
  imageType?: UGUIImageType;
  preserveAspect?: boolean;
  spriteBorder?: UGUIImageBorder;
  fillMethod?: UGUIImageFillMethod;
  fillOrigin?: UGUIImageFillOrigin;
  fillAmount?: number;
  text?: string;
  fontSize?: number;
  alignment?: UGUIAlignment;
  font?: string;
  fontStyle?: UGUIFontStyle;
  supportRichText?: boolean;
  horizontalOverflow?: UGUIHorizontalOverflow;
  verticalOverflow?: UGUIVerticalOverflow;
  /** null = 清除文本描边 */
  textOutline?: UGUITextOutline | null;
  /** 自定义网格数据变化 */
  mesh?: UGUIMeshData | null;
  canvas?: UGUICanvasState;
  effects?: UGUIEffectParams[];
  /** null = 清除裁剪 */
  clipRect?: UGUIRect | null;
  /** 各级遮罩变换后的四角，按顺时针顺序排列，坐标为 Canvas 像素。 */
  clipQuads?: UGUIVector2[][] | null;
  /** 裁剪来源变化（null = 不再裁剪）：后端据此选择/复用裁剪材质 */
  clipKey?: string | null;
}

/**
 * UGUI 渲染后端协议。
 *
 * core 负责：层级、布局、状态机，算出最终 rect / 颜色 / 文本；
 * 后端负责：把数值落到具体引擎（three 合批网格 / Unity RectTransform），
 * 渲染细节（合批、字体光栅化、材质）不进协议。
 */
export interface IUGUIRenderer {
  /** 创建节点（父节点一定先于子节点创建） */
  createNode(node: UGUIRenderNode): void;
  /** 层级或兄弟顺序变化（父节点一定已存在） */
  moveNode(id: number, parentId: number, siblingIndex: number): void;
  /** 属性 diff（只含变化字段） */
  updateNode(id: number, changes: UGUIPropertyDiff): void;
  removeNode(id: number): void;
  /** 每帧末批量提交（Unity 端可在此合并跨语言调用） */
  flush?(): void;
  /**
   * WorldSpace 3D 射线命中：把 UI 视口屏幕坐标投射到指定 WorldSpace 根画布的逻辑画布坐标，
   * 并返回相机到交点的距离（供 EventSystem 多面板按近者优先排序）。
   * allowOutside=true 时允许返回画布矩形外的平面交点（用于 3D 面板内拖拽 Slider / ScrollRect）。
   */
  hitTestWorldCanvas?(
    canvasNodeId: number,
    viewportX: number,
    viewportY: number,
    allowOutside?: boolean,
  ): { x: number; y: number; distance: number } | null;
  clear(): void;
  dispose(): void;
}

/** 空 UGUI 渲染器：无 UI 能力的后端 / 单测占位 */
export class NullUGUIRenderer implements IUGUIRenderer {
  createNode(): void {}
  moveNode(): void {}
  updateNode(): void {}
  removeNode(): void {}
  clear(): void {}
  dispose(): void {}
}
