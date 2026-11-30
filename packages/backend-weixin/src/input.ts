import { InputState, type TextCaptureOptions } from '@haots/core';
import { getWx, type WxTouchEvent } from './wx';

export interface WeixinInputOptions {
  /** 屏幕逻辑像素 → 设计稿像素的系数（Expand 缩放，与 Web / Unity 同口径） */
  uiScale: () => number;
  /** 屏幕逻辑尺寸（`wx.getWindowInfo`） */
  screenSize: () => { width: number; height: number };
  /** 设备像素比（写进 `viewport.dpi`，ConstantPhysicalSize 需要） */
  devicePixelRatio?: () => number;
}

/**
 * 微信小游戏输入：触摸 → `InputState`。
 *
 * 坐标口径与其它两端一致：`pointer` / `viewport` 都是**设计稿像素**（左上原点）。
 * 小游戏没有 Pointer Events，用 `wx.onTouchStart/Move/End/Cancel`；
 * `touch.identifier` 直接当 pointerId，多指（摇杆 + 按钮同时按）天然支持。
 *
 * 文本输入走 `wx.showKeyboard` / `onKeyboardInput` / `onKeyboardConfirm`：
 * 小游戏没有 DOM，拿不到 IME 组合态，只能按「整串值」驱动 InputField。
 */
export class WeixinInput extends InputState {
  private readonly disposers: Array<() => void> = [];
  /** 软键盘当前整串值（wx 的 input 事件给的是累计值，不是增量） */
  private capturedText = '';
  private keyboardOpen = false;
  /** 当前编辑是否多行（回车换行而不是提交） */
  private keyboardMultiline = false;

  constructor(private readonly options: WeixinInputOptions) {
    super();
    this.syncViewport();
    this.bindTouch();
    this.bindKeyboard();
  }

  private scale(): number {
    const value = this.options.uiScale();
    return Number.isFinite(value) && value > 0 ? value : 1;
  }

  private syncViewport(): void {
    const scale = this.scale();
    const { width, height } = this.options.screenSize();
    this.viewport.width = width / scale;
    this.viewport.height = height / scale;
    this.viewport.dpi = 96 * (this.options.devicePixelRatio?.() ?? 1);
  }

  /** 屏幕逻辑像素 → 设计稿像素（触摸坐标以屏幕左上角为原点，与画布重合） */
  private toDesign(clientX: number, clientY: number): { x: number; y: number } {
    const scale = this.scale();
    return { x: clientX / scale, y: clientY / scale };
  }

  private bindTouch(): void {
    const wx = getWx();

    const onStart = (event: WxTouchEvent): void => {
      this.syncViewport();
      for (const touch of event.changedTouches ?? []) {
        const { x, y } = this.toDesign(touch.clientX, touch.clientY);
        this.pointerPress(x, y, touch.identifier);
      }
    };

    const onMove = (event: WxTouchEvent): void => {
      // 个别基础库/真机的 onTouchMove 只给 touches，不给 changedTouches
      const touches = event.changedTouches?.length ? event.changedTouches : (event.touches ?? []);
      for (const touch of touches) {
        const { x, y } = this.toDesign(touch.clientX, touch.clientY);
        this.pointerMove(x, y, touch.identifier);
      }
    };

    const onEnd = (event: WxTouchEvent): void => {
      for (const touch of event.changedTouches ?? []) {
        this.pointerRelease(touch.identifier);
      }
    };

    const onCancel = (event: WxTouchEvent): void => {
      for (const touch of event.changedTouches ?? []) {
        this.pointerRelease(touch.identifier);
      }
    };

    wx.onTouchStart?.(onStart);
    wx.onTouchMove?.(onMove);
    wx.onTouchEnd?.(onEnd);
    wx.onTouchCancel?.(onCancel);

    this.disposers.push(() => {
      wx.offTouchStart?.(onStart);
      wx.offTouchMove?.(onMove);
      wx.offTouchEnd?.(onEnd);
      wx.offTouchCancel?.(onCancel);
    });
  }

  /**
   * 键盘回调只绑定一次（反复聚焦 / 失焦不会重复注册）。
   *
   * 回调里读 `keyboardMultiline`：只有正在编辑时才消费，
   * 键盘收起后残留的事件不会把文字灌进 InputField。
   */
  private bindKeyboard(): void {
    const wx = getWx();
    const multiline = (): boolean => this.keyboardOpen && this.keyboardMultiline;

    const onInput = (result: { value: string }): void => {
      if (!this.keyboardOpen) return;
      this.applyKeyboardValue(result.value, multiline());
    };
    const onConfirm = (result: { value: string }): void => {
      if (!this.keyboardOpen) return;
      this.applyKeyboardValue(result.value, multiline());
      if (!multiline()) this.press('Enter');
      this.endTextCapture();
    };
    const onComplete = (result: { value: string }): void => {
      if (!this.keyboardOpen) return;
      this.applyKeyboardValue(result.value, multiline());
      this.keyboardOpen = false;
    };

    wx.onKeyboardInput?.(onInput);
    wx.onKeyboardConfirm?.(onConfirm);
    wx.onKeyboardComplete?.(onComplete);
    this.disposers.push(() => {
      wx.offKeyboardInput?.(onInput);
      wx.offKeyboardConfirm?.(onConfirm);
      wx.offKeyboardComplete?.(onComplete);
    });
  }

  /**
   * InputField 激活：拉起系统键盘。
   *
   * `multiple` 对应多行（回车换行而不是提交）；小游戏没有 inputmode，
   * 数字键盘只能靠 `confirmType` 与宿主默认行为，这里保持通用键盘。
   */
  override beginTextCapture(options: TextCaptureOptions = {}): void {
    const wx = getWx();
    if (typeof wx.showKeyboard !== 'function') return;

    this.capturedText = '';
    this.keyboardMultiline = options.multiline ?? false;
    this.keyboardOpen = true;
    // -1 = 不限制；否则用组件配置的上限（微信默认只有 140，会把长文本截断）
    const limit = options.characterLimit && options.characterLimit > 0 ? options.characterLimit : -1;
    wx.showKeyboard?.({
      defaultValue: '',
      maxLength: limit,
      multiple: this.keyboardMultiline,
      confirmHold: false,
      confirmType: 'done',
      fail: (error) => {
        this.keyboardOpen = false;
        console.warn('[HaoTSGame] 键盘唤起失败', error?.errMsg ?? error);
      },
    });
  }

  override endTextCapture(): void {
    this.setComposition(false, '');
    this.capturedText = '';
    this.keyboardMultiline = false;
    if (this.keyboardOpen) {
      this.keyboardOpen = false;
      getWx().hideKeyboard?.();
    }
  }

  /**
   * 把键盘的「整串值」换算成增量事件。
   *
   * 追加 → `typeText(新增部分)`；删除 → 补 `Backspace`；整体替换（粘贴 / 联想）→ 全量当新输入。
   */
  private applyKeyboardValue(value: string, multiline: boolean): void {
    if (value === this.capturedText) return;
    const previous = this.capturedText;
    this.capturedText = value;

    if (value.startsWith(previous)) {
      const added = value.slice(previous.length);
      if (added) this.typeText(multiline ? added : added.replace(/\n/g, ''));
      return;
    }
    if (previous.startsWith(value)) {
      for (let i = value.length; i < previous.length; i++) this.press('Backspace');
      return;
    }
    this.typeText(value);
  }

  dispose(): void {
    for (const dispose of this.disposers.splice(0)) dispose();
    this.endTextCapture();
    this.reset();
  }
}
