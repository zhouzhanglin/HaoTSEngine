import * as THREE from 'three';
import { atlasImageUrl, type AtlasSpriteRect, type SpriteAtlasLike } from './sprite-atlas';
import { UiTextAtlas, type AtlasSlot } from './ui-atlas';
import { ensureFontFaces, loadHaoTSFonts } from './ui-dom';
import { getThreePlatform, loadTextureFromUrl, platformFontFamily } from './platform';
import type {
  ITextMeasurer,
  IUGUIRenderer,
  TextMeasureOptions,
  TextMeasureResult,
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
  UGUIMeshData,
  UGUIPropertyDiff,
  UGUIRect,
  UGUIRenderNode,
} from '@haots/core';
import { fontBoldOf, fontItalicOf, parseRichText } from '@haots/core';
import type { RichTextRun } from '@haots/core';

/** 与 core RGBA（0-255 + 0-1 alpha）同构的本地类型，避免把 tween 内部类型泄漏成公共 API */
interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** 浏览器端文本测量器（换行布局的测量基准，canvas measureText） */
export class CanvasTextMeasurer implements ITextMeasurer {
  private readonly context: CanvasRenderingContext2D | null;

  constructor() {
    // UGUI 不依赖 DomUIRenderer，这里自己保证 @font-face 已注册，
    // 否则 'HaoTS Sans' 会静默回落到系统字体（粗体变合成加粗，与 Unity 不一致）。
    // 微信小游戏没有 document：ensureFontFaces 直接 return，平台字体族是系统字体。
    ensureFontFaces();
    const canvas = getThreePlatform().createCanvas();
    this.context = canvas.getContext('2d');
  }

  measure(text: string, options: TextMeasureOptions): TextMeasureResult {
    return {
      width: this.measureWidth(text, options),
      height: options.fontSize * 1.2,
    };
  }

  measureWidth(text: string, options: TextMeasureOptions): number {
    if (!this.context) return 0;
    const italic = options.italic ? 'italic ' : '';
    const bold = options.fontWeight === 'bold' ? 'bold ' : '';
    this.context.font = `${italic}${bold}${options.fontSize}px ${options.font || platformFontFamily()}`;
    return this.context.measureText(text).width;
  }
}

export interface ThreeUGUIRendererOptions {
  /** sprite 加载器（engine 里接 ThreeAssets.loadTexture）；不传则 Image 只画纯色块 */
  loadTexture?: (path: string) => Promise<THREE.Texture>;
  /**
   * 释放由 `loadTexture` 加载的独立贴图引用计数（engine 里接 ThreeAssets.release）。
   * 卸载未使用的独立贴图及渲染器销毁时调用，与 `loadTexture` 严格 1:1 配对。
   */
  releaseTexture?: (path: string) => void;
  /**
   * 图集 / 九宫格元数据（atlas.json + slices.json）。
   * 给了就支持「打图集的碎图」（按子区域取 UV）与图集标注的九宫格；
   * 协议里显式给了 spriteBorder 时以协议为准。
   */
  spriteAtlas?: SpriteAtlasLike;
  /** 图集大图的加载器（默认 new THREE.TextureLoader()）；换 CDN / 预处理贴图时覆盖 */
  loadAtlasTexture?: (url: string) => Promise<THREE.Texture>;
  /**
   * UI 视口单位 → 屏幕像素的系数。
   * 与 DomUIRenderer 共存时传 `() => uiRenderer.uiScale`（输入坐标已被同一系数换算）。
   */
  screenScale?: () => number;
  /**
   * 单页文本图集尺寸（默认 2048）。低显存设备可以调小（每个页面 尺寸² × 4 字节）。
   * 放不下时会自动开下一页，最多 3 页。
   */
  textAtlasSize?: number;
}

/** 顶点色临时色（避免每个节点都 new 一个 THREE.Color） */
const scratchColor = new THREE.Color();

/**
 * Outline/Shadow 副本的排序偏移：略小于主图形，保证「副本垫底、主图形在上」，
 * 同时不会像以前的 -1 那样掉到所有元素下面（那样副本会被后续元素盖住）。
 */
const EFFECT_ORDER_OFFSET = 0.5;

/**
 * 完全透明（alpha 低于该值）的图形不提交渲染。
 * 容器常用透明的 Image 承接点击（raycastTarget），命中走 core 的矩形测试，
 * 与是否绘制无关 —— 跳过它只省 overdraw 与 draw call，不影响交互。
 */
const ALPHA_VISIBLE_CUTOFF = 0.004;

interface NodeRecord {
  id: number;
  parentId: number;
  type: UGUIRenderNode['type'];
  active: boolean;
  renderOrder: number;
  rect: UGUIRect;
  /** 节点 pivot（0..1，y 向下）：localScale 的缩放中心 */
  pivot: { x: number; y: number };
  /**
   * 局部缩放（围绕 pivot，core 的 RectTransform.localScale）。
   * 不进 mesh.scale —— mesh.scale 只承载 rect 尺寸；localScale 写在 object.scale 上，
   * three 的父子变换会把它级联到整个子树（对齐 Unity Transform.localScale），
   * object.position 在 updateHierarchy 里按 pivot 做缩放中心补偿。
   */
  localScale: { x: number; y: number };
  localRotation: number;
  clipQuads: Array<Array<{ x: number; y: number }>> | null;
  object: THREE.Object3D;
  mesh: THREE.Mesh | null;
  material: THREE.MeshBasicMaterial | null;
  geometry: THREE.BufferGeometry | null;
  canvasScale: number;
  /** 所属根画布 id（建节点 / 换父时缓存，避免脏标记路径反复向上遍历） */
  canvasRootId: number;
  /** 画布节点持有的完整 Canvas 状态（模式/相机距离/3D 摆放） */
  canvasState: UGUICanvasState | null;
  spritePath: string | null;
  /** 已应用的材质预设名（null = 默认材质） */
  materialName: string | null;
  /** RawImage 的 UV 区域（UI 协议字段，原点左下） */
  uvRect: UGUIRect;
  /**
   * 图集子图的 UV 窗口（归一化到整张大图，v0 为底、v1 为顶）；null = 用满整张纹理。
   * 命中图集时几何 UV 会从这个窗口里取，避免把整张图集画到一个格子里。
   */
  uvWindow: { u0: number; u1: number; v0: number; v1: number } | null;
  textKey: string | null;
  textState: TextState | null;
  ownedTexture: THREE.Texture | null;
  /**
   * 文本在共享图集里的区域（null = 用独立纹理）。
   * 首次光栅化进图集；同一段文本第二次变化说明它是动态文本（角度回显、
   * 状态栏之类），迁出图集改用独立纹理 —— 否则每帧重绘都要把整张 2048²
   * 图集重新上传，比省下的 draw call 更贵。
   */
  atlasSlot: AtlasSlot | null;
  /** 文本 / 图片落在哪一页图集（多页时材质不同，各自成批） */
  atlasPage: UiTextAtlas | null;
  /** 该文本被重绘的次数（用于识别动态文本） */
  textVersions: number;
  effectRecords: EffectRecord[];
  effectsKey: string | null;
  /** RectMask2D 的裁剪矩形（UI 坐标）；null = 不裁剪 */
  clipRect: UGUIRect | null;
  /** 裁剪来源标识（core 下发）：材质共享键的一部分，滚动时不变化 */
  clipKey: string;
  /** false = 不绘制图形（Mask.showMaskGraphic=false） */
  graphicVisible: boolean;
  /** 当前材质上生效的裁剪平面（数量变化时才重建） */
  clipPlanes: THREE.Plane[] | null;
  /** Image 绘制参数（Simple/Sliced/Tiled/Filled） */
  imageState: ImageState;
  /** 自定义网格数据（type === 'mesh' 时有效） */
  meshData: UGUIMeshData | null;
  /** MeshGraphic 的 sprite / texture 源路径（sprite 优先） */
  meshSpritePath: string | null;
  meshTexturePath: string | null;
  /** 几何重建缓存键，避免每帧重建 BufferGeometry */
  /** Image 几何缓存签名（数值比较，rect 每帧变化时不产生字符串） */
  imageSig: ImageSig | null;
  /** 贴图像素尺寸（Sliced/Tiled 换算 UV 用；未加载时为空） */
  textureSize: TextureSize | null;
  /**
   * 主图形颜色。走**顶点色**而不是 `material.color`，这样同贴图 / 同裁剪 /
   * 同预设的节点才能共用一份材质，才有机会被合批（见 `rebuildBatches`）。
   */
  color: RGBA;
  /** 当前主贴图（材质缓存 key 的一部分）；纯色占位时为 null */
  texture: THREE.Texture | null;
  /** 已加入的合批批次（null = 未合批） */
  batch: BatchRecord | null;
}

/** 一次合批：同一画布内、同材质、绘制序列相邻的一段节点 */
interface BatchRecord {
  key: string;
  /** 所属画布根 id（重建按画布粒度进行） */
  canvasRootId: number;
  parent: THREE.Object3D;
  material: THREE.MeshBasicMaterial;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  members: NodeRecord[];
  /**
   * 几何输入签名（成员 / 颜色 / UV / 到共同祖先的局部变换）。
   * 滚动时 content 平移、子节点局部不变 —— 签名相同就跳过重烘，
   * 避免每帧重新合并几何并上传 buffer。
   */
  geometryHash: number;
}

/** Image 绘制参数（与协议字段一一对应） */
interface ImageState {
  type: UGUIImageType;
  border: UGUIImageBorder;
  method: UGUIImageFillMethod;
  origin: UGUIImageFillOrigin;
  amount: number;
  preserveAspect: boolean;
}

interface TextureSize {
  width: number;
  height: number;
}

/** Shadow / Outline 的叠加绘制副本（同一贴图偏移 + 各自颜色） */
interface EffectRecord {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  geometry: THREE.BufferGeometry;
  x: number;
  y: number;
}

interface TextState {
  text: string;
  fontSize: number;
  alignment: UGUIAlignment;
  /** 字体族（空 = 项目字体 HaoTS Sans）；Web 端即 CSS font-family */
  font: string;
  fontStyle: UGUIFontStyle;
  /** 富文本开关（关闭时标签按字面渲染，与 Unity supportRichText=false 一致） */
  supportRichText: boolean;
  /** 水平溢出（对齐 Unity HorizontalWrapMode） */
  horizontalOverflow: UGUIHorizontalOverflow;
  /** 垂直溢出（对齐 Unity VerticalWrapMode） */
  verticalOverflow: UGUIVerticalOverflow;
  /** 文本描边宽度（UI 像素，0 = 关闭）：画布四周外扩该宽度并 strokeText */
  outlineWidth: number;
  /** 文本描边颜色（绝对值） */
  outlineColor: RGBA;
  width: number;
  height: number;
  canvasScale: number;
  screenScale: number;
  /** 光栅超采样系数（devicePixelRatio，上限 3）：画布尺寸 = width/height × dpr */
  dpr: number;
}

/**
 * 文本纹理的光栅超采样系数。
 *
 * 画布尺寸（width/height）按屏幕像素算，显示端又把 1 个屏幕像素放大成
 * devicePixelRatio 个物理像素（retina 2x），不超采样时字形按线性过滤放大 → 发糊。
 * 画布尺寸 × dpr 后纹理与物理像素 1:1 对齐；上限 3 防 4K 高分屏爆纹理内存。
 */
/**
 * 文本光栅化的超采样倍数 = **渲染缓冲倍数**（不是设备 dpr）。
 *
 * 纹理最终要和帧缓冲的物理像素 1:1 对齐：`screenScale` 把设计稿换算成屏幕像素，
 * 再乘渲染缓冲倍数就是物理像素。以前这里取设备 dpr，`retina: false`（缓冲 1x）
 * 时等于把字画成 3 倍大再缩小采样，又没开 mipmap —— 表现就是「字很糊」。
 * 用缓冲倍数后：1x 就是 1 纹理像素 : 1 屏幕像素（该粗就粗，但不再发虚），
 * 3x 时同样是 1:1。
 */
function textRasterScale(pixelRatio: number): number {
  return Math.min(Math.max(pixelRatio || 1, 1), 3);
}

/**
 * 画布 2D 是否真的支持 `bold`。
 *
 * 微信小游戏 iOS 上的原生 canvas 经常忽略 `font-weight`：`bold 40px sans-serif`
 * 画出来和常规一模一样（加粗按钮字形不变）。平台没显式声明时，
 * 用同一串文字量一下常规/加粗的宽度差 —— 没有差异就认为不支持，走合成粗体。
 */
let nativeBoldSupport: boolean | null = null;

function supportsNativeBold(): boolean {
  if (nativeBoldSupport !== null) return nativeBoldSupport;
  const platform = getThreePlatform();
  if (platform.supportsFontWeight !== undefined) {
    nativeBoldSupport = platform.supportsFontWeight;
    return nativeBoldSupport;
  }
  try {
    const context = platform.createCanvas().getContext('2d');
    if (!context) {
      nativeBoldSupport = true;
      return true;
    }
    const sample = '粗体 Bold 123';
    context.font = '40px sans-serif';
    const normal = context.measureText(sample).width;
    context.font = 'bold 40px sans-serif';
    const bold = context.measureText(sample).width;
    nativeBoldSupport = Math.abs(bold - normal) > 0.5;
  } catch {
    nativeBoldSupport = true;
  }
  return nativeBoldSupport;
}

/**
 * three 端 UGUI 渲染器：Overlay 模式的第二个渲染 pass。
 *
 * - core 下发的是**最终世界 rect**，这里只做「数值 → 三角形」；
 * - 材质 depthTest=false、transparent=true，主场景渲完后 clearDepth 再渲 UI；
 * - Image 的 sprite 异步加载（加载完成前先画纯色占位），Text 用 canvas 光栅化成贴图。
 */
export class ThreeUGUIRenderer implements IUGUIRenderer {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(0, 1, 0, -1, 0.1, 1000);
  /** ScreenSpaceCamera 模式的透视相机：fov 按画布高度与 planeDistance 反推 */
  private readonly perspCamera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
  /** WorldSpace 模式的外部相机（游戏主相机），由 setWorldCamera 注入 */
  private worldCamera: THREE.Camera | null = null;
  /** 未手动注入 worldCamera 时的默认 3D 相机来源（通常由引擎绑定为 () => scene.activeCamera） */
  private defaultWorldCamera: (() => THREE.Camera | null) | null = null;
  /** 3D 主场景根节点来源：供 worldDepthTest=true 的 WorldSpace 面板检测前方 3D 模型遮挡 */
  private worldScene: (() => THREE.Object3D | null) | null = null;
  private readonly records = new Map<number, NodeRecord>();
  private readonly textures = new Map<string, Promise<THREE.Texture>>();
  private readonly resolvedAtlasTextures = new Map<string, THREE.Texture>();
  /** 通过 options.loadTexture 加载的独立贴图（排除 rt://），供 unloadUnusedTextures 与 dispose 归还引用计数 */
  private readonly resolvedStandaloneTextures = new Map<string, THREE.Texture>();
  private disposed = false;
  /**
   * 文本 / 纯色共用的动态图集（材质与 draw call 的大头都在这）。
   * 惰性创建：没有 2D canvas 上下文的环境（SSR / jsdom 单测）自动降级为
   * 「文本各自一张纹理」的旧路径，不影响布局与渲染流程。
   */
  /** 文本图集分页：第一页满了自动开下一页（最多 `maxTextAtlasPages` 页） */
  private readonly textAtlasPages: UiTextAtlas[] = [];
  private textAtlasTried = false;
  /** 最多几页：每页 2048² RGBA ≈ 16MB 显存，默认 3 页上限 */
  private readonly maxTextAtlasPages = 3;
  /**
   * sprite 路径 → 图集区域（null = 该图不适合进图集，走独立纹理）。
   * 打图集后 sprite 与文本/纯色共用一份材质，能一起合批。
   */
  /**
   * 需要重算**全部**节点可见性。
   *
   * 可见性只在节点自身的 rect/clip 变化时重算；但「画布矩形」这种全局边界是在首帧
   * 之前/之后才建立的 —— 早期创建的节点（比如页面第一行文字、FPS 文本）会一直停在
   * 「不可见」，之后再没有任何 diff 触发它，于是永远不显示。
   * 这里在首帧与画布 rect 变化时做一次全量重算兜底。
   */
  private cullSweepPending = true;
  /** 已渲染帧数（前几帧额外做可见性重算） */
  private frameIndex = 0;

  /**
   * 剔除冗余（设计稿像素）：可见范围向外扩这么多再判定。
   *
   * 没有冗余时，边界上的节点会因浮点误差 / 布局时序（rect 还没算好、刚好压线）
   * 被判成屏幕外，然后一直隐藏到下次位置变化 —— 表现就是「首帧没有、滚动后才出现」。
   * 扩一圈后，进出屏幕都有一点缓冲，观感与「预加载一屏」一致。
   */
  private readonly cullMargin = 96;

  private readonly spriteSlots = new Map<
    string,
    { page: UiTextAtlas; slot: AtlasSlot } | null
  >();
  /** 结构性变化（节点增删 / 换父 / 画布模式）：整树重算位置 */
  private hierarchyAllDirty = false;
  private worldClipDirty = false;
  /**
   * 只有这些画布的节点需要重算位置。
   *
   * 对应 Unity `CanvasUpdateRegistry` 语义：静止 Canvas 完全不参与位置重算，
   * 一个图标在动不会让另一层（HUD / 弹窗）跟着扫一遍。
   */
  private readonly hierarchyDirtyCanvases = new Set<number>();
  /** 画布 → 该画布下的节点 id（脏标记时只遍历脏画布的节点） */
  private readonly canvasMembers = new Map<number, Set<number>>();

  /**
   * 画布 pass 缓存。
   *
   * 之前每帧都重建：遍历全部记录找画布根 + 对每个根递归扫全表找子节点（O(N²)），
   * 1200 节点的页面每帧就是百万级比较。现在只在结构/画布归属变化时重建。
   */
  private cachedPasses: Array<{ root: NodeRecord | null; subtree: NodeRecord[] }> | null = null;
  /** 重建次数（性能回归用） */
  private canvasPassRebuilds = 0;

  private invalidateCanvasPasses(): void {
    this.cachedPasses = null;
  }

  /** 有没有待重算的位置（整树或某些画布） */
  private get hierarchyDirty(): boolean {
    return this.hierarchyAllDirty || this.hierarchyDirtyCanvases.size > 0;
  }

  /** 位置脏标记：不给 canvasId = 整树；给了 = 只算该画布 */
  private markHierarchyDirty(canvasId?: number): void {
    if (canvasId === undefined || canvasId < 0) {
      this.hierarchyAllDirty = true;
      this.hierarchyDirtyCanvases.clear();
      return;
    }
    if (this.hierarchyAllDirty) return;
    this.hierarchyDirtyCanvases.add(canvasId);
  }
  /** HaoTS 字体加载完成后递增：纳入光栅缓存 key，全部文本自动用真字体重烘 */
  private fontEpoch = 0;
  /**
   * 主图形材质缓存：key = 贴图 + 裁剪平面 + 材质预设。
   * 颜色 / 透明度全部走顶点色，所以同图集的一堆 Image 能共用一份 material
   * （状态切换变少，也是合批的前提）。
   */
  private readonly materials = new Map<string, THREE.MeshBasicMaterial>();
  /** 当前帧生效的合批，键为「画布 + 父对象 + 材质」 */
  private readonly batches = new Map<string, BatchRecord>();
  /**
   * 批次**分段结构**需要重算（节点增删 / renderOrder / active / 材质变化）。
   * 对应 Unity 的 Canvas rebuild 边界：结构变化只重建脏画布的批次。
   */
  private batchLayoutDirty = true;
  /** 分段重算范围（画布根 id）；为空表示全部画布 */
  private readonly batchLayoutCanvases = new Set<number>();
  /** 只需要重烘顶点数据的节点 id（颜色 / rect / 变换 / 几何变化，不改分段） */
  private readonly batchGeometryDirty = new Set<number>();
  /** 整棵树变换都变了（updateHierarchy）：所有批次都要重烘顶点 */
  private batchGeometryAllDirty = false;
  /** 按画布的顶点重烘（静止画布的批次连哈希都不算） */
  private readonly batchGeometryAllDirtyCanvases = new Set<number>();

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly options: ThreeUGUIRendererOptions = {},
  ) {
    this.camera.position.set(0, 0, 100);
    // @font-face 声明后字体是异步加载的；首帧文字若用回退字体烘进纹理，
    // 缓存 key 不变就永远不重画。字体就绪后 bump epoch 强制全部重烘。
    loadHaoTSFonts(() => {
      this.fontEpoch += 1;
    });
  }

  /** WorldSpace 模式渲染用的相机（游戏主相机）；未注入时回落 defaultWorldCamera 或正交相机 */
  setWorldCamera(camera: THREE.Camera | null): void {
    this.worldCamera = camera;
  }

  /** 引擎层绑定默认 3D 主相机提供者：用户未手动调用 setWorldCamera 时自动生效 */
  setDefaultWorldCamera(getter: (() => THREE.Camera | null) | null): void {
    this.defaultWorldCamera = getter;
  }

  /** 引擎层绑定 3D 场景根：worldDepthTest=true 时用于射线检测前方不透明模型遮挡 */
  setWorldScene(getter: (() => THREE.Object3D | null) | null): void {
    this.worldScene = getter;
  }

  private resolveWorldCamera(): THREE.Camera | null {
    return this.worldCamera ?? this.defaultWorldCamera?.() ?? null;
  }

  private screenScale(): number {
    const value = this.options.screenScale?.() ?? 1;
    return Number.isFinite(value) && value > 0 ? value : 1;
  }

  createNode(node: UGUIRenderNode): void {
    if (this.records.has(node.id)) return;

    const object = new THREE.Object3D();
    object.name = `ugui-${node.id}`;
    object.renderOrder = node.renderOrder;
    object.visible = node.active;

    let mesh: THREE.Mesh | null = null;
    let geometry: THREE.BufferGeometry | null = null;

    if (node.type === 'image' || node.type === 'text' || node.type === 'rawImage') {
      geometry = new THREE.PlaneGeometry(1, 1);
    } else if (node.type === 'mesh') {
      geometry = new THREE.BufferGeometry();
    }

    const record: NodeRecord = {
      id: node.id,
      parentId: node.parentId,
      type: node.type,
      active: node.active,
      renderOrder: node.renderOrder,
      rect: { ...node.rect },
      pivot: node.pivot ? { ...node.pivot } : { x: 0.5, y: 0.5 },
      localScale: node.scale ? { ...node.scale } : { x: 1, y: 1 },
      localRotation: node.rotation ?? 0,
      clipQuads: null,
      object,
      mesh,
      material: null,
      geometry,
      canvasScale: node.canvas?.scaleFactor ?? this.canvasScaleOf(node.parentId),
      canvasRootId: -1,
      canvasState: node.canvas ?? null,
      spritePath: null,
      materialName: node.material ?? null,
      uvRect: { x: 0, y: 0, width: 1, height: 1 },
      uvWindow: null,
      textKey: null,
      textState: null,
      ownedTexture: null,
      atlasSlot: null,
      atlasPage: null,
      textVersions: 0,
      effectRecords: [],
      effectsKey: null,
      clipRect: null,
      clipKey: '',
      graphicVisible: true,
      clipPlanes: null,
      imageState: {
        type: 'Simple',
        border: { left: 0, top: 0, right: 0, bottom: 0 },
        method: 'Horizontal',
        origin: 'Left',
        amount: 1,
        preserveAspect: false,
      },
      meshData: null,
      meshSpritePath: null,
      meshTexturePath: null,
      imageSig: null,
      textureSize: null,
      color: { r: 255, g: 255, b: 255, a: 1 },
      texture: null,
      batch: null,
    };

    // 主图形网格：材质从共享缓存取（同贴图 + 同裁剪 + 同预设共用一份）
    if (geometry) {
      this.syncMaterial(record);
      if (record.material) {
        mesh = new THREE.Mesh(geometry, record.material);
        record.mesh = mesh;
        // Three 排序读的是 **mesh 自己**的 renderOrder（容器的那个只会当 groupOrder 用），
        // 之前只设在 object 上，等于所有 mesh 都是 0、靠对象树顺序叠放——
        // 合批网格一旦追加到树末尾就会盖住一切，所以这里必须同步到 mesh。
        mesh.renderOrder = node.renderOrder;
        object.add(mesh);
      }
    }

    // 真实父子层级：WorldSpace 画布的旋转/缩放必须作用到整个子树
    // （位置仍由 updateHierarchy 按画布绝对坐标换算成相对父节点的偏移）
    const parent = node.parentId >= 0 ? this.records.get(node.parentId) : undefined;
    (parent ? parent.object : this.scene).add(object);
    this.records.set(node.id, record);
    this.registerCanvasMember(record);
    this.invalidateCanvasPasses();
    // 结构变化（绘制序列变了）：全量重算分段
    this.markBatchLayoutDirty();
    this.applyNode(record, node);
    // 新建节点立刻落到对象树（初始化阶段就一次全量，成本可忽略）；
    // 运行期的 rect 变化仍延迟到 render() 前统一重算，避免逐节点 O(N²)
    if (this.hierarchyDirty) this.updateHierarchy();
  }

  moveNode(id: number, parentId: number, _siblingIndex: number): void {
    const record = this.records.get(id);
    if (!record) return;
    if (record.parentId !== parentId) {
      record.parentId = parentId;
      const parent = parentId >= 0 ? this.records.get(parentId) : undefined;
      const target = parent ? parent.object : this.scene;
      if (record.object.parent !== target) target.add(record.object);
    }
    // 渲染顺序由 updateNode 的 renderOrder diff 下发，无需在此排序。
    // 换父会改变整棵子树的画布归属：重建索引后整树重算
    this.reindexCanvasMembers();
    this.invalidateCanvasPasses();
    this.markHierarchyDirty();
  }

  updateNode(id: number, changes: UGUIPropertyDiff): void {
    const record = this.records.get(id);
    if (!record) return;

    if (changes.renderOrder !== undefined) {
      record.renderOrder = changes.renderOrder;
      record.object.renderOrder = changes.renderOrder;
      // mesh 才是排序单位（见 createNode 的说明）
      if (record.mesh) record.mesh.renderOrder = changes.renderOrder;
      for (const effect of record.effectRecords) {
        effect.mesh.renderOrder = changes.renderOrder - EFFECT_ORDER_OFFSET;
      }
    }
    if (changes.active !== undefined) {
      record.active = changes.active;
      record.object.visible = changes.active;
      // 祖先隐藏会连带子节点一起消失，该画布的分段必须重算（成员要拆出去）
      this.markBatchLayoutDirty(this.canvasRootIndexOf(record));
    }
    if (changes.rotation !== undefined) {
      record.localRotation = changes.rotation;
      this.markBatchLayoutDirty(this.canvasRootIndexOf(record));
    }
    if (changes.scale !== undefined || changes.pivot !== undefined || changes.rotation !== undefined) {
      // localScale / pivot 变化：object.scale 与摆位都要按新值重算
      //（tween 直改 transform.localScale 后由 core diff 送到这里）
      if (changes.scale !== undefined) record.localScale = { ...changes.scale };
      if (changes.pivot !== undefined) record.pivot = { ...changes.pivot };
      if (record.type === 'canvas' && record.parentId < 0 && record.canvasState?.renderMode === 'WorldSpace') {
        // WorldSpace 根画布的缩放由 applyCanvasTransform 全权决定（乘上 localScale）
        this.applyCanvasTransform(record);
      } else {
        this.markHierarchyDirty(record.canvasRootId);
      }
    }
    if (changes.graphicVisible !== undefined) {
      this.applyGraphicVisible(record, changes.graphicVisible);
    }
    if (changes.canvas) {
      // 画布状态变化（模式/planeDistance/3D 摆放）：先合并，再走下方 rect 重摆
      record.canvasState = record.canvasState ? { ...record.canvasState, ...changes.canvas } : { ...changes.canvas };
      // sortOrder / renderMode 影响 pass 分组与顺序
      this.invalidateCanvasPasses();
      if (changes.canvas.scaleFactor !== undefined && changes.canvas.scaleFactor !== record.canvasScale) {
        this.applyCanvasScale(record.id, changes.canvas.scaleFactor);
      }
    }
    if (changes.rect || changes.canvas) {
      const rect = changes.rect ?? this.currentRect(record);
      // 文本纹理尺寸只跟 rect 的**尺寸**有关：滚动只改位置时不用重建文本
      const sizeChanged =
        rect.width !== record.rect.width || rect.height !== record.rect.height;
      this.applyRect(record, rect);
      // 根画布：canvas diff 后重设 WorldSpace 3D 摆放（applyRect 不会碰它的 position）
      this.applyCanvasTransform(record);
      if (sizeChanged && record.type === 'text' && record.textState) {
        this.applyText(record, record.textState, rect);
      }
    }
    if (
      changes.imageType !== undefined ||
      changes.preserveAspect !== undefined ||
      changes.spriteBorder !== undefined ||
      changes.fillMethod !== undefined ||
      changes.fillOrigin !== undefined ||
      changes.fillAmount !== undefined
    ) {
      record.imageState = {
        type: changes.imageType ?? record.imageState.type,
        preserveAspect: changes.preserveAspect ?? record.imageState.preserveAspect,
        border: changes.spriteBorder ? { ...changes.spriteBorder } : record.imageState.border,
        method: changes.fillMethod ?? record.imageState.method,
        origin: changes.fillOrigin ?? record.imageState.origin,
        amount: changes.fillAmount ?? record.imageState.amount,
      };
      this.rebuildImageGeometry(record, true);
    }
    if (changes.color) this.applyColor(record, changes.color);
    if (record.type === 'mesh') {
      if (changes.sprite !== undefined) record.meshSpritePath = changes.sprite ?? null;
      if (changes.texture !== undefined) record.meshTexturePath = changes.texture ?? null;
      if (changes.sprite !== undefined || changes.texture !== undefined) {
        this.applySprite(record, record.meshSpritePath ?? record.meshTexturePath);
      }
      if (changes.mesh !== undefined) {
        record.meshData = changes.mesh ?? null;
        this.rebuildCustomMeshGeometry(record);
      }
    } else {
      if (changes.sprite !== undefined) this.applySprite(record, changes.sprite);
    }
    if (changes.material !== undefined) {
      record.materialName = changes.material ?? null;
      this.syncMaterial(record);
    }
    if (changes.texture !== undefined && record.type === 'rawImage') {
      this.applySprite(record, changes.texture ?? null);
    }
    if (changes.uvRect && record.type === 'rawImage') {
      record.uvRect = { ...changes.uvRect };
      this.applyUvRect(record);
    }
    if (
      changes.text !== undefined ||
      changes.fontSize !== undefined ||
      changes.alignment !== undefined ||
      changes.font !== undefined ||
      changes.fontStyle !== undefined ||
      changes.supportRichText !== undefined ||
      changes.horizontalOverflow !== undefined ||
      changes.verticalOverflow !== undefined ||
      changes.textOutline !== undefined
    ) {
      this.applyText(
        record,
        {
          text: changes.text ?? record.textState?.text ?? '',
          fontSize: changes.fontSize ?? record.textState?.fontSize ?? 28,
          alignment: changes.alignment ?? record.textState?.alignment ?? 'MiddleCenter',
          font: changes.font ?? record.textState?.font ?? '',
          fontStyle: changes.fontStyle ?? record.textState?.fontStyle ?? 'Normal',
          supportRichText: changes.supportRichText ?? record.textState?.supportRichText ?? true,
          horizontalOverflow: changes.horizontalOverflow ?? record.textState?.horizontalOverflow ?? 'Wrap',
          verticalOverflow: changes.verticalOverflow ?? record.textState?.verticalOverflow ?? 'Truncate',
          // null = 明确关闭（不能只用 ?? 回落，否则关不掉）
          outlineWidth:
            changes.textOutline === undefined
              ? (record.textState?.outlineWidth ?? 0)
              : (changes.textOutline?.width ?? 0),
          outlineColor:
            changes.textOutline === undefined
              ? (record.textState?.outlineColor ?? { r: 0, g: 0, b: 0, a: 1 })
              : (changes.textOutline?.color ?? { r: 0, g: 0, b: 0, a: 1 }),
          width: 0,
          height: 0,
          canvasScale: record.canvasScale,
          screenScale: this.screenScale(),
          dpr: textRasterScale(this.renderer?.getPixelRatio?.() ?? 1),
        },
        this.currentRect(record),
      );
    }
    if (changes.effects !== undefined) this.applyEffects(record, changes.effects ?? []);
    if (changes.clipQuads !== undefined) record.clipQuads = changes.clipQuads;
    if (changes.clipRect !== undefined || changes.clipKey !== undefined || changes.clipQuads !== undefined) {
      this.applyClip(
        record,
        changes.clipRect !== undefined ? (changes.clipRect ?? null) : record.clipRect,
        changes.clipKey,
      );
    }
  }

  removeNode(id: number): void {
    const record = this.records.get(id);
    if (!record) return;
    this.canvasMembers.get(record.canvasRootId)?.delete(id);
    this.invalidateCanvasPasses();
    this.disposeRecord(record);
    this.records.delete(id);
    this.markBatchLayoutDirty();
  }

  flush(): void {
    /* three 直接操作对象树，无需批量提交；合批在 render 前按 dirty 重建 */
  }

  // ---------------------------------------------------------------- 合批

  /**
   * 图片合批：把「同一画布 + 同一共享材质 + 绘制顺序相邻」的 Image 顶点
   * 合并进一个 BufferGeometry，一批只画一次。
   *
   * 只合图片：文本每段各一张 canvas 纹理，材质键天然不同，合了也没用。
   *
   * 约束（都是为了不改变观感）：
   * - 批次挂在成员的**最近共同祖先**上，顶点按各自到该祖先的局部变换烘进去。
   *   不直接挂画布根：中间任何一层面板被隐藏时，批次必须跟着一起消失；
   * - 成员按**绘制序列**判断相邻，而不是按 renderOrder 数值连续：
   *   空容器（无 graphic）不提交任何 mesh，却照样占 renderOrder 编号 ——
   *   以前按数值连续判断，一个空容器就能把前后同材质的图片劈成两批，
   *   整页 UI 因此退化成「一节点一 draw call」（手机端每帧几百次提交）；
   * - 有 Outline/Shadow 副本、graphicVisible=false、完全透明的节点不参与；
   * - 祖先链上有旋转或隐藏时，该成员拆出批次（不参与合并）。
   *
   * 重建粒度（对齐 Unity 的 rebuild 边界，但比它更细）：
   * - **分段结构**变化（增删节点 / active / 材质变化）→ 只重建受影响画布的批次；
   * - **顶点数据**变化（颜色 / rect / 变换 / 几何）→ 只重烘包含该节点的批次，
   *   不重新分段。纯颜色或位置动画因此不会触发全量重建。
   */
  private rebuildBatches(): void {
    if (this.batchLayoutDirty) {
      const canvases = this.batchLayoutCanvases.size > 0 ? new Set(this.batchLayoutCanvases) : null;
      this.batchLayoutDirty = false;
      this.batchLayoutCanvases.clear();
      this.batchGeometryDirty.clear();
      this.batchGeometryAllDirty = false;
      this.batchGeometryAllDirtyCanvases.clear();
      this.rebuildBatchLayout(canvases);
      return;
    }

    if (this.batchGeometryAllDirty) {
      this.batchGeometryAllDirty = false;
      this.batchGeometryAllDirtyCanvases.clear();
      this.batchGeometryDirty.clear();
      for (const batch of this.batches.values()) this.refreshBatchGeometry(batch);
      return;
    }

    if (this.batchGeometryAllDirtyCanvases.size > 0) {
      // 只有这些画布有位置变化：别的画布（HUD / 弹窗）连批次哈希都不算
      const canvases = this.batchGeometryAllDirtyCanvases;
      this.batchGeometryDirty.clear();
      for (const batch of this.batches.values()) {
        if (!canvases.has(batch.canvasRootId)) continue;
        this.refreshBatchGeometry(batch);
      }
      canvases.clear();
      return;
    }

    if (this.batchGeometryDirty.size === 0) return;
    const dirty = this.batchGeometryDirty;
    for (const batch of this.batches.values()) {
      if (!batch.members.some((record) => dirty.has(record.id))) continue;
      this.refreshBatchGeometry(batch);
    }
    dirty.clear();
  }

  /** 分段结构变化：重建指定画布（null = 全部画布）的批次 */
  private rebuildBatchLayout(canvases: Set<number> | null): void {
    if (canvases) {
      for (const canvasId of canvases) this.disposeBatchOf(canvasId);
    } else {
      this.disposeBatches();
    }

    // 绘制序列：只有真正提交 mesh 的项占绘制位置（主图形 + 效果副本）
    const drawn: Array<{ record: NodeRecord; order: number }> = [];
    for (const record of this.records.values()) {
      if (record.type === 'empty' || !record.active) continue;
      if (canvases) {
        const canvasId = this.canvasRootIndexOf(record);
        if (!canvases.has(canvasId)) continue;
      }
      if (record.graphicVisible) drawn.push({ record, order: record.renderOrder });
      for (const effect of record.effectRecords) {
        drawn.push({ record, order: effect.mesh.renderOrder });
      }
    }
    drawn.sort((a, b) => a.order - b.order || a.record.id - b.record.id);

    let index = 0;
    while (index < drawn.length) {
      const first = drawn[index].record;
      if (!isBatchable(first)) {
        index += 1;
        continue;
      }

      const canvasRootId = canvasRootIdOf(this.records, first);
      const members: NodeRecord[] = [first];
      let end = index + 1;
      while (end < drawn.length) {
        const next = drawn[end].record;
        // 同一节点的效果副本占位：批次成员之间不能夹任何绘制项
        if (next === first) break;
        if (!isBatchable(next)) break;
        if (next.material !== first.material) break;
        if (canvasRootIdOf(this.records, next) !== canvasRootId) break;
        members.push(next);
        end += 1;
      }
      if (members.length >= 2) this.createBatch(members, canvasRootId);
      index = end;
    }
  }

  /** 顶点数据变化：重新合并该批次的几何（不改变分段结构） */
  private refreshBatchGeometry(batch: BatchRecord): void {
    const members = batch.members.filter((record) => isChainPlain(record.object, batch.parent));
    if (members.length < 2) {
      // 链上出现旋转 / 隐藏：该批次不再成立，拆掉并交回分段重建
      this.disposeBatch(batch);
      this.batches.delete(batch.key);
      this.markBatchLayoutDirty(batch.canvasRootId);
      return;
    }

    // 整批都滚出可见范围时不提交（否则这批 draw call 照付，只是被 GPU 裁掉）
    batch.mesh.visible = members.some(
      (record) =>
        record.active &&
        record.graphicVisible &&
        record.color.a > ALPHA_VISIBLE_CUTOFF &&
        this.isOnScreen(record),
    );

    // 几何输入没变（典型：滚动只平移 content，成员局部坐标不变）→ 直接复用
    const hash = batchGeometryHash(members, batch.parent);
    if (hash === batch.geometryHash) return;

    const geometry = mergeBatchGeometry(members, batch.parent);
    if (!geometry) {
      this.disposeBatch(batch);
      this.batches.delete(batch.key);
      this.markBatchLayoutDirty(batch.canvasRootId);
      return;
    }
    batch.mesh.geometry = geometry;
    batch.geometry.dispose();
    batch.geometry = geometry;
    batch.members = members;
    batch.geometryHash = hash;
  }

  private createBatch(members: NodeRecord[], canvasRootId: number): void {
    const first = members[0];
    const material = first.material;
    if (!material) return;

    const ancestor = commonAncestor(members.map((record) => record.object));
    if (!ancestor) return;

    // 祖先链上被隐藏 / 有旋转的成员不能烘进同一个父空间
    const batchable = members.filter((record) => isChainPlain(record.object, ancestor));
    if (batchable.length < 2) return;

    const geometry = mergeBatchGeometry(batchable, ancestor);
    if (!geometry) return;

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `ugui-batch-${first.id}`;
    // 批次占据组内第一个成员的 order（见上方「严格 +1」的说明）
    mesh.renderOrder = first.renderOrder;
    // 用几何包围球做剔除：整组在屏外时一次剔除掉
    ancestor.add(mesh);

    const batch: BatchRecord = {
      key: `batch-${canvasRootId}-${ancestor.id}-${first.id}`,
      canvasRootId,
      parent: ancestor,
      material,
      mesh,
      geometry,
      members: batchable,
      geometryHash: batchGeometryHash(batchable, ancestor),
    };
    for (const record of batchable) {
      if (record.mesh) record.mesh.visible = false;
      record.batch = batch;
    }
    this.batches.set(batch.key, batch);
  }

  private disposeBatches(): void {
    for (const batch of this.batches.values()) this.disposeBatch(batch);
    this.batches.clear();
  }

  /** 释放某个画布的全部批次（分段变化只影响该画布） */
  private disposeBatchOf(canvasRootId: number): void {
    for (const [key, batch] of [...this.batches]) {
      if (batch.canvasRootId !== canvasRootId) continue;
      this.disposeBatch(batch);
      this.batches.delete(key);
    }
  }

  private disposeBatch(batch: BatchRecord): void {
    batch.mesh.parent?.remove(batch.mesh);
    batch.geometry.dispose();
    for (const record of batch.members) {
      // 必须先清 batch 再恢复显示：syncObjectVisibility 会给「仍在批次里」的成员保持隐藏，
      // 顺序反了会让整批成员在这次重新分段后一直不可见（直到下次分段才恢复）
      record.batch = null;
      // 还原单个网格（下次重建时再按需隐藏；alpha 归零 / 被遮罩裁掉的保持隐藏）
      this.syncObjectVisibility(record);
    }
  }

  /** 登记节点 → 所属画布（建节点 / 重建索引时用） */
  private registerCanvasMember(record: NodeRecord): void {
    const canvasId =
      record.type === 'canvas' && record.parentId < 0
        ? record.id
        : canvasRootIdOf(this.records, record);
    record.canvasRootId = canvasId;
    let members = this.canvasMembers.get(canvasId);
    if (!members) {
      members = new Set<number>();
      this.canvasMembers.set(canvasId, members);
    }
    members.add(record.id);
  }

  /** 换父后重建全部索引（O(节点数)，只在结构变化时调用） */
  private reindexCanvasMembers(): void {
    this.canvasMembers.clear();
    for (const record of this.records.values()) this.registerCanvasMember(record);
  }

  /** 节点所属画布根 id（O(深度)，仅在脏标记路径上调用） */
  private canvasRootIndexOf(record: NodeRecord): number {
    return canvasRootIdOf(this.records, record);
  }

  /** 分段结构变化：重建该节点所在画布（undefined = 全部画布）的批次 */
  private markBatchLayoutDirty(canvasRootId?: number): void {
    if (canvasRootId === undefined || canvasRootId < 0) {
      // 已经是「全部画布」就不用再记录具体画布
      if (this.batchLayoutDirty && this.batchLayoutCanvases.size === 0) return;
      this.batchLayoutDirty = true;
      this.batchLayoutCanvases.clear();
      return;
    }
    if (this.batchLayoutDirty && this.batchLayoutCanvases.size === 0) return;
    this.batchLayoutDirty = true;
    this.batchLayoutCanvases.add(canvasRootId);
  }

  /** 顶点数据变化：只重烘包含该节点的批次，不重新分段 */
  private markBatchGeometryDirty(record: NodeRecord): void {
    this.batchGeometryDirty.add(record.id);
  }

  clear(): void {
    // 先拆批次：它持有成员记录与合并后的几何
    this.disposeBatches();
    for (const record of [...this.records.values()]) {
      this.disposeRecord(record);
    }
    this.records.clear();
    this.batchLayoutDirty = true;
    this.batchLayoutCanvases.clear();
    this.batchGeometryDirty.clear();
    this.batchGeometryAllDirty = false;
    this.batchGeometryAllDirtyCanvases.clear();
    this.hierarchyAllDirty = false;
    this.hierarchyDirtyCanvases.clear();
    this.canvasMembers.clear();
    this.cachedPasses = null;
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
    // 主材质跨节点共享，由渲染器统一释放
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
    for (const tex of this.resolvedAtlasTextures.values()) tex.dispose();
    this.resolvedAtlasTextures.clear();
    for (const [path, tex] of this.resolvedStandaloneTextures.entries()) {
      if (this.options.releaseTexture) {
        this.options.releaseTexture(path);
      } else {
        tex.dispose();
      }
    }
    this.resolvedStandaloneTextures.clear();
    this.textures.clear();
    for (const page of this.textAtlasPages) page.dispose();
    this.textAtlasPages.length = 0;
    this.spriteSlots.clear();
  }

  /** 惰性创建共享图集；环境不支持 2D canvas 时返回 null（调用方回落独立纹理） */
  private ensureTextAtlas(): UiTextAtlas | null {
    if (!this.textAtlasTried) {
      this.textAtlasTried = true;
      try {
        this.textAtlasPages.push(new UiTextAtlas(this.options.textAtlasSize ?? 2048));
      } catch {
        this.textAtlasPages.length = 0;
      }
    }
    return this.textAtlasPages[0] ?? null;
  }

  private prepareRender(): void {
    // 本帧所有 rect/scale 变化统一在这里落成对象树位置（一帧一次，而不是逐节点）
    if (this.hierarchyDirty) this.updateHierarchy();
    if (this.worldClipDirty) {
      this.worldClipDirty = false;
      for (const record of this.records.values()) {
        const root = this.records.get(record.canvasRootId);
        if (record.clipRect && root?.canvasState?.renderMode === 'WorldSpace') {
          this.applyClip(record, record.clipRect);
        }
      }
    }

    // 首帧 / 画布矩形变化：做一次全量可见性重算（否则早期创建的节点会一直隐藏）
    // 前 3 帧也各做一次：布局常常晚一两帧才稳定（尺寸从 0 变成真实值）
    this.frameIndex += 1;
    if (this.cullSweepPending || this.frameIndex <= 3) {
      this.cullSweepPending = false;
      this.refreshAllVisibility();
    }

    // 合批只在有变化时重建：纯静态界面每帧只是复用上一批；
    // 变化按粒度处理（分段 / 单批次顶点 / 全量顶点），不做无谓的全量重建
    if (
      this.batchLayoutDirty ||
      this.batchGeometryAllDirty ||
      this.batchGeometryAllDirtyCanvases.size > 0 ||
      this.batchGeometryDirty.size > 0
    ) {
      this.rebuildBatches();
    }
    // 图集内容本帧有变才上传（一帧内多次绘制合并成一次纹理上传）
    for (const page of this.textAtlasPages) page.commit();
  }

  private static isWorldDepthPass(root: NodeRecord | null): boolean {
    return root?.canvasState?.renderMode === 'WorldSpace' && root.canvasState.worldDepthTest === true;
  }

  private setPassDepthTest(
    rootId: number,
    subtree: NodeRecord[],
    enabled: boolean,
  ): Array<{ mat: THREE.Material; prev: boolean }> {
    const saved: Array<{ mat: THREE.Material; prev: boolean }> = [];
    const seen = new Set<THREE.Material>();
    const applyMat = (mat: THREE.Material | THREE.Material[] | null | undefined): void => {
      if (!mat) return;
      if (Array.isArray(mat)) {
        for (const m of mat) applyMat(m);
        return;
      }
      if (seen.has(mat)) return;
      seen.add(mat);
      if (mat.depthTest !== enabled) {
        saved.push({ mat, prev: mat.depthTest });
        mat.depthTest = enabled;
      }
    };
    for (const record of subtree) {
      record.object.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh) applyMat(mesh.material);
      });
    }
    for (const batch of this.batches.values()) {
      if (batch.canvasRootId === rootId && batch.mesh.visible) applyMat(batch.mesh.material);
    }
    return saved;
  }

  /**
   * 3D 深度遮挡 WorldSpace 画布渲染 pass：
   * 在 3D 主场景渲染完毕、sceneTarget 仍绑定且深度缓冲有效时调用（不清深度），
   * 使 `worldDepthTest = true` 的 3D 面板可以被前方 3D 模型正确遮挡。
   */
  renderWorldDepth(): void {
    const allPasses = this.rootCanvasPasses();
    let depthPasses = allPasses.filter((p) => ThreeUGUIRenderer.isWorldDepthPass(p.root));
    if (depthPasses.length === 0) return;

    this.prepareRender();

    const activeCam = this.resolveWorldCamera();
    if (activeCam && depthPasses.length > 1) {
      activeCam.updateMatrixWorld();
      const camPos = activeCam.getWorldPosition(new THREE.Vector3());
      const tmpPos = new THREE.Vector3();
      const distOf = (r: NodeRecord | null): number => {
        if (!r) return 0;
        r.object.updateWorldMatrix(true, false);
        return r.object.getWorldPosition(tmpPos).distanceToSquared(camPos);
      };
      // 透明 UI 材质不写深度（depthWrite=false），多块 3D 深度面板按距离由远到近绘制，保证近面板盖在远面板上方
      depthPasses = [...depthPasses].sort((a, b) => {
        const diff = distOf(b.root) - distOf(a.root);
        if (Math.abs(diff) > 1e-6) return diff;
        const sa = a.root?.canvasState?.sortOrder ?? 0;
        const sb = b.root?.canvasState?.sortOrder ?? 0;
        return sa - sb || (a.root?.id ?? 0) - (b.root?.id ?? 0);
      });
    }

    const previousAutoClear = this.renderer.autoClear;
    const previousClipping = this.renderer.localClippingEnabled;
    this.renderer.autoClear = false;
    this.renderer.localClippingEnabled = true;

    for (const pass of depthPasses) {
      const passSet = new Set(pass.subtree);
      for (const record of this.records.values()) {
        record.object.visible = record.active && passSet.has(record);
      }
      const saved = this.setPassDepthTest(pass.root?.id ?? -1, pass.subtree, true);
      this.renderPass(pass.root);
      for (const item of saved) item.mat.depthTest = item.prev;
    }

    for (const record of this.records.values()) {
      record.object.visible = record.active;
    }
    this.renderer.localClippingEnabled = previousClipping;
    this.renderer.autoClear = previousAutoClear;
  }

  /** Overlay pass：主场景渲染后调用（不清颜色，只清深度） */
  render(): void {
    const allPasses = this.rootCanvasPasses();
    const passes = allPasses.filter((p) => !ThreeUGUIRenderer.isWorldDepthPass(p.root));
    if (passes.length === 0) return;

    this.prepareRender();

    const previousAutoClear = this.renderer.autoClear;
    const previousClipping = this.renderer.localClippingEnabled;
    this.renderer.autoClear = false;
    // RectMask2D 走材质的 clippingPlanes，需要开启局部裁剪
    this.renderer.localClippingEnabled = true;

    // 单画布且无 3D 深度画布：单 pass（原行为）。多画布：按 sortOrder 每 Canvas 一个 pass，
    // 各用自己的模式相机（Overlay 正交 / ScreenSpaceCamera 透视 / WorldSpace 外部相机），
    // 画布间 clearDepth 保证叠放只由 sortOrder 决定。
    if (passes.length === 1 && allPasses.length === 1) {
      this.renderer.clearDepth();
      this.renderPass(passes[0]?.root ?? null);
    } else {
      for (const pass of passes) {
        const passSet = new Set(pass.subtree);
        for (const record of this.records.values()) {
          record.object.visible = record.active && passSet.has(record);
        }
        this.renderer.clearDepth();
        this.renderPass(pass.root);
      }
      // 恢复 active 语义的可见性（下一帧 createNode/updateNode 会重设，这里兜底）
      for (const record of this.records.values()) {
        record.object.visible = record.active;
      }
    }

    this.renderer.localClippingEnabled = previousClipping;
    this.renderer.autoClear = previousAutoClear;
  }

  /**
   * 渲染一个画布 pass。WorldSpace 复用应用主相机：应用可能给它配了 cullingMask
   * （three 的 layers，比如 skybox/特效层配置），而 UI 对象固定 layer 0——
   * 渲 UI pass 时临时全开 layers，避免被主场景的层配置意外剔除（UI scene 只有
   * UI 对象，全开不会误渲其他东西）；渲染后恢复。
   */
  private renderPass(root: NodeRecord | null): void {
    const camera = this.syncCamera(root);
    const activeWorldCam = this.resolveWorldCamera();
    const isWorldSpace = root?.canvasState?.renderMode === 'WorldSpace';
    if (isWorldSpace && camera === activeWorldCam && activeWorldCam) {
      const savedMask = activeWorldCam.layers.mask;
      activeWorldCam.layers.enableAll();
      this.renderer.render(this.scene, activeWorldCam);
      activeWorldCam.layers.mask = savedMask;
    } else {
      this.renderer.render(this.scene, camera);
    }
  }

  // ---------------------------------------------------------------- 内部

  private applyNode(record: NodeRecord, node: UGUIRenderNode): void {
    if (node.canvas) {
      record.canvasScale = node.canvas.scaleFactor;
      record.canvasState = node.canvas;
      this.applyCanvasTransform(record);
    }
    record.object.renderOrder = node.renderOrder;
    record.object.visible = node.active;
    this.applyGraphicVisible(record, node.graphicVisible !== false);
    this.applyRect(record, node.rect);
    record.imageState = {
      type: node.imageType ?? 'Simple',
      preserveAspect: node.preserveAspect ?? false,
      border: node.spriteBorder
        ? { ...node.spriteBorder }
        : { left: 0, top: 0, right: 0, bottom: 0 },
      method: node.fillMethod ?? 'Horizontal',
      origin: node.fillOrigin ?? 'Left',
      amount: node.fillAmount ?? 1,
    };
    if (node.color) this.applyColor(record, node.color);
    // 纯色图片也要初始化一次（sprite=null → UV 指向共享图集白块）
    if (node.type === 'image') this.applySprite(record, node.sprite ?? null);
    // RawImage：贴图走同一套加载管道（不用 sprite 的九宫格/填充）
    if (node.type === 'rawImage') {
      if (node.texture !== undefined) this.applySprite(record, node.texture ?? null);
      record.uvRect = node.uvRect ? { ...node.uvRect } : { x: 0, y: 0, width: 1, height: 1 };
      this.applyUvRect(record);
    }
    if (node.type === 'mesh') {
      record.meshData = node.mesh ?? null;
      record.meshSpritePath = node.sprite ?? null;
      record.meshTexturePath = node.texture ?? null;
      this.applySprite(record, record.meshSpritePath ?? record.meshTexturePath);
      this.rebuildCustomMeshGeometry(record);
    }
    this.rebuildImageGeometry(record, true);
    if (node.type === 'text') {
      this.applyText(
        record,
        {
          text: node.text ?? '',
          fontSize: node.fontSize ?? 28,
          alignment: node.alignment ?? 'MiddleCenter',
          font: node.font ?? '',
          fontStyle: node.fontStyle ?? 'Normal',
          supportRichText: node.supportRichText ?? true,
          horizontalOverflow: node.horizontalOverflow ?? 'Wrap',
          verticalOverflow: node.verticalOverflow ?? 'Truncate',
          outlineWidth: node.textOutline?.width ?? 0,
          outlineColor: node.textOutline?.color ?? { r: 0, g: 0, b: 0, a: 1 },
          width: 0,
          height: 0,
          canvasScale: record.canvasScale,
          screenScale: this.screenScale(),
          dpr: textRasterScale(this.renderer?.getPixelRatio?.() ?? 1),
        },
        node.rect,
      );
    }
    this.applyEffects(record, node.effects ?? []);
    record.clipQuads = node.clipQuads ?? null;
    this.applyClip(record, node.clipRect ?? null, node.clipKey ?? null);
  }

  private applyGraphicVisible(record: NodeRecord, visible: boolean): void {
    record.graphicVisible = visible;
    this.syncObjectVisibility(record);
    // 成员资格变了（合批只收可见图片）：该画布重新分段
    this.markBatchLayoutDirty(this.canvasRootIndexOf(record));
  }

  /**
   * 统一可见性：active + graphicVisible + 非全透明 才提交渲染。
   * 完全透明的容器（承接点击的透明 Image）不必占据 overdraw 与 draw call。
   */
  /**
   * 节点的可见范围 = Mask / RectMask2D 的裁剪矩形；**没有裁剪就不剔除**。
   *
   * 为什么不用「画布矩形（屏幕）」兜底：固定 header / HUD 这类常被放在画布边界外
   * （负坐标压在刘海下），拿画布矩形判定会把它们误判成屏幕外；而这类节点一旦被判隐藏，
   * 后续没有 diff 触发重算，就会一直不显示。屏幕外的 3D/WorldSpace 内容由相机视锥负责，
   * 屏幕外的 UI 几乎没有（正常都会被某个 Mask 裁住），所以这条兜底的收益 < 风险。
   */
  private cullBoundsOf(record: NodeRecord): UGUIRect | null {
    return record.clipRect;
  }

  /** 节点是否在（带冗余的）可见范围内；范围没建立 / 布局未就绪时一律可见 */
  private isOnScreen(record: NodeRecord): boolean {
    // 布局矩形未包含祖先变换，变换过的节点交给渲染器处理裁剪。
    for (let current: NodeRecord | undefined = record; current; current = this.records.get(current.parentId)) {
      if (current.localRotation !== 0 || current.localScale.x !== 1 || current.localScale.y !== 1) return true;
    }
    const rect = record.rect;
    // 尺寸为 0 说明布局还没算出来，先不剔（等它有真实尺寸再说）
    if (rect.width <= 0 || rect.height <= 0) return true;
    const bounds = this.cullBoundsOf(record);
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return true;
    const margin = this.cullMargin;
    return rectsIntersect(rect, {
      x: bounds.x - margin,
      y: bounds.y - margin,
      width: bounds.width + margin * 2,
      height: bounds.height + margin * 2,
    });
  }

  /**
   * 重算可见性。`canvasIds` 为 null = 全量（首帧 / 画布矩形变化），
   * 否则只算这些画布下的节点与批次。
   */
  private refreshVisibility(canvasIds: number[] | null = null): void {
    const pick = (record: NodeRecord): boolean =>
      canvasIds === null || canvasIds.includes(record.canvasRootId);
    for (const record of this.records.values()) {
      if (!pick(record)) continue;
      if (record.type === 'canvas') continue;
      const visible =
        record.active &&
        record.graphicVisible &&
        record.color.a > ALPHA_VISIBLE_CUTOFF &&
        this.isOnScreen(record);
      const meshVisible = record.batch ? false : visible;
      if (record.mesh) record.mesh.visible = meshVisible;
      for (const effect of record.effectRecords) effect.mesh.visible = meshVisible;
    }
    for (const batch of this.batches.values()) {
      if (canvasIds !== null && !canvasIds.includes(batch.canvasRootId)) continue;
      batch.mesh.visible = batch.members.some(
        (record) =>
          record.active &&
          record.graphicVisible &&
          record.color.a > ALPHA_VISIBLE_CUTOFF &&
          this.isOnScreen(record),
      );
    }
  }

  /** 全量重算可见性（首帧 / 画布矩形变化时用，量级 O(节点数)，不是每帧） */
  private refreshAllVisibility(): void {
    for (const record of this.records.values()) {
      if (record.type === 'canvas') continue;
      this.syncObjectVisibility(record);
      // 批次 mesh 的可见性在 refreshBatchGeometry 里重算，标脏让它在本次 render 处理
      if (record.batch) this.markBatchGeometryDirty(record);
    }
  }

  private syncObjectVisibility(record: NodeRecord): void {
    const visible =
      record.active &&
      record.graphicVisible &&
      record.color.a > ALPHA_VISIBLE_CUTOFF &&
      // 合批成员不能单独隐藏（顶点已烘进批次），交给批次级剔除
      (record.batch !== null || this.isOnScreen(record));
    // 合批成员的可见性由批次 mesh 决定（成员 mesh 必须保持隐藏，否则会重复绘制）
    const meshVisible = record.batch ? false : visible;
    if (record.mesh) record.mesh.visible = meshVisible;
    for (const effect of record.effectRecords) effect.mesh.visible = meshVisible;
  }

  private applyRect(record: NodeRecord, rect: UGUIRect): void {
    // 原地改字段：滚动时每帧几百次 rect 更新，不再产生临时对象
    const target = record.rect;
    target.x = rect.x;
    target.y = rect.y;
    target.width = rect.width;
    target.height = rect.height;

    const scale = record.canvasScale * this.screenScale();
    if (record.mesh) {
      if (record.type === 'mesh') {
        record.mesh.scale.set(scale, scale, 1);
      } else {
        const pad = record.type === 'text' ? Math.max(record.textState?.outlineWidth ?? 0, 0) : 0;
        const width = Math.max(record.rect.width + pad * 2, 0.0001) * scale;
        const height = Math.max(record.rect.height + pad * 2, 0.0001) * scale;
        record.mesh.scale.set(width, height, 1);
      }
    }
    this.applyEffectTransforms(record, scale);
    // 九宫格边框在目标矩形很小时要收缩，尺寸变化后几何需重算
    this.rebuildImageGeometry(record);
    if (record.type === 'mesh') this.rebuildCustomMeshGeometry(record);
    // 位置统一在 updateHierarchy 里按父子层级换算（父节点 rect 变化需联动子节点）。
    // 只标**所属画布**脏：滚动内容画布时，HUD 画布不参与位置重算（Unity 的 per-Canvas 语义）
    this.markHierarchyDirty(record.type === 'canvas' ? undefined : record.canvasRootId);
    this.markBatchGeometryDirty(record);
    // 可能滚出 / 滚回可见范围
    this.syncObjectVisibility(record);
    // 画布矩形变了 = 全局可见范围变了，所有节点都要重新判定一次
    if (record.type === 'canvas') this.cullSweepPending = true;
  }

  /**
   * 位置同步：core 下发的是**画布绝对坐标**（左上原点、y 向下），
   * 而 three 侧是真实父子层级，所以要换算成相对父节点中心的偏移：
   * `local = (ownCenter - parentCenter) × canvasScale × screenScale`，y 取负（three y 向上）。
   * 根 Canvas 的父是场景，以画布左上角为原点；WorldSpace 根画布的
   * position/rotation/scale 由 applyCanvasTransform 全权决定，这里跳过。
   *
   * localScale ≠ 1 时缩放要围绕节点 **pivot**（对齐 Unity 的 localScale 语义）：
   * mesh 缩放由 object.scale 级联承担（子树整体缩放），object.position 摆到
   * 「pivot 固定不动时 rect 中心缩放后的位置」：
   *   scaledCenter = pivot + (center - pivot) × localScale
   * localScale = 1 时退化为原本的「中心对中心」摆位，行为不变。
   */
  private updateHierarchy(): void {
    const all = this.hierarchyAllDirty;
    const canvasIds = all ? null : [...this.hierarchyDirtyCanvases];
    if (!all && (!canvasIds || canvasIds.length === 0)) return;
    this.hierarchyAllDirty = false;
    this.hierarchyDirtyCanvases.clear();

    const apply = (record: NodeRecord): void => {
      if (record.type === 'canvas' && record.parentId < 0 && record.canvasState?.renderMode === 'WorldSpace') {
        return;
      }
      const rect = record.rect;
      const parent = record.parentId >= 0 ? this.records.get(record.parentId) : undefined;
      const originX = parent ? parent.rect.x + parent.rect.width / 2 : 0;
      const originY = parent ? parent.rect.y + parent.rect.height / 2 : 0;
      const scale = record.canvasScale * this.screenScale();
      const ls = record.localScale;
      const pivotX = rect.x + record.pivot.x * rect.width;
      const pivotY = rect.y + record.pivot.y * rect.height;
      const centerX = rect.x + rect.width / 2;
      const centerY = rect.y + rect.height / 2;
      const angle = record.localRotation * Math.PI / 180;
      const c = Math.cos(angle), s = Math.sin(angle);
      const dx = (centerX - pivotX) * ls.x, dy = (centerY - pivotY) * ls.y;
      const scaledCenterX = pivotX + c * dx - s * dy;
      const scaledCenterY = pivotY + s * dx + c * dy;
      if (record.object.rotation.x !== 0 || record.object.rotation.y !== 0 || record.object.rotation.z !== -angle) {
        record.object.rotation.set(0, 0, -angle);
      }
      record.object.position.set(
        (scaledCenterX - originX) * scale,
        -(scaledCenterY - originY) * scale,
        0,
      );
      // localScale 写在 object 上而不是 mesh 上：父级缩放会级联到子节点的
      // 位置与尺寸（mesh.scale 仍是未缩放的 rect 尺寸 × unit）
      record.object.scale.set(ls.x, ls.y, 1);
    };

    if (canvasIds === null) {
      // 结构变化：整树重算，所有批次都要重烘顶点
      for (const record of this.records.values()) apply(record);
      this.batchGeometryAllDirty = true;
    } else {
      // 只有脏画布：静止画布的节点与批次完全不碰（Unity 的 per-Canvas 语义）
      for (const canvasId of canvasIds) {
        const members = this.canvasMembers.get(canvasId);
        if (!members) continue;
        for (const id of members) {
          const record = this.records.get(id);
          if (record) apply(record);
        }
        this.batchGeometryAllDirtyCanvases.add(canvasId);
      }
    }

    // 位置变了，可见性也要重算（可见范围会随滚动一起变）；
    // 只重算本次涉及的画布，静止画布不参与。
    this.refreshVisibility(canvasIds);
  }

  private applyColor(record: NodeRecord, color: RGBA): void {
    record.color = { ...color };
    this.applyVertexColor(record);
    // alpha 归零的节点不再提交（见 syncObjectVisibility）
    this.syncObjectVisibility(record);
    // 颜色进顶点色 → 只重烘该节点所在批次（不重新分段）
    this.markBatchGeometryDirty(record);
  }

  /**
   * 把节点颜色写进几何的顶点色（sRGB → linear，与旧的 material.color 口径一致）。
   * 顶点色带 alpha：three 检测到 color 属性 itemSize=4 时自动走 USE_COLOR_ALPHA，
   * 这样 `material.opacity` 不必逐节点不同，材质才能跨节点共享。
   */
  private applyVertexColor(record: NodeRecord): void {
    const geometry = record.geometry;
    const position = geometry?.getAttribute('position');
    if (!geometry || !position) return;

    const count = position.count;
    const { r, g, b, a } = record.color;
    scratchColor.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
    const baseR = scratchColor.r;
    const baseG = scratchColor.g;
    const baseB = scratchColor.b;
    let attribute = geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (!attribute || attribute.count !== count) {
      attribute = new THREE.BufferAttribute(new Float32Array(count * 4), 4);
      geometry.setAttribute('color', attribute);
    }
    const vertColors = record.type === 'mesh' ? record.meshData?.colors : undefined;
    if (vertColors && vertColors.length >= count * 4) {
      for (let i = 0; i < count; i++) {
        scratchColor.setRGB(
          vertColors[i * 4],
          vertColors[i * 4 + 1],
          vertColors[i * 4 + 2],
          THREE.SRGBColorSpace,
        );
        attribute.setXYZW(
          i,
          baseR * scratchColor.r,
          baseG * scratchColor.g,
          baseB * scratchColor.b,
          a * vertColors[i * 4 + 3],
        );
      }
    } else {
      for (let i = 0; i < count; i++) attribute.setXYZW(i, baseR, baseG, baseB, a);
    }
    attribute.needsUpdate = true;
  }

  /** 按 MeshGraphic 下发的顶点/索引/UV 重建自定义 BufferGeometry（以 rect 中心为局部原点，y 向上） */
  private rebuildCustomMeshGeometry(record: NodeRecord): void {
    if (record.type !== 'mesh' || !record.geometry) return;
    const geometry = record.geometry;
    const data = record.meshData;
    const rawPos = data?.positions;
    const rawIdx = data?.indices;
    const vertCount = rawPos ? Math.floor(rawPos.length / 2) : 0;

    if (!data || !rawPos || vertCount < 3 || !rawIdx || rawIdx.length < 3) {
      geometry.setIndex([]);
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(0), 2));
      geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(0), 4));
      return;
    }

    const w = record.rect.width;
    const h = record.rect.height;
    const halfW = w * 0.5;
    const halfH = h * 0.5;
    const normalized = data.coordinateSpace === 'normalized';

    const positions = new Float32Array(vertCount * 3);
    for (let i = 0; i < vertCount; i++) {
      const px = normalized ? rawPos[i * 2] * w : rawPos[i * 2];
      const py = normalized ? rawPos[i * 2 + 1] * h : rawPos[i * 2 + 1];
      positions[i * 3] = px - halfW;
      positions[i * 3 + 1] = halfH - py;
      positions[i * 3 + 2] = 0;
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const uvs = new Float32Array(vertCount * 2);
    const rawUvs = data.uvs;
    const win = record.uvWindow;
    const uSpan = win ? win.u1 - win.u0 : 1;
    const vSpan = win ? win.v1 - win.v0 : 1;
    for (let i = 0; i < vertCount; i++) {
      const u = rawUvs && i * 2 + 1 < rawUvs.length ? rawUvs[i * 2] : 0;
      const v = rawUvs && i * 2 + 1 < rawUvs.length ? rawUvs[i * 2 + 1] : 0;
      uvs[i * 2] = win ? win.u0 + u * uSpan : u;
      uvs[i * 2 + 1] = win ? win.v0 + v * vSpan : v;
    }
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

    const triCount = Math.floor(rawIdx.length / 3);
    const validIndices: number[] = [];
    for (let i = 0; i < triCount * 3; i += 3) {
      const a = rawIdx[i];
      const b = rawIdx[i + 1];
      const c = rawIdx[i + 2];
      if (a >= 0 && b >= 0 && c >= 0 && a < vertCount && b < vertCount && c < vertCount) {
        validIndices.push(a, b, c);
      }
    }
    geometry.setIndex(validIndices);

    this.applyVertexColor(record);
    geometry.computeBoundingSphere();
  }

  /**
   * 材质缓存键：贴图 + 材质预设 + **裁剪来源**（颜色走顶点色，不进 key）。
   *
   * 裁剪键用来源 id 而不是平面坐标：同一裁剪源下的节点共享一份材质，
   * 滚动时只更新这份材质的 clippingPlanes。用平面坐标做键的话，
   * 每次滚动都会生成新材质（旧材质永久留在缓存里），并让整页批次重新分组。
   */
  private materialKeyOf(record: NodeRecord): string {
    return `${record.texture?.uuid ?? 'none'}|${record.materialName ?? ''}|${record.clipKey}`;
  }

  /**
   * 取（或创建）与当前贴图 / 预设 / 裁剪平面匹配的共享材质。
   * 贴图异步到位、文本重烘、裁剪变化时都会重新调用，旧材质留在缓存里复用。
   */
  private syncMaterial(record: NodeRecord): void {
    if (record.type !== 'image' && record.type !== 'text' && record.type !== 'rawImage' && record.type !== 'mesh') return;

    const key = this.materialKeyOf(record);
    let material = this.materials.get(key);
    if (!material) {
      material = new THREE.MeshBasicMaterial({
        transparent: true,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
        vertexColors: true,
        // UI 是零厚度平面：不需要 three 的「双面分两遍渲染」（背面一遍 + 正面一遍）。
        // 不开这个开关时每个节点会提交两次 draw call（整页直接翻倍），手机上代价明显。
        forceSinglePass: true,
      });
      material.map = record.texture;
      if (record.materialName) this.applyMaterialPreset(material, record.materialName);
      material.clippingPlanes = record.clipPlanes;
      this.materials.set(key, material);
    }

    if (record.material !== material) {
      record.material = material;
      if (record.mesh) record.mesh.material = material;
      // 换材质不重建几何，但顶点色属性必须存在
      this.applyVertexColor(record);
      // 材质是分段的依据：换了材质就要重算该画布的批次分组
      this.markBatchLayoutDirty(this.canvasRootIndexOf(record));
    }
  }

  /**
   * 材质预设：把注册的参数覆盖到节点的 MeshBasicMaterial 上。
   * 换预设时先恢复默认值再覆盖，避免上一个预设的参数残留。
   * 未注册的预设名按默认材质处理并告警一次。
   */
  private applyMaterialPreset(material: THREE.MeshBasicMaterial, name: string | null): void {
    // 恢复默认（与 createNode 的初始参数一致）
    material.blending = THREE.NormalBlending;
    material.opacity = 1;
    material.wireframe = false;
    material.depthWrite = false;

    if (!name) return;
    const preset = materialPresets.get(name);
    if (!preset) {
      if (!warnedMaterials.has(name)) {
        warnedMaterials.add(name);
        console.warn(`[haots] 未注册的 UI 材质预设: ${name}（请先调用 defineUIMaterial）`);
      }
      return;
    }
    Object.assign(material, preset);
  }

  /**
   * RawImage 的 uvRect：改写单位平面的 UV 属性（sub-rect / 平铺 / 滚动贴图）。
   * PlaneGeometry(1,1) 顶点顺序：左上、右上、左下、右下，UV 原点左下。
   */
  private applyUvRect(record: NodeRecord): void {
    const geometry = record.geometry as THREE.BufferGeometry | null;
    const attribute = geometry?.getAttribute('uv') as THREE.BufferAttribute | undefined;
    if (!attribute || attribute.count < 4) return;

    // uvRect 是「图片内部」的归一化子矩形；纹理可能已经被打进共享图集 /
    // sprite 图集子区域，此时 uvWindow 才是该图片在纹理里的实际范围。
    // 必须把 uvRect 映射进这个范围，否则会变成「在图集整页里取 1/4」→ 采样到无关内容。
    const { x, y, width, height } = record.uvRect;
    const win = record.uvWindow;
    const u0 = win ? win.u0 : 0;
    const u1 = win ? win.u1 : 1;
    const v0 = win ? win.v0 : 0;
    const v1 = win ? win.v1 : 1;
    const spanU = u1 - u0;
    const spanV = v1 - v0;

    const left = u0 + spanU * x;
    const right = u0 + spanU * (x + width);
    const bottom = v0 + spanV * y;
    const top = v0 + spanV * (y + height);

    attribute.setXY(0, left, top); // 左上
    attribute.setXY(1, right, top); // 右上
    attribute.setXY(2, left, bottom); // 左下
    attribute.setXY(3, right, bottom); // 右下
    attribute.needsUpdate = true;
  }

  /**
   * 在图集里分配一块区域：先试已有页面，都满了就开新页（最多 `maxTextAtlasPages`）。
   * 全满或尺寸超过单页时返回 null，调用方回落独立纹理。
   */
  private allocateTextSlot(
    width: number,
    height: number,
  ): { page: UiTextAtlas; slot: AtlasSlot } | null {
    const first = this.ensureTextAtlas();
    if (!first) return null;
    if (width > first.size || height > first.size) return null;

    for (const page of this.textAtlasPages) {
      const slot = page.allocate(width, height);
      if (slot) return { page, slot };
    }
    if (this.textAtlasPages.length >= this.maxTextAtlasPages) return null;

    let page: UiTextAtlas;
    try {
      page = new UiTextAtlas(first.size);
    } catch {
      return null;
    }
    this.textAtlasPages.push(page);
    const slot = page.allocate(width, height);
    return slot ? { page, slot } : null;
  }

  private applySprite(record: NodeRecord, sprite: string | null): void {
    if (!record.material) return;
    // 纯色（sprite=null）首次也要初始化：UV 指向共享图集的白块，
    // 材质与文本一致，才能与文本合进同一批
    if (record.spritePath === sprite && (sprite !== null || record.uvWindow !== null)) return;
    record.spritePath = sprite;

    if (!sprite) {
      if (record.type === 'mesh') {
        record.texture = null;
        record.uvWindow = null;
        record.textureSize = null;
        this.syncMaterial(record);
        this.rebuildCustomMeshGeometry(record);
        return;
      }
      const atlas = this.ensureTextAtlas();
      if (atlas) {
        // 纯色：UV 指向共享图集的白块，材质与文本一致（能合批）
        record.texture = atlas.texture;
        record.uvWindow = atlas.windowOf(atlas.whiteSlot);
        record.textureSize = { width: atlas.whiteSlot.width, height: atlas.whiteSlot.height };
      } else {
        record.texture = null;
        record.uvWindow = null;
        record.textureSize = null;
      }
      this.syncMaterial(record);
      this.rebuildImageGeometry(record, true);
      return;
    }

    void this.loadSpriteTexture(sprite)
      .then((loaded) => {
        if (!loaded || record.spritePath !== sprite) return;
        const { texture, entry } = loaded;
        // 独立图片（非 sprite 图集子图）尝试打进 UI 图集：
        // 与文本 / 纯色共用一份材质，一起合批
        const slotRef = entry ? null : this.atlasSlotForSprite(sprite, texture);
        record.texture = slotRef ? slotRef.page.texture : texture;
        this.syncMaterial(record);
        for (const effect of record.effectRecords) {
          effect.material.map = record.texture;
          effect.material.needsUpdate = true;
        }
        this.applySpriteMetrics(record, sprite, texture, entry, slotRef);
      })
      .catch((error) => {
        // 加载失败保持纯色占位（不让 UI 崩掉），但必须留下可排查的日志，
        // 否则 rt:// / 资源缺失只会表现为「一块白」
        console.warn(`[HaoTSGame] UI 贴图加载失败，已用纯色占位：${sprite}`, error);
      });
  }

  /**
   * 把 sprite 源图画进 UI 图集（同一路径只画一次）。
   *
   * 不能进图集的情况直接缓存 null，避免每次加载都重试：
   * 尺寸超过图集、图集已满、跨域图片（会污染 canvas 导致上传失败）。
   */
  private atlasSlotForSprite(
    sprite: string,
    texture: THREE.Texture,
  ): { page: UiTextAtlas; slot: AtlasSlot } | null {
    if (this.spriteSlots.has(sprite)) return this.spriteSlots.get(sprite) ?? null;
    // RenderTexture 的 `texture.image` 是 { width, height, depth } 这样的普通对象，
    // 不是可绘制源：drawImage 在浏览器会抛错（被吞掉），但部分宿主不抛 —— 那样会把
    // RT 纹理替换成图集纹理，表现为「模型不见了」。这里直接拒绝。
    if (
      sprite.startsWith('rt://') ||
      texture.userData.haotsAstc === true ||
      (texture as { isRenderTargetTexture?: boolean }).isRenderTargetTexture === true
    ) {
      this.spriteSlots.set(sprite, null);
      return null;
    }
    const image = texture.image as
      | (CanvasImageSource & { width?: number; height?: number; src?: string })
      | undefined;
    const width = image?.width ?? 0;
    const height = image?.height ?? 0;
    const atlas = this.ensureTextAtlas();
    if (!atlas || !image || !width || !height) {
      this.spriteSlots.set(sprite, null);
      return null;
    }
    if (image.src && !isSameOrigin(image.src)) {
      this.spriteSlots.set(sprite, null);
      return null;
    }
    // 图集分页：第一页放不下会继续试后面的页 / 开新页
    const allocated = this.allocateTextSlot(width, height);
    if (!allocated) {
      this.spriteSlots.set(sprite, null);
      return null;
    }
    try {
      allocated.page.context.drawImage(image, allocated.slot.x, allocated.slot.y, width, height);
      allocated.page.markDirty();
    } catch {
      this.spriteSlots.set(sprite, null);
      return null;
    }
    this.spriteSlots.set(sprite, allocated);
    return allocated;
  }

  /** 清理共享材质池中引用到指定贴图的缓存材质，避免卸载后残留死贴图引用 */
  private evictMaterialsForTexture(texture: THREE.Texture): void {
    for (const [matKey, mat] of [...this.materials.entries()]) {
      if (mat.map === texture) {
        mat.dispose();
        this.materials.delete(matKey);
      }
    }
  }

  /**
   * 卸载当前 UI 树不再引用且非「不卸载（persistent）」的贴图：
   * 1) 静态打包图集页（resolvedAtlasTextures）：直接 dispose 并从缓存移除；
   * 2) 通过 loadTexture 加载的独立贴图（resolvedStandaloneTextures）：从 UGUI 缓存、
   *    spriteSlots 与共享材质池移除，并调用 releaseTexture 归还资产管理器引用计数。
   */
  unloadUnusedTextures(isPersistent: (resPath: string) => boolean): {
    unloaded: string[];
    keptPersistent: string[];
    keptInUse: string[];
  } {
    const unloaded: string[] = [];
    const keptPersistent: string[] = [];
    const keptInUse: string[] = [];

    const activeTextures = new Set<THREE.Texture>();
    const activeSpritePaths = new Set<string>();
    const activeAtlasPages = new Set<UiTextAtlas>();
    for (const rec of this.records.values()) {
      if (rec.material?.map) activeTextures.add(rec.material.map);
      if (rec.texture) activeTextures.add(rec.texture);
      if (rec.atlasPage) activeAtlasPages.add(rec.atlasPage);
      if (rec.spritePath) activeSpritePaths.add(rec.spritePath);
      if (rec.meshSpritePath) activeSpritePaths.add(rec.meshSpritePath);
      if (rec.meshTexturePath) activeSpritePaths.add(rec.meshTexturePath);
      for (const eff of rec.effectRecords) {
        if (eff.material.map) activeTextures.add(eff.material.map);
      }
    }

    // 回收不再被任何活跃节点引用的动态文本/小图溢出页（保留第 0 页以承载纯色白块）
    for (let i = this.textAtlasPages.length - 1; i >= 1; i--) {
      const page = this.textAtlasPages[i];
      if (activeAtlasPages.has(page) || activeTextures.has(page.texture)) continue;
      for (const [spriteKey, slot] of [...this.spriteSlots.entries()]) {
        if (slot && slot.page === page) this.spriteSlots.delete(spriteKey);
      }
      this.evictMaterialsForTexture(page.texture);
      page.dispose();
      this.textAtlasPages.splice(i, 1);
    }

    for (const [key, tex] of [...this.resolvedAtlasTextures.entries()]) {
      const imagePath = key.startsWith('atlas:') ? key.slice(6) : key;
      const resPath = imagePath.startsWith('res://')
        ? imagePath
        : `res://${imagePath.replace(/^\/+/, '')}`;
      if (isPersistent(resPath)) {
        keptPersistent.push(resPath);
        continue;
      }
      if (activeTextures.has(tex)) {
        keptInUse.push(resPath);
        continue;
      }
      this.evictMaterialsForTexture(tex);
      tex.dispose();
      this.resolvedAtlasTextures.delete(key);
      this.textures.delete(key);
      unloaded.push(resPath);
    }

    const hasExternalReleaser = typeof this.options.releaseTexture === 'function';
    for (const [path, tex] of [...this.resolvedStandaloneTextures.entries()]) {
      const resPath = path.startsWith('res://')
        ? path
        : `res://${path.replace(/^\/+/, '')}`;
      if (isPersistent(resPath)) {
        if (!hasExternalReleaser) keptPersistent.push(resPath);
        continue;
      }
      if (activeTextures.has(tex) || activeSpritePaths.has(path)) {
        if (!hasExternalReleaser) keptInUse.push(resPath);
        continue;
      }
      this.evictMaterialsForTexture(tex);
      this.resolvedStandaloneTextures.delete(path);
      this.textures.delete(path);
      this.spriteSlots.delete(path);
      if (hasExternalReleaser) {
        // 归还 ThreeAssets 引用计数，由紧随其后的 ThreeAssets.unloadUnused 扫描统一 dispose 与汇报
        this.options.releaseTexture!(path);
      } else {
        tex.dispose();
        unloaded.push(resPath);
      }
    }

    return { unloaded, keptPersistent, keptInUse };
  }

  /** 图集命中则读大图并在其内部取子区域，否则按 res:// 路径加载独立文件 */
  private async loadSpriteTexture(
    sprite: string,
  ): Promise<{ texture: THREE.Texture; entry: AtlasSpriteRect | null } | null> {
    const atlas = this.options.spriteAtlas;
    if (atlas) {
      await atlas.load();
      const entry = atlas.sprite(sprite);
      if (entry) {
        const key = `atlas:${entry.image}`;
        let pending = this.textures.get(key);
        if (!pending) {
          const load =
            this.options.loadAtlasTexture ??
            ((url) => loadTextureFromUrl(url, { colorSpace: THREE.SRGBColorSpace }));
          pending = load(atlasImageUrl(entry.image)).catch((err) => {
            if (this.textures.get(key) === pending) this.textures.delete(key);
            throw err;
          });
          this.textures.set(key, pending);
        }
        const tex = sRGBTexture(await pending);
        if (this.disposed) {
          tex.dispose();
          return null;
        }
        this.resolvedAtlasTextures.set(key, tex);
        return { texture: tex, entry };
      }
    }

    const loader = this.options.loadTexture;
    if (!loader) return null;
    let pending = this.textures.get(sprite);
    if (!pending) {
      pending = loader(sprite).catch((err) => {
        if (this.textures.get(sprite) === pending) this.textures.delete(sprite);
        throw err;
      });
      this.textures.set(sprite, pending);
    }
    const tex = sRGBTexture(await pending);
    if (this.disposed) {
      if (!sprite.startsWith('rt://')) {
        if (this.options.releaseTexture) this.options.releaseTexture(sprite);
        else tex.dispose();
      }
      return null;
    }
    if (!sprite.startsWith('rt://')) {
      this.resolvedStandaloneTextures.set(sprite, tex);
    }
    return { texture: tex, entry: null };
  }

  /** 贴图就绪后确定 UV 窗口 / 九宫格四边（协议没显式给 border 时回落到资产元数据） */
  private applySpriteMetrics(
    record: NodeRecord,
    sprite: string,
    texture: THREE.Texture,
    entry: AtlasSpriteRect | null,
    atlasSlot: { page: UiTextAtlas; slot: AtlasSlot } | null = null,
  ): void {
    const source = texture.image as { width?: number; height?: number } | undefined;
    if (!source?.width || !source?.height) return;

    if (entry) {
      // 九宫格/平铺按**子图**尺寸算，UV 从子区域窗口里取
      record.textureSize = { width: entry.width, height: entry.height };
      record.uvWindow = {
        u0: entry.x / source.width,
        u1: (entry.x + entry.width) / source.width,
        v1: 1 - entry.y / source.height,
        v0: 1 - (entry.y + entry.height) / source.height,
      };
    } else if (atlasSlot) {
      // 打进 UI 图集：纹理是共享图集，UV 取图集区域；尺寸 / 九宫格仍按源图算
      record.textureSize = { width: source.width, height: source.height };
      record.uvWindow = atlasSlot.page.windowOf(atlasSlot.slot);
    } else {
      record.textureSize = { width: source.width, height: source.height };
      record.uvWindow = null;
    }

    // Unity 端九宫格来自 Sprite.border（同一份资产元数据），协议没给就对齐它
    if (isBorderEmpty(record.imageState.border)) {
      const slice = entry?.slice ?? this.options.spriteAtlas?.slice(sprite) ?? null;
      if (slice) record.imageState.border = { ...slice };
    }

    // 贴图尺寸到位后才能换算九宫格 UV
    this.rebuildImageGeometry(record, true);
    // RawImage 的 uvRect 依赖 uvWindow（贴图可能刚被打进图集 / 子区域），必须此时重算
    if (record.type === 'rawImage') this.applyUvRect(record);
    if (record.type === 'mesh') this.rebuildCustomMeshGeometry(record);
    // 材质（贴图）变化已由 syncMaterial 标了分段脏；这里只需保证几何被重烘
    this.markBatchGeometryDirty(record);
  }

  private applyText(record: NodeRecord, state: TextState, rect: UGUIRect): void {
    if (!record.material) return;

    const width = Math.max(1, Math.ceil(rect.width * state.canvasScale * state.screenScale));
    const height = Math.max(1, Math.ceil(rect.height * state.canvasScale * state.screenScale));
    const rasterScale = state.canvasScale * state.screenScale;
    // 描边向外扩张：纹理四周留出 pad，否则贴边的字描边会被画布裁掉
    // （Unity 端 TMP 的 mesh 能溢出自身 rect，Web 端只能靠外扩纹理对齐）
    const pad = Math.max(state.outlineWidth, 0);
    const padPx = pad * rasterScale;
    const outlineCss = pad > 0 ? cssColorOf(state.outlineColor) : '';
    const key = [
      state.text,
      state.fontSize,
      state.alignment,
      state.font,
      state.fontStyle,
      state.supportRichText,
      state.horizontalOverflow,
      state.verticalOverflow,
      `${width}x${height}`,
      `outline:${pad}:${outlineCss}`,
      `dpr:${state.dpr}`,
      `fontEpoch:${this.fontEpoch}`,
    ].join('\u0000');
    if (record.textKey === key) {
      record.textState = { ...state, width, height };
      return;
    }

    record.textKey = key;
    record.textState = { ...state, width, height };
    record.textVersions += 1;

    const dpr = state.dpr;
    const texWidth = Math.ceil((width + padPx * 2) * dpr);
    const texHeight = Math.ceil((height + padPx * 2) * dpr);

    // 首次光栅化进共享图集（文本与纯色图片因此共用一份材质、可以合批）；
    // 同一段文本第二次变化 = 动态文本（状态栏、角度回显……），迁出图集：
    // 否则每次改字都要把整张 2048² 图集重新上传，比省下的 draw call 更贵
    if (record.textVersions > 1 && record.atlasSlot) {
      record.atlasSlot = null;
      record.atlasPage = null;
    }
    if (record.textVersions === 1) {
      // 一页放不下会自动开下一页（最多 3 页），仍然保住「文本合批」
      const allocated = this.allocateTextSlot(texWidth, texHeight);
      record.atlasSlot = allocated?.slot ?? null;
      record.atlasPage = allocated?.page ?? null;
    }
    const atlas = record.atlasPage;

    // 光栅画布按 dpr 超采样（纹理整张映射回原 rect，UV/网格不变）：
    // 绘制坐标系仍是 width/height（屏幕像素），先 scale 再画即可；
    // 带描边时画布四周各外扩 padPx，并 translate 回来，绘制坐标保持不变。
    // 图集模式：先把上下文平移到该区域左上角，其余绘制逻辑两路完全一致。
    const slot = atlas ? record.atlasSlot : null;
    let context: CanvasRenderingContext2D | null = null;
    if (slot && atlas) {
      const atlasContext = atlas.context;
      atlasContext.save();
      atlasContext.clearRect(slot.x, slot.y, slot.width, slot.height);
      atlasContext.translate(slot.x, slot.y);
      context = atlasContext;
      record.texture = atlas.texture;
      record.uvWindow = atlas.windowOf(slot);
      atlas.markDirty();
    } else {
      // 尺寸没变就复用同一份 canvas / 纹理：动态文本每帧改字时若新建
      // CanvasTexture，材质 key（texture.uuid）随之变化 —— 材质缓存无限膨胀，
      // 已合批的分段也会被打断（整画布重新分段）
      const reusable = record.ownedTexture?.image as HTMLCanvasElement | undefined;
      if (reusable && reusable.width === texWidth && reusable.height === texHeight) {
        const reuseContext = reusable.getContext('2d');
        if (!reuseContext) return;
        // 上次绘制留下的 scale/translate 必须先复位，才能清空整张画布
        reuseContext.setTransform(1, 0, 0, 1, 0, 0);
        reuseContext.clearRect(0, 0, reusable.width, reusable.height);
        context = reuseContext;
        record.texture = record.ownedTexture;
        (record.ownedTexture as THREE.CanvasTexture).needsUpdate = true;
      } else {
        const canvas = getThreePlatform().createCanvas();
        canvas.width = texWidth;
        canvas.height = texHeight;
        context = canvas.getContext('2d');
        if (!context) return;
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        record.ownedTexture?.dispose();
        record.ownedTexture = texture;
        record.texture = texture;
      }
      record.uvWindow = null;
    }
    context.scale(dpr, dpr);
    if (padPx > 0) context.translate(padPx, padPx);

    const fontPx = state.fontSize * rasterScale;
    const lineHeight = fontPx * 1.2;
    const bold = state.fontStyle === 'Bold' || state.fontStyle === 'BoldAndItalic';
    const italic = state.fontStyle === 'Italic' || state.fontStyle === 'BoldAndItalic';
    const baseFont = cssFontOf(state, fontPx, bold, italic);

    context.clearRect(-padPx, -padPx, width + padPx * 2, height + padPx * 2);
    context.textBaseline = 'middle';

    // strokeText 的笔宽是「居中于字形轮廓」，所以外扩 width 需要 2 × width；
    // lineJoin/lineCap 用 round：SDF 的距离场扩张本身就是圆角，这样两端观感最接近
    const strokeWidth = pad * rasterScale * 2;
    if (strokeWidth > 0) {
      context.lineWidth = strokeWidth;
      context.lineJoin = 'round';
      context.lineCap = 'round';
      context.strokeStyle = outlineCss;
    }

    // 行内容：富文本按 run 分段（粗体/斜体/颜色/字号）；普通文本整行一段
    // （supportRichText=false 时标签按字面渲染，与 Unity 行为一致）
    // 水平 Overflow = 不换行（对齐 Unity HorizontalWrapMode.Overflow）
    const wrapWidth = state.horizontalOverflow === 'Overflow' ? Number.POSITIVE_INFINITY : width;
    const lines = state.supportRichText
      ? wrapRichLines(context, parseRichText(state.text, { fontSize: state.fontSize }), wrapWidth, state, fontPx)
      : wrapLines(context, state.text, wrapWidth).map((line) => [{ text: line, font: baseFont, color: '#ffffff' }]);
    const contentHeight = lines.length * lineHeight;
    const verticalAlign = state.alignment.startsWith('Upper')
      ? 0
      : state.alignment.startsWith('Lower')
        ? 2
        : 1;
    const top =
      verticalAlign === 0 ? 0 : verticalAlign === 1 ? (height - contentHeight) / 2 : height - contentHeight;
    const horizontalAlign = state.alignment.endsWith('Left') ? 0 : state.alignment.endsWith('Right') ? 2 : 1;

    for (let i = 0; i < lines.length; i++) {
      const segments = lines[i];
      if (segments.length === 0) continue;
      const lineTop = top + i * lineHeight;
      // 垂直 Truncate：整行都在 rect 外的直接跳过（对齐 Unity VerticalWrapMode.Truncate）；
      // 画布本身只有 rect 大小，半行仍会被自然裁掉
      if (state.verticalOverflow === 'Truncate' && (lineTop >= height || lineTop + lineHeight <= 0)) continue;
      const lineWidth = measureSegments(context, segments);
      const x =
        horizontalAlign === 0 ? 0 : horizontalAlign === 1 ? (width - lineWidth) / 2 : width - lineWidth;
      const baselineY = lineTop + lineHeight / 2;
      // 先描边（整行），再填充：两遍用同一组光标位置，描边与字形必然对齐
      if (strokeWidth > 0) {
        let strokeCursor = x;
        for (const segment of segments) {
          context.font = segment.font;
          context.strokeText(segment.text, strokeCursor, baselineY);
          strokeCursor += context.measureText(segment.text).width;
        }
      }
      // 平台不认 bold 时做合成粗体：同一段再画一次、右移 ~6% 字号（不改变排版宽度）
      const fakeBold = !supportsNativeBold();
      const boldOffset = Math.max(rasterScale, fontPx * 0.06);
      let cursor = x;
      for (const segment of segments) {
        context.font = segment.font;
        context.fillStyle = segment.color;
        context.fillText(segment.text, cursor, baselineY);
        if (fakeBold && FONT_BOLD_RE.test(segment.font)) {
          context.fillText(segment.text, cursor + boldOffset, baselineY);
        }
        cursor += context.measureText(segment.text).width;
      }
    }

    // 图集模式：还原上下文（save 于区域平移之前）
    if (slot && atlas) atlas.context.restore();

    this.syncMaterial(record);
    // 图集模式几何 UV 取图集窗口，独立纹理用满 0..1
    this.applyUvWindow(record);
    for (const effect of record.effectRecords) {
      effect.material.map = record.texture;
      effect.material.needsUpdate = true;
    }

    // 描边宽度变化会改变纹理外扩的 padding（rect 可能没变），网格尺寸跟着同步
    const scale = rasterScale;
    const size = this.meshSizeOf(record);
    record.mesh?.scale.set(
      Math.max(size.width, 0.0001) * scale,
      Math.max(size.height, 0.0001) * scale,
      1,
    );
    this.applyEffectTransforms(record, scale);
    // UV 变化：只重烘包含该节点的批次（材质是否变化由 syncMaterial 负责标分段脏）
    this.markBatchGeometryDirty(record);
  }

  /** 文本几何 UV：图集窗口（null = 用满整张纹理，即独立光栅画布） */
  private applyUvWindow(record: NodeRecord): void {
    const attribute = record.geometry?.getAttribute('uv') as THREE.BufferAttribute | undefined;
    if (!attribute || attribute.count < 4) return;
    const window_ = record.uvWindow;
    if (window_) {
      attribute.setXY(0, window_.u0, window_.v1); // 左上
      attribute.setXY(1, window_.u1, window_.v1); // 右上
      attribute.setXY(2, window_.u0, window_.v0); // 左下
      attribute.setXY(3, window_.u1, window_.v0); // 右下
    } else {
      attribute.setXY(0, 0, 1);
      attribute.setXY(1, 1, 1);
      attribute.setXY(2, 0, 0);
      attribute.setXY(3, 1, 0);
    }
    attribute.needsUpdate = true;
  }

  /** Shadow / Outline：为每份效果参数建一个偏移副本网格（同一贴图、各自颜色） */
  private applyEffects(record: NodeRecord, effects: UGUIEffectParams[]): void {
    // 文本忽略偏移副本：Unity 端（TMP）同样忽略，文本描边统一走 textOutline
    // （Web = strokeText / Unity = SDF 材质），否则两端观感会分叉
    if (record.type === 'text') effects = [];
    const key = effects
      .map((effect) => `${effect.x},${effect.y},${effect.color.r},${effect.color.g},${effect.color.b},${effect.color.a}`)
      .join('|');
    if (record.effectsKey === key) return;
    record.effectsKey = key;

    for (const effect of record.effectRecords) {
      record.object.remove(effect.mesh);
      effect.material.dispose();
      effect.geometry.dispose();
    }
    record.effectRecords.length = 0;

    for (const params of effects) {
      const geometry = new THREE.PlaneGeometry(1, 1);
      const material = new THREE.MeshBasicMaterial({
        transparent: true,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
        // 同主材质：平面 UI 不需要「双面分两遍」，每个副本也只画一次
        forceSinglePass: true,
        color: new THREE.Color().setRGB(
          params.color.r / 255,
          params.color.g / 255,
          params.color.b / 255,
          THREE.SRGBColorSpace,
        ),
        opacity: params.color.a,
        map: record.material?.map ?? null,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.renderOrder = record.renderOrder - EFFECT_ORDER_OFFSET; // 副本垫在主图形下面
      mesh.visible = record.graphicVisible;
      record.object.add(mesh);
      record.effectRecords.push({ mesh, material, geometry, x: params.x, y: params.y });
    }

    this.applyEffectTransforms(record, record.canvasScale * this.screenScale());
    // 副本与主图形共用同一套 Image 几何（九宫格/填充形状一致）
    this.rebuildImageGeometry(record, true);
    // 新建的副本材质需要立刻带上当前裁剪平面
    this.applyClipPlanes(record);
  }

  /**
   * RectMask2D 裁剪：core 已把祖先链求成单一矩形，这里用 4 个世界空间平面截断。
   * 材质上的 clippingPlanes 由 MeshBasicMaterial 的裁剪分支处理，无需自定义 shader。
   */
  private applyClip(record: NodeRecord, clipRect: UGUIRect | null, clipKey?: string | null): void {
    if (clipKey !== undefined) record.clipKey = clipKey ?? '';
    record.clipRect = clipRect ? { ...clipRect } : null;
    const scale = record.canvasScale * this.screenScale();
    const root = this.records.get(record.canvasRootId);
    if (root?.canvasState?.renderMode === 'WorldSpace' && clipRect) {
      const { x, y, width, height } = clipRect;
      const quads = record.clipQuads?.length ? record.clipQuads : [[
        { x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height },
      ]];
      record.clipPlanes = worldClipPlanes(quads, root, this.screenScale());
    } else {
      record.clipPlanes = record.clipQuads?.length
        ? record.clipQuads.flatMap(quad => clipPlanesForQuad(quad, scale))
        : clipRect ? clipPlanesFor(clipRect, scale) : null;
    }
    this.applyClipPlanes(record);
    // 裁剪矩形变了：整块内容可能已滚出可视范围
    this.syncObjectVisibility(record);
  }

  private applyClipPlanes(record: NodeRecord): void {
    const planes = record.clipPlanes;
    // 主材质按「裁剪来源」共享：同一来源的节点裁剪矩形必然一致；
    // 滚动时矩形只是平移 → 直接更新这份共享材质的平面，不换材质、不打断合批
    this.syncMaterial(record);
    const material = record.material;
    if (material) {
      const previous = material.clippingPlanes?.length ?? 0;
      material.clippingPlanes = planes;
      // 裁剪平面数量变化会切换 shader 分支，必须重编译
      if ((planes?.length ?? 0) !== previous) material.needsUpdate = true;
    }

    // 特效副本各自持有材质，仍逐个设置
    for (const effect of record.effectRecords) {
      const effectMaterial = effect.material;
      const previous = effectMaterial.clippingPlanes?.length ?? 0;
      effectMaterial.clippingPlanes = planes;
      if ((planes?.length ?? 0) !== previous) effectMaterial.needsUpdate = true;
    }
  }

  /**
   * 按 Image 模式重建几何（Simple/Sliced/Tiled/Filled）。
   * force 时无视缓存键直接重建（贴图尺寸刚到位等场景）。
   */
  private rebuildImageGeometry(record: NodeRecord, force = false): void {
    if (!record.mesh || record.type !== 'image') return;

    fillImageSig(scratchImageSig, record.rect, record.imageState, record.textureSize, record.uvWindow);
    if (!force && record.imageSig && imageSigEquals(record.imageSig, scratchImageSig)) return;
    record.imageSig = { ...scratchImageSig };

    record.geometry?.dispose();
    record.geometry = buildImageGeometry(record.rect, record.imageState, record.textureSize, record.uvWindow);
    record.mesh.geometry = record.geometry;
    // 新几何没有顶点色属性，必须立刻补上（颜色走顶点色，材质是共享的）
    this.applyVertexColor(record);

    // 特效副本各自持有一份几何，避免清理副本时误伤主图形
    for (const effect of record.effectRecords) {
      effect.geometry.dispose();
      effect.geometry = buildImageGeometry(record.rect, record.imageState, record.textureSize, record.uvWindow);
      effect.mesh.geometry = effect.geometry;
    }
    this.markBatchGeometryDirty(record);
  }

  private applyEffectTransforms(record: NodeRecord, scale: number): void {
    if (record.effectRecords.length === 0) return;
    const pad = record.type === 'text' ? Math.max(record.textState?.outlineWidth ?? 0, 0) : 0;
    const width = Math.max(record.rect.width + pad * 2, 0.0001) * scale;
    const height = Math.max(record.rect.height + pad * 2, 0.0001) * scale;
    for (const effect of record.effectRecords) {
      effect.mesh.scale.set(width, height, 1);
      effect.mesh.position.set(effect.x * scale, -effect.y * scale, 0);
    }
  }

  /**
   * 网格目标尺寸（UI 单位）。文本带描边时纹理四周含外扩 padding，
   * 网格要同比放大才和 rect 对齐；中心不变，所以不影响定位与命中。
   */
  private meshSizeOf(record: NodeRecord): { width: number; height: number } {
    const pad = record.type === 'text' ? Math.max(record.textState?.outlineWidth ?? 0, 0) : 0;
    return { width: record.rect.width + pad * 2, height: record.rect.height + pad * 2 };
  }

  private applyCanvasScale(id: number, scale: number): void {
    const record = this.records.get(id);
    if (!record) return;
    record.canvasScale = scale;
    this.applyRect(record, this.currentRect(record));
    if (record.clipRect) this.applyClip(record, record.clipRect);
    for (const child of this.records.values()) {
      if (child.parentId === id) this.applyCanvasScale(child.id, scale);
    }
  }

  private canvasScaleOf(parentId: number): number {
    if (parentId < 0) return 1;
    const parent = this.records.get(parentId);
    return parent ? parent.canvasScale : 1;
  }

  private currentRect(record: NodeRecord): UGUIRect {
    return record.rect;
  }

  private intersectWorldCanvasNdc(
    root: NodeRecord,
    camera: THREE.Camera,
    ndcX: number,
    ndcY: number,
    allowOutside = false,
  ): { x: number; y: number; distance: number } | null {
    if (!root.active) return null;
    hitNdc.set(ndcX, ndcY);
    camera.updateMatrixWorld();
    hitRaycaster.setFromCamera(hitNdc, camera);

    root.object.updateWorldMatrix(true, false);
    hitNormal.set(0, 0, 1).applyQuaternion(root.object.getWorldQuaternion(hitQuaternion));
    hitPlane.setFromNormalAndCoplanarPoint(hitNormal, root.object.getWorldPosition(hitPosition));
    if (!hitRaycaster.ray.intersectPlane(hitPlane, hitPoint)) return null;

    // 检查交点是否落在相机近/远裁剪面 [near, far] 范围内（视图空间沿相机前方 -Z 的深度；
    // 用 getWorldPosition/getWorldQuaternion 计算，兼容不暴露 matrixWorldInverse 的 Native 相机包装）
    camera.getWorldPosition(hitPosition);
    hitNormal.set(0, 0, -1).applyQuaternion(camera.getWorldQuaternion(hitQuaternion));
    const viewZ =
      (hitPoint.x - hitPosition.x) * hitNormal.x +
      (hitPoint.y - hitPosition.y) * hitNormal.y +
      (hitPoint.z - hitPosition.z) * hitNormal.z;
    const camWithPlanes = camera as THREE.PerspectiveCamera | THREE.OrthographicCamera;
    if (typeof camWithPlanes.near === 'number' && viewZ < camWithPlanes.near) return null;
    if (typeof camWithPlanes.far === 'number' && viewZ > camWithPlanes.far) return null;

    const distance = hitPoint.distanceTo(hitRaycaster.ray.origin);
    const local = root.object.worldToLocal(hitPoint.clone());
    // 画布根对象在画布中心（applyRect 以中心摆放），local 是中心相对坐标
    const unit = root.canvasScale * this.screenScale();
    const x = local.x / unit + root.rect.width / 2;
    const y = root.rect.height / 2 - local.y / unit;
    if (!allowOutside && (x < 0 || y < 0 || x > root.rect.width || y > root.rect.height)) return null;

    // worldDepthTest=true 时检查前方是否有写入深度的 3D 模型挡住该交点
    if (!allowOutside && root.canvasState?.worldDepthTest === true) {
      const sceneRoot = this.worldScene?.() ?? null;
      if (sceneRoot && distance > 1e-4) {
        const prevNear = hitRaycaster.near;
        const prevFar = hitRaycaster.far;
        const prevMask = hitRaycaster.layers.mask;
        hitRaycaster.near = typeof camWithPlanes.near === 'number' && camWithPlanes.near > 0 ? camWithPlanes.near : 0;
        hitRaycaster.far = Math.max(hitRaycaster.near, distance - 1e-4);
        hitRaycaster.layers.mask = camera.layers.mask;
        let occluded = false;
        try {
          sceneRoot.updateMatrixWorld();
          const hits = hitRaycaster.intersectObject(sceneRoot, true);
          occluded = hits.some((h) => {
            const mesh = h.object as THREE.Mesh;
            if (!mesh.isMesh) return false;
            for (let object: THREE.Object3D | null = mesh; object; object = object.parent) {
              if (!object.visible) return false;
            }
            const mat = Array.isArray(mesh.material)
              ? mesh.material[h.face?.materialIndex ?? 0] : mesh.material;
            if (!mat || mat.visible === false || mat.depthWrite === false) return false;
            return h.distance < distance - 1e-4;
          });
        } finally {
          hitRaycaster.near = prevNear;
          hitRaycaster.far = prevFar;
          hitRaycaster.layers.mask = prevMask;
        }
        if (occluded) return null;
      }
    }

    // 命中点已在画布自身逻辑空间，先把根变换重新应用到逻辑 Canvas 坐标，
    // 再乘以 canvasScale 还原为 EventSystem / GraphicRaycaster 期望的 UI 视口坐标
    // （GraphicRaycaster.raycast 内部会再除以 canvas.scaleFactor）。
    const px = root.rect.x + root.pivot.x * root.rect.width;
    const py = root.rect.y + root.pivot.y * root.rect.height;
    const dx = (x + root.rect.x - px) * root.localScale.x;
    const dy = (y + root.rect.y - py) * root.localScale.y;
    const angle = root.localRotation * Math.PI / 180;
    const logicalX = px + Math.cos(angle) * dx - Math.sin(angle) * dy;
    const logicalY = py + Math.sin(angle) * dx + Math.cos(angle) * dy;
    return {
      x: logicalX * root.canvasScale,
      y: logicalY * root.canvasScale,
      distance,
    };
  }

  /**
   * 逐画布 WorldSpace 3D 射线命中（供 EventSystem 调用，支持多 3D 面板与 2D Overlay 共存）。
   */
  hitTestWorldCanvas(
    canvasNodeId: number,
    viewportX: number,
    viewportY: number,
    allowOutside = false,
  ): { x: number; y: number; distance: number } | null {
    const camera = this.resolveWorldCamera();
    const root = this.records.get(canvasNodeId);
    if (!camera || !root || root.type !== 'canvas' || root.parentId >= 0 || root.canvasState?.renderMode !== 'WorldSpace') {
      return null;
    }
    if (this.hierarchyDirty) this.updateHierarchy();

    const size = new THREE.Vector2();
    let logicalW = 0;
    let logicalH = 0;
    if (typeof this.renderer.getSize === 'function') {
      this.renderer.getSize(size);
      logicalW = size.x;
      logicalH = size.y;
    } else if (typeof this.renderer.getDrawingBufferSize === 'function') {
      this.renderer.getDrawingBufferSize(size);
      const pr = Math.max(this.renderer.getPixelRatio?.() ?? 1, 1);
      logicalW = size.x / pr;
      logicalH = size.y / pr;
    }
    const scale = this.screenScale();
    const vpW = (logicalW || this.renderer.domElement.clientWidth || this.renderer.domElement.width || 1) / scale;
    const vpH = (logicalH || this.renderer.domElement.clientHeight || this.renderer.domElement.height || 1) / scale;
    if (vpW <= 0 || vpH <= 0) return null;

    const ndcX = (viewportX / vpW) * 2 - 1;
    const ndcY = 1 - (viewportY / vpH) * 2;
    return this.intersectWorldCanvasNdc(root, camera, ndcX, ndcY, allowOutside);
  }

  /**
   * WorldSpace 指针命中：屏幕坐标（clientX/Y）→ 画布 UI 视口坐标。
   * 支持多个 WorldSpace 根画布，按相机到交点的距离取最近命中。
   */
  hitTestWorld(clientX: number, clientY: number): { x: number; y: number } | null {
    const camera = this.resolveWorldCamera();
    const roots = this.worldSpaceRootCanvases();
    if (roots.length === 0 || !camera) return null;
    // 命中用的是对象树位置：本帧 rect 变化可能还没落到对象上（延迟到 render）
    if (this.hierarchyDirty) this.updateHierarchy();

    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;

    let bestOverlayWorld: { x: number; y: number; sortOrder: number; id: number } | null = null;
    let bestDepthWorld: { x: number; y: number; distance: number; sortOrder: number; id: number } | null = null;
    for (const root of roots) {
      const hit = this.intersectWorldCanvasNdc(root, camera, ndcX, ndcY, false);
      if (!hit) continue;
      const sortOrder = root.canvasState?.sortOrder ?? 0;
      if (root.canvasState?.worldDepthTest === true) {
        const win =
          !bestDepthWorld ||
          hit.distance < bestDepthWorld.distance - 1e-4 ||
          (Math.abs(hit.distance - bestDepthWorld.distance) <= 1e-4 &&
            (sortOrder > bestDepthWorld.sortOrder ||
              (sortOrder === bestDepthWorld.sortOrder && root.id > bestDepthWorld.id)));
        if (win) bestDepthWorld = { x: hit.x, y: hit.y, distance: hit.distance, sortOrder, id: root.id };
      } else {
        const win =
          !bestOverlayWorld ||
          sortOrder > bestOverlayWorld.sortOrder ||
          (sortOrder === bestOverlayWorld.sortOrder && root.id > bestOverlayWorld.id);
        if (win) bestOverlayWorld = { x: hit.x, y: hit.y, sortOrder, id: root.id };
      }
    }
    const chosen = bestOverlayWorld ?? bestDepthWorld;
    return chosen ? { x: chosen.x, y: chosen.y } : null;
  }

  /** 所有 WorldSpace 根画布 */
  private worldSpaceRootCanvases(): NodeRecord[] {
    const roots: NodeRecord[] = [];
    for (const record of this.records.values()) {
      if (record.type === 'canvas' && record.parentId < 0 && record.canvasState?.renderMode === 'WorldSpace') {
        roots.push(record);
      }
    }
    return roots;
  }

  /** 是否存在 WorldSpace 根画布（保留用于兼容外部查询） */
  get hasWorldSpaceCanvas(): boolean {
    return this.worldSpaceRootCanvases().length > 0;
  }

  /** 渲染 pass 列表：无画布的散根对象排最前，其后按 sortOrder 排根画布 */
  private rootCanvasPasses(): Array<{ root: NodeRecord | null; subtree: NodeRecord[] }> {
    if (this.cachedPasses) return this.cachedPasses;
    this.canvasPassRebuilds += 1;

    const loose: NodeRecord[] = [];
    const canvasRoots: NodeRecord[] = [];
    // 一次遍历建好「父 → 子」索引，再做 DFS：O(N) 而不是 O(N²)
    const childrenOf = new Map<number, NodeRecord[]>();
    for (const record of this.records.values()) {
      if (record.parentId < 0) {
        if (record.type === 'canvas') canvasRoots.push(record);
        else loose.push(record);
        continue;
      }
      const siblings = childrenOf.get(record.parentId);
      if (siblings) siblings.push(record);
      else childrenOf.set(record.parentId, [record]);
    }
    const modeTier = (r: NodeRecord): number => {
      const mode = r.canvasState?.renderMode ?? 'Overlay';
      if (mode === 'WorldSpace') return r.canvasState?.worldDepthTest ? 0 : 1;
      if (mode === 'ScreenSpaceCamera') return 2;
      return 3;
    };
    canvasRoots.sort(
      (a, b) =>
        modeTier(a) - modeTier(b) ||
        (a.canvasState?.sortOrder ?? 0) - (b.canvasState?.sortOrder ?? 0) ||
        a.id - b.id,
    );

    const collect = (record: NodeRecord, out: NodeRecord[]): void => {
      out.push(record);
      const children = childrenOf.get(record.id);
      if (!children) return;
      for (const child of children) collect(child, out);
    };

    const passes: Array<{ root: NodeRecord | null; subtree: NodeRecord[] }> = [];
    if (loose.length > 0) {
      const subtree: NodeRecord[] = [];
      for (const record of loose) collect(record, subtree);
      passes.push({ root: null, subtree });
    }
    for (const root of canvasRoots) {
      const subtree: NodeRecord[] = [];
      collect(root, subtree);
      passes.push({ root, subtree });
    }
    this.cachedPasses = passes;
    return passes;
  }

  /**
   * 按指定根 Canvas 的模式准备相机并返回本帧应使用的相机（null = 无画布回落 Overlay）：
   * - Overlay：正交相机（坐标即 UI 像素）；
   * - ScreenSpaceCamera：透视相机放在画布中心正前方 planeDistance 处，
   *   fov 由「画布恰好铺满视口」反推，UI 几何坐标与 Overlay 完全一致；
   * - WorldSpace：用 setWorldCamera 注入的外部相机，画布对象按 world 摆放
   *   （见 applyCanvasTransform），未注入时回落正交相机。
   */
  private syncCamera(root: NodeRecord | null): THREE.Camera {
    let width = this.renderer.domElement.clientWidth || this.renderer.domElement.width || 1;
    let height = this.renderer.domElement.clientHeight || this.renderer.domElement.height || 1;

    // 用根 Canvas 的 rect × scaleFactor 推导屏幕尺寸（Overlay 画布铺满视口）
    if (root) {
      const scale = root.canvasScale * this.screenScale();
      width = Math.max(1, root.rect.width * scale);
      height = Math.max(1, root.rect.height * scale);
    }

    const mode = root?.canvasState?.renderMode ?? 'Overlay';
    if (mode === 'ScreenSpaceCamera') {
      const distance = Math.max(root?.canvasState?.planeDistance ?? 100, 1);
      // 画布在 z=0 平面，坐标范围 x:0..w / y:0..-h；相机对准画布中心
      const center = new THREE.Vector3(width / 2, -height / 2, 0);
      this.perspCamera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(height / 2 / distance));
      this.perspCamera.aspect = width / height;
      this.perspCamera.near = distance / 100;
      this.perspCamera.far = distance * 10;
      this.perspCamera.position.set(center.x, center.y, distance);
      this.perspCamera.lookAt(center);
      this.perspCamera.updateProjectionMatrix();
      return this.perspCamera;
    }

    const activeWorldCam = this.resolveWorldCamera();
    if (mode === 'WorldSpace' && activeWorldCam) {
      return activeWorldCam;
    }

    this.camera.left = 0;
    this.camera.right = width;
    this.camera.top = 0;
    this.camera.bottom = -height;
    this.camera.updateProjectionMatrix();
    return this.camera;
  }

  /** WorldSpace 画布：把 3D 摆放写到画布根对象上；其余模式复位 */
  private applyCanvasTransform(record: NodeRecord): void {
    const state = record.canvasState;
    if (record.type !== 'canvas' || record.parentId >= 0 || !state) return;

    if (state.renderMode !== 'WorldSpace') {
      // position 由 applyRect 统一摆放（画布中心），这里只复位旋转；
      // 缩放复位到节点自身的 localScale（updateHierarchy 同口径，幂等）
      record.object.rotation.set(0, 0, -record.localRotation * Math.PI / 180);
      record.object.scale.set(record.localScale.x, record.localScale.y, 1);
      return;
    }

    this.worldClipDirty = true;
    const world = state.world;
    const position = world?.position ?? { x: 0, y: 0, z: 0 };
    const rotation = world?.rotation ?? { x: 0, y: 0, z: 0 };
    record.object.position.set(position.x, position.y, position.z);
    // 欧拉角顺序对齐 Unity：Quaternion.Euler / localEulerAngles 是 ZXY 序，
    // 而 three 默认 XYZ —— 多轴组合（如微倾 + 偏航）时两者结果不同。
    // 注意：手性差异（Unity 左手 / three 右手）是引擎级既有约定（3D 物体同样按
    // 原始四元数直传，由相机摆放消化），UGUI 只保证「同一组数字的解释顺序」一致。
    record.object.rotation.set(
      THREE.MathUtils.degToRad(rotation.x),
      THREE.MathUtils.degToRad(rotation.y),
      THREE.MathUtils.degToRad(rotation.z),
      'ZXY',
    );

    // 画布的二维局部旋转围绕面板法线，与世界欧拉角依次组合。
    if (record.localRotation !== 0) {
      const q = record.object.quaternion;
      const half = -record.localRotation * Math.PI / 360;
      const z = Math.sin(half), w = Math.cos(half);
      record.object.quaternion.set(q.x * w + q.y * z, q.y * w - q.x * z,
        q.z * w + q.w * z, q.w * w - q.z * z);
    }

    // 世界尺寸 → 缩放：子孙的局部坐标单位是「UI px × scaleFactor × screenScale」
    // （见 applyRect/updateHierarchy），所以基准宽度必须同口径换算，
    // 这样 size.width 才真的是面板在 world 里的宽度（与 Unity 端语义一致）。
    const size = world?.size ?? { width: 0, height: 0 };
    const screenScale = this.screenScale();
    const baseWidth = Math.max(record.rect.width * state.scaleFactor * screenScale, 1e-6);
    const baseHeight = Math.max(record.rect.height * state.scaleFactor * screenScale, 1e-6);
    const sx = size.width > 0 ? size.width / baseWidth : 1;
    // 只给宽度时纵向取同一比例（与 Unity 端 UGUISetCanvasWorld 的 sy = sx 一致）
    const sy = size.height > 0 ? size.height / baseHeight : sx;
    // WorldSpace 画布自身的 localScale 也乘进来（级联到整个面板子树）
    record.object.scale.set(sx * record.localScale.x, sy * record.localScale.y, 1);
  }

  private disposeRecord(record: NodeRecord): void {
    // 父子层级下不能直接 scene.remove（只对根节点有效）
    record.object.parent?.remove(record.object);
    if (record.ownedTexture) record.ownedTexture.dispose();
    // 主材质来自共享缓存，不能在这里 dispose（否则会连带其它节点变黑/失效）
    record.material = null;
    record.batch = null;
    record.geometry?.dispose();
    for (const effect of record.effectRecords) {
      effect.material.dispose();
      effect.geometry.dispose();
    }
    record.effectRecords.length = 0;
  }
}

/** 合批候选：纯图片、可见、无特效副本、几何带索引（文本/rawImage 不参与） */
/** 图片是否与页面同源（跨域图片不能画进图集：会污染 canvas 导致上传失败） */
function isSameOrigin(source: string): boolean {
  return getThreePlatform().isSameOrigin(source);
}

/**
 * 批次几何输入签名（FNV-1a）。
 *
 * 覆盖 mergeBatchGeometry 的全部输入：成员 id、顶点色、UV 窗口、
 * 「mesh 变换 + 祖先链（到共同祖先，不含）」的平移与缩放。
 * 签名不变 ⇒ 合并结果不变 ⇒ 可以跳过重烘（滚动平移 content 就属于这种）。
 */
function batchGeometryHash(members: NodeRecord[], ancestor: THREE.Object3D): number {
  let hash = 0x811c9dc5;
  const mix = (value: number): void => {
    // 量化到 1/1024，避免浮点噪声让签名永远不相等
    hash ^= Math.round(value * 1024) | 0;
    hash = Math.imul(hash, 0x01000193);
  };

  for (const record of members) {
    mix(record.id);
    mix(record.color.r);
    mix(record.color.g);
    mix(record.color.b);
    mix(record.color.a);

    const uv = record.uvWindow;
    if (uv) {
      mix(uv.u0);
      mix(uv.u1);
      mix(uv.v0);
      mix(uv.v1);
    } else {
      mix(1);
      mix(0);
    }

    const mesh = record.mesh;
    let scaleX = mesh ? mesh.scale.x : 1;
    let scaleY = mesh ? mesh.scale.y : 1;
    let offsetX = mesh ? mesh.position.x : 0;
    let offsetY = mesh ? mesh.position.y : 0;
    for (let node: THREE.Object3D | null = record.object; node && node !== ancestor; node = node.parent) {
      offsetX = node.position.x + node.scale.x * offsetX;
      offsetY = node.position.y + node.scale.y * offsetY;
      scaleX = node.scale.x * scaleX;
      scaleY = node.scale.y * scaleY;
    }
    mix(offsetX);
    mix(offsetY);
    mix(scaleX);
    mix(scaleY);
  }

  return hash >>> 0;
}

function isBatchable(record: NodeRecord): boolean {
  // 文本与纯色图片共用同一张动态图集纹理 → 同材质，可以一起合批
  if (record.type !== 'image' && record.type !== 'text') return false;
  if (!record.active || !record.graphicVisible) return false;
  // 全透明节点不提交渲染，自然也不进批次
  if (record.color.a <= ALPHA_VISIBLE_CUTOFF) return false;
  if (record.effectRecords.length > 0) return false;
  if (!record.mesh || !record.material || !record.geometry) return false;
  if (!record.geometry.getAttribute('position') || !record.geometry.getIndex()) return false;
  return true;
}

/** 沿 parentId 找到所属画布根 id（跨画布不能合批：每个画布是独立 pass） */
function canvasRootIdOf(records: Map<number, NodeRecord>, record: NodeRecord): number {
  let current: NodeRecord | undefined = record;
  while (current) {
    if (current.type === 'canvas') return current.id;
    current = current.parentId >= 0 ? records.get(current.parentId) : undefined;
  }
  return -1;
}

/** 最近共同祖先对象（批次挂在这里，祖先隐藏时批次一起隐藏） */
function commonAncestor(objects: THREE.Object3D[]): THREE.Object3D | null {
  let candidate = objects[0]?.parent ?? null;
  while (candidate) {
    if (objects.every((object) => isInside(object, candidate!))) return candidate;
    candidate = candidate.parent;
  }
  return null;
}

function isInside(object: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  for (let node = object.parent; node; node = node.parent) {
    if (node === ancestor) return true;
  }
  return false;
}

/** 链上（不含祖先）全部可见且没有旋转：能安全把顶点烘进祖先空间 */
function isChainPlain(object: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = object; node && node !== ancestor; node = node.parent) {
    if (!node.visible) return false;
    if (node.rotation.x !== 0 || node.rotation.y !== 0 || node.rotation.z !== 0) return false;
  }
  return true;
}

/**
 * 把成员的顶点烘进**共同祖先空间**后拼成一个几何。
 *
 * 变换链：`mesh.position/scale` → 逐层 `node.position + node.scale × p` 直到祖先（不含）。
 * 链上有旋转的成员已在 `isChainPlain` 里被排除，所以只处理平移与缩放。
 */
function mergeBatchGeometry(members: NodeRecord[], ancestor: THREE.Object3D): THREE.BufferGeometry | null {
  let vertexCount = 0;
  let indexCount = 0;
  for (const record of members) {
    const position = record.geometry?.getAttribute('position');
    const index = record.geometry?.getIndex();
    if (!position || !index) return null;
    vertexCount += position.count;
    indexCount += index.count;
  }

  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const colors = new Float32Array(vertexCount * 4);
  const indices = vertexCount > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);

  let vertexOffset = 0;
  let indexOffset = 0;
  for (const record of members) {
    const geometry = record.geometry!;
    const mesh = record.mesh!;
    const position = geometry.getAttribute('position');
    const uv = geometry.getAttribute('uv');
    const color = geometry.getAttribute('color');
    const index = geometry.getIndex()!;

    // 先过自身网格变换，再沿父链累乘到祖先（不含祖先自身的变换）
    let scaleX = mesh.scale.x;
    let scaleY = mesh.scale.y;
    let offsetX = mesh.position.x;
    let offsetY = mesh.position.y;
    let node: THREE.Object3D | null = record.object;
    while (node && node !== ancestor) {
      offsetX = node.position.x + node.scale.x * offsetX;
      offsetY = node.position.y + node.scale.y * offsetY;
      scaleX = node.scale.x * scaleX;
      scaleY = node.scale.y * scaleY;
      node = node.parent;
    }
    if (node !== ancestor) return null;

    for (let i = 0; i < position.count; i++) {
      const target = vertexOffset + i;
      positions[target * 3] = position.getX(i) * scaleX + offsetX;
      positions[target * 3 + 1] = position.getY(i) * scaleY + offsetY;
      positions[target * 3 + 2] = 0;
      if (uv) {
        uvs[target * 2] = uv.getX(i);
        uvs[target * 2 + 1] = uv.getY(i);
      }
      if (color) {
        colors[target * 4] = color.getX(i);
        colors[target * 4 + 1] = color.getY(i);
        colors[target * 4 + 2] = color.getZ(i);
        colors[target * 4 + 3] = color.getW(i);
      } else {
        colors[target * 4] = 1;
        colors[target * 4 + 1] = 1;
        colors[target * 4 + 2] = 1;
        colors[target * 4 + 3] = 1;
      }
    }
    for (let i = 0; i < index.count; i++) indices[indexOffset + i] = index.getX(i) + vertexOffset;
    vertexOffset += position.count;
    indexOffset += index.count;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 4));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  return merged;
}

/**
 * UI 坐标矩形 → 4 个世界空间裁剪平面（y 轴朝上，UI 的 y 向下取负）。
 * 保留满足 normal·p + constant >= 0 的一侧。
 */
/** 把逻辑 Canvas 中的遮罩边界投到 WorldSpace 画布平面。 */
function worldClipPlanes(quads: Array<Array<{ x: number; y: number }>>, root: NodeRecord, screenScale: number): THREE.Plane[] {
  root.object.updateWorldMatrix(true, false);
  const rect = root.rect, scale = root.localScale;
  if (!scale.x || !scale.y) return [new THREE.Plane(new THREE.Vector3(1, 0, 0), -1e20)];
  const px = rect.x + root.pivot.x * rect.width, py = rect.y + root.pivot.y * rect.height;
  const angle = root.localRotation * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  const unit = root.canvasScale * screenScale;
  const project = (p: { x: number; y: number }): THREE.Vector3 => {
    const dx = p.x - px, dy = p.y - py;
    const x = px + (c * dx + s * dy) / scale.x;
    const y = py + (-s * dx + c * dy) / scale.y;
    return new THREE.Vector3((x - rect.x - rect.width / 2) * unit,
      -(y - rect.y - rect.height / 2) * unit, 0).applyMatrix4(root.object.matrixWorld);
  };
  return quads.flatMap(quad => {
    if (quad.length !== 4) return [];
    const points = quad.map(project);
    const edge = points[1].clone().sub(points[0]);
    const across = points[2].clone().sub(points[0]);
    const normal = new THREE.Vector3().crossVectors(edge, across).normalize();
    const center = points[0].clone().add(points[2]).multiplyScalar(0.5);
    return points.map((a, i) => {
      const direction = points[(i + 1) % 4].clone().sub(a);
      const inward = new THREE.Vector3().crossVectors(normal, direction).normalize();
      if (inward.dot(center.clone().sub(a)) < 0) inward.multiplyScalar(-1);
      if (!inward.lengthSq()) return new THREE.Plane(new THREE.Vector3(1, 0, 0), -1e20);
      return new THREE.Plane().setFromNormalAndCoplanarPoint(inward, a);
    });
  });
}

/** 将 Canvas 四角转换为朝内的世界空间裁剪平面，支持镜像缩放。 */
function clipPlanesForQuad(quad: Array<{ x: number; y: number }>, scale: number): THREE.Plane[] {
  if (quad.length !== 4) return [];
  const points = quad.map(p => ({ x: p.x * scale, y: -p.y * scale }));
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const a = points[i], b = points[(i + 1) % 4];
    area += a.x * b.y - b.x * a.y;
  }
  const sign = area >= 0 ? 1 : -1;
  return points.map((a, i) => {
    const b = points[(i + 1) % 4];
    const dx = b.x - a.x, dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (!length) return new THREE.Plane(new THREE.Vector3(1, 0, 0), -1e20);
    const nx = -dy / length * sign, ny = dx / length * sign;
    return new THREE.Plane(new THREE.Vector3(nx, ny, 0), -(nx * a.x + ny * a.y));
  });
}

function clipPlanesFor(rect: UGUIRect, scale: number): THREE.Plane[] {
  const left = rect.x * scale;
  const right = (rect.x + rect.width) * scale;
  const top = -rect.y * scale;
  const bottom = -(rect.y + rect.height) * scale;

  return [
    new THREE.Plane(new THREE.Vector3(1, 0, 0), -left),
    new THREE.Plane(new THREE.Vector3(-1, 0, 0), right),
    // top/bottom 已经带 UI y 取负后的符号，平面常数要直接用它们，不能再取反
    new THREE.Plane(new THREE.Vector3(0, -1, 0), top),
    new THREE.Plane(new THREE.Vector3(0, 1, 0), -bottom),
  ];
}

// ---------------------------------------------------------------- 材质预设

/** 已注册的材质预设：Graphic.material → MeshBasicMaterial 覆盖参数 */
const materialPresets = new Map<string, THREE.MeshBasicMaterialParameters>();
const warnedMaterials = new Set<string>();

// WorldSpace 命中测试的复用临时对象（每帧多次调用，避免 GC）
const hitRaycaster = new THREE.Raycaster();
const hitNdc = new THREE.Vector2();
const hitPlane = new THREE.Plane();
const hitPoint = new THREE.Vector3();
const hitNormal = new THREE.Vector3();
const hitQuaternion = new THREE.Quaternion();
const hitPosition = new THREE.Vector3();

/**
 * 注册 UI 材质预设（core 的 Graphic.material 按名引用）。
 * 内置预设：'Additive'（加法发光）、'Multiply'（乘法变暗）。
 * 预设参数会覆盖到节点的 MeshBasicMaterial 上，换预设时先恢复默认。
 */
export function defineUIMaterial(name: string, params: THREE.MeshBasicMaterialParameters): void {
  materialPresets.set(name, { ...params });
}

defineUIMaterial('Additive', { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false });
defineUIMaterial('Multiply', { blending: THREE.MultiplyBlending, transparent: true, depthWrite: false });

// ---------------------------------------------------------------- Image 几何（Simple/Sliced/Tiled/Filled）

/** 两个矩形是否相交（UI 画布绝对坐标，左上原点） */
function rectsIntersect(a: UGUIRect, b: UGUIRect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

/** 协议没给九宫格（四边全 0）时，回落到资产元数据里的 slice */
function isBorderEmpty(border: UGUIImageBorder): boolean {
  return border.left === 0 && border.top === 0 && border.right === 0 && border.bottom === 0;
}

/** 归一化 UV 窗口（v0 底 / v1 顶）；null = 用满整张纹理 */
type UvWindow = { u0: number; u1: number; v0: number; v1: number } | null;

/**
 * 几何缓存签名（数值版）。
 *
 * 之前用模板字符串拼 key：滚动时每帧上千次 rect diff，每次都要 6 次 toFixed + join，
 * 在手机上就是白白的分配与 GC。数值比较零分配。
 */
interface ImageSig {
  type: string;
  method: string;
  origin: string;
  amount: number;
  aspect: number;
  width: number;
  height: number;
  texWidth: number;
  texHeight: number;
  borderLeft: number;
  borderTop: number;
  borderRight: number;
  borderBottom: number;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

const scratchImageSig: ImageSig = {
  type: '',
  method: '',
  origin: '',
  amount: 0,
  aspect: 0,
  width: 0,
  height: 0,
  texWidth: 0,
  texHeight: 0,
  borderLeft: 0,
  borderTop: 0,
  borderRight: 0,
  borderBottom: 0,
  u0: -1,
  u1: -1,
  v0: -1,
  v1: -1,
};

/** 把当前输入写进签名（写进共享 scratch，避免每次分配） */
function fillImageSig(
  sig: ImageSig,
  rect: UGUIRect,
  state: ImageState,
  texSize: TextureSize | null,
  uvWindow: UvWindow,
): void {
  const border = state.border;
  // 只有 Sliced/Tiled 的几何随目标尺寸变化，Simple/Filled 由 mesh.scale 负责缩放
  const needsRect = state.type === 'Sliced' || state.type === 'Tiled';
  sig.type = state.type;
  sig.method = state.method;
  sig.origin = state.origin;
  sig.amount = Math.round(state.amount * 10000);
  sig.aspect = state.preserveAspect ? 1 : 0;
  sig.width = needsRect ? Math.round(rect.width * 100) : 0;
  sig.height = needsRect ? Math.round(rect.height * 100) : 0;
  sig.texWidth = texSize ? texSize.width : 0;
  sig.texHeight = texSize ? texSize.height : 0;
  sig.borderLeft = border.left;
  sig.borderTop = border.top;
  sig.borderRight = border.right;
  sig.borderBottom = border.bottom;
  sig.u0 = uvWindow ? Math.round(uvWindow.u0 * 100000) : -1;
  sig.u1 = uvWindow ? Math.round(uvWindow.u1 * 100000) : -1;
  sig.v0 = uvWindow ? Math.round(uvWindow.v0 * 100000) : -1;
  sig.v1 = uvWindow ? Math.round(uvWindow.v1 * 100000) : -1;
}

function imageSigEquals(a: ImageSig, b: ImageSig): boolean {
  return (
    a.type === b.type &&
    a.method === b.method &&
    a.origin === b.origin &&
    a.amount === b.amount &&
    a.aspect === b.aspect &&
    a.width === b.width &&
    a.height === b.height &&
    a.texWidth === b.texWidth &&
    a.texHeight === b.texHeight &&
    a.borderLeft === b.borderLeft &&
    a.borderTop === b.borderTop &&
    a.borderRight === b.borderRight &&
    a.borderBottom === b.borderBottom &&
    a.u0 === b.u0 &&
    a.u1 === b.u1 &&
    a.v0 === b.v0 &&
    a.v1 === b.v1
  );
}

/** 单位空间四边形：[fx0, fx1, fy0, fy1, u0, u1, v0, v1]，fy 自顶向下，v0 对应顶边 */
type Quad = [number, number, number, number, number, number, number, number];

/**
 * 生成 Image 几何（局部单位矩形，外层 mesh.scale 负责缩放到实际尺寸）。
 * 这样九宫格边框在目标矩形变小时能按比例收缩，填充裁剪也不依赖贴图重复模式。
 */
function buildImageGeometry(
  rect: UGUIRect,
  state: ImageState,
  texSize: TextureSize | null,
  uvWindow: UvWindow,
): THREE.BufferGeometry {
  if (state.type === 'Filled' && state.method === 'Radial360') {
    return radialFanGeometry(state, uvWindow);
  }

  const quads: Quad[] = [];
  const width = Math.max(rect.width, 0.0001);
  const height = Math.max(rect.height, 0.0001);

  if (state.type === 'Filled') {
    appendFilled(quads, state);
  } else if ((state.type === 'Sliced' || state.type === 'Tiled') && texSize) {
    appendSliced(quads, width, height, state, texSize, state.type === 'Tiled');
  } else {
    appendSimple(quads, state, width, height, texSize);
  }

  return quadsToGeometry(quads, uvWindow);
}

/**
 * Radial360 环形填充：以画布中心为圆心的扇形三角扇（内接椭圆，椭圆度随 rect 比例）。
 * 屏幕坐标（y 向下）内从 origin 出发顺时针扫过 amount × 360°，与 Unity 行为一致；
 * UV 与单位坐标线性对应（u=fx，v 随全局约定 v=1 在贴图顶部），效果副本/遮罩走同一几何。
 */
function radialFanGeometry(state: ImageState, uvWindow: UvWindow): THREE.BufferGeometry {
  const amount = Math.max(0, Math.min(1, state.amount));
  // 起点（局部坐标 x 右 y 上，CCW 正向）：Bottom=向下 Right=向右 Top=向上 Left=向左
  const startAngle =
    state.origin === 'Right' ? 0 : state.origin === 'Top' ? Math.PI / 2 : state.origin === 'Left' ? Math.PI : -Math.PI / 2;
  // 顺时针 = CCW 角度递减
  const endAngle = startAngle - amount * Math.PI * 2;
  const segments = Math.max(1, Math.ceil(64 * amount));

  // 顶点 0 是圆心（UV 取中点），其余沿椭圆弧展开
  const vertexCount = segments + 2;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  positions[0] = 0;
  positions[1] = 0;
  uvs[0] = mapU(0.5, uvWindow);
  uvs[1] = mapV(0.5, uvWindow);
  for (let i = 0; i <= segments; i++) {
    const angle = startAngle + ((endAngle - startAngle) * i) / segments;
    // 局部单位矩形 x ∈ [-0.5,0.5]，y 向上；屏幕半径 0.5（fx/fy 空间的内接椭圆）
    const x = Math.cos(angle) * 0.5;
    const y = Math.sin(angle) * 0.5;
    const o = (i + 1) * 3;
    positions[o] = x;
    positions[o + 1] = y;
    // 与 appendSimple/appendSliced 同一 UV 约定：v = 1 - fy（顶部 v=1，flipY 贴图）
    uvs[(i + 1) * 2] = mapU(x + 0.5, uvWindow);
    uvs[(i + 1) * 2 + 1] = mapV(0.5 + y, uvWindow);
  }

  const indices: number[] = [];
  for (let i = 1; i <= segments; i++) {
    indices.push(0, i, i + 1);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

function appendSimple(
  out: Quad[],
  state: ImageState,
  width: number,
  height: number,
  texSize: TextureSize | null,
): void {
  let fx0 = 0;
  let fx1 = 1;
  let fy0 = 0;
  let fy1 = 1;

  // preserveAspect：按贴图比例内接居中（留空处透明）
  if (state.preserveAspect && texSize && texSize.width > 0 && texSize.height > 0) {
    const rectAspect = width / height;
    const texAspect = texSize.width / texSize.height;
    if (texAspect > rectAspect) {
      const k = rectAspect / texAspect;
      fy0 = (1 - k) / 2;
      fy1 = 1 - fy0;
    } else {
      const k = texAspect / rectAspect;
      fx0 = (1 - k) / 2;
      fx1 = 1 - fx0;
    }
  }

  out.push([fx0, fx1, fy0, fy1, 0, 1, 1, 0]);
}

function appendSliced(
  out: Quad[],
  width: number,
  height: number,
  state: ImageState,
  texSize: TextureSize,
  tiled: boolean,
): void {
  const { width: tw, height: th } = texSize;
  const border = state.border;

  // 边框按贴图像素给出；目标矩形不够大时对半收缩（与 Unity 一致）
  const bl = Math.min(Math.max(border.left, 0), tw / 2, width / 2);
  const br = Math.min(Math.max(border.right, 0), tw / 2, width / 2);
  const bt = Math.min(Math.max(border.top, 0), th / 2, height / 2);
  const bb = Math.min(Math.max(border.bottom, 0), th / 2, height / 2);

  const xs = [0, bl / width, 1 - br / width, 1];
  const ys = [0, bt / height, 1 - bb / height, 1];
  const us = [0, bl / tw, 1 - br / tw, 1];
  const vs = [1, 1 - bt / th, bb / th, 0];

  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      const fx0 = xs[col];
      const fx1 = xs[col + 1];
      const fy0 = ys[row];
      const fy1 = ys[row + 1];
      const dw = (fx1 - fx0) * width;
      const dh = (fy1 - fy0) * height;
      if (dw <= 0.0001 || dh <= 0.0001) continue;

      const su0 = us[col];
      const su1 = us[col + 1];
      const sv0 = vs[row];
      const sv1 = vs[row + 1];
      const sw = (su1 - su0) * tw;
      const sh = (sv0 - sv1) * th;

      // Tiled：按源像素尺寸平铺，避免中段被拉伸
      const nx = tiled && sw > 0.0001 ? Math.max(1, Math.round(dw / sw)) : 1;
      const ny = tiled && sh > 0.0001 ? Math.max(1, Math.round(dh / sh)) : 1;

      for (let i = 0; i < nx; i++) {
        const x0 = fx0 + ((fx1 - fx0) * i) / nx;
        const x1 = fx0 + ((fx1 - fx0) * (i + 1)) / nx;
        for (let j = 0; j < ny; j++) {
          const y0 = fy0 + ((fy1 - fy0) * j) / ny;
          const y1 = fy0 + ((fy1 - fy0) * (j + 1)) / ny;
          out.push([x0, x1, y0, y1, su0, su1, sv0, sv1]);
        }
      }
    }
  }
}

function appendFilled(out: Quad[], state: ImageState): void {
  const amount = Math.max(0, Math.min(1, state.amount));
  if (amount <= 0.0001) return;

  if (state.method === 'Vertical') {
    // 原点 Bottom：从下往上长；v 轴 0 在底边
    if (state.origin === 'Bottom') {
      out.push([0, 1, 1 - amount, 1, 0, 1, amount, 0]);
    } else {
      out.push([0, 1, 0, amount, 0, 1, 1, 1 - amount]);
    }
    return;
  }

  // 原点 Right：从右往左长
  if (state.origin === 'Right') {
    out.push([1 - amount, 1, 0, 1, 1 - amount, 1, 1, 0]);
  } else {
    out.push([0, amount, 0, 1, 0, amount, 1, 0]);
  }
}

/** 把「子图空间 UV（0..1）」映射进图集大图上的窗口；无窗口时原样返回 */
function mapU(u: number, window: UvWindow): number {
  return window ? window.u0 + u * (window.u1 - window.u0) : u;
}

function mapV(v: number, window: UvWindow): number {
  return window ? window.v0 + v * (window.v1 - window.v0) : v;
}

function quadsToGeometry(quads: Quad[], uvWindow: UvWindow): THREE.BufferGeometry {
  const positions = new Float32Array(quads.length * 4 * 3);
  const uvs = new Float32Array(quads.length * 4 * 2);
  const indices: number[] = [];

  let p = 0;
  let t = 0;
  quads.forEach(([fx0, fx1, fy0, fy1, u0, u1, v0, v1], quad) => {
    // 单位矩形：x ∈ [-0.5, 0.5]，y 向上（fy 自顶向下，需翻转）
    const x0 = fx0 - 0.5;
    const x1 = fx1 - 0.5;
    const yTop = 0.5 - fy0;
    const yBottom = 0.5 - fy1;
    const vertices = [
      [x0, yTop, mapU(u0, uvWindow), mapV(v0, uvWindow)],
      [x1, yTop, mapU(u1, uvWindow), mapV(v0, uvWindow)],
      [x0, yBottom, mapU(u0, uvWindow), mapV(v1, uvWindow)],
      [x1, yBottom, mapU(u1, uvWindow), mapV(v1, uvWindow)],
    ];
    for (const [x, y, u, v] of vertices) {
      positions[p++] = x;
      positions[p++] = y;
      positions[p++] = 0;
      uvs[t++] = u;
      uvs[t++] = v;
    }
    const base = quad * 4;
    indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
  });

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

/** 贪心断行：拉丁按词、空白跟随、CJK 逐字（与 core Text 的换行策略一致） */
function wrapLines(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (maxWidth <= 0) return text.split('\n');
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (paragraph === '') {
      lines.push('');
      continue;
    }
    const tokens = paragraph.match(/[A-Za-z0-9._'-]+|\s+|./gu) ?? [];
    let line = '';
    for (const token of tokens) {
      if (line !== '' && context.measureText(line + token).width > maxWidth) {
        lines.push(line);
        line = token.trimStart();
      } else {
        line += token;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** 富文本行片段：同样式的连续文本，整段一次 fillText */
interface LineSegment {
  text: string;
  font: string;
  color: string;
}

/** 判断 css font 字符串里是否带粗体（用于合成粗体） */
const FONT_BOLD_RE = /(^|\s)bold(\s|$)/;

/** 组装 canvas 的 font 字符串（字体族空 = 平台默认字体：浏览器是 HaoTS Sans，小游戏是系统字体） */
function cssFontOf(state: TextState, px: number, bold: boolean, italic: boolean): string {
  return `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${px}px ${state.font || platformFontFamily()}`;
}

/** 描边色（绝对值）→ css；alpha 保留，半透明描边可叠加 */
function cssColorOf(color: RGBA): string {
  return `rgba(${Math.round(color.r)},${Math.round(color.g)},${Math.round(color.b)},${color.a})`;
}

/**
 * UGUI 贴图统一按 sRGB 采样（对齐 Unity TextureImporter 普通贴图 sRGB=true）。
 * three r152+ 的纹理默认 NoColorSpace，会被当成线性数据直接输出 → 画面发白；
 * 这里显式声明色彩空间，让渲染器做 sRGB → linear 解码。
 *
 * 例外：相机 RenderTexture（RawImage 的 `rt://` 纹理）内容本来就是 linear，
 * 由 `createRenderTexture` 打上 `keepLinear` 标记，跳过 sRGB 声明。
 */
function sRGBTexture(texture: THREE.Texture): THREE.Texture {
  if (texture.userData.keepLinear) return texture;
  if (texture.colorSpace !== THREE.SRGBColorSpace) {
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
  }
  return texture;
}

/** run 颜色 → css；null = 继承 Graphic.color（纹理画白，由材质色染色） */
function runColorCss(run: RichTextRun): string {
  const c = run.color;
  return c ? `rgba(${c.r},${c.g},${c.b},${c.a})` : '#ffffff';
}

function measureSegments(context: CanvasRenderingContext2D, segments: LineSegment[]): number {
  let width = 0;
  for (const segment of segments) {
    context.font = segment.font;
    width += context.measureText(segment.text).width;
  }
  return width;
}

/** run.text 内的 \n 按段落切分（样式保留到各段） */
function splitRunsByNewline(runs: RichTextRun[]): RichTextRun[][] {
  const paragraphs: RichTextRun[][] = [[]];
  for (const run of runs) {
    const parts = run.text.split('\n');
    parts.forEach((part, index) => {
      if (index > 0) paragraphs.push([]);
      if (part) paragraphs[paragraphs.length - 1].push({ ...run, text: part });
    });
  }
  return paragraphs;
}

/**
 * 富文本贪心断行：与 wrapLines 同款策略（拉丁按词、空白跟随、CJK 逐字），
 * 差别是 token 各自带样式，断行后按样式分段（相邻同样式 token 合并减少绘制次数）。
 */
function wrapRichLines(
  context: CanvasRenderingContext2D,
  runs: RichTextRun[],
  maxWidth: number,
  state: TextState,
  baseFontPx: number,
): LineSegment[][] {
  const TOKEN_RE = /[A-Za-z0-9._'-]+|\s+|./gu;
  const merge = (tokens: RichTextRun[]): LineSegment[] => {
    const segments: LineSegment[] = [];
    for (const token of tokens) {
      // 组件级 fontStyle 与 <b>/<i> 内联标签合成（漏了组件级会把 Bold 文本渲染成 Regular）
      const bold = fontBoldOf(state.fontStyle, token.bold);
      const italic = fontItalicOf(state.fontStyle, token.italic);
      const font = cssFontOf(state, token.sizeScale * baseFontPx, bold, italic);
      const color = runColorCss(token);
      const last = segments[segments.length - 1];
      if (last && last.font === font && last.color === color) last.text += token.text;
      else segments.push({ text: token.text, font, color });
    }
    return segments;
  };

  const lines: LineSegment[][] = [];
  for (const paragraph of splitRunsByNewline(runs)) {
    const tokens = paragraph.flatMap((run) =>
      (run.text.match(TOKEN_RE) ?? []).map((text) => ({ ...run, text })),
    );
    let current: RichTextRun[] = [];
    for (const token of tokens) {
      if (current.length > 0 && measureSegments(context, merge([...current, token])) > maxWidth) {
        lines.push(merge(current));
        const trimmed = { ...token, text: token.text.replace(/^\s+/, '') };
        current = trimmed.text ? [trimmed] : [];
      } else {
        current.push(token);
      }
    }
    lines.push(merge(current));
  }
  return lines;
}
