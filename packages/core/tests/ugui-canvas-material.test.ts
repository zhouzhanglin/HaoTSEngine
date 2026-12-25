import { describe, expect, it } from 'vitest';
import {
  Button,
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

  it('WorldSpace 3D 摆放下发（含 worldDepthTest 与预制体序列化）', () => {
    const { renderer, root, canvas } = createRoot();
    const canvasComp = canvas.getComponent(Canvas)!;
    canvasComp.renderMode = 'WorldSpace';
    canvasComp.worldPosition = { x: 1, y: 2, z: 3 };
    canvasComp.worldEuler = { x: 0, y: 90, z: 0 };
    canvasComp.worldSize = { width: 4, height: 2 };
    canvasComp.worldDepthTest = true;
    root.update(0);

    expect(renderer.created.find((entry) => entry.id === canvas.id)?.canvas).toMatchObject({
      renderMode: 'WorldSpace',
      worldDepthTest: true,
      world: {
        position: { x: 1, y: 2, z: 3 },
        rotation: { x: 0, y: 90, z: 0 },
        size: { width: 4, height: 2 },
      },
    });
  });

  it('多 WorldSpace 面板与 2D Overlay 共存点击：Overlay 优先，多个 3D 面板近者优先', () => {
    const input = new InputState();
    input.viewport.width = 640;
    input.viewport.height = 360;
    const hitsMap = new Map<number, { x: number; y: number; distance: number }>();
    const renderer = {
      createNode() {},
      moveNode() {},
      updateNode() {},
      removeNode() {},
      clear() {},
      dispose() {},
      hitTestWorldCanvas(canvasId: number) {
        return hitsMap.get(canvasId) ?? null;
      },
    };
    const root = new UGUIRoot(renderer, { input, viewport: { width: 640, height: 360 } });

    const overlayCanvas = root.createCanvas('OverlayHUD');
    const hudBtnObj = root.create('HudBtn', overlayCanvas);
    place(hudBtnObj, 0, 0, 100, 50);
    hudBtnObj.addComponent(new Image());
    const hudBtn = hudBtnObj.addComponent(new Button());
    let hudClicks = 0;
    hudBtn.onClick.addListener(() => { hudClicks += 1; });

    const farCanvas = root.createCanvas('FarPanel');
    farCanvas.getComponent(Canvas)!.renderMode = 'WorldSpace';
    farCanvas.getComponent(Canvas)!.worldDepthTest = true;
    const farBtnObj = root.create('FarBtn', farCanvas);
    place(farBtnObj, 0, 0, 200, 100);
    farBtnObj.addComponent(new Image());
    const farBtn = farBtnObj.addComponent(new Button());
    let farClicks = 0;
    farBtn.onClick.addListener(() => { farClicks += 1; });

    const nearCanvas = root.createCanvas('NearPanel');
    nearCanvas.getComponent(Canvas)!.renderMode = 'WorldSpace';
    nearCanvas.getComponent(Canvas)!.worldDepthTest = true;
    const nearBtnObj = root.create('NearBtn', nearCanvas);
    place(nearBtnObj, 0, 0, 200, 100);
    nearBtnObj.addComponent(new Image());
    const nearBtn = nearBtnObj.addComponent(new Button());
    let nearClicks = 0;
    nearBtn.onClick.addListener(() => { nearClicks += 1; });

    root.update(0);

    // 1) 点在 Overlay HUD 区域，同时 3D 面板也在射线路径上 → Overlay 优先
    hitsMap.set(farCanvas.id, { x: 50, y: 25, distance: 10 });
    hitsMap.set(nearCanvas.id, { x: 50, y: 25, distance: 4 });
    frame(root, input, () => input.pointerPress(50, 25, 0));
    frame(root, input, () => input.pointerRelease(0));
    expect(hudClicks).toBe(1);
    expect(nearClicks).toBe(0);
    expect(farClicks).toBe(0);

    // 2) 开启深度测试：点在 Overlay 空白处，射线同时穿过远/近两个 3D 面板 → 近面板命中
    frame(root, input, () => input.pointerPress(300, 200, 0));
    frame(root, input, () => input.pointerRelease(0));
    expect(hudClicks).toBe(1);
    expect(nearClicks).toBe(1);
    expect(farClicks).toBe(0);

    // 3) 仅命中远面板
    hitsMap.delete(nearCanvas.id);
    frame(root, input, () => input.pointerPress(300, 200, 0));
    frame(root, input, () => input.pointerRelease(0));
    expect(farClicks).toBe(1);

    // 4) 关闭深度测试时按 sortOrder 命中（与实际绘制顺序一致）：远面板 sortOrder 更高 → 命中远面板
    farCanvas.getComponent(Canvas)!.worldDepthTest = false;
    farCanvas.getComponent(Canvas)!.sortOrder = 5;
    nearCanvas.getComponent(Canvas)!.worldDepthTest = false;
    nearCanvas.getComponent(Canvas)!.sortOrder = 1;
    root.update(0);
    hitsMap.set(nearCanvas.id, { x: 50, y: 25, distance: 4 });
    hitsMap.set(farCanvas.id, { x: 50, y: 25, distance: 10 });
    frame(root, input, () => input.pointerPress(300, 200, 0));
    frame(root, input, () => input.pointerRelease(0));
    expect(farClicks).toBe(2);
    expect(nearClicks).toBe(1);
  });

  it('鼠标不动时 3D 面板移入/移出鼠标下方，悬停状态即时刷新', () => {
    const input = new InputState();
    input.viewport.width = 640;
    input.viewport.height = 360;
    let worldHit: { x: number; y: number; distance: number } | null = null;
    const renderer = {
      createNode() {},
      moveNode() {},
      updateNode() {},
      removeNode() {},
      clear() {},
      dispose() {},
      hitTestWorldCanvas() {
        return worldHit;
      },
    };
    const root = new UGUIRoot(renderer, { input, viewport: { width: 640, height: 360 } });
    const panel = root.createCanvas('MovingPanel');
    panel.getComponent(Canvas)!.renderMode = 'WorldSpace';
    const btnObj = root.create('Btn', panel);
    place(btnObj, 0, 0, 200, 100);
    btnObj.addComponent(new Image());
    const btn = btnObj.addComponent(new Button());
    root.update(0);

    // 第 1 帧：鼠标移到 (300, 200)，此时 3D 面板不在鼠标下
    frame(root, input, () => input.pointerMove(300, 200));
    expect(btn.state).toBe('normal');

    // 第 2 帧：鼠标不动，但 3D 面板移动到鼠标下方 → 立即进入 highlighted 悬停态
    worldHit = { x: 50, y: 50, distance: 5 };
    root.update(0.016);
    expect(btn.state).toBe('highlighted');

    // 第 3 帧：鼠标仍不动，3D 面板移走 → 立即退出悬停态恢复 normal
    worldHit = null;
    root.update(0.016);
    expect(btn.state).toBe('normal');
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
