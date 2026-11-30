/**
 * 声明式 UI 模型。
 *
 * 设计目标：一套声明，两端渲染。
 * - Web：直接映射为 DOM + CSS（flexbox）
 * - Unity：映射为 UI Toolkit 的 VisualElement + USS（同样是 flexbox 布局模型）
 *
 * 因此样式子集刻意只包含两端都有的能力，不做 HTML 专有特性。
 */
/**
 * 节点类型。
 * `scroll`：可滚动容器（three 端是 `overflow: auto` 的 div，Unity 端是 ScrollView），
 * 用于内容可能超出屏幕的面板——手机屏幕比设计稿矮时不会把弹窗顶出可视区。
 */
export type UINodeType = 'panel' | 'text' | 'button' | 'image' | 'scroll';

export type UILength = number | string;

export interface UIStyle {
  position?: 'absolute' | 'relative';
  left?: UILength;
  top?: UILength;
  right?: UILength;
  bottom?: UILength;
  width?: UILength;
  height?: UILength;
  minWidth?: UILength;
  minHeight?: UILength;
  maxWidth?: UILength;
  maxHeight?: UILength;

  flexDirection?: 'row' | 'column' | 'row-reverse' | 'column-reverse';
  justifyContent?: 'flex-start' | 'center' | 'flex-end' | 'space-between' | 'space-around';
  alignItems?: 'flex-start' | 'center' | 'flex-end' | 'stretch';
  flexGrow?: number;
  flexShrink?: number;
  flexWrap?: 'nowrap' | 'wrap';

  padding?: number;
  paddingHorizontal?: number;
  paddingVertical?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  margin?: number;
  marginHorizontal?: number;
  marginVertical?: number;
  marginTop?: number;
  marginRight?: number;
  marginBottom?: number;
  marginLeft?: number;
  gap?: number;

  /** flex 简写：`1` / `1 1 auto`（Web 与 Unity 都支持） */
  flex?: number | string;
  flexBasis?: UILength;
  alignSelf?: 'auto' | 'flex-start' | 'center' | 'flex-end' | 'stretch';
  alignContent?: 'flex-start' | 'center' | 'flex-end' | 'stretch' | 'space-between' | 'space-around';

  backgroundColor?: string;
  color?: string;
  fontSize?: number;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic' | 'bold-and-italic';
  textAlign?: 'left' | 'center' | 'right';
  /** 字距（UI Toolkit 以 1/100 em 计，Web 用 px） */
  letterSpacing?: number | string;
  textOverflow?: 'clip' | 'ellipsis';
  visibility?: 'visible' | 'hidden';

  borderRadius?: number;
  borderWidth?: number;
  borderColor?: string;
  /** CSS 简写：`1px solid #fff` */
  border?: string;
  borderTopWidth?: number;
  borderRightWidth?: number;
  borderBottomWidth?: number;
  borderLeftWidth?: number;
  borderTopColor?: string;
  borderRightColor?: string;
  borderBottomColor?: string;
  borderLeftColor?: string;

  opacity?: number;
  display?: 'flex' | 'none';
  /**
   * 溢出行为。`auto` / `scroll` 只在 Web 端生效（CSS 语义）；
   * Unity 端要滚动必须用 `type: 'scroll'` 节点（UI Toolkit 只有 ScrollView 能滚动）。
   */
  overflow?: 'visible' | 'hidden' | 'auto' | 'scroll';
  whiteSpace?: 'nowrap' | 'normal';

  /** CSS transform 的友好简写（两端各自映射） */
  translate?: [UILength, UILength] | string;
  rotate?: number | string;
  scale?: number | [number, number];
}

/**
 * 样式来源：静态对象，或每帧求值的函数。
 * 函数形式用于摇杆旋钮这类需要跟随手指移动的元素（框架会做浅比较，仅在变化时下发）。
 */
export type UIStyleSource = UIStyle | (() => UIStyle);

export interface UINode {
  type: UINodeType;
  /**
   * 结构复用的稳定标识（React 的 key）。
   *
   * 再次 `mount()` 时，同 key 同 type 的节点会保留原 id、只更新变化的部分；
   * 不填时退回 `id`，再退回「类型 + 兄弟序号」——纯按序号比对的代价是
   * 中间插入/删除会让后面的兄弟重建，所以列表类 UI 建议显式给 key。
   */
  key?: string;
  /** 文本内容；传入函数则每帧求值，实现数据绑定 */
  text?: string | (() => string);
  /** 图片资源（res:// 或 http(s)://） */
  src?: string;
  style?: UIStyleSource;
  onClick?: () => void;
  /** 调试用标识 */
  id?: string;
  /** 函数则每帧求值 */
  visible?: boolean | (() => boolean);
  children?: UINode[];
}

/** 便捷构造器，减少示例代码噪音 */
export function panel(style: UIStyleSource = {}, children: UINode[] = []): UINode {
  return { type: 'panel', style, children };
}

export function text(value: string | (() => string), style: UIStyleSource = {}): UINode {
  return { type: 'text', text: value, style };
}

export function button(label: string, onClick: () => void, style: UIStyleSource = {}): UINode {
  return { type: 'button', text: label, onClick, style };
}

export function image(src: string, style: UIStyleSource = {}): UINode {
  return { type: 'image', src, style };
}
