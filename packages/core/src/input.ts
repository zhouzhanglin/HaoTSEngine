/**
 * 统一按键标识。
 * 采用 Web 的 KeyboardEvent.code 命名（KeyW / Space / ArrowUp），
 * Unity 后端在 C# 侧做 KeyCode 映射，游戏代码只认这套字符串。
 */
export const KeyCode = {
  KeyA: 'KeyA',
  KeyB: 'KeyB',
  KeyC: 'KeyC',
  KeyD: 'KeyD',
  KeyE: 'KeyE',
  KeyF: 'KeyF',
  KeyG: 'KeyG',
  KeyH: 'KeyH',
  KeyI: 'KeyI',
  KeyJ: 'KeyJ',
  KeyK: 'KeyK',
  KeyL: 'KeyL',
  KeyM: 'KeyM',
  KeyN: 'KeyN',
  KeyO: 'KeyO',
  KeyP: 'KeyP',
  KeyQ: 'KeyQ',
  KeyR: 'KeyR',
  KeyS: 'KeyS',
  KeyT: 'KeyT',
  KeyU: 'KeyU',
  KeyV: 'KeyV',
  KeyW: 'KeyW',
  KeyX: 'KeyX',
  KeyY: 'KeyY',
  KeyZ: 'KeyZ',
  Digit0: 'Digit0',
  Digit1: 'Digit1',
  Digit2: 'Digit2',
  Digit3: 'Digit3',
  Digit4: 'Digit4',
  Digit5: 'Digit5',
  Digit6: 'Digit6',
  Digit7: 'Digit7',
  Digit8: 'Digit8',
  Digit9: 'Digit9',
  Space: 'Space',
  Enter: 'Enter',
  Escape: 'Escape',
  Tab: 'Tab',
  ShiftLeft: 'ShiftLeft',
  ControlLeft: 'ControlLeft',
  AltLeft: 'AltLeft',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
} as const;

export type KeyCodeName = (typeof KeyCode)[keyof typeof KeyCode] | (string & {});

/**
 * 鼠标键 → 指针 id：0=左 → -1，1=右 → -2，2=中 → -3。
 * 每个鼠标键一条独立指针事件流（对齐 Unity InputModule 的负数 pointerId）；
 * 触摸指用 >= 0 的原始 pointerId / fingerId。
 */
export function mousePointerId(button: number): number {
  return -1 - button;
}

/** 该指针 id 是否为鼠标键指针（负数；含左键 -1） */
export function isMousePointerId(id: number): boolean {
  return id <= -1;
}

export interface IMouseState {
  /** 视口坐标（像素） */
  x: number;
  y: number;
  /** 本帧位移 */
  dx: number;
  dy: number;
  /** 本帧滚轮增量：正数 = 向下滚动（Web deltaY 约定，Unity 桥已统一到此符号） */
  wheel: number;
  /** 按下的按钮位掩码：1=左键 2=右键 4=中键 */
  buttons: number;
}

export interface IViewport {
  width: number;
  height: number;
  /**
   * 设备屏幕密度（pixels per inch）：CanvasScaler 的 ConstantPhysicalSize 模式用它
   * 把物理单位换算成像素。可选（向后兼容）：缺省 / 无效时缩放器回落 fallbackScreenDPI。
   * Web 端拿不到真实 DPI，用 CSS 基准 96 × devicePixelRatio 近似；Unity 端取 Screen.dpi。
   */
  dpi?: number;
}

/**
 * 指针（鼠标 / 单指触摸）状态。
 *
 * 全屏虚拟摇杆只需要「按下 → 移动 → 抬起」这一条链路，因此这里只暴露单指：
 * 按下点（downX/downY）作为摇杆原点，当前位置（x/y）作为拖动位置，松手边沿触发攻击。
 * 坐标均相对 UI 左上角，单位是 **UI 设计稿像素（面板逻辑像素）**，不是屏幕/CSS 像素：
 * Web 端由 `ThreeInput` 把 CSS 像素除以 UI 缩放系数，Unity 端由 `ScreenToUiPoint` 把屏幕像素
 * 换算到面板像素。两端因此处在同一个坐标系，`viewport` 也用同一套单位。
 */
export interface IPointerState {
  /** 当前是否按下 */
  down: boolean;
  /** 本帧刚按下（边沿，endFrame 清理） */
  pressed: boolean;
  /** 本帧刚抬起（边沿，endFrame 清理） */
  released: boolean;
  /** 按下位置 */
  downX: number;
  downY: number;
  /** 当前位置 */
  x: number;
  y: number;
}

export interface IInput {
  isKeyDown(code: KeyCodeName): boolean;
  /** 本帧刚按下 */
  isKeyPressed(code: KeyCodeName): boolean;
  /** 本帧刚抬起 */
  isKeyReleased(code: KeyCodeName): boolean;
  isMouseDown(button?: 0 | 1 | 2): boolean;
  readonly mouse: IMouseState;
  /** 主指针（鼠标或第一根触摸指），兼容既有单指视图 */
  readonly pointer: IPointerState;
  /**
   * 当前 tracked 的指针 id 列表（多指）。
   * 鼠标固定 -1；触摸指为 pointerId / fingerId。
   */
  readonly activePointers: readonly number[];
  /** 按 id 取指针状态（不存在时返回新建状态） */
  getPointer(id: number): IPointerState;
  /** UI 面板的逻辑尺寸（设计稿像素），用于 UI 定位与摇杆归一化 */
  readonly viewport: IViewport;
  /** 本帧输入的可见字符（Web 端键盘/输入法，Unity 端 Input.inputString），供 InputField 消费 */
  readonly text: string;
  /** 输入法组合状态：active 时 text 为未上屏预览串，编辑键应被 InputField 忽略 */
  readonly composition: ICompositionState;
  /**
   * InputField 激活时调用（three 端聚焦隐藏 textarea 让 IME / 手机软键盘可启动；缺省 no-op）。
   * options 用于移动端选键盘类型（数字键盘 / 多行回车等），不传按单行标准文本处理。
   */
  beginTextCapture(options?: TextCaptureOptions): void;
  /** InputField 失焦时调用（three 端失焦隐藏 textarea 并清空组合状态） */
  endTextCapture(): void;
  /** 由 EngineBase 在每帧末尾调用 */
  endFrame(): void;
}

/** 输入法组合状态（three 端由隐藏 textarea 的 composition 事件驱动；Unity 端恒 inactive） */
export interface ICompositionState {
  active: boolean;
  /** 未上屏的预览串 */
  text: string;
}

/**
 * 文本捕获诉求（由 InputField 按自身配置给出）。
 *
 * 移动端用它决定软键盘类型；后端不认识时可以忽略。
 */
export interface TextCaptureOptions {
  /** 多行输入：允许回车换行（不当作提交） */
  multiline?: boolean;
  /** 内容类型（对齐 InputField.contentType），用于选数字键盘等 */
  contentType?: 'Standard' | 'IntegerNumber' | 'DecimalNumber' | 'Alphanumeric' | 'Password';
  /**
   * 字符上限（0 = 不限制），对齐 InputField.characterLimit。
   *
   * 移动端软键盘自带输入上限（微信默认 140 字符），超过就会被键盘截断，
   * 所以后端要把组件配置的实际上限传下去；0 表示不限制。
   */
  characterLimit?: number;
}

/** 供后端复用的输入状态容器 */
export class InputState implements IInput {
  readonly down = new Set<string>();
  readonly pressed = new Set<string>();
  readonly released = new Set<string>();
  readonly mouse: IMouseState = { x: 0, y: 0, dx: 0, dy: 0, wheel: 0, buttons: 0 };
  /** 是否已有鼠标位置基准（第一次移动不算增量，避免进游戏镜头甩一下） */
  protected hasLastMouse = false;
  /** 鼠标固定 id=-1；触摸指 id 为 pointerId / fingerId */
  private readonly pointerStates = new Map<number, IPointerState>([
    [-1, { down: false, pressed: false, released: false, downX: 0, downY: 0, x: 0, y: 0 }],
  ]);
  /** 主指针 id：鼠标优先，无鼠标时跟随第一根触摸指 */
  private primaryPointerId = -1;
  readonly viewport: IViewport = { width: 0, height: 0 };
  /** 本帧输入的可见字符 */
  private textBuffer = '';
  /** 输入法组合状态（后端通过 setComposition 更新） */
  readonly composition: ICompositionState = { active: false, text: '' };

  get text(): string {
    return this.textBuffer;
  }

  /** 后端在 compositionstart/update/end 时调用 */
  setComposition(active: boolean, text: string): void {
    this.composition.active = active;
    this.composition.text = text;
  }

  /** 缺省 no-op：three 端覆盖为聚焦隐藏 textarea；Unity 端原生 Input.inputString 不需要 */
  beginTextCapture(_options?: TextCaptureOptions): void {}

  /** 结束捕获并清空组合预览（three 端再叠加失焦隐藏 textarea） */
  endTextCapture(): void {
    this.setComposition(false, '');
  }

  get pointer(): IPointerState {
    return this.getPointer(this.primaryPointerId);
  }

  get activePointers(): readonly number[] {
    return [...this.pointerStates.keys()];
  }

  getPointer(id: number): IPointerState {
    let state = this.pointerStates.get(id);
    if (!state) {
      state = { down: false, pressed: false, released: false, downX: 0, downY: 0, x: 0, y: 0 };
      this.pointerStates.set(id, state);
    }
    return state;
  }

  /** 后端在指针按下时调用（坐标为设计稿/面板像素；id 省略表示鼠标） */
  pointerPress(x: number, y: number, id = -1): void {
    const pointer = this.getPointer(id);
    pointer.down = true;
    pointer.pressed = true;
    pointer.downX = x;
    pointer.downY = y;
    pointer.x = x;
    pointer.y = y;
    // 无鼠标活动时，第一根触摸指兼任主指针（兼容旧的 input.pointer 视图）；
    // 右/中键指针（-2/-3）不参与主指针仲裁
    if (id >= 0 && this.primaryPointerId === -1 && !this.pointerStates.get(-1)!.down) {
      this.primaryPointerId = id;
    }
  }

  /** 后端在指针移动时调用 */
  pointerMove(x: number, y: number, id = -1): void {
    const pointer = this.getPointer(id);
    pointer.x = x;
    pointer.y = y;
  }

  /** 后端在指针抬起时调用 */
  pointerRelease(id = -1): void {
    const pointer = this.getPointer(id);
    pointer.down = false;
    pointer.released = true;
    if (id === this.primaryPointerId && id >= 0) {
      const fallback = [...this.pointerStates.entries()].find(
        ([pointerId, state]) => pointerId !== id && state.down,
      );
      // 多指时立即切到仍按下的手指；没有其它手指时**保留到 endFrame**。
      // 这样游戏在 `released` 这一帧仍能通过 input.pointer 读到刚抬起的触摸指
      // （滑动/拖拽结束），否则会读到从未按下的鼠标指针，released 恒为 false。
      if (fallback) this.primaryPointerId = fallback[0];
    }
  }

  isKeyDown(code: KeyCodeName): boolean {
    return this.down.has(code);
  }

  isKeyPressed(code: KeyCodeName): boolean {
    return this.pressed.has(code);
  }

  isKeyReleased(code: KeyCodeName): boolean {
    return this.released.has(code);
  }

  isMouseDown(button: 0 | 1 | 2 = 0): boolean {
    return (this.mouse.buttons & (1 << button)) !== 0;
  }

  /** 供后端写入按键事件 */
  press(code: string): void {
    if (!this.down.has(code)) this.pressed.add(code);
    this.down.add(code);
  }

  release(code: string): void {
    if (this.down.has(code)) this.released.add(code);
    this.down.delete(code);
  }

  /** 供后端写入本帧输入的可见字符 */
  typeText(text: string): void {
    this.textBuffer += text;
  }

  endFrame(): void {
    this.pressed.clear();
    this.released.clear();
    this.textBuffer = '';
    this.mouse.dx = 0;
    this.mouse.dy = 0;
    this.mouse.wheel = 0;
    for (const [id, pointer] of this.pointerStates) {
      pointer.pressed = false;
      pointer.released = false;
      // 触摸指抬起后不再跟踪（released 已在本帧被消费）；鼠标常驻
      if (id !== -1 && !pointer.down) this.pointerStates.delete(id);
    }
    if (this.primaryPointerId !== -1 && !this.pointerStates.has(this.primaryPointerId)) {
      this.primaryPointerId = -1;
    }
  }

  reset(): void {
    this.down.clear();
    this.pressed.clear();
    this.released.clear();
    this.textBuffer = '';
    this.mouse.buttons = 0;
    this.mouse.dx = 0;
    this.mouse.dy = 0;
    this.mouse.wheel = 0;
    this.pointerStates.clear();
    this.pointerStates.set(-1, {
      down: false,
      pressed: false,
      released: false,
      downX: 0,
      downY: 0,
      x: 0,
      y: 0,
    });
    this.primaryPointerId = -1;
  }
}
