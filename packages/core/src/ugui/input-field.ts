import { KeyCode, type IInput } from '../input';
import { StringEvent } from './events';
import { Graphic, Text } from './graphic';
import type { UGUIObject } from './object';
import { Selectable } from './selectable';

/** 输入内容过滤规则（对齐 Unity InputField.ContentType 常用项） */
export type InputFieldContentType =
  | 'Standard'
  | 'IntegerNumber'
  | 'DecimalNumber'
  | 'Alphanumeric'
  | 'Password';
export type InputFieldLineType = 'SingleLine' | 'MultiLine';

/**
 * InputField：单行/多行文本输入（对应 Unity 同名组件）。
 *
 * 键盘焦点由 EventSystem 管理：点击即选中并开始编辑，Escape 退出编辑；
 * 选中期间 EventSystem 每帧先调用 `onUpdateSelected(input)`，返回 true
 * 时本帧不再做导航/Submit（因此左右方向键只移动光标，不会跳焦点）。
 *
 * 光标用「文本末尾追加 `|`」的方式近似绘制，并做 0.5s 闪烁；
 * 未实现文本选区（Shift+方向键）与输入法组合串预览。
 */
export class InputField extends Selectable {
  text = '';
  /** 0 = 不限 */
  characterLimit = 0;
  contentType: InputFieldContentType = 'Standard';
  lineType: InputFieldLineType = 'SingleLine';
  readOnly = false;
  /** 光标闪烁周期（秒） */
  caretBlinkRate = 0.5;
  /** 显示文本的 Text，缺省自动取后代中的第一个 Text */
  textComponent: Text | null = null;
  /** 文本为空时显示的占位图形（Graphic） */
  placeholder: Graphic | null = null;

  readonly onValueChanged = new StringEvent();
  readonly onEndEdit = new StringEvent();

  private caretIndex = 0;
  /** 上一次显示的 IME 组合预览串（变化时刷新显示） */
  private lastComposition = '';
  private focused = false;
  private blinkElapsed = 0;
  private caretVisible = true;

  override onAttach(): void {
    super.onAttach();
    if (!this.textComponent) this.textComponent = this.findText();
    this.syncDisplay();
  }

  get caretPosition(): number {
    return this.caretIndex;
  }

  get isFocused(): boolean {
    return this.focused;
  }

  /** 设置文本（不触发 onValueChanged） */
  setTextWithoutNotify(value: string): void {
    this.text = this.sanitize(value);
    this.caretIndex = this.text.length;
    this.syncDisplay();
  }

  /** 设置文本并触发 onValueChanged */
  setText(value: string): void {
    const previous = this.text;
    this.setTextWithoutNotify(value);
    if (this.text !== previous) this.onValueChanged.invoke(this.text);
  }

  override onSelect(): void {
    super.onSelect();
    this.focused = true;
    this.caretIndex = this.text.length;
    this.blinkElapsed = 0;
    this.caretVisible = true;
    // 聚焦输入承载元素（three 端隐藏 textarea）：浏览器 IME / 手机软键盘只对可编辑 DOM 生效。
    // 带上行数与内容类型，移动端据此选键盘（数字键盘 / 多行回车）
    this.element?.root?.input?.beginTextCapture({
      multiline: this.lineType === 'MultiLine',
      contentType: this.contentType,
      // 移动端软键盘自己也有输入上限（微信默认 140），把组件的上限透传过去
      characterLimit: this.characterLimit,
    });
    this.syncDisplay();
  }

  override onDeselect(): void {
    const wasFocused = this.focused;
    super.onDeselect();
    this.focused = false;
    this.lastComposition = '';
    this.element?.root?.input?.endTextCapture();
    this.syncDisplay();
    if (wasFocused) this.onEndEdit.invoke(this.text);
  }

  /** Escape：结束编辑并失焦 */
  override onCancel(): void {
    this.element?.root?.eventSystem.setSelected(null);
  }

  override update(dt: number): void {
    super.update(dt);
    if (!this.focused) return;
    this.blinkElapsed += dt;
    if (this.blinkElapsed >= this.caretBlinkRate) {
      this.blinkElapsed = 0;
      this.caretVisible = !this.caretVisible;
      this.syncDisplay();
    }
    // 组合串变化（事件到达在帧之间）：立即刷新预览显示
    const composition = this.element?.root?.input?.composition;
    if (composition?.active && composition.text !== this.lastComposition) {
      this.lastComposition = composition.text;
      this.caretVisible = true;
      this.blinkElapsed = 0;
      this.syncDisplay();
    }
  }

  override onUpdateSelected(input: IInput): boolean {
    if (!this.interactableInHierarchy) return false;
    // IME 组合中：方向键/退格等属于输入法内部导航，不当作编辑键（组合串以预览显示）
    if (input.composition.active) return false;
    let consumed = false;

    // 光标移动（只读也允许）
    if (input.isKeyPressed(KeyCode.ArrowLeft)) {
      this.caretIndex = Math.max(0, this.caretIndex - 1);
      consumed = true;
    } else if (input.isKeyPressed(KeyCode.ArrowRight)) {
      this.caretIndex = Math.min(this.text.length, this.caretIndex + 1);
      consumed = true;
    } else if (input.isKeyPressed(KeyCode.Home)) {
      this.caretIndex = 0;
      consumed = true;
    } else if (input.isKeyPressed(KeyCode.End)) {
      this.caretIndex = this.text.length;
      consumed = true;
    }

    if (!this.readOnly) {
      if (input.text) {
        this.insert(this.sanitize(input.text));
        consumed = true;
      }
      if (input.isKeyPressed(KeyCode.Backspace) && this.caretIndex > 0) {
        this.replace(this.text.slice(0, this.caretIndex - 1) + this.text.slice(this.caretIndex));
        this.caretIndex -= 1;
        consumed = true;
      }
      if (input.isKeyPressed(KeyCode.Delete) && this.caretIndex < this.text.length) {
        this.replace(this.text.slice(0, this.caretIndex) + this.text.slice(this.caretIndex + 1));
        consumed = true;
      }
      if (input.isKeyPressed(KeyCode.Enter)) {
        if (this.lineType === 'MultiLine') {
          this.insert('\n');
        } else {
          this.onEndEdit.invoke(this.text);
        }
        consumed = true;
      }
    }

    if (consumed) {
      this.blinkElapsed = 0;
      this.caretVisible = true;
      this.syncDisplay();
    }
    return consumed;
  }

  /** 在光标处插入（受 characterLimit 限制） */
  private insert(value: string): void {
    if (!value) return;
    const remain = this.characterLimit > 0 ? this.characterLimit - this.text.length : value.length;
    if (remain <= 0) return;
    const inserted = value.slice(0, remain);
    this.replace(this.text.slice(0, this.caretIndex) + inserted + this.text.slice(this.caretIndex));
    this.caretIndex += inserted.length;
  }

  /** 写入文本：变化时触发 onValueChanged */
  private replace(value: string): void {
    if (value === this.text) return;
    this.text = value;
    this.onValueChanged.invoke(this.text);
  }

  /** 按 contentType / characterLimit 过滤输入 */
  private sanitize(value: string): string {
    let result = '';
    for (const char of value) {
      // 控制字符一律丢弃；多行模式保留换行（软键盘的回车 / 粘贴换行）
      if (char < ' ' && !(char === '\n' && this.lineType === 'MultiLine')) continue;
      if (!this.accepts(char)) continue;
      result += char;
    }
    return this.characterLimit > 0 ? result.slice(0, this.characterLimit) : result;
  }

  private accepts(char: string): boolean {
    switch (this.contentType) {
      case 'Alphanumeric':
        return /[A-Za-z0-9]/.test(char);
      case 'IntegerNumber':
        return /[0-9-]/.test(char);
      case 'DecimalNumber':
        return /[0-9.-]/.test(char);
      default:
        return true;
    }
  }

  private syncDisplay(): void {
    if (this.textComponent) this.textComponent.text = this.displayText();
    this.placeholder?.element?.setActive(this.text.length === 0);
  }

  private displayText(): string {
    const preview = this.compositionPreview();
    const masked = this.contentType === 'Password' ? '*'.repeat(this.text.length) : this.text;
    if (!this.focused) return preview ? this.insertAtCaret(masked, preview) : masked;
    const caret = Math.max(0, Math.min(this.caretIndex, masked.length));
    return `${masked.slice(0, caret)}|${preview}${masked.slice(caret)}`;
  }

  /** IME 组合预览串：active 时插在光标处（未上屏，不上屏后才进 text） */
  private compositionPreview(): string {
    const composition = this.element?.root?.input?.composition;
    return composition?.active ? composition.text : '';
  }

  private insertAtCaret(base: string, insertion: string): string {
    const caret = Math.max(0, Math.min(this.caretIndex, base.length));
    return `${base.slice(0, caret)}${insertion}${base.slice(caret)}`;
  }

  /** 后代中第一个 Text（输入框的文本通常挂在子节点上） */
  private findText(): Text | null {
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
