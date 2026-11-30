/**
 * ThreeInput.worldHitTest 协议回归（air-strike 主菜单点击失效的 Web 根因）：
 * - 回调返回坐标：WorldSpace 射线命中，指针用面板坐标；
 * - 回调返回视口外坐标：WorldSpace 射线未命中（engine 显式丢弃）；
 * - 回调返回 null：回调不适用（当前没有 WorldSpace 根画布，Overlay 游戏的常态），
 *   必须回落常规屏幕映射 —— 曾被当成「未命中」丢到视口外，Overlay uGUI 按钮全灭。
 * - 回调缺省（null）：走常规屏幕映射。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ThreeInput } from '../src/input';

type Listener = (event: Partial<PointerEvent>) => void;

/** node 环境最小 DOM：只提供 target 接口（不注入 window） */
function createBareTarget(listeners: Map<string, Set<Listener>> = new Map()): HTMLElement {
  return {
    style: { touchAction: '' },
    addEventListener(type: string, listener: Listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener(type: string, listener: Listener) {
      listeners.get(type)?.delete(listener);
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  } as unknown as HTMLElement;
}

/** node 环境最小 DOM：捕获 target 与 window 上的 pointer 监听器，手动触发 */
function createHarness(uiScale = 0.5, devicePixelRatio = 1) {
  const listeners = new Map<string, Set<Listener>>();
  const target = createBareTarget(listeners);

  const windowStub = {
    addEventListener: (type: string, listener: Listener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener: (type: string, listener: Listener) => {
      listeners.get(type)?.delete(listener);
    },
    devicePixelRatio,
  };
  const previousWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = windowStub;

  const input = new ThreeInput(target, () => uiScale);
  const fire = (type: string, event: Partial<PointerEvent>): void => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  const cleanup = (): void => {
    input.dispose();
    (globalThis as { window?: unknown }).window = previousWindow;
  };
  return { input, fire, cleanup };
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

function mouseDown(fire: (type: string, event: Partial<PointerEvent>) => void, clientX: number, clientY: number): void {
  fire('pointerdown', {
    clientX,
    clientY,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    target: { closest: () => null } as unknown as Element,
  });
}

describe('ThreeInput 真实鼠标 move 路由（拖拽失效回归）', () => {
  it('真实 Chrome 的 pointermove button=-1：必须更新左键轨道（input.pointer 跟随）', () => {
    const { input, fire, cleanup } = createHarness();
    try {
      mouseDown(fire, 400, 300);
      expect(input.pointer.down).toBe(true);
      expect(input.pointer.x).toBeCloseTo(400 / 0.5, 4); // 800

      // 真实浏览器的 move：button=-1（W3C 规范），buttons=1（左键按住）
      fire('pointermove', {
        clientX: 600,
        clientY: 300,
        button: -1,
        buttons: 1,
        pointerId: 1,
        pointerType: 'mouse',
        target: { closest: () => null } as unknown as Element,
      });
      expect(input.pointer.x).toBeCloseTo(600 / 0.5, 4); // 1200 —— 曾错路由到 0 号轨道，飞机冻结

      // 抬起后 hover move（button=-1, buttons=0）仍更新坐标（hover 跟随语义）
      fire('pointerup', {
        clientX: 600,
        clientY: 300,
        button: 0,
        pointerId: 1,
        pointerType: 'mouse',
        target: { closest: () => null } as unknown as Element,
      });
      fire('pointermove', {
        clientX: 200,
        clientY: 100,
        button: -1,
        buttons: 0,
        pointerId: 1,
        pointerType: 'mouse',
        target: { closest: () => null } as unknown as Element,
      });
      expect(input.pointer.down).toBe(false);
      expect(input.pointer.x).toBeCloseTo(200 / 0.5, 4);
    } finally {
      cleanup();
    }
  });

  it('触摸 move 仍按 pointerId 路由（多指回归）', () => {
    const { input, fire, cleanup } = createHarness();
    try {
      fire('pointerdown', {
        clientX: 100,
        clientY: 100,
        button: 0,
        pointerId: 7,
        pointerType: 'touch',
        target: { closest: () => null } as unknown as Element,
      });
      fire('pointermove', {
        clientX: 300,
        clientY: 200,
        button: -1,
        buttons: 1,
        pointerId: 7,
        pointerType: 'touch',
        target: { closest: () => null } as unknown as Element,
      });
      expect(input.pointer.x).toBeCloseTo(300 / 0.5, 4);
      expect(input.pointer.y).toBeCloseTo(200 / 0.5, 4);
    } finally {
      cleanup();
    }
  });
});

describe('ThreeInput.worldHitTest 协议', () => {
  it('回调缺省（null）：走常规屏幕映射（CSS ÷ uiScale）', () => {
    const { input, fire, cleanup } = createHarness();
    try {
      mouseDown(fire, 400, 300);
      expect(input.pointer.x).toBeCloseTo(800);
      expect(input.pointer.y).toBeCloseTo(600);
    } finally {
      cleanup();
    }
  });

  it('回调返回 null（回调不适用，如 Overlay 画布）：回落常规屏幕映射', () => {
    const { input, fire, cleanup } = createHarness();
    try {
      input.worldHitTest = () => null;
      mouseDown(fire, 400, 300);
      expect(input.pointer.x).toBeCloseTo(800);
      expect(input.pointer.y).toBeCloseTo(600);
    } finally {
      cleanup();
    }
  });

  it('回调返回坐标（WorldSpace 命中）：指针用面板坐标', () => {
    const { input, fire, cleanup } = createHarness();
    try {
      input.worldHitTest = (clientX, clientY) => ({ x: clientX / 2, y: clientY / 2 });
      mouseDown(fire, 400, 300);
      expect(input.pointer.x).toBeCloseTo(200);
      expect(input.pointer.y).toBeCloseTo(150);
    } finally {
      cleanup();
    }
  });

  it('回调返回视口外坐标（WorldSpace 未命中显式丢弃）：保持视口外，不回落屏幕映射', () => {
    const { input, fire, cleanup } = createHarness();
    try {
      input.worldHitTest = () => ({ x: -100000, y: -100000 });
      mouseDown(fire, 400, 300);
      expect(input.pointer.x).toBe(-100000);
      expect(input.pointer.y).toBe(-100000);
    } finally {
      cleanup();
    }
  });
});

describe('ThreeInput viewport.dpi（ConstantPhysicalSize 缩放用）', () => {
  it('dpi = 96 × devicePixelRatio（CSS 基准 × dpr 近似设备 DPI）', () => {
    // dpr=2 的屏幕（Retina 类）：96 × 2 = 192
    const { input, cleanup } = createHarness(0.5, 2);
    try {
      expect(input.viewport.dpi).toBe(192);
    } finally {
      cleanup();
    }
  });

  it('dpr=1 与 dpr 未定义回落 96；无 window（SSR/node）同样回落 96', () => {
    const { input, cleanup } = createHarness(0.5, 1);
    try {
      expect(input.viewport.dpi).toBe(96);
    } finally {
      cleanup();
    }

    // window 存在但没有 devicePixelRatio（最小 DOM stub / 老浏览器）：|| 1 → 96
    const previousWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const input2 = new ThreeInput(createBareTarget(), () => 1);
    try {
      expect(input2.viewport.dpi).toBe(96);
    } finally {
      input2.dispose();
    }

    // 真正无 window（SSR / node）：deviceDpi 的 typeof 守卫回落 96。
    // ThreeInput 构造本身依赖 window，所以这里直接验证内部换算函数
    delete (globalThis as { window?: unknown }).window;
    try {
      const dpi = (input2 as unknown as { deviceDpi(): number }).deviceDpi();
      expect(dpi).toBe(96);
    } finally {
      (globalThis as { window?: unknown }).window = previousWindow;
    }
  });
});
