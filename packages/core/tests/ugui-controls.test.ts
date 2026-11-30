import { describe, expect, it } from 'vitest';
import {
  GraphicRaycaster,
  Image,
  InputState,
  RectMask2D,
  Scrollbar,
  ScrollRect,
  Slider,
  UGUIComponent,
  UGUIObject,
  UGUIRoot,
  clipRectFor,
  type IUGUIRenderer,
  type UGUIPointerEventData,
  type UGUIPropertyDiff,
  type UGUIRenderNode,
} from '../src/index';

class RecordingUGUIRenderer implements IUGUIRenderer {
  readonly created: UGUIRenderNode[] = [];

  createNode(node: UGUIRenderNode): void {
    this.created.push(node);
  }

  moveNode(): void {}

  updateNode(_id: number, _changes: UGUIPropertyDiff): void {}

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

/** 铺满父级 */
function fill(object: UGUIObject): void {
  const t = object.transform;
  t.anchorMin.x = 0;
  t.anchorMin.y = 0;
  t.anchorMax.x = 1;
  t.anchorMax.y = 1;
  t.anchoredPosition.x = 0;
  t.anchoredPosition.y = 0;
  t.sizeDelta.x = 0;
  t.sizeDelta.y = 0;
}

function press(input: InputState, root: UGUIRoot, x: number, y: number): void {
  input.pointerPress(x, y, 0);
  root.update(0);
  input.endFrame();
}

function dragTo(input: InputState, root: UGUIRoot, x: number, y: number): void {
  input.pointerMove(x, y, 0);
  root.update(0);
  input.endFrame();
}

function release(input: InputState, root: UGUIRoot): void {
  input.pointerRelease(0);
  root.update(0);
  input.endFrame();
}

function createScrollbar(root: UGUIRoot, canvas: UGUIObject, direction: 'LeftToRight' | 'RightToLeft' = 'LeftToRight') {
  const bar = root.create('bar', canvas);
  place(bar, 100, 100, 200, 20);
  bar.addComponent(new Image());

  const handle = root.create('handle', bar);
  fill(handle);

  const scrollbar = bar.addComponent(new Scrollbar());
  scrollbar.direction = direction;
  scrollbar.size = 0.2;
  scrollbar.handleRect = handle;
  return { bar, handle, scrollbar };
}

describe('Scrollbar', () => {
  it('拖 handle：value 跟随指针，handle 锚点按 value/size 摆位', () => {
    const { input, root, canvas } = createRoot();
    const { handle, scrollbar } = createScrollbar(root, canvas);
    root.update(0);

    press(input, root, 120, 110);
    dragTo(input, root, 160, 110);

    // 行程 = 200 - 0.2*200 = 160；按下点相对轨道 20，抓取偏移 20
    expect(scrollbar.value).toBeCloseTo(0.25, 5);
    // handle 锚点按可移动行程摆：value*(1-size)=0.25*0.8=0.2，右端 0.2+0.2=0.4
    // value=1 时恰好落在 [0.8, 1]，整块 handle 贴住轨道右端
    expect(handle.transform.anchorMin.x).toBeCloseTo(0.2, 5);
    expect(handle.transform.anchorMax.x).toBeCloseTo(0.4, 5);
  });

  it('反向方向：向右拖 → value 减小', () => {
    const { input, root, canvas } = createRoot();
    const { scrollbar } = createScrollbar(root, canvas, 'RightToLeft');
    scrollbar.setValueWithoutNotify(0.5);
    root.update(0);

    press(input, root, 200, 110);
    dragTo(input, root, 240, 110);

    expect(scrollbar.value).toBeCloseTo(0.25, 5);
  });

  it('numberOfSteps 吸附到等分点', () => {
    const { root, canvas } = createRoot();
    const { scrollbar } = createScrollbar(root, canvas);
    scrollbar.numberOfSteps = 3;
    scrollbar.setValueWithoutNotify(0.4);
    expect(scrollbar.value).toBeCloseTo(0.5, 5);
  });
});

function createSlider(root: UGUIRoot, canvas: UGUIObject) {
  const area = root.create('area', canvas);
  place(area, 50, 50, 200, 20);
  area.addComponent(new Image());

  const fillRect = root.create('fill', area);
  place(fillRect, 0, 0, 0, 20);

  const handle = root.create('handle', area);
  place(handle, 0, 0, 20, 20);

  const slider = area.addComponent(new Slider());
  slider.fillRect = fillRect;
  slider.handleRect = handle;
  return { area, fillRect, handle, slider };
}

describe('Slider', () => {
  it('按在 handle 上拖动不跳变，fill/handle 锚点跟随归一化值', () => {
    const { input, root, canvas } = createRoot();
    const { fillRect, handle, slider } = createSlider(root, canvas);
    root.update(0);

    press(input, root, 55, 55); // 落在 handle（50..70）内
    expect(slider.value).toBe(0);

    dragTo(input, root, 105, 55);
    expect(slider.value).toBeCloseTo(0.25, 5);
    expect(fillRect.transform.anchorMax.x).toBeCloseTo(0.25, 5);
    expect(handle.transform.anchorMin.x).toBeCloseTo(0.25, 5);
  });

  it('按在轨道上直接跳到该位置；wholeNumbers 取整', () => {
    const { input, root, canvas } = createRoot();
    const { fillRect, slider } = createSlider(root, canvas);
    slider.minValue = 0;
    slider.maxValue = 10;
    slider.wholeNumbers = true;
    root.update(0);

    press(input, root, 200, 55); // 轨道 50..250，归一化 0.75 → 7.5 → 8
    expect(slider.value).toBe(8);
    expect(fillRect.transform.anchorMax.x).toBeCloseTo(0.8, 5);
  });

  it('direction=BottomToTop：值增大向上（-y 方向）', () => {
    const { root, canvas } = createRoot();
    const { area, handle, slider } = createSlider(root, canvas);
    place(area, 50, 50, 20, 200);
    place(handle, 0, 0, 20, 20);
    slider.direction = 'BottomToTop';
    root.update(0);

    slider.normalizedValue = 1;
    // 顶部锚点 0，值 1 时 handle 落在顶部
    expect(handle.transform.anchorMin.y).toBeCloseTo(0, 5);
    slider.normalizedValue = 0;
    expect(handle.transform.anchorMin.y).toBeCloseTo(1, 5);
  });
});

function createScrollView(root: UGUIRoot, canvas: UGUIObject, movementType: 'Clamped' | 'Elastic' | 'Unrestricted') {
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
  scroll.movementType = movementType;
  return { viewport, content, scroll };
}

describe('ScrollRect', () => {
  it('拖动跟手，Clamped 模式夹在内容边界内', () => {
    const { input, root, canvas } = createRoot();
    const { content, scroll } = createScrollView(root, canvas, 'Clamped');
    root.update(0);

    press(input, root, 50, 50);
    dragTo(input, root, 50, 10);
    expect(content.transform.anchoredPosition.y).toBeCloseTo(-40, 5);

    dragTo(input, root, 50, -400);
    // 可滚动距离 = 400 - 100 = 300
    expect(content.transform.anchoredPosition.y).toBeCloseTo(-300, 5);

    release(input, root);
    expect(scroll.normalizedPosition.y).toBeCloseTo(0, 5);
  });

  it('抬手后惯性继续，滚轮直接滚动', () => {
    const { input, root, canvas } = createRoot();
    const { content } = createScrollView(root, canvas, 'Clamped');
    root.update(0);

    press(input, root, 50, 50);
    dragTo(input, root, 50, 10);
    release(input, root);
    expect(content.transform.anchoredPosition.y).toBeCloseTo(-40, 5);

    root.update(1 / 60);
    expect(content.transform.anchoredPosition.y).toBeLessThan(-60);

    // 鼠标悬停在内容上后滚轮：向下滚 = 看后续内容 = 内容上移
    input.pointerMove(50, 10, -1);
    root.update(0);
    input.endFrame();
    const before = content.transform.anchoredPosition.y;
    input.mouse.wheel = 100;
    root.update(0);
    input.endFrame();
    expect(content.transform.anchoredPosition.y).toBeCloseTo(before - 100, 5);
  });

  it('Elastic 越界拖动有阻尼，抬手后回弹到边界', () => {
    const { input, root, canvas } = createRoot();
    const { content } = createScrollView(root, canvas, 'Elastic');
    root.update(0);

    press(input, root, 50, 50);
    dragTo(input, root, 50, -400);

    const stretched = content.transform.anchoredPosition.y;
    expect(stretched).toBeLessThan(-300);
    expect(stretched).toBeGreaterThan(-400);

    release(input, root);
    for (let i = 0; i < 40; i++) root.update(1 / 60);
    expect(content.transform.anchoredPosition.y).toBeCloseTo(-300, 0);
  });

  it('normalizedPosition 设置位置', () => {
    const { root, canvas } = createRoot();
    const { content, scroll } = createScrollView(root, canvas, 'Clamped');
    root.update(0);

    scroll.normalizedPosition = { x: 0, y: 0 };
    expect(content.transform.anchoredPosition.y).toBeCloseTo(-300, 5);

    scroll.normalizedPosition = { x: 0, y: 1 };
    expect(content.transform.anchoredPosition.y).toBeCloseTo(0, 5);
  });
});

describe('RectMask2D', () => {
  it('clipRect 下发：取祖先链交集，溢出部分不参与命中', () => {
    const { renderer, root, canvas } = createRoot();
    const { content } = createScrollView(root, canvas, 'Clamped');

    const far = root.create('far', content);
    place(far, 0, 150, 200, 100);
    far.addComponent(new Image());
    root.update(0);

    expect(clipRectFor(far)).toEqual({ x: 0, y: 0, width: 200, height: 100 });

    const contentNode = renderer.created.find((node) => node.id === content.id);
    expect(contentNode?.clipRect).toEqual({ x: 0, y: 0, width: 200, height: 100 });

    // 溢出区域（y=250）在裁剪外：far / content 都不可命中
    const raycaster = canvas.getComponent(GraphicRaycaster);
    expect(raycaster).not.toBeNull();
    expect(raycaster!.raycast({ x: 50, y: 250 })).toHaveLength(0);
    expect(raycaster!.raycast({ x: 50, y: 50 }).length).toBeGreaterThan(0);
  });

  it('嵌套 RectMask2D 取交集', () => {
    const { root, canvas } = createRoot();
    const { content } = createScrollView(root, canvas, 'Clamped');

    const inner = root.create('inner', content);
    place(inner, 10, 10, 150, 60);
    inner.addComponent(new Image());
    inner.addComponent(new RectMask2D());

    const deep = root.create('deep', inner);
    place(deep, 0, 0, 100, 50);
    deep.addComponent(new Image());
    root.update(0);

    expect(clipRectFor(deep)).toEqual({ x: 10, y: 10, width: 150, height: 60 });
  });
});

class DragRecorder extends UGUIComponent {
  readonly log: string[] = [];

  onBeginDrag(): void {
    this.log.push('begin');
  }

  onDrag(): void {
    this.log.push('drag');
  }

  onEndDrag(): void {
    this.log.push('end');
  }

  onScroll(data: UGUIPointerEventData): void {
    this.log.push(`scroll:${data.scrollDelta.y}`);
  }
}

describe('EventSystem 拖拽与滚轮', () => {
  function createSurface() {
    const { input, root, canvas } = createRoot();
    const surface = root.create('surface', canvas);
    place(surface, 0, 0, 200, 200);
    surface.addComponent(new Image());
    const recorder = surface.addComponent(new DragRecorder());
    root.update(0);
    return { input, root, surface, recorder };
  }

  it('位移小于阈值不触发拖拽，超过后 BeginDrag → Drag → EndDrag', () => {
    const { input, root, recorder } = createSurface();

    press(input, root, 50, 50);
    dragTo(input, root, 54, 50);
    expect(recorder.log).toHaveLength(0);

    dragTo(input, root, 62, 50);
    expect(recorder.log).toEqual(['begin', 'drag']);

    dragTo(input, root, 70, 50);
    expect(recorder.log).toEqual(['begin', 'drag', 'drag']);

    release(input, root);
    expect(recorder.log).toEqual(['begin', 'drag', 'drag', 'end']);
  });

  it('滚轮派发给悬停元素，scrollDelta 正数表示向下滚动', () => {
    const { input, root, recorder } = createSurface();

    input.pointerMove(50, 50, -1);
    root.update(0);
    input.endFrame();
    expect(recorder.log).toHaveLength(0);

    input.mouse.wheel = 120;
    root.update(0);
    input.endFrame();
    expect(recorder.log).toEqual(['scroll:120']);
  });
});

describe('ScrollRect 禁用轴', () => {
  it('horizontal=false 时横向拖拽 + 惯性都不会把内容带偏', () => {
    const { input, root, canvas } = createRoot();
    const viewport = root.create('viewport', canvas);
    place(viewport, 0, 0, 200, 100);
    viewport.addComponent(new Image());

    const content = root.create('content', viewport);
    place(content, 0, 0, 200, 400);
    content.addComponent(new Image());

    const scroll = viewport.addComponent(new ScrollRect());
    scroll.content = content;
    scroll.viewport = viewport;
    scroll.horizontal = false;
    // Unrestricted 让惯性完全生效，最能暴露禁用轴泄漏速度的问题
    scroll.movementType = 'Unrestricted';
    root.update(0);
    input.endFrame();

    press(input, root, 100, 50);
    dragTo(input, root, 190, 50);
    release(input, root);
    for (let frame = 0; frame < 120; frame++) {
      root.update(0.016);
      input.endFrame();
    }

    expect(content.transform.anchoredPosition.x).toBeCloseTo(0, 5);
  });
});
