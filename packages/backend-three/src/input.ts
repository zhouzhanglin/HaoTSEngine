import { InputState, mousePointerId, type IInput, type TextCaptureOptions } from '@haots/core';

/**
 * 软键盘类型：按 InputField 的内容类型选 inputmode（数字键盘 / 小数键盘）。
 * 不支持的组合回落普通文本键盘。
 */
function inputModeOf(options: TextCaptureOptions): string {
  switch (options.contentType) {
    case 'IntegerNumber':
      return 'numeric';
    case 'DecimalNumber':
      return 'decimal';
    default:
      return 'text';
  }
}

/**
 * 浏览器输入实现：键盘 + 鼠标 + 指针（含触摸）。
 *
 * 指针事件天然覆盖鼠标与触摸，全屏虚拟摇杆直接用它：
 * pointerdown 记录按下点（摇杆原点），pointermove 更新拖动位置，pointerup 触发松手。
 *
 * **坐标系**：`pointer` 与 `viewport` 用 UI 的**设计稿像素**（= CSS 像素 / UI 缩放系数），
 * 与 Unity 端 `RuntimePanelUtils` 换算出的面板坐标、`GetScreenWidth/Height` 一致。
 * 否则 Expand 缩放后 Web 的 viewport 是 430×932、Unity 却是 1080×2341，
 * 用 viewport 归一化拖动量的游戏在两端灵敏度会差 2.5 倍。
 * `mouse.x/y/dx/dy` 保持原始屏幕像素（Unity 的 `Input.mousePosition` 同样是裸屏幕值）。
 */
export class ThreeInput extends InputState implements IInput {
  private readonly disposers: Array<() => void> = [];

  /**
   * WorldSpace 指针命中回调：屏幕坐标（clientX/Y）→ 画布 UI 视口坐标。
   * 由 engine 接到 `ThreeUGUIRenderer.hitTestWorld`。
   * 返回 null 表示「本回调不适用」（如当前没有 WorldSpace 根画布），
   * 输入层回落常规屏幕映射 —— Overlay / ScreenSpaceCamera 画布必须走
   * 屏幕映射，否则 uGUI 按钮永远命中不了；「WorldSpace 射线未命中面板」
   * 则由回调自己显式返回视口外坐标（不误触 UI，也不作为摇杆原点）。
   * null 回调（缺省）同样走常规屏幕映射。
   */
  worldHitTest: ((clientX: number, clientY: number) => { x: number; y: number } | null) | null = null;

  constructor(
    private readonly target: HTMLElement,
    /** UI 缩放系数（设计稿单位 → CSS 像素）；不传表示 1:1 不缩放 */
    private readonly uiScale: () => number = () => 1,
  ) {
    super();
    // 触摸拖动时不要触发页面滚动 / 缩放
    this.target.style.touchAction = 'none';
    this.syncViewport();
    this.bindKeyboard();
    this.bindPointer();
    this.observeResize();
  }

  /** 1 CSS 像素等于多少设计稿像素的倒数；异常值兜底成 1，避免除 0 / NaN */
  private scale(): number {
    const value = this.uiScale();
    return Number.isFinite(value) && value > 0 ? value : 1;
  }

  /**
   * 设备 DPI 近似值：浏览器拿不到真实物理 DPI，用 CSS 基准 96 × devicePixelRatio 近似
   * （缩放模式 ConstantPhysicalSize 需要；`|| 1` 挡掉 0 / NaN / undefined）。
   * 无 window（SSR / node 环境）按 dpr=1 回落 96。
   */
  private deviceDpi(): number {
    if (typeof window === 'undefined') return 96;
    return 96 * (window.devicePixelRatio || 1);
  }

  private syncViewport(): void {
    const rect = this.target.getBoundingClientRect();
    const scale = this.scale();
    this.viewport.width = rect.width / scale;
    this.viewport.height = rect.height / scale;
    this.viewport.dpi = this.deviceDpi();
  }

  private toLocal(event: PointerEvent): { x: number; y: number } {
    const rect = this.target.getBoundingClientRect();
    const scale = this.scale();
    this.viewport.width = rect.width / scale;
    this.viewport.height = rect.height / scale;
    this.viewport.dpi = this.deviceDpi();
    return {
      x: (event.clientX - rect.left) / scale,
      y: (event.clientY - rect.top) / scale,
    };
  }

  /**
   * 指针事件的 UI 坐标：WorldSpace 画布走射线命中（未命中由回调返回视口外
   * 坐标）；回调返回 null = 回调不适用（当前没有 WorldSpace 画布），回落
   * 常规屏幕映射，保证 Overlay 画布的 uGUI 命中不受影响。
   */
  private pointerLocal(event: PointerEvent): { x: number; y: number } {
    this.syncViewport();
    if (this.worldHitTest) {
      return this.worldHitTest(event.clientX, event.clientY) ?? this.toLocal(event);
    }
    return this.toLocal(event);
  }

  /** 容器尺寸变化（分屏 / 嵌入）时也要刷新 viewport，不能只等 window.resize */
  private observeResize(): void {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => this.syncViewport());
    observer.observe(this.target);
    this.disposers.push(() => observer.disconnect());
  }

  /** 命中 UI 元素时不启动摇杆（按钮等交互元素由 DOM 自己处理） */
  private isUiHit(event: PointerEvent): boolean {
    const element = event.target as HTMLElement | null;
    return typeof element?.closest === 'function' && element.closest('[data-haots-ui]') !== null;
  }

  private bindKeyboard(): void {
    const onKeyDown = (event: KeyboardEvent) => {
      // 输入承载元素聚焦时由它自己处理（可见字符走 input 事件，避免重复）
      if (this.captureElement && event.target === this.captureElement) return;
      // IME 组合中：keydown 是 Process/isComposing，组合串由 compositionupdate 提供
      if (event.isComposing || event.key === 'Process') return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.code)) {
        event.preventDefault();
      }
      // 可见字符交给 InputField
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        this.typeText(event.key);
      }
      this.press(event.code);
    };
    const onKeyUp = (event: KeyboardEvent) => this.release(event.code);
    const onBlur = () => this.reset();

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);

    this.disposers.push(() => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    });
  }

  /** IME/移动端输入的承载元素：canvas 无法直接触发输入法，需要可编辑 DOM 拿焦点 */
  private captureElement: HTMLTextAreaElement | null = null;
  private compositionActive = false;
  /** 是否处于「InputField 正在编辑」状态（endTextCapture 前恒为 true） */
  private captureWanted = false;
  /** 最近一次激活的诉求（决定软键盘类型 / 回车语义） */
  private captureOptions: TextCaptureOptions = {};

  /** InputField 激活：聚焦隐藏 textarea（浏览器 IME / 手机软键盘只对可编辑 DOM 生效） */
  override beginTextCapture(options: TextCaptureOptions = {}): void {
    this.captureOptions = options;

    if (!this.captureElement) {
      const el = document.createElement('textarea');
      el.setAttribute('autocomplete', 'off');
      el.setAttribute('autocapitalize', 'off');
      el.setAttribute('autocorrect', 'off');
      el.setAttribute('spellcheck', 'false');
      el.setAttribute('aria-hidden', 'true');
      const style = el.style;
      // 移动端软键盘对「看起来不可见的元素」极其挑剔：opacity:0 / z-index:-1 /
      // pointer-events:none 都会让 iOS 把刚弹出的键盘立刻收回（表现为“闪一下就没了”）。
      // 这里只做视觉隐藏（0.01 透明度），保持正常层级与可交互性。
      style.position = 'fixed';
      style.left = '0';
      style.top = '0';
      style.width = '1px';
      style.height = '1px';
      style.padding = '0';
      style.border = 'none';
      style.outline = 'none';
      style.background = 'transparent';
      style.color = 'transparent';
      style.caretColor = 'transparent';
      style.opacity = '0.01';
      style.resize = 'none';
      style.overflow = 'hidden';
      style.zIndex = '2147483647';
      // iOS 对 font-size < 16px 的输入元素会放大页面，也会降低键盘唤起成功率
      style.fontSize = '16px';
      el.addEventListener('keydown', (event) => this.onCaptureKeyDown(event));
      el.addEventListener('input', () => this.onCaptureInput());
      // 焦点被浏览器/系统收走时补回（否则软键盘一旦失去焦点就再也不会回来）
      el.addEventListener('blur', () => this.onCaptureBlur());
      el.addEventListener('compositionstart', () => {
        this.compositionActive = true;
        this.setComposition(true, '');
      });
      el.addEventListener('compositionupdate', (event) => {
        this.compositionActive = true;
        this.setComposition(true, event.data);
      });
      el.addEventListener('compositionend', (event) => {
        this.compositionActive = false;
        this.setComposition(false, '');
        if (event.data) this.typeText(event.data);
        el.value = '';
      });
      document.body.appendChild(el);
      this.captureElement = el;
    }

    const el = this.captureElement;
    el.setAttribute('inputmode', inputModeOf(options));
    el.setAttribute('enterkeyhint', options.multiline ? 'enter' : 'done');
    this.captureWanted = true;
    this.focusCapture();
  }

  /**
   * 聚焦承载元素。
   *
   * 移动端上 tap 的收尾（pointerup/click 的默认行为）会把焦点交回 canvas，
   * focus 成功也可能在几十毫秒内被收走 —— 下一帧再确认一次。
   */
  private focusCapture(): void {
    const el = this.captureElement;
    if (!el || !this.captureWanted) return;
    el.value = '';
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus();
    }
    requestAnimationFrame(() => {
      if (!this.captureWanted || !el.isConnected) return;
      if (document.activeElement !== el) {
        try {
          el.focus({ preventScroll: true });
        } catch {
          el.focus();
        }
      }
    });
  }

  /**
   * 承载元素失焦：只要 InputField 仍在编辑就补回焦点。
   *
   * 延迟 50ms 再判断：用户点击别处时，EventSystem 要到下一帧才会 `setSelected(other)`
   * → `endTextCapture` 把 captureWanted 置 false，这里的补焦会自动放弃。
   */
  private onCaptureBlur(): void {
    if (!this.captureWanted) return;
    setTimeout(() => {
      if (!this.captureWanted) return;
      this.focusCapture();
    }, 50);
  }

  /** InputField 失焦：清空组合状态并失焦 */
  override endTextCapture(): void {
    this.captureWanted = false;
    this.compositionActive = false;
    this.setComposition(false, '');
    this.captureElement?.blur();
    if (this.captureElement) this.captureElement.value = '';
  }

  /** 承载元素上的功能键转发（可见字符由 input 事件统一给，避免双份） */
  private onCaptureKeyDown(event: KeyboardEvent): void {
    if (event.isComposing || event.key === 'Process') return;
    // 单行：回车 = 提交（阻止 textarea 插入换行，改为走 press(Enter)）；
    // 多行：回车落进文本（由 input 事件带给 InputField 插入换行）
    if (event.key === 'Enter' && !this.captureOptions.multiline) {
      event.preventDefault();
      this.press(event.code);
      return;
    }
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.code)) {
      event.preventDefault();
    }
    if (event.key.length > 1) this.press(event.code);
  }

  /** 非组合输入（直打 / 粘贴 / 移动端）：textarea 内容即本帧文本 */
  private onCaptureInput(): void {
    const el = this.captureElement;
    if (!el || this.compositionActive) return;
    if (el.value) this.typeText(el.value);
    el.value = '';
  }

  /**
   * DOM pointerId → 输入模型 id。
   * 鼠标按按钮号分派负数 id（左 -1 / 右 -2 / 中 -3，对齐 Unity InputModule），
   * 左键沿用 `input.pointer` 的单指针语义，摇杆等旧代码不受影响；
   * 触摸用原始 pointerId，从而把多指透传给 UGUI EventSystem。
   */
  private pointerIdOf(event: PointerEvent): number {
    return event.pointerType === 'mouse' ? mousePointerId(event.button) : event.pointerId;
  }

  private bindPointer(): void {
    const onPointerDown = (event: PointerEvent) => {
      if (this.isUiHit(event)) return;

      // 编辑中：阻止 tap 的默认「把焦点交给点击目标」。否则手机浏览器会在我们
      // focus 隐藏 textarea 之后，又把焦点还给 canvas / body —— 软键盘闪一下就收起。
      // （preventDefault(pointerdown) 会阻止兼容 mousedown，从而抑制焦点转移）
      if (this.captureWanted && document.activeElement === this.captureElement) {
        event.preventDefault();
      }

      const { x, y } = this.pointerLocal(event);
      // 鼠标状态只由鼠标维护：触摸指不应把 isMouseDown 置真
      if (event.pointerType === 'mouse') {
        this.mouse.buttons |= 1 << event.button;
        this.mouse.x = event.clientX;
        this.mouse.y = event.clientY;
        this.hasLastMouse = true;
      }

      this.pointerPress(x, y, this.pointerIdOf(event));
    };

    const onPointerMove = (event: PointerEvent) => {
      const { x, y } = this.pointerLocal(event);
      // 鼠标 move 事件的 button 恒为 -1（W3C 规范：无按键变化），不能用
      // pointerIdOf(event) 反查轨道（会错路由到 0 号轨道，真实鼠标拖拽失效；
      // 合成事件带 button:0 才碰巧正确）。左键轨道恒跟随，右/中键轨道按住期间跟随。
      if (event.pointerType === 'mouse') {
        this.pointerMove(x, y, mousePointerId(0));
        for (const button of [1, 2]) {
          if ((this.mouse.buttons & (1 << button)) !== 0) {
            this.pointerMove(x, y, mousePointerId(button));
          }
        }
      } else {
        this.pointerMove(x, y, this.pointerIdOf(event));
      }

      const nextX = event.clientX;
      const nextY = event.clientY;

      // 第一次移动没有“上一次位置”（mouse.x/y 初始为 0），
      // 不挡一下的话会产生一个巨大的假增量（进游戏瞬间镜头甩到上下限）
      if (!this.hasLastMouse) {
        this.hasLastMouse = true;
        this.mouse.x = nextX;
        this.mouse.y = nextY;
        return;
      }

      // 镜头增量只跟随鼠标，触摸拖动不应甩视角
      if (event.pointerType === 'mouse') {
        this.mouse.dx += nextX - this.mouse.x;
        this.mouse.dy += nextY - this.mouse.y;
      }
      this.mouse.x = nextX;
      this.mouse.y = nextY;
    };

    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') this.mouse.buttons &= ~(1 << event.button);
      this.pointerRelease(this.pointerIdOf(event));
    };

    const onPointerCancel = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') {
        // 松开全部鼠标键对应的指针流
        for (const button of [0, 1, 2]) {
          if ((this.mouse.buttons & (1 << button)) !== 0) {
            this.pointerRelease(mousePointerId(button));
          }
        }
        this.mouse.buttons = 0;
      } else {
        this.pointerRelease(event.pointerId);
      }
    };

    const onWheel = (event: WheelEvent) => {
      this.mouse.wheel += event.deltaY;
    };
    const onContextMenu = (event: MouseEvent) => event.preventDefault();
    const onResize = () => this.syncViewport();

    this.target.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    this.target.addEventListener('wheel', onWheel, { passive: true });
    this.target.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('resize', onResize);

    this.disposers.push(() => {
      this.target.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      this.target.removeEventListener('wheel', onWheel);
      this.target.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('resize', onResize);
    });
  }

  dispose(): void {
    for (const dispose of this.disposers.splice(0)) dispose();
    this.captureElement?.remove();
    this.captureElement = null;
    this.reset();
  }
}
