import {
  mousePointerId,
  type IMouseState,
  type ICompositionState,
  type IInput,
  type IPointerState,
  type IViewport,
  type KeyCodeName,
} from '@haots/core';
import type { PuertsBridge } from './bridge';

/** Unity 输入实现：直接查询 C# 侧的 UnityEngine.Input */
export class UnityInput implements IInput {
  readonly mouse: IMouseState = { x: 0, y: 0, dx: 0, dy: 0, wheel: 0, buttons: 0 };
  /**
   * 输入法组合状态：恒 inactive。
   * Unity 桌面端 IME 由系统处理，Input.inputString 只给上屏后的文本（含组合提交），
   * legacy Input API 拿不到预览串——InputField 显示层少一个预览，行为可接受。
   */
  readonly composition: ICompositionState = { active: false, text: '' };

  /** Unity 端无需显式捕获（Input.inputString 全局生效） */
  beginTextCapture(): void {}

  endTextCapture(): void {}

  /** 鼠标（id = -1）：无触摸时它就是主指针 */
  private readonly mousePointer: IPointerState = {
    down: false,
    pressed: false,
    released: false,
    downX: 0,
    downY: 0,
    x: 0,
    y: 0,
  };
  /** 触摸指（id = fingerId），每帧按 C# 触摸列表刷新 */
  private readonly touchPointers = new Map<number, IPointerState>();
  /** 右/中键指针（id = -2/-3）：C# 只给位掩码，边沿在 TS 层差分 */
  private readonly extraButtonPointers = new Map<number, IPointerState>();
  private previousMouseButtons = 0;
  readonly viewport: IViewport = { width: 0, height: 0 };

  /** 本帧键入的字符（Unity Input.inputString；含退格 '\b'，由 InputField 过滤） */
  get text(): string {
    return this.bridge.GetInputString();
  }

  /** 主指针：优先正在按下的触摸指（摇杆等单指针逻辑），否则鼠标 */
  get pointer(): IPointerState {
    for (const state of this.touchPointers.values()) {
      if (state.down) return state;
    }
    return this.mousePointer;
  }

  get activePointers(): readonly number[] {
    const ids: number[] = [-1];
    // 右/中键只在按下期间（含按下/抬起边沿帧）是一条活跃指针流，
    // 空闲时不进列表，避免多余的 hover 派发
    for (const [id, state] of this.extraButtonPointers) {
      if (state.down || state.pressed || state.released) ids.push(id);
    }
    ids.push(...this.touchPointers.keys());
    return ids;
  }

  getPointer(id: number): IPointerState {
    // 路由：-1 左键 / -2、-3 右中键 / >= 0 触摸指（fingerId）
    if (id === -1) return this.mousePointer;
    if (id >= 0) {
      let state = this.touchPointers.get(id);
      if (!state) {
        state = { down: false, pressed: false, released: false, downX: 0, downY: 0, x: 0, y: 0 };
        this.touchPointers.set(id, state);
      }
      return state;
    }
    let state = this.extraButtonPointers.get(id);
    if (!state) {
      state = { down: false, pressed: false, released: false, downX: 0, downY: 0, x: 0, y: 0 };
      this.extraButtonPointers.set(id, state);
    }
    return state;
  }

  constructor(private readonly bridge: PuertsBridge) {}

  /** 由引擎在每帧开始时刷新输入状态 */
  beginFrame(): void {
    this.mouse.x = this.bridge.GetMouseX();
    this.mouse.y = this.bridge.GetMouseY();
    this.mouse.dx = this.bridge.GetMouseDeltaX();
    this.mouse.dy = this.bridge.GetMouseDeltaY();
    this.mouse.wheel = this.bridge.GetMouseWheel();
    this.mouse.buttons = this.bridge.GetMouseButtons();

    // 面板逻辑尺寸（设计稿像素），不是 Screen.width/height。
    // Web 端 ThreeInput 会把 CSS 像素除以 UI 缩放系数，换算到同一坐标系。
    this.viewport.width = this.bridge.GetScreenWidth();
    this.viewport.height = this.bridge.GetScreenHeight();
    // 设备 DPI：CanvasScaler 的 ConstantPhysicalSize 模式需要；
    // Screen.dpi<=0（未知设备）已由 C# 侧 GetDeviceDPI 兜底成 96。
    this.viewport.dpi = this.bridge.GetDeviceDPI();

    // C# 侧已经把屏幕坐标翻成左上原点
    this.bridge.PollPointer();
    const touching = this.pollTouches();

    // Unity 默认把触摸模拟成鼠标左键：有触摸时屏蔽 -1 指针，
    // 否则同一根手指会同时以 fingerId 和 -1 派发两份事件。
    const pointer = this.mousePointer;
    pointer.x = this.bridge.GetPointerX();
    pointer.y = this.bridge.GetPointerY();
    pointer.downX = this.bridge.GetPointerDownX();
    pointer.downY = this.bridge.GetPointerDownY();
    pointer.pressed = !touching && this.bridge.GetPointerPressed();
    pointer.released = !touching && this.bridge.GetPointerReleased();
    if (touching) {
      pointer.down = false;
    } else {
      if (pointer.pressed) pointer.down = true;
      if (pointer.released) pointer.down = false;
    }

    this.pollExtraMouseButtons(touching);
  }

  /** 右/中键（-2/-3）：用位掩码逐帧差分出 pressed/released 边沿 */
  private pollExtraMouseButtons(touching: boolean): void {
    const x = this.bridge.GetPointerX();
    const y = this.bridge.GetPointerY();
    for (const button of [1, 2] as const) {
      const state = this.getPointer(mousePointerId(button));
      const down = !touching && (this.mouse.buttons & (1 << button)) !== 0;
      const wasDown = (this.previousMouseButtons & (1 << button)) !== 0;

      state.pressed = !touching && down && !wasDown;
      state.released = !touching && !down && wasDown;
      state.x = x;
      state.y = y;
      if (state.pressed) {
        state.downX = x;
        state.downY = y;
      }
      state.down = down;
    }
    this.previousMouseButtons = this.mouse.buttons;
  }

  private pollTouches(): boolean {
    this.bridge.PollTouches();
    const count = this.bridge.GetTouchCount();
    const live = new Set<number>();

    for (let i = 0; i < count; i++) {
      const state = this.getPointer(this.bridge.GetTouchId(i));
      state.pressed = false;
      state.released = false;
      state.x = this.bridge.GetTouchX(i);
      state.y = this.bridge.GetTouchY(i);

      if (this.bridge.GetTouchPressed(i)) {
        state.down = true;
        state.pressed = true;
        state.downX = state.x;
        state.downY = state.y;
      }
      if (this.bridge.GetTouchReleased(i)) {
        state.down = false;
        state.released = true;
      }

      live.add(this.bridge.GetTouchId(i));
    }

    // 抬手指在 Ended 那一帧还会上报一次，之后 C# 不再返回，这里同步清理
    for (const id of [...this.touchPointers.keys()]) {
      if (!live.has(id)) this.touchPointers.delete(id);
    }
    return count > 0;
  }

  isKeyDown(code: KeyCodeName): boolean {
    return this.bridge.IsKeyDown(code);
  }

  isKeyPressed(code: KeyCodeName): boolean {
    return this.bridge.IsKeyPressed(code);
  }

  isKeyReleased(code: KeyCodeName): boolean {
    return this.bridge.IsKeyReleased(code);
  }

  isMouseDown(button: 0 | 1 | 2 = 0): boolean {
    return (this.mouse.buttons & (1 << button)) !== 0;
  }

  endFrame(): void {
    // Unity 的 Input 是帧隔离的，边沿状态在下一帧重新读取
    this.mousePointer.pressed = false;
    this.mousePointer.released = false;
    for (const state of this.extraButtonPointers.values()) {
      state.pressed = false;
      state.released = false;
    }
    for (const state of this.touchPointers.values()) {
      state.pressed = false;
      state.released = false;
    }
  }
}
