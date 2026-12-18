import { describe, expect, it } from 'vitest';
import {
  Button,
  Image,
  InputState,
  RectMask2D,
  ScrollRect,
  UGUIComponent,
  UGUIObject,
  UGUIRoot,
  mousePointerId,
  type IUGUIRenderer,
  type UGUIPointerEventData,
  type UGUIPropertyDiff,
  type UGUIRenderNode,
} from '../src/index';

class NullRenderer implements IUGUIRenderer {
  readonly nodes = new Map<number, UGUIRenderNode>();
  createNode(node: UGUIRenderNode): void {
    this.nodes.set(node.id, { ...node });
  }
  moveNode(): void {}
  updateNode(id: number, changes: UGUIPropertyDiff): void {
    const node = this.nodes.get(id);
    if (node) this.nodes.set(id, { ...node, ...changes });
  }
  removeNode(): void {}
  clear(): void {}
  dispose(): void {}
}

function createRoot() {
  const input = new InputState();
  const renderer = new NullRenderer();
  const root = new UGUIRoot(renderer, { viewport: { width: 400, height: 300 }, input });
  return { input, renderer, root, canvas: root.createCanvas() };
}

function place(object: UGUIObject, x: number, y: number, width: number, height: number): void {
  const t = object.transform;
  t.anchorMin.x = 0;
  t.anchorMin.y = 0;
  t.anchorMax.x = 0;
  t.anchorMax.y = 0;
  t.pivot.x = 0;
  t.pivot.y = 0;
  t.anchoredPosition.x = x;
  t.anchoredPosition.y = y;
  t.sizeDelta.x = width;
  t.sizeDelta.y = height;
}

function frame(root: UGUIRoot, input: InputState, action: () => void): void {
  action();
  root.update(0);
  input.endFrame();
}

function press(root: UGUIRoot, input: InputState, x: number, y: number, id: number): void {
  frame(root, input, () => input.pointerPress(x, y, id));
}

function release(root: UGUIRoot, input: InputState, id: number): void {
  frame(root, input, () => input.pointerRelease(id));
}

class ClickProbe extends UGUIComponent {
  clicks: UGUIPointerEventData[] = [];

  onPointerClick(data: UGUIPointerEventData): void {
    this.clicks.push(data);
  }
}

describe('UGUIPointerEventData.button', () => {
  it('mousePointerId 映射：左 -1 / 右 -2 / 中 -3', () => {
    expect(mousePointerId(0)).toBe(-1);
    expect(mousePointerId(1)).toBe(-2);
    expect(mousePointerId(2)).toBe(-3);
  });

  it('点击事件数据携带 button 号', () => {
    const { input, root, canvas } = createRoot();
    const object = root.create('probe', canvas);
    place(object, 0, 0, 100, 40);
    object.addComponent(new Image());
    const probe = object.addComponent(new ClickProbe());
    root.update(0);

    press(root, input, 50, 20, -2);
    release(root, input, -2);
    expect(probe.clicks).toHaveLength(1);
    expect(probe.clicks[0].button).toBe(1);

    press(root, input, 50, 20, -3);
    release(root, input, -3);
    expect(probe.clicks[1].button).toBe(2);

    press(root, input, 50, 20, -1);
    release(root, input, -1);
    expect(probe.clicks[2].button).toBe(0);
  });

  it('默认 Button 保留业务底色，最终 color 由 core 下发', () => {
    const { renderer, root, canvas } = createRoot();
    const object = root.create('button', canvas);
    place(object, 0, 0, 100, 40);
    const image = object.addComponent(new Image());
    image.color = { r: 40, g: 120, b: 200, a: 1 };
    object.addComponent(new Button());
    root.update(0);

    expect(renderer.nodes.get(object.id)?.color).toEqual({ r: 40, g: 120, b: 200, a: 1 });
  });

  it('Button 只响应左键点击', () => {
    const { input, root, canvas } = createRoot();
    const object = root.create('button', canvas);
    place(object, 0, 0, 100, 40);
    object.addComponent(new Image());
    const button = object.addComponent(new Button());
    root.update(0);

    let clicks = 0;
    button.onClick.addListener(() => {
      clicks += 1;
    });

    press(root, input, 50, 20, -2);
    release(root, input, -2);
    expect(clicks).toBe(0);

    press(root, input, 50, 20, -1);
    release(root, input, -1);
    expect(clicks).toBe(1);
  });

  it('右键不改变焦点（不选中、不因点空白而失焦）', () => {
    const { input, root, canvas } = createRoot();
    const object = root.create('button', canvas);
    place(object, 0, 0, 100, 40);
    object.addComponent(new Image());
    const button = object.addComponent(new Button());
    root.update(0);

    // 先用左键选中
    press(root, input, 50, 20, -1);
    release(root, input, -1);
    expect(root.eventSystem.selected).toBe(button);

    // 右键点空白处：焦点保持
    press(root, input, 350, 250, -2);
    release(root, input, -2);
    expect(root.eventSystem.selected).toBe(button);

    // 左键点空白处：失焦（既有行为回归）
    press(root, input, 350, 250, -1);
    expect(root.eventSystem.selected).toBeNull();
    release(root, input, -1);
  });

  it('右键拖动不触发 ScrollRect 滚动', () => {
    const { input, root, canvas } = createRoot();
    const viewport = root.create('viewport', canvas);
    place(viewport, 0, 0, 200, 100);
    viewport.addComponent(new Image());
    viewport.addComponent(new RectMask2D());

    const content = root.create('content', viewport);
    place(content, 0, 0, 200, 400);
    content.addComponent(new Image());

    const scroll = viewport.addComponent(new ScrollRect());
    scroll.content = content;
    scroll.viewport = viewport;
    root.update(0);

    press(root, input, 50, 50, -2);
    frame(root, input, () => input.pointerMove(50, 10, -2));
    release(root, input, -2);

    expect(content.transform.anchoredPosition.y).toBe(0);

    // 左键同路径仍然滚动（回归）
    press(root, input, 50, 50, -1);
    frame(root, input, () => input.pointerMove(50, 10, -1));
    release(root, input, -1);
    expect(content.transform.anchoredPosition.y).toBeLessThan(0);
  });

  it('右键不影响主指针仲裁（摇杆跟随触摸）', () => {
    const { input } = createRoot();

    input.pointerPress(10, 10, -2);
    // 主指针仍是空闲的左键指针，不被右键抢占
    expect(input.pointer.down).toBe(false);

    input.endFrame();
    input.pointerRelease(-2);
    input.endFrame();
    expect(input.activePointers).toContain(-1);
    expect(input.activePointers).not.toContain(-2);
  });
});

it('同一帧收到触摸按下和抬起时派发点击', () => {
  const { input, root, canvas } = createRoot();
  const object = root.create('probe', canvas);
  place(object, 0, 0, 100, 40);
  object.addComponent(new Image());
  const probe = object.addComponent(new ClickProbe());
  root.update(0);
  frame(root, input, () => {
    input.pointerPress(50, 20, 7);
    input.pointerRelease(7);
  });
  expect(probe.clicks).toHaveLength(1);
});
