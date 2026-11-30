import { KeyCode, type IInput } from '../input';
import type { RGBA } from '../tween/interpolate';
import { UGUIComponent } from './component';
import { RectMask2D } from './mask';
import { findCanvas } from './canvas';
import { IntEvent } from './events';
import { Image, Text } from './graphic';
import { UGUIObject } from './object';
import { ScrollRect } from './scroll-rect';
import { Selectable } from './selectable';
import type { UGUIPointerEventData, UGUIRect } from './types';

/**
 * Dropdown：下拉选择框（对应 Unity 同名组件）。
 *
 * 与 Unity 一致用「程序化弹出列表」而不是模板克隆：show() 时在根 Canvas
 * 下动态构建选项面板（Image 背景 + 每项 Image/Text），hide() 销毁。
 * 弹层是最后创建的兄弟节点，天然排在最上层（渲染与命中都优先）。
 *
 * 关闭时机（与 Unity「点外部关闭」对齐，但要保住选项的点击事件流）：
 * - 选项**不带 Selectable**，点它不会抢焦点；onPointerClick → confirm 关闭；
 * - 点主体再次点击关闭（onPointerClick 切换）；
 * - 在弹层与主体之外的**抬起**（update 里检测 pointer.released）关闭——
 *   不能在失焦瞬间销毁弹层，否则正在派发的按下/抬起事件流会被掐断；
 * - Escape / 键盘确认立即关闭。
 *
 * 键盘：聚焦后 Submit 打开；打开期间 Up/Down 移动高亮、Enter/Space 确认、
 * Escape 关闭（onUpdateSelected 消费输入，焦点不会跳走）。
 *
 * 未实现：选项图标（itemImage）。
 * 超长列表滚动：show() 内置 viewport+ScrollRect(Clamped)，受 maxPopupHeight 限制。
 */
export class Dropdown extends Selectable {
  options: string[] = [];
  /** 当前选中索引 */
  value = 0;
  /** 显示当前值的文本（caption），缺省自动取后代第一个 Text */
  label: Text | null = null;
  /** 单个选项高度；0 = 用主体高度 */
  optionHeight = 0;
  /** 弹层最大高度；内容超出后内部用 ScrollRect 滚动。0 = 不限制 */
  maxPopupHeight = 0;
  optionFontSize = 28;
  /** 弹层样式 */
  popupColor: RGBA = { r: 43, g: 43, b: 43, a: 0.96 };
  itemColor: RGBA = { r: 43, g: 43, b: 43, a: 0 };
  itemHighlightColor: RGBA = { r: 82, g: 120, b: 200, a: 1 };
  itemTextColor: RGBA = { r: 255, g: 255, b: 255, a: 1 };

  readonly onValueChanged = new IntEvent();

  private popup: UGUIObject | null = null;
  private itemImages: Image[] = [];
  private highlighted = 0;

  override onAttach(): void {
    super.onAttach();
    if (!this.label) this.label = this.findLabel();
    this.updateLabel();
  }

  override onDetach(): void {
    this.hide();
  }

  get isOpen(): boolean {
    return this.popup !== null && !this.popup.isDestroyed;
  }

  override update(dt: number): void {
    super.update(dt);
    if (this.isOpen) this.closeOnOutsideRelease();
  }

  /** 点击主体：开/关弹层（只响应左键，同 Unity） */
  onPointerClick(data: UGUIPointerEventData): void {
    if ((data.button ?? 0) !== 0) return;
    if (!this.interactableInHierarchy) return;
    if (this.isOpen) this.hide();
    else this.show();
  }

  /** 键盘 Submit：开/确认 */
  override onSubmit(): void {
    if (!this.interactableInHierarchy) return;
    if (this.isOpen) this.confirm(this.highlighted);
    else this.show();
  }

  /** Escape：关弹层（焦点保留，可再按 Submit 重开） */
  override onCancel(): void {
    this.hide();
  }

  /** 弹层打开期间拦截导航键，返回 true 阻止焦点跳走 */
  override onUpdateSelected(input: IInput): boolean {
    if (!this.isOpen) return false;

    if (input.isKeyPressed(KeyCode.ArrowUp)) {
      this.moveHighlight(-1);
    } else if (input.isKeyPressed(KeyCode.ArrowDown)) {
      this.moveHighlight(1);
    } else if (input.isKeyPressed(KeyCode.Enter) || input.isKeyPressed(KeyCode.Space)) {
      this.confirm(this.highlighted);
    } else if (input.isKeyPressed(KeyCode.Escape)) {
      this.hide();
    } else {
      return false;
    }
    return true;
  }

  /** 设置选中项（不触发 onValueChanged） */
  setValueWithoutNotify(value: number): void {
    this.value = Math.max(0, Math.min(this.options.length - 1, value));
    this.updateLabel();
  }

  /** 设置选中项并触发 onValueChanged */
  setValue(value: number): void {
    if (value === this.value) return;
    this.setValueWithoutNotify(value);
    this.onValueChanged.invoke(this.value);
  }

  /** 打开弹层（在根 Canvas 下创建选项面板） */
  show(): void {
    if (!this.element || !this.element.root || this.isOpen || this.options.length === 0) return;

    const canvas = findCanvas(this.element);
    const canvasObject = canvas?.element ?? this.element.parent ?? this.element;
    const rect = this.element.transform.worldRect;
    const itemHeight = this.optionHeight > 0 ? this.optionHeight : rect.height;
    const contentHeight = itemHeight * this.options.length;
    const maxPopupHeight = this.maxPopupHeight > 0 ? this.maxPopupHeight : contentHeight;
    const popupHeight = Math.min(contentHeight, maxPopupHeight);
    const scrolling = contentHeight > popupHeight;
    const popupRect = this.popupRect(rect, popupHeight);

    // options 可能晚于 onAttach 才赋值，打开时刷新一次 caption
    this.updateLabel();
    this.popup = this.element.root.create('dropdown-popup', canvasObject);
    this.place(this.popup, popupRect);
    const background = this.popup.addComponent(new Image());
    background.color = { ...this.popupColor };

    // 选项挂载点：超高时 viewport(裁剪+ScrollRect) > content，否则直接用弹层
    let itemParent: UGUIObject = this.popup;
    if (scrolling) {
      const viewport = this.element.root.create('dropdown-viewport', this.popup);
      this.place(viewport, { x: 0, y: 0, width: popupRect.width, height: popupHeight });
      viewport.addComponent(new Image());
      viewport.addComponent(new RectMask2D());
      const scroll = viewport.addComponent(new ScrollRect());
      scroll.movementType = 'Clamped';
      scroll.viewport = viewport;

      const content = this.element.root.create('dropdown-content', viewport);
      this.place(content, { x: 0, y: 0, width: popupRect.width, height: contentHeight });
      content.addComponent(new Image());
      scroll.content = content;
      itemParent = content;
    }

    this.itemImages = [];
    this.highlighted = this.value;
    for (let i = 0; i < this.options.length; i++) {
      const item = this.element.root.create(`dropdown-item-${i}`, itemParent);
      this.place(item, { x: 0, y: i * itemHeight, width: popupRect.width, height: itemHeight });
      const itemImage = item.addComponent(new Image());
      this.itemImages.push(itemImage);

      const textObject = this.element.root.create(`dropdown-item-text-${i}`, item);
      this.place(textObject, { x: 8, y: 0, width: Math.max(0, popupRect.width - 16), height: itemHeight });
      const text = textObject.addComponent(new Text());
      text.text = this.options[i];
      text.fontSize = this.optionFontSize;
      text.alignment = 'MiddleLeft';
      text.color = { ...this.itemTextColor };

      // 选项刻意不用 Button（Selectable）：点击不能抢走 Dropdown 的焦点
      const clickCatcher = item.addComponent(new DropdownItem());
      clickCatcher.onSelect = () => this.confirm(i);
    }
    this.refreshItemColors();
  }

  /** 关闭并销毁弹层 */
  hide(): void {
    if (!this.isOpen) return;
    this.popup!.destroy();
    this.popup = null;
    this.itemImages = [];
  }

  /** 在弹层与主体之外的指针抬起时关闭（见类注释的时机说明） */
  private closeOnOutsideRelease(): void {
    const input = this.element?.root?.input;
    if (!input) return;
    for (const id of input.activePointers) {
      const pointer = input.getPointer(id);
      if (!pointer.released) continue;
      if (this.containsPoint(pointer.x, pointer.y)) continue;
      this.hide();
      return;
    }
  }

  private containsPoint(x: number, y: number): boolean {
    const rects = [this.popup?.transform.worldRect, this.element?.transform.worldRect];
    for (const rect of rects) {
      if (!rect) continue;
      if (x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height) return true;
    }
    return false;
  }

  private confirm(index: number): void {
    this.hide();
    this.setValue(index);
  }

  private moveHighlight(delta: number): void {
    this.highlighted = Math.max(0, Math.min(this.options.length - 1, this.highlighted + delta));
    this.refreshItemColors();
  }

  private refreshItemColors(): void {
    for (let i = 0; i < this.itemImages.length; i++) {
      this.itemImages[i].color =
        i === this.highlighted ? { ...this.itemHighlightColor } : { ...this.itemColor };
    }
  }

  /** 弹层放主体下方，视口放不下时翻转到上方 */
  private popupRect(rect: UGUIRect, popupHeight: number): UGUIRect {
    const viewport = this.element!.root!.getViewport();
    const below = rect.y + rect.height;
    const y = below + popupHeight <= viewport.height ? below : Math.max(0, rect.y - popupHeight);
    return { x: rect.x, y, width: Math.max(rect.width, 1), height: Math.max(popupHeight, 1) };
  }

  /** 左上锚点 + pivot(0,0)：世界 rect 就是 (x, y, w, h) */
  private place(object: UGUIObject, rect: UGUIRect): void {
    const t = object.transform;
    t.anchorMin.x = 0;
    t.anchorMin.y = 0;
    t.anchorMax.x = 0;
    t.anchorMax.y = 0;
    t.pivot.x = 0;
    t.pivot.y = 0;
    t.anchoredPosition.x = rect.x;
    t.anchoredPosition.y = rect.y;
    t.sizeDelta.x = rect.width;
    t.sizeDelta.y = rect.height;
  }

  private updateLabel(): void {
    if (this.label) this.label.text = this.options[this.value] ?? '';
  }

  /** 后代中第一个 Text（caption 通常挂在子节点上） */
  private findLabel(): Text | null {
    if (!this.element) return null;
    const queue: UGUIObject[] = [...this.element.children];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const text = current.getComponent(Text);
      if (text) return text;
      queue.push(...current.children);
    }
    return null;
  }
}

/** 选项点击捕获器：只响应 onPointerClick，不参与焦点（刻意非 Selectable） */
class DropdownItem extends UGUIComponent {
  onSelect: (() => void) | null = null;

  onPointerClick(data: UGUIPointerEventData): void {
    if ((data.button ?? 0) !== 0) return;
    this.onSelect?.();
  }
}
