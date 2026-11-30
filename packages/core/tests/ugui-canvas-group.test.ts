import { describe, expect, it } from 'vitest';
import {
  Button,
  CanvasGroup,
  GraphicRaycaster,
  Image,
  InputState,
  Shadow,
  Slider,
  Text,
  UGUIObject,
  UGUIRoot,
  type IUGUIRenderer,
  type UGUIPropertyDiff,
  type UGUIRenderNode,
} from '../src/index';

class RecordingUGUIRenderer implements IUGUIRenderer {
  readonly created: UGUIRenderNode[] = [];
  readonly updated: Array<{ id: number; changes: UGUIPropertyDiff }> = [];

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

describe('CanvasGroup.alpha', () => {
  it('沿祖先链累乘到 Graphic 颜色', () => {
    const { renderer, root, canvas } = createRoot();
    const groupObject = root.create('group', canvas);
    place(groupObject, 0, 0, 400, 300);
    const group = groupObject.addComponent(new CanvasGroup());
    group.alpha = 0.5;

    const imageObject = root.create('image', groupObject);
    place(imageObject, 0, 0, 100, 100);
    const image = imageObject.addComponent(new Image());
    image.color = { r: 255, g: 128, b: 0, a: 0.8 };

    root.update(0);
    const node = renderer.created.find((item) => item.id === imageObject.id);
    expect(node?.color).toEqual({ r: 255, g: 128, b: 0, a: 0.4 });
  });

  it('嵌套分组相乘，ignoreParentGroups 后只看自身', () => {
    const { renderer, root, canvas } = createRoot();
    const outer = root.create('outer', canvas);
    place(outer, 0, 0, 400, 300);
    outer.addComponent(new CanvasGroup()).alpha = 0.5;

    const inner = root.create('inner', outer);
    place(inner, 0, 0, 200, 200);
    const innerGroup = inner.addComponent(new CanvasGroup());
    innerGroup.alpha = 0.5;

    const child = root.create('child', inner);
    place(child, 0, 0, 100, 100);
    child.addComponent(new Image());

    root.update(0);
    expect(renderer.created.find((item) => item.id === child.id)?.color?.a).toBeCloseTo(0.25, 5);

    // 子组忽略父组后只应用自身 alpha
    innerGroup.ignoreParentGroups = true;
    root.update(0);
    const changed = renderer.updated.filter((item) => item.id === child.id).pop();
    expect(changed?.changes.color?.a).toBeCloseTo(0.5, 5);
  });

  it('Shadow 特效副本同样乘上分组透明度', () => {
    const { renderer, root, canvas } = createRoot();
    const groupObject = root.create('group', canvas);
    place(groupObject, 0, 0, 400, 300);
    groupObject.addComponent(new CanvasGroup()).alpha = 0.5;

    const imageObject = root.create('image', groupObject);
    place(imageObject, 0, 0, 100, 100);
    imageObject.addComponent(new Image());
    imageObject.addComponent(new Shadow());

    root.update(0);
    const node = renderer.created.find((item) => item.id === imageObject.id);
    // Shadow 默认 effectColor.a = 0.5，再乘分组 0.5
    expect(node?.effects?.[0].color.a).toBeCloseTo(0.25, 5);
  });

  it('文本描边同样乘上分组透明度，且不走 effects 偏移副本', () => {
    const { renderer, root, canvas } = createRoot();
    const groupObject = root.create('group', canvas);
    place(groupObject, 0, 0, 400, 300);
    groupObject.addComponent(new CanvasGroup()).alpha = 0.5;

    const textObject = root.create('label', groupObject);
    place(textObject, 0, 0, 120, 40);
    const text = textObject.addComponent(new Text());
    text.text = 'hi';
    text.outlineWidth = 2;
    text.outlineColor = { r: 0, g: 0, b: 0, a: 0.8 };

    root.update(0);
    const node = renderer.created.find((item) => item.id === textObject.id);
    expect(node?.textOutline).toEqual({ width: 2, color: { r: 0, g: 0, b: 0, a: 0.4 } });
    expect(node?.effects).toBeUndefined();

    // 关闭描边要显式下发 null（否则后端会把 undefined 当成“没变”漏发）
    text.outlineWidth = 0;
    root.update(0);
    const changed = renderer.updated.filter((item) => item.id === textObject.id).pop();
    expect(changed?.changes.textOutline).toBeNull();
  });
});

describe('CanvasGroup.blocksRaycasts', () => {
  it('false 时整组不参与命中，事件穿透到下层', () => {
    const { root, canvas } = createRoot();
    const bottom = root.create('bottom', canvas);
    place(bottom, 0, 0, 200, 200);
    bottom.addComponent(new Image());

    const groupObject = root.create('group', canvas);
    place(groupObject, 0, 0, 200, 200);
    const group = groupObject.addComponent(new CanvasGroup());

    const top = root.create('top', groupObject);
    place(top, 0, 0, 200, 200);
    top.addComponent(new Image());

    root.update(0);
    const raycaster = canvas.getComponent(GraphicRaycaster)!;

    // 默认命中上层
    expect(raycaster.raycast({ x: 50, y: 50 })[0].element).toBe(top);

    group.blocksRaycasts = false;
    root.update(0);
    const hits = raycaster.raycast({ x: 50, y: 50 });
    expect(hits.map((hit) => hit.element)).toEqual([bottom]);
  });
});

describe('CanvasGroup.interactable', () => {
  it('false 时子级 Selectable 进入 disabled 且点击不触发', () => {
    const { input, root, canvas } = createRoot();
    const groupObject = root.create('group', canvas);
    place(groupObject, 0, 0, 400, 300);
    const group = groupObject.addComponent(new CanvasGroup());
    group.interactable = false;

    const buttonObject = root.create('button', groupObject);
    place(buttonObject, 0, 0, 200, 100);
    buttonObject.addComponent(new Image());
    const button = buttonObject.addComponent(new Button());
    let clicks = 0;
    button.onClick.addListener(() => clicks++);

    root.update(0);
    expect(button.state).toBe('disabled');

    input.pointerPress(50, 50, 0);
    root.update(0);
    input.endFrame();
    input.pointerRelease(0);
    root.update(0);
    input.endFrame();
    expect(clicks).toBe(0);

    // 放开分组后恢复交互
    group.interactable = true;
    button.refreshState();
    expect(button.state).toBe('normal');

    input.pointerPress(50, 50, 0);
    root.update(0);
    input.endFrame();
    input.pointerRelease(0);
    root.update(0);
    input.endFrame();
    expect(clicks).toBe(1);
  });
});

describe('多点触摸', () => {
  it('两指同时拖动两个 Slider，互不干扰', () => {
    const { input, root, canvas } = createRoot();

    const leftObject = root.create('left', canvas);
    place(leftObject, 0, 0, 200, 40);
    leftObject.addComponent(new Image());
    const left = leftObject.addComponent(new Slider());

    const rightObject = root.create('right', canvas);
    place(rightObject, 200, 0, 200, 40);
    rightObject.addComponent(new Image());
    const right = rightObject.addComponent(new Slider());

    // 两指分别按在两个滑块上
    input.pointerPress(0, 20, 0);
    input.pointerPress(300, 20, 1);
    root.update(0);
    input.endFrame();
    expect(left.normalizedValue).toBeCloseTo(0, 5);
    expect(right.normalizedValue).toBeCloseTo(0.5, 5);

    // 同一帧内两指各自移动：各自命中自己的滑块
    input.pointerMove(100, 20, 0);
    input.pointerMove(400, 20, 1);
    root.update(0);
    input.endFrame();
    expect(left.normalizedValue).toBeCloseTo(0.5, 5);
    expect(right.normalizedValue).toBeCloseTo(1, 5);

    // 抬起一指，另一指继续拖动仍然生效
    input.pointerRelease(0);
    root.update(0);
    input.endFrame();
    input.pointerMove(300, 20, 1);
    root.update(0);
    input.endFrame();
    expect(right.normalizedValue).toBeCloseTo(0.5, 5);
    expect(input.activePointers).not.toContain(0);
    expect(input.activePointers).toContain(1);
  });
});
