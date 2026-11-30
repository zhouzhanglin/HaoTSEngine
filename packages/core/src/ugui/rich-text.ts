import type { RGBA } from '../tween/interpolate';
import type { UGUIFontStyle } from './types';

/**
 * 富文本解析（Text.supportRichText）。
 *
 * 支持的标签（Unity Text 的常用子集）：
 * - `<b>` / `</b>`、`<i>` / `</i>`：粗体 / 斜体；
 * - `<color=#rgb|#rgba|#rrggbb|#rrggbbaa|name>`：颜色（支持常用 CSS 颜色名）；
 * - `<size=N>`（绝对值）、`<size=+N>` / `<size=-N>`（相对基准字号）；
 * - 未知标签按字面文本渲染（与 Unity 行为一致）。
 *
 * 解析结果是一段带样式的 run 序列（`\n` 保留在 run.text 内，
 * 由渲染端按行切分）；布局测量用 stripRichTags 得到的纯文本。
 */

/** 一个连续同样式文本片段 */
export interface RichTextRun {
  text: string;
  bold: boolean;
  italic: boolean;
  /** null = 继承 Graphic.color（纹理画白色、由材质色染色） */
  color: RGBA | null;
  /** 相对基准字号的倍数（`<size>` 换算） */
  sizeScale: number;
}

const TAG_RE = /<(\/?)(b|i|color|size)(?:=([^>]*))?>/g;

const NAMED_COLORS: Record<string, string> = {
  black: '#000000',
  blue: '#0000ff',
  cyan: '#00ffff',
  gray: '#808080',
  grey: '#808080',
  green: '#008000',
  magenta: '#ff00ff',
  orange: '#ffa500',
  red: '#ff0000',
  white: '#ffffff',
  yellow: '#ffff00',
};

/** 解析 `<color>` 的值：#rgb/#rgba/#rrggbb/#rrggbbaa 或颜色名；非法返回 null（保持当前色） */
function parseColorValue(value: string | undefined): RGBA | null {
  if (!value) return null;
  const hex = NAMED_COLORS[value.trim().toLowerCase()] ?? value.trim();
  const m = /^#([0-9a-f]+)$/i.exec(hex);
  if (!m) return null;
  const digits = m[1];
  const pairs =
    digits.length === 3 || digits.length === 4
      ? digits.split('').map((c) => c + c)
      : digits.length === 6 || digits.length === 8
        ? (digits.match(/../g) ?? [])
        : [];
  if (pairs.length !== 3 && pairs.length !== 4) return null;
  const [r, g, b, a] = pairs.map((p) => parseInt(p, 16));
  return { r, g, b, a: pairs.length === 4 ? a / 255 : 1 };
}

/** 解析 `<size>` 的值：绝对字号或 +N/-N 相对值 → 相对基准字号的倍数 */
function parseSizeValue(value: string | undefined, baseFontSize: number): number | null {
  if (!value) return null;
  const v = Number(value);
  if (!Number.isFinite(v) || v <= 0) return null;
  const px = /^[+-]/.test(value.trim()) ? baseFontSize + v : v;
  return px > 0 ? px / baseFontSize : null;
}

/** 剥掉支持的富文本标签，得到布局测量用的纯文本（未知标签保留为字面量） */
export function stripRichTags(text: string): string {
  return text.replace(TAG_RE, '');
}

/** 把富文本解析为 run 序列（`<b><i>hi</i></b>` → 1 个 run，双重样式叠加） */
export function parseRichText(
  text: string,
  base: { fontSize: number },
): RichTextRun[] {
  const runs: RichTextRun[] = [];
  let bold = 0;
  let italic = 0;
  const colorStack: Array<RGBA | null> = [];
  let color: RGBA | null = null;
  const sizeStack: number[] = [];
  let sizeScale = 1;

  const push = (chunk: string): void => {
    if (chunk) runs.push({ text: chunk, bold: bold > 0, italic: italic > 0, color, sizeScale });
  };

  TAG_RE.lastIndex = 0;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = TAG_RE.exec(text))) {
    push(text.slice(last, m.index));
    const [, close, tag, arg] = m;
    if (tag === 'b') bold = Math.max(0, bold + (close ? -1 : 1));
    else if (tag === 'i') italic = Math.max(0, italic + (close ? -1 : 1));
    else if (tag === 'color') {
      if (close) color = colorStack.pop() ?? null;
      else {
        colorStack.push(color);
        color = parseColorValue(arg) ?? color;
      }
    } else {
      if (close) sizeScale = sizeStack.pop() ?? 1;
      else {
        sizeStack.push(sizeScale);
        sizeScale = parseSizeValue(arg, base.fontSize) ?? sizeScale;
      }
    }
    last = TAG_RE.lastIndex;
  }
  push(text.slice(last));
  return runs;
}

/** 字体样式合成：组件 fontStyle + run 内联样式（内联优先叠加） */
export function fontBoldOf(style: UGUIFontStyle, runBold: boolean): boolean {
  return style === 'Bold' || style === 'BoldAndItalic' || runBold;
}

export function fontItalicOf(style: UGUIFontStyle, runItalic: boolean): boolean {
  return style === 'Italic' || style === 'BoldAndItalic' || runItalic;
}
