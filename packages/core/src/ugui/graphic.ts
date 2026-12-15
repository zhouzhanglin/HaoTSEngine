import { UGUIComponent } from './component';
import { findCanvas, type Canvas } from './canvas';
import type { ILayoutElement } from './layout';
import { stripRichTags } from './rich-text';
import type { RGBA } from '../tween/interpolate';
import type {
  UGUIAlignment,
  UGUIFontStyle,
  UGUIImageBorder,
  UGUIImageFillMethod,
  UGUIImageFillOrigin,
  UGUIImageType,
  UGUIMeshCoordinateSpace,
  UGUIMeshData,
  UGUIRect,
  UGUIVector2,
} from './types';

/**
 * 文本测量接口。
 *
 * 布局决策只在 TS 侧：three 端用 canvas measureText 实现，
 * Unity 端不参与布局（渲染时自行光栅化，字号/换行由 core 下发的数值决定）。
 */
export interface ITextMeasurer {
  measure(text: string, options: TextMeasureOptions): TextMeasureResult;
  /** 可选：只测宽度（换行断行用，缺省回退 measure().width） */
  measureWidth?(text: string, options: TextMeasureOptions): number;
}

export interface TextMeasureOptions {
  fontSize: number;
  fontWeight?: 'normal' | 'bold';
  /** 斜体（宽度测量用；缺省测量器忽略） */
  italic?: boolean;
  /** 字体族（CSS font-family；空 = 默认） */
  font?: string;
}

export interface TextMeasureResult {
  width: number;
  height: number;
}

/** 无环境依赖的粗略测量器（后端未注入时兜底） */
export class FallbackTextMeasurer implements ITextMeasurer {
  measure(text: string, options: TextMeasureOptions): TextMeasureResult {
    return {
      width: this.measureWidth(text, options),
      height: options.fontSize * 1.2,
    };
  }

  measureWidth(text: string, options: TextMeasureOptions): number {
    // CJK 按全宽、拉丁按 0.55em 粗估
    let units = 0;
    for (const char of text) {
      units += char.charCodeAt(0) > 0x2e7f ? 1 : 0.55;
    }
    return units * options.fontSize;
  }
}

function cloneColor(color: RGBA): RGBA {
  return { r: color.r, g: color.g, b: color.b, a: color.a };
}

/**
 * Graphic 基类：所有可绘制组件的公共状态。
 *
 * 作为 ILayoutElement，preferred 尺寸回退为当前 rect 尺寸
 * （与 Unity Graphic 的布局行为一致），Text 子类用测量值覆盖。
 * dirty 机制保留 version 计数，供后端做增量缓存。
 */
export abstract class Graphic extends UGUIComponent implements ILayoutElement {
  raycastTarget = true;
  /**
   * 材质预设名（可空）。
   * three 端：预设需先用 defineUIMaterial 注册，作用于图形节点的 MeshBasicMaterial；
   * Unity 端：从 Resources/UI/<名> 加载 Material 赋给 Graphic.material。
   * null = 使用默认材质。
   */
  material: string | null = null;
  private _color: RGBA = { r: 255, g: 255, b: 255, a: 1 };
  version = 1;

  get color(): RGBA {
    return this._color;
  }

  set color(value: RGBA) {
    this._color = cloneColor(value);
    this.version++;
  }

  get canvas(): Canvas | null {
    return findCanvas(this.element);
  }

  setAllDirty(): void {
    this.version++;
  }

  // ---------------------------------------------------------------- ILayoutElement

  get layoutPriority(): number {
    return 0;
  }

  get minWidth(): number {
    return 0;
  }

  get minHeight(): number {
    return 0;
  }

  get preferredWidth(): number {
    return this.element?.transform.rect.width ?? 0;
  }

  get preferredHeight(): number {
    return this.element?.transform.rect.height ?? 0;
  }

  get flexibleWidth(): number {
    return 0;
  }

  get flexibleHeight(): number {
    return 0;
  }

  calculateLayoutInputHorizontal(): void {
    /* Graphic 无需测量 */
  }

  calculateLayoutInputVertical(): void {
    /* Graphic 无需测量 */
  }
}

/**
 * Image：贴图绘制（Simple / Sliced / Tiled / Filled）。
 *
 * Sliced/Tiled 依赖 `spriteBorder`（贴图像素，与 Unity Sprite.border 同义）：
 * - Sliced：四角保持原像素大小，四边/中心拉伸（九宫格按钮、面板）；
 * - Tiled：四角保持原像素大小，四边/中心按原图尺寸平铺。
 * Filled 用于进度条：`fillAmount ∈ [0,1]`，按 fillMethod/fillOrigin 从一侧裁剪。
 */
export class Image extends Graphic {
  sprite: string | null = null;
  type: UGUIImageType = 'Simple';
  preserveAspect = false;
  /** 九宫格边框，单位是贴图像素（本项目 sprite 只有路径，边框由使用者直接指定） */
  spriteBorder: UGUIImageBorder = { left: 0, top: 0, right: 0, bottom: 0 };
  fillMethod: UGUIImageFillMethod = 'Horizontal';
  fillOrigin: UGUIImageFillOrigin = 'Left';
  private _fillAmount = 1;

  get fillAmount(): number {
    return this._fillAmount;
  }

  set fillAmount(value: number) {
    this._fillAmount = Math.max(0, Math.min(1, value));
  }
}

/**
 * RawImage：整张贴图绘制（对应 Unity 同名组件）。
 *
 * 与 Image 的区别：用 Texture 而非 Sprite，不支持九宫格/填充，
 * 但支持 `uvRect`（UV 空间，原点左下）取子区域 / 平铺 / 滚动贴图。
 */
export class RawImage extends Graphic {
  texture: string | null = null;
  uvRect: UGUIRect = { x: 0, y: 0, width: 1, height: 1 };
}

/** 水平溢出处理：Wrap 按宽度换行，Overflow 不换行 */
export type HorizontalOverflow = 'Wrap' | 'Overflow';
/** 垂直溢出处理：Truncate 超高裁掉，Overflow 不裁 */
export type VerticalOverflow = 'Truncate' | 'Overflow';

/**
 * Text：多行文本（换行 / 溢出 / BestFit）。
 *
 * 布局两遍语义：
 * - preferredWidth = 不换行约束下的最长行宽（水平测量阶段）；
 * - preferredHeight = 按当前宽度换行后的行数 × 行高（垂直测量阶段，
 *   此时水平轴已应用完毕，能拿到本帧新宽度）。
 */
export class Text extends Graphic {
  text = '';
  fontSize = 28;
  alignment: UGUIAlignment = 'MiddleCenter';
  fontWeight: 'normal' | 'bold' = 'normal';
  /**
   * 字体族（空 = 默认字体）。
   * Web 端是 CSS font-family；Unity 端按系统字体名加载（CreateDynamicFontFromOSFont）。
   */
  font = '';
  /** 字体样式（对齐 Unity Text.fontStyle） */
  fontStyle: UGUIFontStyle = 'Normal';
  /** 是否解析富文本标签（对齐 Unity Text.supportRichText，默认 true） */
  supportRichText = true;
  horizontalOverflow: HorizontalOverflow = 'Wrap';
  verticalOverflow: VerticalOverflow = 'Truncate';
  /** 行距倍数（1 = 单倍行高） */
  lineSpacing = 1;
  /**
   * 文本描边宽度（UI 像素，0 = 关闭）。
   *
   * 走**专用描边通道**（Web 端 strokeText / Unity 端 TMP SDF 材质），
   * 与 `Outline` 组件的偏移副本是两回事：它贴合字形、宽度随字号缩放、
   * 不改变字宽与行高。同时挂 `Outline` 组件就是两份描边（由使用者决定）。
   */
  outlineWidth = 0;
  /** 文本描边颜色（绝对值，语义同 Outline.effectColor） */
  outlineColor: RGBA = { r: 0, g: 0, b: 0, a: 1 };
  /** BestFit：在 min/max 字号间找能放进当前 rect 的最大字号 */
  bestFit = false;
  bestFitMinFontSize = 10;
  bestFitMaxFontSize = 40;

  /** 由 UGUIRoot 注入（默认 FallbackTextMeasurer，three 端注入 canvas 版） */
  private _measurer: ITextMeasurer = new FallbackTextMeasurer();
  /** 垂直测量阶段缓存的换行结果（渲染/诊断可读） */
  private wrappedLines: string[] = [];
  /** 换行输入签名：不变就复用上一帧结果（滚动/动画时每帧重算换行非常贵） */
  private wrapKey = '';
  private wrapLinesCache: string[] = [];
  /** 行高缓存（测量器每次调用都要走一遍 measure） */
  private lineHeightKey = '';
  private lineHeightValue = 0;
  /** BestFit 搜索出的字号 */
  private fittedFontSize = this.fontSize;

  setMeasurer(measurer: ITextMeasurer): void {
    this._measurer = measurer;
    // 测量器换了：所有测量缓存失效
    this.wrapKey = '';
    this.lineHeightKey = '';
  }

  /** 渲染字号：BestFit 开启时用搜索结果 */
  get renderFontSize(): number {
    return this.bestFit ? this.fittedFontSize : this.fontSize;
  }

  override get preferredWidth(): number {
    let width = 0;
    for (const line of this.plainText.split('\n')) {
      width = Math.max(width, this.measureTextWidth(line));
    }
    return width;
  }

  override get preferredHeight(): number {
    const lineCount = this.wrappedLines.length || this.plainText.split('\n').length;
    return lineCount * this.lineHeight();
  }

  override calculateLayoutInputHorizontal(): void {
    // 水平阶段先失效换行缓存（宽度可能即将变化）；垂直阶段再按输入签名决定复用/重算
    this.wrappedLines = [];
  }

  override calculateLayoutInputVertical(): void {
    // 文本没变、宽度没变就不重新分词/测量：布局每帧都会走这里，
    // 长文本 + 换行逐 token 测量的成本在手机上很可观（滚动时尤其明显）
    const key = this.wrapKeyOf(this.fontSize);
    if (key === this.wrapKey) {
      this.wrappedLines = this.wrapLinesCache;
    } else {
      this.computeWrappedLines(this.fontSize);
      this.wrapKey = key;
      this.wrapLinesCache = this.wrappedLines;
    }
    if (this.bestFit) this.applyBestFit();
  }

  /** 换行输入签名（宽度取当前解析出的 rect 宽度） */
  private wrapKeyOf(fontSize: number): string {
    const maxWidth = this.element?.transform.rect.width ?? 0;
    return [
      fontSize,
      Math.round(maxWidth * 100),
      this.horizontalOverflow,
      this.supportRichText ? 1 : 0,
      this.font,
      this.fontStyle,
      this.fontWeight,
      this.text,
    ].join('\u0000');
  }

  /** 测量/换行用的纯文本：富文本开启时剥掉标签（未知标签保留为字面量） */
  private get plainText(): string {
    return this.supportRichText ? stripRichTags(this.text) : this.text;
  }

  /** 测量选项：合成 fontStyle 与 fontWeight（fontStyle 优先视为粗体） */
  private measureOptions(): TextMeasureOptions {
    const bold = this.fontStyle === 'Bold' || this.fontStyle === 'BoldAndItalic' || this.fontWeight === 'bold';
    return {
      fontSize: this.fontSize,
      fontWeight: bold ? 'bold' : 'normal',
      italic: this.fontStyle === 'Italic' || this.fontStyle === 'BoldAndItalic',
      font: this.font,
    };
  }

  /** 单行高度（随测量器行高基准 × 行距；结果按字体参数缓存） */
  lineHeight(): number {
    const key = `${this.fontSize}|${this.font}|${this.fontStyle}|${this.fontWeight}|${this.lineSpacing}`;
    if (key !== this.lineHeightKey) {
      this.lineHeightKey = key;
      this.lineHeightValue = this._measurer.measure('x', this.measureOptions()).height * this.lineSpacing;
    }
    return this.lineHeightValue;
  }

  private measureTextWidth(text: string): number {
    const options = this.measureOptions();
    return this._measurer.measureWidth?.(text, options) ?? this._measurer.measure(text, options).width;
  }

  /** 按当前 rect 宽度换行（Overflow 模式或宽度无效时不换行） */
  private computeWrappedLines(fontSize: number): void {
    const maxWidth = this.element?.transform.rect.width ?? 0;
    if (this.horizontalOverflow === 'Overflow' || maxWidth <= 0) {
      this.wrappedLines = this.plainText.split('\n');
      return;
    }

    const scale = fontSize / this.fontSize;
    const fits = (line: string): boolean =>
      scale === 1
        ? this.measureTextWidth(line) <= maxWidth
        : this.measureTextWidth(line) * scale <= maxWidth;

    const lines: string[] = [];
    for (const paragraph of this.plainText.split('\n')) {
      if (paragraph === '') {
        lines.push('');
        continue;
      }
      // 分词：连续拉丁词 / 空白 / 单字符（CJK 逐字可断）
      const tokens = paragraph.match(/[A-Za-z0-9._'-]+|\s+|./gu) ?? [];
      let line = '';
      for (const token of tokens) {
        if (line !== '' && !fits(line + token)) {
          lines.push(line);
          line = token.trimStart();
        } else {
          line += token;
        }
      }
      lines.push(line);
    }
    this.wrappedLines = lines;
  }

  private applyBestFit(): void {
    const rect = this.element?.transform.rect;
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      this.fittedFontSize = this.fontSize;
      return;
    }
    let best = this.bestFitMinFontSize;
    for (let size = this.bestFitMinFontSize; size <= this.bestFitMaxFontSize; size++) {
      if (this.fitsSize(size, rect.width, rect.height)) {
        best = size;
      } else {
        break;
      }
    }
    this.fittedFontSize = best;
  }

  private fitsSize(size: number, width: number, height: number): boolean {
    const scale = size / this.fontSize;
    const lineCount = this.wrappedLines.length;
    if (lineCount === 0) return true;
    const lineHeight = this.lineHeight() * scale;
    if (lineCount * lineHeight > height) return false;
    return this.wrappedLines.every((line) => this.measureTextWidth(line) * scale <= width);
  }

  /** 诊断/测试：最近一次垂直测量阶段的换行结果 */
  get lines(): readonly string[] {
    return this.wrappedLines;
  }
}

export interface MeshGraphicInput {
  /** 2D 顶点位置 [x0, y0, x1, y1, ...]（原点左上，y 向下） */
  positions: ArrayLike<number>;
  /** 三角形索引 [i0, i1, i2, ...] */
  indices: ArrayLike<number>;
  /** 可选 UV [u0, v0, u1, v1, ...]（原点左下） */
  uvs?: ArrayLike<number>;
  /** 可选逐顶点 RGBA [r0, g0, b0, a0, ...]（0..1 归一化，与 color 相乘） */
  colors?: ArrayLike<number>;
  /** 坐标空间（不传则保持当前 coordinateSpace） */
  coordinateSpace?: UGUIMeshCoordinateSpace;
}

export interface MeshPolygonOptions {
  /** 可选逐顶点颜色（0..255 RGB + 0..1 alpha，自动归一化） */
  colors?: ReadonlyArray<RGBA>;
  /** 可选逐顶点 UV（原点左下）；缺省时按包围盒自动生成 */
  uvs?: ReadonlyArray<UGUIVector2>;
  /** 坐标空间（默认 'pixel'） */
  coordinateSpace?: UGUIMeshCoordinateSpace;
}

export interface MeshRegularPolygonOptions {
  /** 各顶点半径比例（0..1，长度不足或省略时默认为 1），适合雷达图/星形 */
  radii?: ReadonlyArray<number>;
  /** 起始角度（度，默认 -90 即正上方顶点起） */
  startAngleDeg?: number;
  /** 中心点颜色（可选，0..255 + 0..1 alpha） */
  centerColor?: RGBA;
  /** 边缘统一颜色（可选） */
  edgeColor?: RGBA;
  /** 逐顶点边缘颜色（优先级高于 edgeColor） */
  edgeColors?: ReadonlyArray<RGBA>;
}

/**
 * MeshGraphic：自定义非矩形 UI 网格组件。
 *
 * 支持不规则多边形、雷达图、异形按钮、带贴图的自由变形网格与逐顶点渐变色；
 * 四端（Web / 微信 / Native C++ / Unity）统一渲染，自动兼容 Mask / RectMask2D / CanvasGroup。
 */
export class MeshGraphic extends Graphic {
  /** 可选图集精灵路径（res://...，命中图集时自动重映射 UV 窗口） */
  sprite: string | null = null;
  /** 可选直接贴图路径（res://...，与 sprite 二选一，sprite 优先） */
  texture: string | null = null;
  /**
   * 是否按实际网格三角形做命中检测（默认 true）。
   * 关闭后退化为 RectTransform 外包矩形命中。
   */
  raycastMesh = true;

  private _positions: number[] = [];
  private _indices: number[] = [];
  private _uvs: number[] | undefined = undefined;
  private _colors: number[] | undefined = undefined;
  private _coordinateSpace: UGUIMeshCoordinateSpace = 'pixel';
  private _meshVersion = 1;

  get positions(): readonly number[] {
    return this._positions;
  }

  get indices(): readonly number[] {
    return this._indices;
  }

  get uvs(): readonly number[] | undefined {
    return this._uvs;
  }

  get colors(): readonly number[] | undefined {
    return this._colors;
  }

  get coordinateSpace(): UGUIMeshCoordinateSpace {
    return this._coordinateSpace;
  }

  set coordinateSpace(value: UGUIMeshCoordinateSpace) {
    if (this._coordinateSpace === value) return;
    this._coordinateSpace = value;
    this.bumpMeshVersion();
  }

  get meshVersion(): number {
    return this._meshVersion;
  }

  /** 直接设置自定义顶点与索引数据 */
  setMesh(input: MeshGraphicInput): this {
    this._positions = Array.from(input.positions);
    this._indices = Array.from(input.indices);
    this._uvs = input.uvs ? Array.from(input.uvs) : undefined;
    this._colors = input.colors ? Array.from(input.colors) : undefined;
    if (input.coordinateSpace !== undefined) {
      this._coordinateSpace = input.coordinateSpace;
    }
    this.bumpMeshVersion();
    return this;
  }

  /**
   * 按简单多边形轮廓自动三角化（耳切法，同时支持凸/凹多边形）。
   * 顶点按顺时针或逆时针顺序传入均可。
   */
  setPolygon(points: ReadonlyArray<UGUIVector2>, options: MeshPolygonOptions = {}): this {
    const count = points.length;
    if (count < 3) {
      return this.clear();
    }

    const positions = new Array<number>(count * 2);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < count; i++) {
      const p = points[i];
      positions[i * 2] = p.x;
      positions[i * 2 + 1] = p.y;
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }

    const indices = triangulatePolygon(points);
    const uvs = new Array<number>(count * 2);
    if (options.uvs && options.uvs.length >= count) {
      for (let i = 0; i < count; i++) {
        uvs[i * 2] = options.uvs[i].x;
        uvs[i * 2 + 1] = options.uvs[i].y;
      }
    } else {
      const spanX = maxX - minX || 1;
      const spanY = maxY - minY || 1;
      for (let i = 0; i < count; i++) {
        uvs[i * 2] = (points[i].x - minX) / spanX;
        // UI y 向下，UV v 向上（原点左下）
        uvs[i * 2 + 1] = 1 - (points[i].y - minY) / spanY;
      }
    }

    let colors: number[] | undefined;
    if (options.colors && options.colors.length >= count) {
      colors = new Array<number>(count * 4);
      for (let i = 0; i < count; i++) {
        const c = options.colors[i];
        colors[i * 4] = c.r / 255;
        colors[i * 4 + 1] = c.g / 255;
        colors[i * 4 + 2] = c.b / 255;
        colors[i * 4 + 3] = c.a;
      }
    }

    return this.setMesh({
      positions,
      indices,
      uvs,
      colors,
      coordinateSpace: options.coordinateSpace ?? 'pixel',
    });
  }

  /**
   * 快速生成正多边形 / 雷达图（归一化坐标空间 0..1，自动随 RectTransform 缩放）。
   * 使用中心扇形三角化，支持为每个顶点单独指定半径比例与颜色。
   */
  setRegularPolygon(sides: number, options: MeshRegularPolygonOptions = {}): this {
    const n = Math.max(3, Math.floor(sides));
    const startRad = ((options.startAngleDeg ?? -90) * Math.PI) / 180;
    const step = (Math.PI * 2) / n;

    // 顶点 0 为中心点 (0.5, 0.5)，顶点 1..n 为外圈顶点
    const positions = new Array<number>((n + 1) * 2);
    const uvs = new Array<number>((n + 1) * 2);
    positions[0] = 0.5;
    positions[1] = 0.5;
    uvs[0] = 0.5;
    uvs[1] = 0.5;

    for (let i = 0; i < n; i++) {
      const r = Math.max(0, options.radii?.[i] ?? 1) * 0.5;
      const angle = startRad + i * step;
      const x = 0.5 + Math.cos(angle) * r;
      const y = 0.5 + Math.sin(angle) * r;
      positions[(i + 1) * 2] = x;
      positions[(i + 1) * 2 + 1] = y;
      uvs[(i + 1) * 2] = x;
      uvs[(i + 1) * 2 + 1] = 1 - y;
    }

    const indices = new Array<number>(n * 3);
    for (let i = 0; i < n; i++) {
      indices[i * 3] = 0;
      indices[i * 3 + 1] = i + 1;
      indices[i * 3 + 2] = ((i + 1) % n) + 1;
    }

    let colors: number[] | undefined;
    const hasColors = Boolean(options.centerColor || options.edgeColor || options.edgeColors?.length);
    if (hasColors) {
      const fallback: RGBA = { r: 255, g: 255, b: 255, a: 1 };
      const cc = options.centerColor ?? options.edgeColor ?? fallback;
      colors = new Array<number>((n + 1) * 4);
      colors[0] = cc.r / 255;
      colors[1] = cc.g / 255;
      colors[2] = cc.b / 255;
      colors[3] = cc.a;
      for (let i = 0; i < n; i++) {
        const ec = options.edgeColors?.[i] ?? options.edgeColor ?? cc;
        colors[(i + 1) * 4] = ec.r / 255;
        colors[(i + 1) * 4 + 1] = ec.g / 255;
        colors[(i + 1) * 4 + 2] = ec.b / 255;
        colors[(i + 1) * 4 + 3] = ec.a;
      }
    }

    return this.setMesh({
      positions,
      indices,
      uvs,
      colors,
      coordinateSpace: 'normalized',
    });
  }

  /** 清空网格顶点 */
  clear(): this {
    this._positions = [];
    this._indices = [];
    this._uvs = undefined;
    this._colors = undefined;
    this.bumpMeshVersion();
    return this;
  }

  /**
   * 精确命中检测：判断节点局部坐标 (localX, localY) 是否落在任意三角形内。
   */
  containsLocalPoint(localX: number, localY: number, width: number, height: number): boolean {
    const pos = this._positions;
    const idx = this._indices;
    if (pos.length < 6 || idx.length < 3) return false;
    const sx = this._coordinateSpace === 'normalized' ? width : 1;
    const sy = this._coordinateSpace === 'normalized' ? height : 1;
    const vertCount = Math.floor(pos.length / 2);

    for (let i = 0; i + 2 < idx.length; i += 3) {
      const i0 = idx[i];
      const i1 = idx[i + 1];
      const i2 = idx[i + 2];
      if (i0 < 0 || i1 < 0 || i2 < 0 || i0 >= vertCount || i1 >= vertCount || i2 >= vertCount) {
        continue;
      }
      const ax = pos[i0 * 2] * sx;
      const ay = pos[i0 * 2 + 1] * sy;
      const bx = pos[i1 * 2] * sx;
      const by = pos[i1 * 2 + 1] * sy;
      const cx = pos[i2 * 2] * sx;
      const cy = pos[i2 * 2 + 1] * sy;
      if (pointInTriangle(localX, localY, ax, ay, bx, by, cx, cy)) {
        return true;
      }
    }
    return false;
  }

  /** 导出协议快照（供 UGUIRoot 下发给后端） */
  toMeshData(): UGUIMeshData {
    return {
      positions: this._positions,
      indices: this._indices,
      uvs: this._uvs,
      colors: this._colors,
      coordinateSpace: this._coordinateSpace,
      version: this._meshVersion,
    };
  }

  private bumpMeshVersion(): void {
    this._meshVersion += 1;
    this.version += 1;
  }
}

function pointInTriangle(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): boolean {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/** 简单多边形耳切三角化（支持凸/凹多边形，自动适配顺/逆时针绕序） */
function triangulatePolygon(points: ReadonlyArray<UGUIVector2>): number[] {
  const n = points.length;
  if (n < 3) return [];
  if (n === 3) return [0, 1, 2];

  // 计算有向面积（UI 坐标系 y 向下：area > 0 为顺时针）
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    area2 += a.x * b.y - b.x * a.y;
  }
  const winding = area2 >= 0 ? 1 : -1;

  const remaining: number[] = [];
  for (let i = 0; i < n; i++) remaining.push(i);

  const indices: number[] = [];
  let guard = n * n;
  while (remaining.length > 3 && guard-- > 0) {
    let earFound = false;
    const len = remaining.length;
    for (let i = 0; i < len; i++) {
      const prevIdx = remaining[(i - 1 + len) % len];
      const currIdx = remaining[i];
      const nextIdx = remaining[(i + 1) % len];
      const a = points[prevIdx];
      const b = points[currIdx];
      const c = points[nextIdx];

      const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (cross * winding <= 1e-6) continue;

      let containsOther = false;
      for (let j = 0; j < len; j++) {
        const testIdx = remaining[j];
        if (testIdx === prevIdx || testIdx === currIdx || testIdx === nextIdx) continue;
        const p = points[testIdx];
        if (pointInTriangle(p.x, p.y, a.x, a.y, b.x, b.y, c.x, c.y)) {
          containsOther = true;
          break;
        }
      }
      if (containsOther) continue;

      indices.push(prevIdx, currIdx, nextIdx);
      remaining.splice(i, 1);
      earFound = true;
      break;
    }
    if (!earFound) break;
  }

  if (remaining.length === 3) {
    indices.push(remaining[0], remaining[1], remaining[2]);
  } else if (remaining.length > 3) {
    // 退化自交多边形兜底：扇形切分，避免渲染空白
    for (let i = 1; i + 1 < remaining.length; i++) {
      indices.push(remaining[0], remaining[i], remaining[i + 1]);
    }
  }
  return indices;
}

