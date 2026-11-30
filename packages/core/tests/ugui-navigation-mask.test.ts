import { describe, expect, it } from 'vitest';
import {
  Button,
  CanvasGroup,
  GraphicRaycaster,
  Image,
  InputState,
  Mask,
  Slider,
  UGUIObject,
  UGUIRoot,
  clipRectFor,
  type IUGUIRenderer,
  type UGUIPropertyDiff,
  type UGUIRenderNode,
} from '../src/index';

class RecordingUGUIRenderer implements IUGUIRenderer {
  readonly created: UGUIRenderNode[] = [];
  readonly updated: { id: number; changes: UGUIPropertyDiff }[] = [];

  createNode(node: UGUIRenderNode): void {
    this.created.push(node);
  }

  moveNode(): void {}

  updateNode(id: number, changes: UGUIPropertyDiff): void {
    this.updated.push({ id, changes });
  }

  removeNode(): void {}

  clear(): void {
    this.created.length = 0;
    this.updated.length = 0;
  }

  dispose(): void {}
}

function createRoot(viewport = { width: 400, height: 300 }) {
  const renderer = new RecordingUGUIRenderer();
  const input = new InputState();
  const root = new UGUIRoot(renderer, { viewport, input });
  const canvas = root.createCanvas();
  return { renderer, input, root, canvas };
}

/** 左上锚点 + pivot(0,0)：世界 rect 就是 (x, y, w, h) */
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

function createButton(root: UGUIRoot, canvas: UGUIObject, name: string, x: number, y: number) {
  const object = root.create(name, canvas);
  place(object, x, y, 100, 40);
  object.addComponent(new Image());
  return { object, button: object.addComponent(new Button()) };
}

/** 一帧只按一次键：按下 → update → 松开 → 清边沿 */
function tap(input: InputState, root: UGUIRoot, code: string): void {
  input.press(code);
  root.update(0);
  input.release(code);
  input.endFrame();
}

describe('Navigation', () => {
  it('无焦点时方向键选中第一个 Selectable，再按方向键跳到相邻按钮', () => {
    const { input, root, canvas } = createRoot();
    const a = createButton(root, canvas, 'a', 0, 0);
    const b = createButton(root, canvas, 'b', 200, 0);
    root.update(0);

    tap(input, root, 'ArrowRight');
    expect(root.eventSystem.selected).toBe(a.button);
    expect(a.button.selected).toBe(true);

    tap(input, root, 'ArrowRight');
    expect(root.eventSystem.selected).toBe(b.button);
    expect(a.button.selected).toBe(false);
    expect(b.button.state).toBe('selected');
  });

  it('WASD 与方向键等价；反方向没有候选时不动', () => {
    const { input, root, canvas } = createRoot();
    const a = createButton(root, canvas, 'a', 0, 0);
    const b = createButton(root, canvas, 'b', 0, 200);
    root.update(0);

    root.eventSystem.setSelected(a.button);
    tap(input, root, 'KeyS');
    expect(root.eventSystem.selected).toBe(b.button);

    tap(input, root, 'ArrowLeft');
    expect(root.eventSystem.selected).toBe(b.button);
  });

  it('Explicit 模式只认显式目标，None 模式完全禁用自动寻路', () => {
    const { input, root, canvas } = createRoot();
    const a = createButton(root, canvas, 'a', 0, 0);
    const b = createButton(root, canvas, 'b', 0, 200);
    root.update(0);

    a.button.navigation.mode = 'Explicit';
    a.button.navigation.selectOnRight = b.button;
    root.eventSystem.setSelected(a.button);

    // B 在上方，Automatic 的「右」不可能是 B；Explicit 仍然跳过去
    tap(input, root, 'ArrowRight');
    expect(root.eventSystem.selected).toBe(b.button);

    a.button.navigation.mode = 'None';
    root.eventSystem.setSelected(a.button);
    tap(input, root, 'ArrowRight');
    expect(root.eventSystem.selected).toBe(a.button);
  });

  it('Horizontal 模式忽略上下方向键', () => {
    const { input, root, canvas } = createRoot();
    const a = createButton(root, canvas, 'a', 0, 0);
    const b = createButton(root, canvas, 'b', 0, 200);
    root.update(0);

    a.button.navigation.mode = 'Horizontal';
    root.eventSystem.setSelected(a.button);
    tap(input, root, 'ArrowDown');
    expect(root.eventSystem.selected).toBe(a.button);

    a.button.navigation.mode = 'Automatic';
    tap(input, root, 'ArrowDown');
    expect(root.eventSystem.selected).toBe(b.button);
  });

  it('Submit（Enter/Space）触发 Button.onClick', () => {
    const { input, root, canvas } = createRoot();
    const a = createButton(root, canvas, 'a', 0, 0);
    root.update(0);

    let clicks = 0;
    a.button.onClick.addListener(() => {
      clicks += 1;
    });

    root.eventSystem.setSelected(a.button);
    tap(input, root, 'Enter');
    tap(input, root, 'Space');
    expect(clicks).toBe(2);
  });

  it('点击即获得焦点；点空白处失焦', () => {
    const { input, root, canvas } = createRoot();
    const a = createButton(root, canvas, 'a', 0, 0);
    root.update(0);

    input.pointerPress(50, 20, 0);
    root.update(0);
    input.endFrame();
    expect(root.eventSystem.selected).toBe(a.button);

    input.pointerRelease(0);
    root.update(0);
    input.endFrame();

    input.pointerPress(300, 250, 0);
    root.update(0);
    input.endFrame();
    expect(root.eventSystem.selected).toBeNull();
  });

  it('CanvasGroup 关闭交互后不可选中', () => {
    const { input, root, canvas } = createRoot();
    const a = createButton(root, canvas, 'a', 0, 0);
    const b = createButton(root, canvas, 'b', 200, 0);
    a.object.addComponent(new CanvasGroup()).interactable = false;
    root.update(0);

    tap(input, root, 'ArrowRight');
    // 第一个「可交互」项是 B
    expect(root.eventSystem.selected).toBe(b.button);
  });

  it('Slider 没有相邻焦点时方向键直接调值', () => {
    const { input, root, canvas } = createRoot();
    const area = root.create('slider', canvas);
    place(area, 0, 0, 200, 20);
    area.addComponent(new Image());
    const slider = area.addComponent(new Slider());
    root.update(0);

    root.eventSystem.setSelected(slider);
    tap(input, root, 'ArrowRight');
    expect(slider.value).toBeCloseTo(0.1, 5);

    tap(input, root, 'ArrowLeft');
    expect(slider.value).toBeCloseTo(0, 5);

    slider.direction = 'RightToLeft';
    tap(input, root, 'ArrowRight');
    expect(slider.value).toBeCloseTo(0, 5);
    expect(root.eventSystem.selected).toBe(slider);
  });
});

describe('Mask', () => {
  it('按遮罩矩形裁剪后代并参与命中测试', () => {
    const { root, canvas } = createRoot();
    const viewport = root.create('viewport', canvas);
    place(viewport, 0, 0, 200, 100);
    viewport.addComponent(new Image());
    viewport.addComponent(new Mask());

    const child = root.create('child', viewport);
    place(child, 0, 50, 200, 100);
    child.addComponent(new Image());
    root.update(0);

    expect(clipRectFor(child)).toEqual({ x: 0, y: 0, width: 200, height: 100 });

    const raycaster = canvas.getComponent(GraphicRaycaster)!;
    expect(raycaster.raycast({ x: 50, y: 150 })).toHaveLength(0);
    expect(raycaster.raycast({ x: 50, y: 50 }).length).toBeGreaterThan(0);
  });

  it('showMaskGraphic=false 时不绘制遮罩自身图形', () => {
    const { renderer, root, canvas } = createRoot();
    const viewport = root.create('viewport', canvas);
    place(viewport, 0, 0, 200, 100);
    viewport.addComponent(new Image());
    const mask = viewport.addComponent(new Mask());
    root.update(0);

    const first = renderer.created.find((node) => node.id === viewport.id);
    expect(first?.graphicVisible ?? true).toBe(true);

    mask.showMaskGraphic = false;
    root.update(0);
    const change = renderer.updated.find((entry) => entry.id === viewport.id);
    expect(change?.changes.graphicVisible).toBe(false);
  });

  it('Mask 与 RectMask2D 取交集', () => {
    const { root, canvas } = createRoot();
    const outer = root.create('outer', canvas);
    place(outer, 0, 0, 200, 100);
    outer.addComponent(new Image());
    outer.addComponent(new Mask());

    const inner = root.create('inner', outer);
    place(inner, 20, 20, 200, 100);
    inner.addComponent(new Image());
    inner.addComponent(new Mask());

    const deep = root.create('deep', inner);
    place(deep, 0, 0, 100, 50);
    deep.addComponent(new Image());
    root.update(0);

    expect(clipRectFor(deep)).toEqual({ x: 20, y: 20, width: 180, height: 80 });
  });
});
