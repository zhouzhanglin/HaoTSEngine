import { describe, expect, it } from 'vitest';
import {
  Image,
  InputState,
  RectMask2D,
  Scrollbar,
  ScrollRect,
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

describe('Image 绘制参数', () => {
  it('首次下发全部字段，后续只 diff 变化项', () => {
    const { renderer, root, canvas } = createRoot();
    const object = root.create('image', canvas);
    place(object, 0, 0, 100, 50);
    const image = object.addComponent(new Image());
    image.sprite = 'res://ui/panel.png';
    image.type = 'Sliced';
    image.preserveAspect = true;
    image.spriteBorder = { left: 4, top: 6, right: 8, bottom: 10 };
    image.fillMethod = 'Vertical';
    image.fillOrigin = 'Top';
    image.fillAmount = 0.6;

    root.update(0);
    const node = renderer.created.find((item) => item.id === object.id)!;
    expect(node.sprite).toBe('res://ui/panel.png');
    expect(node.imageType).toBe('Sliced');
    expect(node.preserveAspect).toBe(true);
    expect(node.spriteBorder).toEqual({ left: 4, top: 6, right: 8, bottom: 10 });
    expect(node.fillMethod).toBe('Vertical');
    expect(node.fillOrigin).toBe('Top');
    expect(node.fillAmount).toBe(0.6);

    // 无变化帧不下发
    root.update(0);
    expect(renderer.updated).toHaveLength(0);

    image.fillAmount = 0.25;
    root.update(0);
    expect(renderer.updated[0].changes).toEqual({ fillAmount: 0.25 });
  });

  it('fillAmount 收敛到 0~1', () => {
    const image = new Image();
    image.fillAmount = 3;
    expect(image.fillAmount).toBe(1);
    image.fillAmount = -1;
    expect(image.fillAmount).toBe(0);
  });
});

describe('ScrollRect ↔ Scrollbar 联动', () => {
  function createScrollView(input: InputState, root: UGUIRoot, canvas: UGUIObject) {
    const viewport = root.create('viewport', canvas);
    place(viewport, 0, 0, 200, 100);
    viewport.addComponent(new Image());
    viewport.addComponent(new RectMask2D());

    const content = root.create('content', viewport);
    place(content, 0, 0, 200, 400);

    const scroll = viewport.addComponent(new ScrollRect());
    scroll.content = content;
    scroll.viewport = viewport;
    scroll.movementType = 'Clamped';

    const barObject = root.create('bar', canvas);
    place(barObject, 200, 0, 20, 100);
    barObject.addComponent(new Image());
    const bar = barObject.addComponent(new Scrollbar());
    bar.direction = 'BottomToTop';
    scroll.verticalScrollbar = bar;

    root.update(0);
    return { content, scroll, bar };
  }

  it('绑定后回写 size/value，滚动条拖动带动内容', () => {
    const { input, root, canvas } = createRoot();
    const { content, bar } = createScrollView(input, root, canvas);

    // 可见比例 = 100 / 400
    expect(bar.size).toBeCloseTo(0.25, 5);
    // 初始内容贴顶 → value 1
    expect(bar.value).toBeCloseTo(1, 5);

    // 滚动条拉到最底（value=0）→ 内容滚到末尾
    bar.value = 0;
    root.update(0);
    expect(content.transform.anchoredPosition.y).toBeCloseTo(-300, 5);
  });

  it('内容拖动时滚动条同步跟随', () => {
    const { input, root, canvas } = createRoot();
    const { content, bar } = createScrollView(input, root, canvas);

    input.pointerPress(50, 50, 0);
    root.update(0);
    input.endFrame();
    input.pointerMove(50, 10, 0);
    root.update(0);
    input.endFrame();

    expect(content.transform.anchoredPosition.y).toBeCloseTo(-40, 5);
    // 可滚动 300，滚了 40 → value = 1 - 40/300
    expect(bar.value).toBeCloseTo(1 - 40 / 300, 4);

    input.pointerRelease(0);
    root.update(0);
    input.endFrame();
  });
});
