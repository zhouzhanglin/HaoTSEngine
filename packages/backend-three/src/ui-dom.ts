import type { IUIRenderer, UINode, UINodeType, UIStyle } from '@haots/core';
import { DEFAULT_FONT_FAMILY, getThreePlatform, loadDomImageUrl } from './platform';
import { offsetResourcesEnabled } from './resource-offset';
import { assetFontUrl, assetMetaUrl, loadRemoteManifest, resolveAssetUrl } from './remote';

/** UIStyle 的键 → 实际写入的 CSS 属性（用于样式变更时清理旧值） */
const KEY_TO_CSS: Record<string, string[]> = {
  position: ['position'],
  left: ['left'],
  top: ['top'],
  right: ['right'],
  bottom: ['bottom'],
  width: ['width'],
  height: ['height'],
  minWidth: ['minWidth'],
  minHeight: ['minHeight'],
  maxWidth: ['maxWidth'],
  maxHeight: ['maxHeight'],
  flexDirection: ['flexDirection'],
  justifyContent: ['justifyContent'],
  alignItems: ['alignItems'],
  flexGrow: ['flexGrow'],
  flexShrink: ['flexShrink'],
  flexWrap: ['flexWrap'],
  padding: ['padding'],
  paddingHorizontal: ['paddingLeft', 'paddingRight'],
  paddingVertical: ['paddingTop', 'paddingBottom'],
  paddingTop: ['paddingTop'],
  paddingRight: ['paddingRight'],
  paddingBottom: ['paddingBottom'],
  paddingLeft: ['paddingLeft'],
  margin: ['margin'],
  marginHorizontal: ['marginLeft', 'marginRight'],
  marginVertical: ['marginTop', 'marginBottom'],
  marginTop: ['marginTop'],
  marginRight: ['marginRight'],
  marginBottom: ['marginBottom'],
  marginLeft: ['marginLeft'],
  gap: ['gap'],
  backgroundColor: ['backgroundColor'],
  color: ['color'],
  fontSize: ['fontSize'],
  fontWeight: ['fontWeight'],
  textAlign: ['textAlign'],
  borderRadius: ['borderRadius'],
  borderWidth: ['borderStyle', 'borderWidth', 'borderColor'],
  borderColor: ['borderStyle', 'borderColor'],
  opacity: ['opacity'],
  display: ['display'],
  // 三个变换共用一条 transform：任何一个消失都要清掉整条，再按新样式重建。
  // 漏了这三项时，「上一帧有 translate、这一帧只有 scale」会让旧位移残留。
  translate: ['transform'],
  rotate: ['transform'],
  scale: ['transform'],
  overflow: ['overflow'],
  whiteSpace: ['whiteSpace'],
};

/**
 * 两端共用的 UI 字体族（对齐 Unity 的 Resources/haots/fonts/NotoSansSC-*）。
 * 400 / 700 两档由 {@link ensureFontFaces} 注册的 @font-face 提供；
 * 后接的系统字体只是字体加载完成前的兜底，字形仍以 HaoTS Sans 为准。
 *
 * 常量本体在 `platform.ts`：微信小游戏不加载 OTF，平台实现会把默认字体族
 * 换成系统字体，这里保留导出只为兼容既有引用。
 */
export const HAOTS_FONT_FAMILY = DEFAULT_FONT_FAMILY;

let fontFacesInjected = false;
let fontFacesReady: Promise<unknown> | null = null;

/** assets/slices.json 的一条记录；四边数值统一是原图像素（% 已在资产管线里换算） */
interface UISlice {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface SliceTable {
  version?: number;
  slices?: Array<UISlice & { path: string }>;
}

/** assets/atlas.json 里的图集记录（sprites 用数组，Unity 的 JsonUtility 不支持字典） */
interface AtlasSpriteEntry {
  path: string;
  x: number;
  y: number;
  width: number;
  height: number;
  sliced?: boolean;
  slice?: UISlice | null;
}

interface AtlasTable {
  atlases?: Array<{
    name: string;
    image: string;
    width: number;
    height: number;
    sprites?: AtlasSpriteEntry[];
  }>;
}

interface AtlasSprite {
  atlas: string;
  x: number;
  y: number;
  width: number;
  height: number;
  slice: UISlice | null;
}

/** canvas 预渲染节点的状态（独立图片的九宫格 / 图集子图共用） */
interface SlicedNode {
  element: HTMLElement;
  /** 独立图片是 URL，图集子图是 `atlas:<res://...>`，只作为缓存 key */
  url: string;
  /** null = 图集里的普通子图（按 contain 绘制）；有值 = 九宫格 */
  slice: UISlice | null;
  observer: ResizeObserver | null;
  /** 上次绘制的布局尺寸，相同则跳过重绘 */
  width: number;
  height: number;
  /** 图集子图：源图 + 源区域；null 表示 url 就是独立图片 */
  source: { image: HTMLImageElement; sx: number; sy: number; sw: number; sh: number } | null;
}

/**
 * 注册两端共用的 UI 字体（资产管线同步的 NotoSansSC）。
 *
 * 只写 `font-family: 'HaoTS Sans'` 而不声明 `@font-face` 的话，浏览器会静默回退到系统字体，
 * 于是 Web 的「粗体」是 PingFang/微软雅黑的合成加粗，Unity 用的却是真正的 NotoSansSC-Bold，
 * 字形宽度与笔画都对不上。这里把 400 / 700 两档都显式注册。
 */
export function ensureFontFaces(): void {
  if (fontFacesInjected || typeof document === 'undefined') return;
  fontFacesInjected = true;

  const regularFont = assetFontUrl('regular');
  const boldFont = assetFontUrl('bold');
  if (offsetResourcesEnabled()) {
    fontFacesReady = Promise.allSettled(
      [[regularFont, '400'], [boldFont, '700']].map(async ([url, weight]) => {
        const bytes = await getThreePlatform().loadArrayBuffer(url);
        if (typeof FontFace !== 'undefined' && document.fonts) {
          const face = new FontFace('HaoTS Sans', bytes, { style: 'normal', weight });
          document.fonts.add(await face.load());
        } else {
          const fontUrl = URL.createObjectURL(new Blob([bytes], { type: 'font/otf' }));
          const style = document.createElement('style');
          style.textContent = `@font-face { font-family: 'HaoTS Sans'; font-style: normal; font-weight: ${weight}; src: url('${fontUrl}') format('opentype'); }`;
          document.head.appendChild(style);
        }
      }),
    );
    return;
  }
  const style = document.createElement('style');
  style.setAttribute('data-haots-fonts', '1');
  style.textContent = `
@font-face {
  font-family: 'HaoTS Sans';
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  src: url('${regularFont}') format('opentype');
}
@font-face {
  font-family: 'HaoTS Sans';
  font-style: normal;
  font-weight: 700;
  font-display: swap;
  src: url('${boldFont}') format('opentype');
}`;
  document.head.appendChild(style);
}

let fontsLoaded = false;

/**
 * 等待 HaoTS 字体真正可用（@font-face 只声明不保证加载，font-display: swap 期间
 * canvas 光栅化会拿回退字体烘进纹理）。加载完成后回调一次（幂等）；无 document.fonts
 * 的环境（老浏览器 / node 测试）直接回调，调用方按「字体可能未就绪」自行兜底。
 */
export function loadHaoTSFonts(onReady: () => void): void {
  const fire = () => {
    if (fontsLoaded) return;
    fontsLoaded = true;
    onReady();
  };
  if (typeof document === 'undefined' || !document.fonts) {
    if (fontFacesReady) void fontFacesReady.then(fire);
    else fire();
    return;
  }
  // 400/700 两档都要拉起；weights 不显式 load 的话浏览器按需懒加载，首帧必回退
  const loadFonts = () => Promise.all([
    document.fonts.load("400 16px 'HaoTS Sans'"),
    document.fonts.load("700 16px 'HaoTS Sans'"),
  ]);
  (fontFacesReady ? fontFacesReady.then(loadFonts) : loadFonts()).then(fire).catch(fire);
}

/**
 * 声明式 UI 的 DOM 渲染器。
 * 映射为真实 DOM + CSS，flexbox 与 Unity 的 UI Toolkit 语义一致。
 */
export class DomUIRenderer implements IUIRenderer {
  /**
   * DOM 根节点，**惰性创建**。
   *
   * 以前是构造函数里就建好 `div[data-haots-ui]` 盖住整个 canvas，导致「游戏不用声明式
   * UI、但引擎统一 new 了 DomUIRenderer」的场景下也有一层空 UI 根：输入层的 isUiHit()
   * 会命中它直接吞掉指针事件，飞机拖不动、UGUI 事件系统也收不到按下。
   * 现在推迟到第一次真正 mount UI（createNode）时才建根，未 mount 时它完全不存在。
   */
  private root: HTMLDivElement | null = null;
  private readonly nodes = new Map<number, HTMLElement>();
  /** 每个节点上一次写入的样式键，用于清理残留 */
  private readonly appliedKeys = new Map<number, string[]>();
  /** 点击回调按 id 存：结构复用时只换回调，不重新绑事件 */
  private readonly handlers = new Map<number, () => void>();
  /** res:// 路径 → 九宫格四边（由 npm run assets 生成的 assets/slices.json 提供） */
  private readonly slices = new Map<string, UISlice>();
  /** 切片表还没加载完时先调过 setImage 的节点，表到了要重放 */
  private readonly pendingImages = new Map<number, string>();
  /** 九宫格节点：canvas 预渲染的状态，尺寸变化时重绘 */
  private readonly slicedNodes = new Map<number, SlicedNode>();
  /** 九宫格源图缓存：同一张图只解码一次 */
  private readonly sliceImages = new Map<string, HTMLImageElement>();
  private slicesLoaded = false;
  /** res:// 路径 → 图集区域（由 npm run assets 生成的 assets/atlas.json 提供） */
  private readonly atlasSprites = new Map<string, AtlasSprite>();
  /** 图集名 → 预加载的图集大图 */
  private readonly atlasImages = new Map<string, HTMLImageElement>();
  private atlasLoaded = false;

  constructor(
    private readonly container: HTMLElement,
    /** 参考宽度（设计稿宽）：设置后定长样式按它等比缩放（对齐 Unity PanelSettings） */
    private readonly referenceWidth?: number,
    /** 参考高度（设计稿高）：与宽度同时给出时走 Expand 缩放 */
    private readonly referenceHeight?: number,
  ) {
    ensureFontFaces();

    // DOM 根不再在构造时创建（见 root 字段注释）：构造期间只预热字体与资产表，
    // 真正的根节点等第一次 createNode 时由 ensureRoot() 建立。
    this.loadSlices();
    this.loadAtlases();

    if (this.referenceWidth && typeof window !== 'undefined') {
      window.addEventListener('resize', this.applyUiScale);
    }
  }

  /**
   * 取/建 DOM 根。第一次调用时创建 `div[data-haots-ui]` 并挂进容器。
   * 旧 demo（声明式 UI）mount 后行为不变：根节点照常出现、命中标记保留。
   */
  private ensureRoot(): HTMLDivElement {
    if (this.root) return this.root;

    this.root = document.createElement('div');
    // 供输入层识别：命中 UI 时不触发摇杆
    this.root.setAttribute('data-haots-ui', '1');
    Object.assign(this.root.style, {
      position: 'absolute',
      inset: '0',
      display: 'flex',
      flexDirection: 'column',
      pointerEvents: 'none',
      overflow: 'hidden',
      // 优先用资产管线下发的共用字体（两端同一份，保证字形与字宽一致）
      fontFamily: HAOTS_FONT_FAMILY,
      userSelect: 'none',
    } satisfies Partial<CSSStyleDeclaration>);
    this.root.style.transformOrigin = 'top left';
    this.container.appendChild(this.root);
    this.applyUiScale();
    return this.root;
  }

  /**
   * 加载资产管线生成的切片表。文件不存在（还没跑过 npm run assets）时保持普通图片，
   * 不报错也不阻塞 UI；表晚到时，把期间 setImage 过的节点重放一遍。
   */
  private loadSlices(): void {
    if (typeof fetch === 'undefined') {
      this.slicesLoaded = true;
      return;
    }

    getThreePlatform().loadText(assetMetaUrl('slices'))
      .then((text) => JSON.parse(text) as SliceTable)
      .then((table) => {
        for (const entry of table?.slices ?? []) {
          if (!entry?.path) continue;
          this.slices.set(entry.path, {
            left: Number(entry.left) || 0,
            top: Number(entry.top) || 0,
            right: Number(entry.right) || 0,
            bottom: Number(entry.bottom) || 0,
          });
        }
        this.slicesLoaded = true;
        this.replayPending();
      })
      .catch(() => {
        this.slicesLoaded = true;
        this.replayPending();
      });
  }

  /**
   * 加载图集表并预加载图集大图。命中图集的 res:// 路径不再请求单图，
   * 而是从大图里取子区域绘制（普通图按 contain，九宫格按 9 块拉伸）。
   */
  private loadAtlases(): void {
    if (typeof fetch === 'undefined') {
      this.atlasLoaded = true;
      return;
    }

    // 远程/全 hash 部署时，图集页文件名要靠 remote.json 映射：
    // 渲染器构造函数里就会跑这段，必须等清单就绪（读不到时降级为「按原名」）
    void loadRemoteManifest()
      .catch(() => null)
      .then(() => getThreePlatform().loadText(assetMetaUrl('atlas')))
      .then((text) => JSON.parse(text) as AtlasTable)
      .then((table) => {
        for (const atlas of table?.atlases ?? []) {
          if (!atlas?.name || !atlas.image) continue;
          const image = new Image();

          image.onload = () => {
            for (const record of this.slicedNodes.values()) {
              if (record.source?.image === image) this.paintSlice(record);
            }
          };
          void loadDomImageUrl(resolveAssetUrl(`res://${atlas.image}`))
            .then((url) => { image.src = url; })
            .catch((error) => console.warn('[HaoTSGame] DOM 图集加载失败', error));
          this.atlasImages.set(atlas.name, image);

          for (const sprite of atlas.sprites ?? []) {
            if (!sprite?.path) continue;
            const slice = sprite.sliced && sprite.slice ? sprite.slice : null;
            this.atlasSprites.set(sprite.path, {
              atlas: atlas.name,
              x: Number(sprite.x) || 0,
              y: Number(sprite.y) || 0,
              width: Number(sprite.width) || 0,
              height: Number(sprite.height) || 0,
              slice: slice
                ? {
                    left: Number(slice.left) || 0,
                    top: Number(slice.top) || 0,
                    right: Number(slice.right) || 0,
                    bottom: Number(slice.bottom) || 0,
                  }
                : null,
            });
          }
        }
        this.atlasLoaded = true;
        this.replayPending();
      })
      .catch(() => {
        this.atlasLoaded = true;
        this.replayPending();
      });
  }

  /** 两张表都到齐后，把期间 setImage 过的节点重放一遍 */
  private replayPending(): void {
    if (!this.slicesLoaded || !this.atlasLoaded) return;
    for (const [id, src] of this.pendingImages) this.applyImage(id, src);
    this.pendingImages.clear();
  }

  /** <img> 自身不能切成九块，命中切片表 / 图集时换成同 id 的 div 容器 */
  private applyImage(id: number, src: string): void {
    const element = this.nodes.get(id);
    if (!element) return;

    this.disposeSlice(id);

    // 进了图集的图不再有独立文件，直接从图集大图里取子区域
    const sprite = this.atlasLoaded ? this.atlasSprites.get(src) : null;
    if (sprite) {
      this.applyAtlasSprite(id, element, src, sprite);
      return;
    }

    const url = resolveAssetUrl(src);
    element.dataset.haotsImageUrl = url;
    const slice = this.slicesLoaded ? this.slices.get(src) ?? null : null;

    if (!slice) {
      if (element instanceof HTMLImageElement) {
        void loadDomImageUrl(url).then((imageUrl) => {
          if (element.dataset.haotsImageUrl === url) element.src = imageUrl;
        }).catch((error) => console.warn('[HaoTSGame] DOM 图片加载失败', error));
        element.style.objectFit = 'contain';
      } else {
        this.applyPlainImageCss(element, url);
      }
      return;
    }

    let box = element;
    if (element instanceof HTMLImageElement) {
      box = this.createImageBox(id, element);
    }

    const record: SlicedNode = {
      element: box,
      url,
      slice,
      observer: null,
      width: 0,
      height: 0,
      source: null,
    };
    this.slicedNodes.set(id, record);
    this.resetSliceStyle(box);
    this.loadSliceImage(url);
    this.paintSlice(record);
    this.observeBox(record);
  }

  /** 图集子图：画布预渲染，普通图按 contain、九宫格按 9 块拉伸 */
  private applyAtlasSprite(id: number, element: HTMLElement, src: string, sprite: AtlasSprite): void {
    let box = element;
    if (element instanceof HTMLImageElement) {
      box = this.createImageBox(id, element);
    }

    const image = this.atlasImages.get(sprite.atlas);
    const record: SlicedNode = {
      element: box,
      url: `atlas:${src}`,
      slice: sprite.slice,
      observer: null,
      width: 0,
      height: 0,
      source: image
        ? { image, sx: sprite.x, sy: sprite.y, sw: sprite.width, sh: sprite.height }
        : null,
    };
    this.slicedNodes.set(id, record);
    this.resetSliceStyle(box);
    this.paintSlice(record);
    this.observeBox(record);
  }

  /** 把 <img> 换成同 id 的 div 容器（样式、dataset、点击回调都要搬过去） */
  private createImageBox(id: number, source: HTMLImageElement): HTMLElement {
    const box = document.createElement('div');
    box.style.cssText = source.style.cssText;
    if (source.dataset.haotsId) box.dataset.haotsId = source.dataset.haotsId;
    source.replaceWith(box);
    this.nodes.set(id, box);
    // 结构层的 click 闭包是绑在旧 <img> 上的，换节点后要补一条
    box.addEventListener('click', () => this.handlers.get(id)?.());
    return box;
  }

  private observeBox(record: SlicedNode): void {
    if (typeof ResizeObserver === 'undefined') return;
    record.observer = new ResizeObserver(() => this.paintSlice(record));
    record.observer.observe(record.element);
  }

  /** 清掉 border-image 时代留下的边框样式；canvas 结果走普通 background */
  private resetSliceStyle(element: HTMLElement): void {
    const s = element.style;
    s.borderStyle = '';
    s.borderWidth = '';
    s.borderColor = '';
    s.borderImageSource = '';
    s.borderImageSlice = '';
    s.borderImageWidth = '';
    s.borderImageRepeat = '';
    s.borderImageOutset = '';
  }

  private applyPlainImageCss(element: HTMLElement, url: string): void {
    this.resetSliceStyle(element);
    const s = element.style;
    void loadDomImageUrl(url).then((imageUrl) => {
      if (element.dataset.haotsImageUrl === url) s.backgroundImage = `url("${imageUrl}")`;
    }).catch((error) => console.warn('[HaoTSGame] DOM 图片加载失败', error));
    s.backgroundSize = 'contain';
    s.backgroundRepeat = 'no-repeat';
    s.backgroundPosition = 'center';
  }

  private loadSliceImage(url: string): void {
    if (this.sliceImages.has(url)) return;
    const image = new Image();
    image.onload = () => {
      for (const record of this.slicedNodes.values()) {
        if (record.url === url) this.paintSlice(record);
      }
    };
    void loadDomImageUrl(url).then((imageUrl) => { image.src = imageUrl; })
      .catch((error) => console.warn('[HaoTSGame] DOM 切片加载失败', error));
    this.sliceImages.set(url, image);
  }

  /**
   * 九宫格预渲染：按 Unity -unity-slice-* 的语义把源图 9 个区域画到 canvas，
   * 结果作为 background-image 贴回节点。
   *
   * CSS border-image 在 UI 根节点带 transform: scale() 时，会在切片边界留下
   * 1px 深色接缝（实测亮度低约 20%）；整数切片、outset、border-color、轻微模糊
   * 都无法根除。canvas 一次合成没有边界二次采样，且与 Unity 端语义一致。
   */
  private paintSlice(record: SlicedNode): void {
    const image = record.source?.image ?? this.sliceImages.get(record.url);
    if (!image?.complete || !image.naturalWidth || !image.naturalHeight) return;

    const element = record.element;
    const w = element.clientWidth;
    const h = element.clientHeight;
    if (w < 2 || h < 2) return;
    if (record.width === w && record.height === h) return;
    record.width = w;
    record.height = h;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(w * dpr);
    canvas.height = Math.ceil(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(canvas.width / w, canvas.height / h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // 图集子图：源矩形从图集大图里偏移；独立图片：整张图
    const ox = record.source?.sx ?? 0;
    const oy = record.source?.sy ?? 0;
    const sw = record.source?.sw ?? image.naturalWidth;
    const sh = record.source?.sh ?? image.naturalHeight;

    const draw = (
      sx: number, sy: number, ssw: number, ssh: number,
      dx: number, dy: number, dw: number, dh: number,
    ): void => {
      if (ssw <= 0 || ssh <= 0 || dw <= 0 || dh <= 0) return;
      ctx.drawImage(image, ox + sx, oy + sy, ssw, ssh, dx, dy, dw, dh);
    };

    const slice = record.slice;
    if (!slice) {
      // 图集里的普通子图：按 contain 等比放置（与 <img object-fit: contain> 对齐）
      const scale = Math.min(w / sw, h / sh);
      const dw = sw * scale;
      const dh = sh * scale;
      draw(0, 0, sw, sh, (w - dw) / 2, (h - dh) / 2, dw, dh);
    } else {
      const L = Math.min(Math.round(slice.left), Math.floor(sw / 2));
      const R = Math.min(Math.round(slice.right), Math.floor(sw / 2));
      const T = Math.min(Math.round(slice.top), Math.floor(sh / 2));
      const B = Math.min(Math.round(slice.bottom), Math.floor(sh / 2));
      const midSrcW = Math.max(1, sw - L - R);
      const midSrcH = Math.max(1, sh - T - B);
      const midDstW = Math.max(0, w - L - R);
      const midDstH = Math.max(0, h - T - B);

      // 中间 → 四边 → 四角，块与块共用整数边界，不留缝
      draw(L, T, midSrcW, midSrcH, L, T, midDstW, midDstH);
      draw(L, 0, midSrcW, T, L, 0, midDstW, T);
      draw(L, sh - B, midSrcW, B, L, h - B, midDstW, B);
      draw(0, T, L, midSrcH, 0, T, L, midDstH);
      draw(sw - R, T, R, midSrcH, w - R, T, R, midDstH);
      draw(0, 0, L, T, 0, 0, L, T);
      draw(sw - R, 0, R, T, w - R, 0, R, T);
      draw(0, sh - B, L, B, 0, h - B, L, B);
      draw(sw - R, sh - B, R, B, w - R, h - B, R, B);
    }

    const s = element.style;
    s.backgroundImage = `url("${canvas.toDataURL('image/png')}")`;
    s.backgroundSize = '100% 100%';
    s.backgroundRepeat = 'no-repeat';
    s.backgroundPosition = '0 0';
  }

  private disposeSlice(id: number): void {
    const record = this.slicedNodes.get(id);
    if (!record) return;
    record.observer?.disconnect();
    this.slicedNodes.delete(id);
  }

  /**
   * 当前 UI 缩放系数（1 = 不缩放）。
   *
   * 输入层用它把浏览器指针的 CSS 像素换算回**设计稿像素**，与 Unity 端
   * `RuntimePanelUtils` 的面板坐标、`GetScreenWidth/Height` 的面板尺寸保持同一坐标系。
   * 按需重算而不是缓存：容器被 CSS / 分屏改尺寸时也能立刻拿到新系数。
   */
  get uiScale(): number {
    const width = this.container.clientWidth || this.referenceWidth || 1;
    const height = this.container.clientHeight || 0;
    return this.computeScale(width, height);
  }

  private computeScale(width: number, height: number): number {
    if (!this.referenceWidth || this.referenceWidth <= 0) return 1;
    if (this.referenceHeight && this.referenceHeight > 0 && height > 0) {
      return Math.min(width / this.referenceWidth, height / this.referenceHeight);
    }
    return width / this.referenceWidth;
  }

  /**
   * 与 Unity PanelSettings 等价的缩放：
   * 根节点按「屏幕 / 缩放系数」撑开，再整体 transform 放大——这样所有 px 样式都是设计稿单位，
   * 两端字号/行距/间距占屏幕的比例完全一致。
   *
   * 给了参考高度时走 **Expand**：系数取 `min(宽比, 高比)`，设计稿整块永远完整可见，
   * 长边多出来的空间补到画布上（与 UGUI `ScreenMatchMode.Expand`、
   * UI Toolkit `PanelScreenMatchMode.Expand` 同一套算法；**不是** UI Toolkit 的 `Shrink`，那是裁切）。
   * 只给参考宽度时退回「按宽度缩放」——老游戏（390 宽设计稿）的构图按这条算，不能改。
   */
  private readonly applyUiScale = (): void => {
    if (!this.referenceWidth || this.referenceWidth <= 0) return;
    // 根节点还没建（未 mount 过任何 UI）时没有可缩放的对象，直接跳过
    if (!this.root) return;

    const width = this.container.clientWidth || this.referenceWidth;
    const height = this.container.clientHeight || 0;
    const scale = this.computeScale(width, height);

    // 画布 = 屏幕尺寸 / 系数：Expand 下两个方向都 ≥ 设计稿，超出的部分留给长边
    this.root.style.width = scale > 0 ? `${width / scale}px` : `${this.referenceWidth}px`;
    this.root.style.height = scale > 0 ? `${height / scale}px` : '100%';
    this.root.style.transform = `scale(${scale})`;
  };

  createNode(id: number, parentId: number, type: UINodeType, node: UINode): void {
    // 第一次真正 mount UI 时才建 DOM 根；UIRoot 未 mount 期间调用的任何
    // renderer 方法（setStyle/setText/…）都因 nodes 为空而安全跳过
    const root = this.ensureRoot();
    const element = this.createElement(type);
    // 两端共用的基础样式（结构层，不含 UIStyle）
    element.style.boxSizing = 'border-box';
    element.style.display = 'flex';

    if (type === 'text') {
      element.style.flexDirection = 'column';
      element.style.justifyContent = 'center';
      element.style.whiteSpace = 'pre-wrap';
      element.style.color = '#e8edf5';
    }

    if (type === 'panel') {
      element.style.flexDirection = 'column';
    }

    if (type === 'scroll') {
      // 与 Unity 的 ScrollView 对齐：纵向排布 + 溢出滚动。
      // 漏了这三行时，scroll 会走 flex 默认的 row —— 列表项被排成一行、宽高被压成 0，
      // 文字逐字换行把容器撑爆（Web 上「列表挤成一团、按钮重叠」就是这么来的）。
      element.style.flexDirection = 'column';
      element.style.overflowY = 'auto';
      element.style.overflowX = 'hidden';
      // 允许在 flex 父级里被压缩（否则 flexGrow 的滚动区会顶出容器），
      // 显式 height 的滚动区由 overflow 裁剪，不受这条影响
      element.style.minHeight = '0';
      // 父级可能是 pointer-events:none 的 panel，滚轮需要显式打开
      element.style.pointerEvents = 'auto';
      // 浏览器原生只给滚轮和触屏，鼠标按住拖动不会滚；补一段（Unity 端同样补）
      attachDragScroll(element);
    }

    // 非交互节点不参与指针拾取（与 Unity 端 PickingMode.Ignore 对齐）：
    // HUD 的全屏容器会挡住 3D 交互（第一人称开火 / 摇杆），必须穿透；
    // 有回调的节点由 setHandler 显式设回 'auto'。
    if (type === 'panel' || type === 'text') {
      element.style.pointerEvents = 'none';
    }

    if (type === 'button') {
      element.style.flexDirection = 'row';
      element.style.alignItems = 'center';
      element.style.justifyContent = 'center';
      element.style.padding = '8px 16px';
      element.style.borderRadius = '8px';
      element.style.backgroundColor = '#2f6bff';
      element.style.color = '#ffffff';
      element.style.fontSize = '14px';
      element.style.cursor = 'pointer';
      element.style.pointerEvents = 'auto';
    }

    if (node.id) element.dataset.haotsId = node.id;

    // 点击回调统一走 setHandler：结构复用时只换闭包，避免绑到旧节点对象上
    element.addEventListener('click', () => this.handlers.get(id)?.());

    const parent = parentId < 0 ? root : (this.nodes.get(parentId) ?? root);
    parent.appendChild(element);
    this.nodes.set(id, element);
  }

  setStyle(id: number, style: UIStyle): void {
    const element = this.nodes.get(id);
    if (!element) return;

    // 先清掉上一次写过的键，避免样式"残留"（例如动态元素从 absolute 变回默认）
    const previous = this.appliedKeys.get(id) ?? [];
    for (const key of previous) {
      for (const css of KEY_TO_CSS[key] ?? []) {
        (element.style as unknown as Record<string, string>)[css] = '';
      }
    }

    applyStyle(element, style);
    this.appliedKeys.set(id, Object.keys(style));
  }

  setText(id: number, text: string): void {
    const element = this.nodes.get(id);
    if (element) element.textContent = text;
  }

  setImage(id: number, src: string): void {
    if (!this.nodes.has(id)) return;
    // 两张表没到齐时还不知道 src 是否进了图集：此时若按单图写 URL，
    // 会对已被图集取代、源文件已删除的碎图发一次无效请求。先攒着，
    // replayPending() 在表到齐（或加载失败需要降级）时统一重放。
    if (!this.slicesLoaded || !this.atlasLoaded) {
      this.pendingImages.set(id, src);
      return;
    }
    // 与 3D 资源同一套 res:// 约定，Unity 端由 UISetImage 走 Resources.Load
    this.applyImage(id, src);
  }

  setVisible(id: number, visible: boolean): void {
    const element = this.nodes.get(id);
    if (!element) return;
    element.style.display = visible ? 'flex' : 'none';
    // display:none 时 clientWidth 为 0，恢复显示后要补一次九宫格重绘
    if (visible) {
      const record = this.slicedNodes.get(id);
      if (record) {
        record.width = 0;
        this.paintSlice(record);
      }
    }
  }

  setHandler(id: number, handler: (() => void) | null): void {
    const element = this.nodes.get(id);
    if (!element) return;

    if (handler) {
      this.handlers.set(id, handler);
      element.style.pointerEvents = 'auto';
      element.style.cursor = 'pointer';
    } else {
      this.handlers.delete(id);
      element.style.pointerEvents = 'none';
      element.style.cursor = 'default';
    }
  }

  removeNode(id: number): void {
    const element = this.nodes.get(id);
    if (!element) return;

    this.disposeSlice(id);
    element.remove();
    this.nodes.delete(id);
    this.appliedKeys.delete(id);
    this.handlers.delete(id);
  }

  clear(): void {
    for (const record of this.slicedNodes.values()) record.observer?.disconnect();
    this.nodes.clear();
    this.appliedKeys.clear();
    this.handlers.clear();
    this.pendingImages.clear();
    this.slicedNodes.clear();
    // 未 mount 过时根节点还不存在，没有要清的内容
    this.root?.replaceChildren();
  }

  dispose(): void {
    this.clear();
    this.root?.remove();
    this.root = null;
  }

  private createElement(type: UINodeType): HTMLElement {
    switch (type) {
      case 'button':
        return document.createElement('button');
      case 'image': {
        const img = document.createElement('img');
        img.alt = '';
        img.draggable = false;
        return img;
      }
      case 'text':
      case 'panel':
      default:
        return document.createElement('div');
    }
  }
}

function applyStyle(element: HTMLElement, style: UIStyle): void {
  const s = style;
  if (!s) return;
  const css = element.style as unknown as Record<string, string>;

  // 定长值按参考宽度等比缩放（与 Unity PanelSettings 一致）；百分比 / auto 不缩放
  const length = (value: number | string | undefined): string | undefined =>
    value === undefined ? undefined : typeof value === 'number' ? `${value}px` : value;

  const color = (value: string | number | undefined): string | undefined => {
    if (value === undefined) return undefined;
    return typeof value === 'number' ? `#${value.toString(16).padStart(6, '0')}` : value;
  };

  if (s.position) css.position = s.position;
  if (s.left !== undefined) css.left = length(s.left)!;
  if (s.top !== undefined) css.top = length(s.top)!;
  if (s.right !== undefined) css.right = length(s.right)!;
  if (s.bottom !== undefined) css.bottom = length(s.bottom)!;
  if (s.width !== undefined) css.width = length(s.width)!;
  if (s.height !== undefined) css.height = length(s.height)!;
  if (s.minWidth !== undefined) css.minWidth = length(s.minWidth)!;
  if (s.minHeight !== undefined) css.minHeight = length(s.minHeight)!;
  if (s.maxWidth !== undefined) css.maxWidth = length(s.maxWidth)!;
  if (s.maxHeight !== undefined) css.maxHeight = length(s.maxHeight)!;

  if (s.flexDirection) css.flexDirection = s.flexDirection;
  if (s.justifyContent) css.justifyContent = s.justifyContent;
  if (s.alignItems) css.alignItems = s.alignItems;
  if (s.flexGrow !== undefined) css.flexGrow = String(s.flexGrow);
  if (s.flexShrink !== undefined) css.flexShrink = String(s.flexShrink);
  if (s.flexWrap) css.flexWrap = s.flexWrap;

  if (s.padding !== undefined) css.padding = length(s.padding)!;
  if (s.paddingHorizontal !== undefined) {
    css.paddingLeft = length(s.paddingHorizontal)!;
    css.paddingRight = length(s.paddingHorizontal)!;
  }
  if (s.paddingVertical !== undefined) {
    css.paddingTop = length(s.paddingVertical)!;
    css.paddingBottom = length(s.paddingVertical)!;
  }
  if (s.paddingTop !== undefined) css.paddingTop = length(s.paddingTop)!;
  if (s.paddingRight !== undefined) css.paddingRight = length(s.paddingRight)!;
  if (s.paddingBottom !== undefined) css.paddingBottom = length(s.paddingBottom)!;
  if (s.paddingLeft !== undefined) css.paddingLeft = length(s.paddingLeft)!;

  if (s.margin !== undefined) css.margin = length(s.margin)!;
  if (s.marginHorizontal !== undefined) {
    css.marginLeft = length(s.marginHorizontal)!;
    css.marginRight = length(s.marginHorizontal)!;
  }
  if (s.marginVertical !== undefined) {
    css.marginTop = length(s.marginVertical)!;
    css.marginBottom = length(s.marginVertical)!;
  }
  if (s.marginTop !== undefined) css.marginTop = length(s.marginTop)!;
  if (s.marginRight !== undefined) css.marginRight = length(s.marginRight)!;
  if (s.marginBottom !== undefined) css.marginBottom = length(s.marginBottom)!;
  if (s.marginLeft !== undefined) css.marginLeft = length(s.marginLeft)!;

  if (s.gap !== undefined) css.gap = length(s.gap)!;

  if (s.backgroundColor !== undefined) css.backgroundColor = color(s.backgroundColor)!;
  if (s.color !== undefined) css.color = color(s.color)!;
  if (s.fontSize !== undefined) css.fontSize = length(s.fontSize)!;
  if (s.fontWeight) css.fontWeight = s.fontWeight === 'bold' ? '700' : '400';
  if (s.textAlign) css.textAlign = s.textAlign;
  if (s.borderRadius !== undefined) css.borderRadius = length(s.borderRadius)!;
  if (s.borderWidth !== undefined) {
    css.borderStyle = 'solid';
    css.borderWidth = length(s.borderWidth)!;
    css.borderColor = color(s.borderColor) ?? 'rgba(255,255,255,0.2)';
  } else if (s.borderColor !== undefined) {
    css.borderStyle = 'solid';
    css.borderColor = color(s.borderColor)!;
  }
  if (s.opacity !== undefined) css.opacity = String(s.opacity);
  if (s.display) css.display = s.display;
  if (s.overflow) css.overflow = s.overflow;
  if (s.whiteSpace) css.whiteSpace = s.whiteSpace;

  // ---- 与 Unity 端对齐的扩展属性 ----
  if (s.flex !== undefined) css.flex = typeof s.flex === 'number' ? String(s.flex) : s.flex;
  if (s.flexBasis !== undefined) css.flexBasis = length(s.flexBasis)!;
  if (s.alignSelf) css.alignSelf = s.alignSelf;
  if (s.alignContent) css.alignContent = s.alignContent;
  if (s.fontStyle) {
    css.fontStyle = s.fontStyle === 'italic' ? 'italic' : 'normal';
    if (s.fontStyle === 'bold-and-italic') css.fontWeight = '700';
  }
  if (s.letterSpacing !== undefined) {
    css.letterSpacing = typeof s.letterSpacing === 'number' ? `${s.letterSpacing}px` : s.letterSpacing;
  }
  if (s.textOverflow) {
    css.textOverflow = s.textOverflow;
    css.overflow = css.overflow ?? 'hidden';
  }
  if (s.visibility) css.visibility = s.visibility;

  if (s.border) css.border = s.border;
  if (s.borderTopWidth !== undefined) { css.borderStyle = 'solid'; css.borderTopWidth = length(s.borderTopWidth)!; }
  if (s.borderRightWidth !== undefined) { css.borderStyle = 'solid'; css.borderRightWidth = length(s.borderRightWidth)!; }
  if (s.borderBottomWidth !== undefined) { css.borderStyle = 'solid'; css.borderBottomWidth = length(s.borderBottomWidth)!; }
  if (s.borderLeftWidth !== undefined) { css.borderStyle = 'solid'; css.borderLeftWidth = length(s.borderLeftWidth)!; }
  if (s.borderTopColor !== undefined) css.borderTopColor = color(s.borderTopColor)!;
  if (s.borderRightColor !== undefined) css.borderRightColor = color(s.borderRightColor)!;
  if (s.borderBottomColor !== undefined) css.borderBottomColor = color(s.borderBottomColor)!;
  if (s.borderLeftColor !== undefined) css.borderLeftColor = color(s.borderLeftColor)!;

  const transform: string[] = [];
  if (s.translate !== undefined) {
    const [x, y] = Array.isArray(s.translate)
      ? s.translate
      : (s.translate as string).split(/[\s,]+/).filter(Boolean);
    transform.push(`translate(${length(typeof x === 'string' || typeof x === 'number' ? x : 0)}, ${length(typeof y === 'string' || typeof y === 'number' ? y : 0) ?? '0px'})`);
  }
  if (s.rotate !== undefined) {
    transform.push(`rotate(${typeof s.rotate === 'number' ? `${s.rotate}deg` : s.rotate})`);
  }
  if (s.scale !== undefined) {
    transform.push(Array.isArray(s.scale) ? `scale(${s.scale[0]}, ${s.scale[1]})` : `scale(${s.scale})`);
  }
  if (transform.length > 0) css.transform = transform.join(' ');
}

/**
 * 鼠标拖拽滚动。
 *
 * 浏览器原生只给了滚轮和触屏拖拽，鼠标按住左键拖动**不会**滚动内容（Unity 的 ScrollView 也一样）。
 * 这里补一段最小实现：按下时捕获指针，移动时按 delta 改 `scrollTop`。
 *
 * 刻意不接管触屏（`pointerType !== 'mouse'`）：触摸交给浏览器的原生惯性滚动，
 * 自己再实现一份会和原生行为叠加成双倍滚动。
 */
function attachDragScroll(element: HTMLElement): void {
  let pointerId = -1;
  let startY = 0;
  let startTop = 0;

  element.style.cursor = 'grab';

  element.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    // 起点落在子交互元素（按钮等）上时不要抢事件，否则按钮按不动。
    // 文本节点是 pointer-events:none，事件目标就是滚动容器本身。
    if (event.target !== element) return;
    // 内容没超出就别拖
    if (element.scrollHeight <= element.clientHeight) return;

    pointerId = event.pointerId;
    startY = event.clientY;
    startTop = element.scrollTop;
    element.setPointerCapture(pointerId);
    element.style.cursor = 'grabbing';
    // 阻止拖动过程中选中文本
    event.preventDefault();
  });

  element.addEventListener('pointermove', (event) => {
    if (event.pointerId !== pointerId) return;
    element.scrollTop = startTop - (event.clientY - startY);
  });

  const release = (event: PointerEvent): void => {
    if (event.pointerId !== pointerId) return;
    pointerId = -1;
    if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    element.style.cursor = 'grab';
  };

  element.addEventListener('pointerup', release);
  element.addEventListener('pointercancel', release);
}
