import { describe, expect, it } from 'vitest';
import {
  Canvas,
  Dropdown,
  Image,
  InputState,
  ScrollRect,
  UGUIObject,
  UGUIRoot,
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
  return { renderer, input, root, canvas: root.createCanvas() };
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

function tap(root: UGUIRoot, input: InputState, code: string): void {
  frame(root, input, () => input.press(code));
  frame(root, input, () => input.release(code));
}

describe('多画布排序', () => {
  it('根画布按 sortOrder 排序：高 sortOrder 画布整体后渲染，画布内层级序不变', () => {
    const { renderer, root, canvas } = createRoot();
    const innerA = root.create('a', canvas);
    root.create('a-image', innerA);

    const canvasB = root.createCanvas();
    canvasB.getComponent(Canvas)!.sortOrder = 1;
    const innerB = root.create('b', canvasB);
    root.create('b-image', innerB);
    root.update(0);

    const order = (id: number): number => renderer.created.find((n) => n.id === id)!.renderOrder;
    // canvasB(sortOrder 1) 整个子树排在 canvasA(sortOrder 0) 之后，画布内仍是 DFS 序
    expect(order(canvas.id)).toBeLessThan(order(innerA.id));
    expect(order(canvasB.id)).toBeGreaterThan(order(innerA.id));
    expect(order(innerB.id)).toBeGreaterThan(order(canvasB.id));
  });

  it('嵌套画布 overrideSorting：脱离父排序参与全局排序，diff 下发 overrideSorting', () => {
    const { renderer, root, canvas } = createRoot();
    const inner = root.create('inner', canvas);
    const leaf = root.create('leaf', inner);
    leaf.addComponent(new Image());
    root.update(0);

    // 高 sortOrder 的第二个根画布
    const canvasB = root.createCanvas();
    canvasB.getComponent(Canvas)!.sortOrder = 5;
    root.update(0);

    // 最新生效序：优先取 diff 里最近一次 renderOrder，否则取创建时的值
    const latestOrder = (id: number): number => {
      const diff = [...renderer.updated]
        .reverse()
        .find((entry) => entry.id === id && entry.changes.renderOrder !== undefined);
      return diff?.changes.renderOrder ?? renderer.created.find((n) => n.id === id)!.renderOrder;
    };
    // 无 overrideSorting：inner 子树跟随 canvasA(sortOrder 0)，排在 canvasB 之前
    expect(latestOrder(leaf.id)).toBeLessThan(latestOrder(canvasB.id));

    // overrideSorting + sortOrder 9：子树重新排到 canvasB 之后
    const nestedCanvas = inner.addComponent(new Canvas());
    nestedCanvas.overrideSorting = true;
    nestedCanvas.sortOrder = 9;
    root.update(0);
    expect(latestOrder(leaf.id)).toBeGreaterThan(latestOrder(canvasB.id));

    const innerNode = renderer.created.filter((n) => n.id === inner.id && n.canvas).at(-1);
    expect(innerNode?.canvas).toMatchObject({ overrideSorting: true, sortOrder: 9 });
  });
});

describe('Canvas 渲染模式', () => {
  it('ScreenSpaceCamera 状态下发与 diff（planeDistance）', () => {
    const { renderer, root, canvas } = createRoot();
    const canvasComp = canvas.getComponent(Canvas)!;
    canvasComp.renderMode = 'ScreenSpaceCamera';
    canvasComp.planeDistance = 200;
    canvasComp.sortOrder = 2;
    root.update(0);

    const node = renderer.created.find((entry) => entry.id === canvas.id);
    expect(node?.canvas).toMatchObject({ renderMode: 'ScreenSpaceCamera', planeDistance: 200, sortOrder: 2 });

    canvasComp.planeDistance = 150;
    root.update(0);
    expect(renderer.updated.at(-1)?.id).toBe(canvas.id);
    expect(renderer.updated.at(-1)?.changes.canvas?.planeDistance).toBe(150);

    // 无变化不重复下发
    renderer.updated.length = 0;
    root.update(0);
    expect(renderer.updated).toHaveLength(0);
  });

  it('WorldSpace 3D 摆放下发', () => {
    const { renderer, root, canvas } = createRoot();
    const canvasComp = canvas.getComponent(Canvas)!;
    canvasComp.renderMode = 'WorldSpace';
    canvasComp.worldPosition = { x: 1, y: 2, z: 3 };
    canvasComp.worldEuler = { x: 0, y: 90, z: 0 };
    canvasComp.worldSize = { width: 4, height: 2 };
    root.update(0);

    expect(renderer.created.find((entry) => entry.id === canvas.id)?.canvas).toMatchObject({
      renderMode: 'WorldSpace',
      world: {
        position: { x: 1, y: 2, z: 3 },
        rotation: { x: 0, y: 90, z: 0 },
        size: { width: 4, height: 2 },
      },
    });
  });
});

describe('Graphic.material', () => {
  it('材质预设名下发与清除', () => {
    const { renderer, root, canvas } = createRoot();
    const object = root.create('img', canvas);
    place(object, 0, 0, 100, 50);
    const image = object.addComponent(new Image());
    image.material = 'Additive';
    root.update(0);

    expect(renderer.created.find((entry) => entry.id === object.id)?.material).toBe('Additive');

    image.material = null;
    root.update(0);
    expect(renderer.updated.at(-1)?.changes.material).toBeNull();
  });
});

describe('Dropdown 超长列表滚动', () => {
  it('内容超出 maxPopupHeight 时用 ScrollRect 包裹，弹层内可拖动滚动', () => {
    const { input, root, canvas } = createRoot();
    const object = root.create('dropdown', canvas);
    place(object, 0, 0, 100, 40);
    object.addComponent(new Image());

    const dropdown = object.addComponent(new Dropdown());
    dropdown.options = ['1', '2', '3', '4', '5', '6'];
    dropdown.maxPopupHeight = 120;
    root.update(0);

    root.eventSystem.setSelected(dropdown);
    root.update(0);
    input.endFrame();
    tap(root, input, 'Enter');

    // 弹层高被裁到 120，内部 viewport(裁剪) + content(240) + ScrollRect
    const popup = canvas.children.find((child) => child.name === 'dropdown-popup')!;
    expect(popup.transform.worldRect).toEqual({ x: 0, y: 40, width: 100, height: 120 });

    const viewport = popup.children.find((child) => child.name === 'dropdown-viewport')!;
    const scroll = viewport.getComponent(ScrollRect)!;
    expect(scroll).not.toBeNull();
    expect(scroll.content).not.toBeNull();
    const content = scroll.content!;
    expect(content.transform.worldRect.height).toBe(240);

    // 在弹层内拖动：内容上移（Clamped 模式）
    frame(root, input, () => input.pointerPress(50, 100, 0));
    frame(root, input, () => input.pointerMove(50, 60, 0));
    frame(root, input, () => input.pointerRelease(0));
    expect(content.transform.anchoredPosition.y).toBeLessThan(0);
  });

  it('内容不超高时不创建滚动结构（回归）', () => {
    const { input, root, canvas } = createRoot();
    const object = root.create('dropdown', canvas);
    place(object, 0, 0, 100, 40);
    object.addComponent(new Image());

    const dropdown = object.addComponent(new Dropdown());
    dropdown.options = ['A', 'B'];
    dropdown.maxPopupHeight = 120;
    root.update(0);

    root.eventSystem.setSelected(dropdown);
    root.update(0);
    input.endFrame();
    tap(root, input, 'Enter');

    const popup = canvas.children.find((child) => child.name === 'dropdown-popup')!;
    expect(popup.transform.worldRect.height).toBe(80); // 2 × 40，未被裁
    expect(popup.children.find((child) => child.name === 'dropdown-viewport')).toBeUndefined();
  });
});
