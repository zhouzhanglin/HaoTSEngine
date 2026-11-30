import { UGUIComponent } from './component';
import { findCanvas, type Canvas } from './canvas';
import type { ILayoutElement } from './layout';
import { stripRichTags } from './rich-text';
import type { RGBA } from '../tween/interpolate';
import type { UGUIAlignment, UGUIFontStyle, UGUIImageBorder, UGUIImageFillMethod, UGUIImageFillOrigin, UGUIImageType, UGUIRect } from './types';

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

