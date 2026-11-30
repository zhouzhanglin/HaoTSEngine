import type { IUIRenderer, UINode, UINodeType, UIStyle } from '@haots/core';
import type { PuertsBridge } from './bridge';

/**
 * CSS 语义 → Unity UI Toolkit 枚举名的映射表。
 * 两端布局模型同源（都是 flexbox），因此这是一次"翻译"而非"重写"。
 */
/** 批量样式的分隔符：与 C# 侧 `StyleEntrySeparator` 保持一致（U+001F，样式值里不会出现） */
const STYLE_SEPARATOR = '\u001f';

const ENUMS: Record<string, Record<string, string>> = {
  position: { absolute: 'Absolute', relative: 'Relative' },
  flexDirection: {
    row: 'Row',
    column: 'Column',
    'row-reverse': 'RowReverse',
    'column-reverse': 'ColumnReverse',
  },
  justifyContent: {
    'flex-start': 'FlexStart',
    center: 'Center',
    'flex-end': 'FlexEnd',
    'space-between': 'SpaceBetween',
    'space-around': 'SpaceAround',
  },
  alignItems: {
    'flex-start': 'FlexStart',
    center: 'Center',
    'flex-end': 'FlexEnd',
    stretch: 'Stretch',
  },
  flexWrap: { nowrap: 'NoWrap', wrap: 'Wrap' },
  display: { flex: 'Flex', none: 'None' },
  overflow: { visible: 'Visible', hidden: 'Hidden' },
  whiteSpace: { normal: 'Normal', nowrap: 'NoWrap' },
  textAlign: { left: 'MiddleLeft', center: 'MiddleCenter', right: 'MiddleRight' },
};

/** 声明式 UI 的 Unity UI Toolkit 渲染器（经 Puerts 直接驱动 C#） */
export class UIToolkitRenderer implements IUIRenderer {
  private readonly handlers = new Map<number, () => void>();
  /** 动态样式（每帧变）：节点 id → 打包好的样式串，flush 时逐条下发 */
  private readonly pendingStyles = new Map<number, string>();
  /** 静态样式表：样式串 → styleId（同一份样式只登记一次） */
  private readonly styleIds = new Map<string, number>();
  /** 节点当前使用的 styleId */
  private readonly appliedStyleIds = new Map<number, number>();
  /** 本帧待批量提交的 `id → styleId` */
  private readonly pendingStyleIds = new Map<number, number>();
  private nextStyleId = 1;

  constructor(private readonly bridge: PuertsBridge) {
    // C# 按钮点击时回调到这里
    (globalThis as any).HaoTSOnUIClick = (id: number): void => {
      this.handlers.get(id)?.();
    };
  }

  createNode(id: number, parentId: number, type: UINodeType, _node: UINode): void {
    this.bridge.UICreateNode(id, parentId, type);
  }

  /** 结构复用时只换回调，不重建元素（也不重新下发可点击状态） */
  setHandler(id: number, handler: (() => void) | null): void {
    if (handler) {
      this.handlers.set(id, handler);
      this.bridge.UISetClickable(id, true);
    } else if (this.handlers.delete(id)) {
      this.bridge.UISetClickable(id, false);
    }
  }

  removeNode(id: number): void {
    this.handlers.delete(id);
    this.pendingStyles.delete(id);
    this.pendingStyleIds.delete(id);
    this.appliedStyleIds.delete(id);
    this.bridge.UIRemoveNode(id);
  }

  /**
   * UIRoot 在 createNode / 结构复用 / 每帧动态值变化时调用。
   *
   * - `static`（默认）：算样式签名 → 登记样式表（同一份只发一次）→ 只把 `id:styleId` 攒起来批量发；
   *   同一节点重复同一份样式直接跳过。UI 收敛到几十份样式后，跨语言调用从「每节点一次」降到「每帧一次」。
   * - `dynamic`：摇杆旋钮这类每帧都在变的值直接下发，不进样式表（否则样式表会无限增长）。
   */
  setStyle(id: number, style: UIStyle, mode: 'static' | 'dynamic' = 'static'): void {
    const signature = styleEntries(style).join(STYLE_SEPARATOR);

    if (mode === 'dynamic') {
      if (signature.length === 0) return;
      this.appliedStyleIds.delete(id);
      this.pendingStyles.set(id, signature);
      return;
    }

    let styleId = this.styleIds.get(signature);
    if (styleId === undefined) {
      styleId = this.nextStyleId++;
      this.styleIds.set(signature, styleId);
      this.bridge.UISetStyleClass(styleId, signature);
    }

    // 已经是这份样式：整条跳过（重建同一面板时几乎全部命中这里）
    if (this.appliedStyleIds.get(id) === styleId) return;

    this.appliedStyleIds.set(id, styleId);
    this.pendingStyleIds.set(id, styleId);
  }

  setText(id: number, text: string): void {
    this.bridge.UISetText(id, text);
  }

  setImage(id: number, src: string): void {
    this.bridge.UISetImage(id, src);
  }

  setVisible(id: number, visible: boolean): void {
    this.bridge.UISetVisible(id, visible);
  }

  /** UIRoot 在 mount/update 末尾调用：静态样式一次批量提交，动态样式逐条提交 */
  flush(): void {
    if (this.pendingStyleIds.size > 0) {
      const pairs: string[] = [];
      for (const [id, styleId] of this.pendingStyleIds) pairs.push(`${id}:${styleId}`);
      this.bridge.UISetStyleIds(pairs.join(STYLE_SEPARATOR));
      this.pendingStyleIds.clear();
    }

    if (this.pendingStyles.size > 0) {
      for (const [id, packed] of this.pendingStyles) this.bridge.UISetStyles(id, packed);
      this.pendingStyles.clear();
    }
  }

  clear(): void {
    this.handlers.clear();
    this.pendingStyles.clear();
    this.pendingStyleIds.clear();
    this.appliedStyleIds.clear();
    // 节点 id 会从 1 重排，C# 侧 UIClear 也会清空样式表，所以本地计数同步归零
    this.styleIds.clear();
    this.nextStyleId = 1;
    this.bridge.UIClear();
  }

  dispose(): void {
    this.clear();
    delete (globalThis as any).HaoTSOnUIClick;
  }

}

/**
 * `UIStyle` → `key=value` 列表（模块级纯函数，静态样式表与动态直发共用）。
 *
 * 顺序必须稳定：样式签名要拿来做「同一份样式」的判据，键序抖动会导致重复登记。
 */
function styleEntries(style: UIStyle | undefined): string[] {
  if (!style) return [];

  const parts: string[] = [];
  const set = (property: string, value: string | number): void => {
    parts.push(`${property}=${typeof value === 'number' ? String(value) : value}`);
  };
  const length = (value: number | string): string =>
    typeof value === 'number' ? `${value}px` : value;
  const color = (value: string | number): string =>
    typeof value === 'number' ? `#${value.toString(16).padStart(6, '0')}` : value;
  const enumValue = (group: string, value: string): string => ENUMS[group]?.[value] ?? value;

    if (style.position) set('position', enumValue('position', style.position));
    if (style.left !== undefined) set('left', length(style.left));
    if (style.top !== undefined) set('top', length(style.top));
    if (style.right !== undefined) set('right', length(style.right));
    if (style.bottom !== undefined) set('bottom', length(style.bottom));
    if (style.width !== undefined) set('width', length(style.width));
    if (style.height !== undefined) set('height', length(style.height));
    if (style.minWidth !== undefined) set('minWidth', length(style.minWidth));
    if (style.minHeight !== undefined) set('minHeight', length(style.minHeight));
    if (style.maxWidth !== undefined) set('maxWidth', length(style.maxWidth));
    if (style.maxHeight !== undefined) set('maxHeight', length(style.maxHeight));

    if (style.flexDirection) set('flexDirection', enumValue('flexDirection', style.flexDirection));
    if (style.justifyContent) {
      set('justifyContent', enumValue('justifyContent', style.justifyContent));
    }
    if (style.alignItems) set('alignItems', enumValue('alignItems', style.alignItems));
    if (style.flexWrap) set('flexWrap', enumValue('flexWrap', style.flexWrap));
    if (style.flexGrow !== undefined) set('flexGrow', style.flexGrow);
    if (style.flexShrink !== undefined) set('flexShrink', style.flexShrink);

    const paddings: Array<[string, number | undefined]> = [
      ['paddingTop', style.paddingTop ?? style.paddingVertical ?? style.padding],
      ['paddingRight', style.paddingRight ?? style.paddingHorizontal ?? style.padding],
      ['paddingBottom', style.paddingBottom ?? style.paddingVertical ?? style.padding],
      ['paddingLeft', style.paddingLeft ?? style.paddingHorizontal ?? style.padding],
    ];
    for (const [property, value] of paddings) {
      if (value !== undefined) set(property, length(value));
    }

    const margins: Array<[string, number | undefined]> = [
      ['marginTop', style.marginTop ?? style.marginVertical ?? style.margin],
      ['marginRight', style.marginRight ?? style.marginHorizontal ?? style.margin],
      ['marginBottom', style.marginBottom ?? style.marginVertical ?? style.margin],
      ['marginLeft', style.marginLeft ?? style.marginHorizontal ?? style.margin],
    ];
    for (const [property, value] of margins) {
      if (value !== undefined) set(property, length(value));
    }

    if (style.backgroundColor !== undefined) set('backgroundColor', color(style.backgroundColor));
    if (style.color !== undefined) set('color', color(style.color));
    if (style.fontSize !== undefined) set('fontSize', length(style.fontSize));
    if (style.fontWeight) set('fontWeight', style.fontWeight === 'bold' ? 'Bold' : 'Normal');
    if (style.textAlign) set('textAlign', enumValue('textAlign', style.textAlign));
    if (style.borderRadius !== undefined) set('borderRadius', length(style.borderRadius));
    if (style.borderWidth !== undefined) set('borderWidth', length(style.borderWidth));
    if (style.borderColor !== undefined) set('borderColor', color(style.borderColor));
    if (style.opacity !== undefined) set('opacity', style.opacity);
    if (style.display) set('display', enumValue('display', style.display));
    if (style.overflow) set('overflow', enumValue('overflow', style.overflow));
    if (style.whiteSpace) set('whiteSpace', enumValue('whiteSpace', style.whiteSpace));

    // ---- 扩展属性（C# 侧按 CSS 规则解析：单位、简写、颜色格式）----
    if (style.flex !== undefined) set('flex', typeof style.flex === 'number' ? String(style.flex) : style.flex);
    if (style.flexBasis !== undefined) set('flexBasis', length(style.flexBasis));
    if (style.alignSelf) set('alignSelf', style.alignSelf);
    if (style.alignContent) set('alignContent', style.alignContent);
    if (style.fontStyle) set('fontStyle', style.fontStyle);
    if (style.textOverflow) set('textOverflow', style.textOverflow);
    if (style.visibility) set('visibility', style.visibility);
    if (style.letterSpacing !== undefined) set('letterSpacing', String(style.letterSpacing));
    if (style.border) set('border', style.border);

    if (style.borderTopWidth !== undefined) set('borderTopWidth', length(style.borderTopWidth));
    if (style.borderRightWidth !== undefined) set('borderRightWidth', length(style.borderRightWidth));
    if (style.borderBottomWidth !== undefined) set('borderBottomWidth', length(style.borderBottomWidth));
    if (style.borderLeftWidth !== undefined) set('borderLeftWidth', length(style.borderLeftWidth));
    if (style.borderTopColor) set('borderTopColor', color(style.borderTopColor));
    if (style.borderRightColor) set('borderRightColor', color(style.borderRightColor));
    if (style.borderBottomColor) set('borderBottomColor', color(style.borderBottomColor));
    if (style.borderLeftColor) set('borderLeftColor', color(style.borderLeftColor));

    if (style.translate !== undefined) {
      set('translate', Array.isArray(style.translate)
        ? style.translate.map((v) => length(v)).join(' ')
        : style.translate);
    }
    if (style.rotate !== undefined) {
      set('rotate', typeof style.rotate === 'number' ? `${style.rotate}deg` : style.rotate);
    }
    if (style.scale !== undefined) {
      set('scale', Array.isArray(style.scale) ? style.scale.join(' ') : String(style.scale));
    }

    // ---- 兜底：未显式映射的字段原样下发，交给 C# 解析或告警 ----
    // 这样新增 CSS 写法时不改桥接也能尝试转换（C# 会对不支持项只告警一次）
    for (const [key, value] of Object.entries(style as Record<string, unknown>)) {
      if (value === undefined || KNOWN_STYLE_KEYS.has(key)) continue;
      set(key, typeof value === 'number' ? `${value}px` : String(value));
    }

  return parts;
}

/** 已在 styleEntries 里显式处理过的字段，避免兜底循环重复下发 */
const KNOWN_STYLE_KEYS = new Set([
  'position', 'left', 'top', 'right', 'bottom',
  'width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight',
  'flexDirection', 'justifyContent', 'alignItems', 'flexWrap', 'flexGrow', 'flexShrink',
  'padding', 'paddingHorizontal', 'paddingVertical', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'margin', 'marginHorizontal', 'marginVertical', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
  'backgroundColor', 'color', 'fontSize', 'fontWeight', 'textAlign',
  'borderRadius', 'borderWidth', 'borderColor',
  'opacity', 'display', 'overflow', 'whiteSpace',
  'flex', 'flexBasis', 'alignSelf', 'alignContent', 'fontStyle', 'textOverflow', 'visibility',
  'letterSpacing', 'border', 'translate', 'rotate', 'scale',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
  'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor',
]);
