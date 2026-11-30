import { describe, expect, it } from 'vitest';
import { UnityInput } from '../src/input';
import type { PuertsBridge } from '../src/bridge';

interface FakeTouch {
  id: number;
  x: number;
  y: number;
  pressed: boolean;
  released: boolean;
}

/** 可变的假桥接：只实现输入相关方法 */
function createFakeBridge() {
  const bridge = {
    touches: [] as FakeTouch[],
    mouse: { x: 0, y: 0, dx: 0, dy: 0, wheel: 0, buttons: 0 },
    pointer: { x: 0, y: 0, downX: 0, downY: 0, pressed: false, released: false },
    deviceDPI: 326,

    GetMouseX: () => bridge.mouse.x,
    GetMouseY: () => bridge.mouse.y,
    GetMouseDeltaX: () => bridge.mouse.dx,
    GetMouseDeltaY: () => bridge.mouse.dy,
    GetMouseWheel: () => bridge.mouse.wheel,
    GetMouseButtons: () => bridge.mouse.buttons,
    GetScreenWidth: () => 400,
    GetScreenHeight: () => 300,
    GetDeviceDPI: () => bridge.deviceDPI,
    PollPointer: () => {},
    GetPointerX: () => bridge.pointer.x,
    GetPointerY: () => bridge.pointer.y,
    GetPointerDownX: () => bridge.pointer.downX,
    GetPointerDownY: () => bridge.pointer.downY,
    GetPointerPressed: () => bridge.pointer.pressed,
    GetPointerReleased: () => bridge.pointer.released,
    PollTouches: () => {},
    GetTouchCount: () => bridge.touches.length,
    GetTouchId: (index: number) => bridge.touches[index].id,
    GetTouchX: (index: number) => bridge.touches[index].x,
    GetTouchY: (index: number) => bridge.touches[index].y,
    GetTouchPressed: (index: number) => bridge.touches[index].pressed,
    GetTouchReleased: (index: number) => bridge.touches[index].released,

    IsKeyDown: () => false,
    IsKeyPressed: () => false,
    IsKeyReleased: () => false,
  };
  return bridge as unknown as PuertsBridge & typeof bridge;
}

describe('UnityInput 多点触摸', () => {
  it('无触摸时鼠标即主指针', () => {
    const bridge = createFakeBridge();
    const input = new UnityInput(bridge);

    bridge.pointer.x = 10;
    bridge.pointer.y = 20;
    bridge.pointer.pressed = true;
    input.beginFrame();

    expect(input.pointer.down).toBe(true);
    expect(input.pointer.x).toBe(10);
    expect(input.activePointers).toEqual([-1]);
  });

  it('多指各自独立，触摸时屏蔽模拟鼠标指针', () => {
    const bridge = createFakeBridge();
    const input = new UnityInput(bridge);

    bridge.touches = [
      { id: 0, x: 50, y: 60, pressed: true, released: false },
      { id: 1, x: 150, y: 160, pressed: true, released: false },
    ];
    // Unity 会把触摸同时模拟成鼠标左键
    bridge.pointer.pressed = true;
    input.beginFrame();

    expect(input.activePointers).toContain(0);
    expect(input.activePointers).toContain(1);
    expect(input.getPointer(0).down).toBe(true);
    expect(input.getPointer(0).downX).toBe(50);
    expect(input.getPointer(1).downY).toBe(160);
    // -1 不派发，避免同一根手指两份事件
    expect(input.getPointer(-1).pressed).toBe(false);
    expect(input.getPointer(-1).down).toBe(false);
    // 摇杆等单指针逻辑跟随按下的手指
    expect(input.pointer).toBe(input.getPointer(0));
  });

  it('抬起的那一帧派发 released，下一帧清理该指', () => {
    const bridge = createFakeBridge();
    const input = new UnityInput(bridge);

    bridge.touches = [
      { id: 0, x: 10, y: 10, pressed: true, released: false },
      { id: 1, x: 20, y: 20, pressed: true, released: false },
    ];
    input.beginFrame();
    input.endFrame();

    bridge.touches = [
      { id: 0, x: 10, y: 10, pressed: false, released: true },
      { id: 1, x: 30, y: 20, pressed: false, released: false },
    ];
    input.beginFrame();
    expect(input.getPointer(0).released).toBe(true);
    expect(input.getPointer(0).down).toBe(false);
    expect(input.getPointer(1).x).toBe(30);
    input.endFrame();

    // 下一帧 C# 不再上报 finger 0
    bridge.touches = [{ id: 1, x: 30, y: 20, pressed: false, released: false }];
    input.beginFrame();
    expect(input.activePointers).toEqual([-1, 1]);
  });
});

describe('UnityInput 鼠标右/中键', () => {
  it('位掩码差分出 pressed/released 边沿，坐标沿用鼠标位置', () => {
    const bridge = createFakeBridge();
    const input = new UnityInput(bridge);

    bridge.pointer.x = 100;
    bridge.pointer.y = 50;
    input.beginFrame();
    input.endFrame();

    // 右键按下（1 << 1）
    bridge.mouse.buttons = 2;
    input.beginFrame();
    expect(input.getPointer(-2).pressed).toBe(true);
    expect(input.getPointer(-2).down).toBe(true);
    expect(input.getPointer(-2).downX).toBe(100);
    expect(input.getPointer(-2).x).toBe(100);
    expect(input.activePointers).toContain(-2);
    input.endFrame();

    // 按住期间无新边沿
    input.beginFrame();
    expect(input.getPointer(-2).down).toBe(true);
    expect(input.getPointer(-2).pressed).toBe(false);
    input.endFrame();

    // 抬起帧派发 released
    bridge.mouse.buttons = 0;
    input.beginFrame();
    expect(input.getPointer(-2).released).toBe(true);
    expect(input.getPointer(-2).down).toBe(false);
    input.endFrame();

    input.beginFrame();
    expect(input.activePointers).toEqual([-1]);
  });

  it('触摸期间屏蔽右/中键边沿', () => {
    const bridge = createFakeBridge();
    const input = new UnityInput(bridge);

    bridge.touches = [{ id: 0, x: 10, y: 10, pressed: true, released: false }];
    bridge.mouse.buttons = 2;
    input.beginFrame();

    expect(input.getPointer(-2).pressed).toBe(false);
    expect(input.getPointer(-2).down).toBe(false);
  });

  it('中键（1 << 2）同样生效', () => {
    const bridge = createFakeBridge();
    const input = new UnityInput(bridge);

    bridge.mouse.buttons = 4;
    input.beginFrame();
    expect(input.getPointer(-3).pressed).toBe(true);
  });
});

describe('UnityInput 设备 DPI', () => {
  it('viewport.dpi 来自桥接的 GetDeviceDPI（ConstantPhysicalSize 缩放用）', () => {
    const bridge = createFakeBridge();
    const input = new UnityInput(bridge);

    // 326 ≈ iPhone 类 Retina 屏：beginFrame 每帧从 C# 侧读取 Screen.dpi
    input.beginFrame();
    expect(input.viewport.dpi).toBe(326);

    // 设备变化（换屏 / 域模式）：下一帧跟随桥接的新值
    bridge.deviceDPI = 96;
    input.beginFrame();
    expect(input.viewport.dpi).toBe(96);
  });
});
