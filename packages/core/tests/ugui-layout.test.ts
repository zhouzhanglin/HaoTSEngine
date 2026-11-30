import { describe, expect, it } from 'vitest';
import {
  AspectRatioFitter,
  ContentSizeFitter,
  GridLayoutGroup,
  HorizontalLayoutGroup,
  Image,
  LayoutElement,
  LayoutRebuilder,
  Outline,
  Selectable,
  Shadow,
  Text,
  Toggle,
  ToggleGroup,
  UGUIObject,
  UGUIRoot,
  VerticalLayoutGroup,
  type ITextMeasurer,
  type IUGUIRenderer,
  type UGUIPointerEventData,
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
    this.updated.push({ id, changes: { ...changes } });
  }

  removeNode(): void {}

  clear(): void {
    this.created.length = 0;
    this.updated.length = 0;
  }

  dispose(): void {}
}

/** 固定测量器：宽度 = 字符数 × 10 × (fontSize/28)，单行高 12 */
const stubMeasurer: ITextMeasurer = {
  measure: (text: string, options) => ({
    width: text.length * 10 * (options.fontSize / 28),
    height: 12,
  }),
  measureWidth: (text: string, options) => text.length * 10 * (options.fontSize / 28),
};

function createRoot(viewport = { width: 400, height: 300 }, measurer: ITextMeasurer = stubMeasurer) {
  const renderer = new RecordingUGUIRenderer();
  const root = new UGUIRoot(renderer, { viewport, textMeasurer: measurer });
  const canvas = root.createCanvas('Canvas');
  return { renderer, root, canvas };
}

function stretch(element: UGUIObject): void {
  const t = element.transform;
  t.anchorMin.x = 0;
  t.anchorMin.y = 0;
  t.anchorMax.x = 1;
  t.anchorMax.y = 1;
  t.anchoredPosition.x = 0;
  t.anchoredPosition.y = 0;
  t.sizeDelta.x = 0;
  t.sizeDelta.y = 0;
}

/** 子元素挂 LayoutElement 显式尺寸 */
function fixedChild(root: UGUIRoot, parent: UGUIObject, width: number, height: number, min?: number): UGUIObject {
  const child = root.create('child', parent);
  const layout = child.addComponent(new LayoutElement());
  layout.preferredWidth = width;
  layout.preferredHeight = height;
  layout.minWidth = min ?? width;
  layout.minHeight = min ?? height;
  return child;
}

function pointer(id = 1): UGUIPointerEventData {
  return {
    pointerId: id,
    position: { x: 0, y: 0 },
    pressPosition: { x: 0, y: 0 },
    delta: { x: 0, y: 0 },
    scrollDelta: { x: 0, y: 0 },
    pressed: true,
    released: false,
  };
}

describe('HorizontalLayoutGroup', () => {
  it('preferred 求和 + padding/spacing 排列（测量→应用两遍）', () => {
    const { root, canvas } = createRoot();
    const container = root.create('row', canvas);
    stretch(container);
    const group = container.addComponent(new HorizontalLayoutGroup());
    group.spacing = 10;
    group.padding = { left: 10, right: 6, top: 8, bottom: 4 };

    const c1 = fixedChild(root, container, 100, 40);
    const c2 = fixedChild(root, container, 50, 20);
    root.update(0.016);

    // 组自身 preferred：主轴求和 + spacing；交叉轴取子级 max
    expect(group.preferredWidth).toBe(10 + 6 + 100 + 10 + 50);
    expect(group.preferredHeight).toBe(8 + 4 + 40);

    expect(c1.transform.worldRect).toEqual({ x: 10, y: 8, width: 100, height: 40 });
    expect(c2.transform.worldRect).toEqual({ x: 120, y: 8, width: 50, height: 20 });
  });

  it('childForceExpand 把剩余空间平分', () => {
    const { root, canvas } = createRoot();
    const container = root.create('row', canvas);
    stretch(container);
    const group = container.addComponent(new HorizontalLayoutGroup());
    group.childForceExpandWidth = true;
    group.childForceExpandHeight = true;

    const c1 = fixedChild(root, container, 100, 20);
    const c2 = fixedChild(root, container, 100, 20);
    root.update(0.016);

    expect(c1.transform.worldRect).toEqual({ x: 0, y: 0, width: 200, height: 300 });
    expect(c2.transform.worldRect).toEqual({ x: 200, y: 0, width: 200, height: 300 });
  });

  it('空间不足时按 min 等比压缩', () => {
    const { root, canvas } = createRoot();
    const container = root.create('row', canvas);
    stretch(container);
    container.transform.sizeDelta.x = -310; // 宽度 400 → 90
    container.addComponent(new HorizontalLayoutGroup());

    const c1 = fixedChild(root, container, 100, 40, 100);
    const c2 = fixedChild(root, container, 100, 40, 100);
    root.update(0.016);

    // totalMin = 200 > 90 → scale = 0.45；容器（stretch + 负 sizeDelta）居中，
    // 用相对位置断言避免耦合容器的对齐方式
    expect(c1.transform.worldRect.width).toBeCloseTo(45, 5);
    expect(c2.transform.worldRect.x - c1.transform.worldRect.x).toBeCloseTo(45, 5);
    expect(c2.transform.worldRect.width).toBeCloseTo(45, 5);
  });

  it('ignoreLayout 的子级不参与排列', () => {
    const { root, canvas } = createRoot();
    const container = root.create('row', canvas);
    stretch(container);
    const group = container.addComponent(new HorizontalLayoutGroup());

    const c1 = fixedChild(root, container, 100, 40);
    const ignored = root.create('ignored', container);
    const layoutElement = ignored.addComponent(new LayoutElement());
    layoutElement.ignoreLayout = true;
    root.update(0.016);

    expect(group.layoutChildren.length).toBe(1);
    // 被忽略的子级保持自身锚点解析（默认居中 100x100 → x = 200-50）
    expect(ignored.transform.worldRect.x).toBeCloseTo(150, 5);
    expect(c1.transform.worldRect.x).toBe(0);
  });
});

describe('VerticalLayoutGroup / GridLayoutGroup', () => {
  it('垂直排列 + childAlignment 居中', () => {
    const { root, canvas } = createRoot();
    const container = root.create('col', canvas);
    stretch(container);
    const group = container.addComponent(new VerticalLayoutGroup());
    group.spacing = 10;
    group.childAlignment = 'MiddleCenter';

    const c1 = fixedChild(root, container, 100, 40);
    const c2 = fixedChild(root, container, 100, 40);
    root.update(0.016);

    // 内容高 40+10+40=90，垂直居中 → y = (300-90)/2 = 105；水平居中 → x = (400-100)/2 = 150
    expect(c1.transform.worldRect).toEqual({ x: 150, y: 105, width: 100, height: 40 });
    expect(c2.transform.worldRect).toEqual({ x: 150, y: 155, width: 100, height: 40 });
  });

  it('FixedColumnCount 网格按 cellSize/spacing 落格', () => {
    const { root, canvas } = createRoot();
    const container = root.create('grid', canvas);
    stretch(container);
    const grid = container.addComponent(new GridLayoutGroup());
    grid.constraint = 'FixedColumnCount';
    grid.constraintCount = 2;
    grid.cellSize = { width: 60, height: 40 };
    grid.cellSpacing = { x: 5, y: 5 };

    const c1 = root.create('c1', container);
    const c2 = root.create('c2', container);
    const c3 = root.create('c3', container);
    root.update(0.016);

    expect(grid.preferredWidth).toBe(60 + 5 + 60);
    expect(grid.preferredHeight).toBe(40 + 5 + 40);
    expect(c1.transform.worldRect).toEqual({ x: 0, y: 0, width: 60, height: 40 });
    expect(c2.transform.worldRect).toEqual({ x: 65, y: 0, width: 60, height: 40 });
    expect(c3.transform.worldRect).toEqual({ x: 0, y: 45, width: 60, height: 40 });
  });

  it('startCorner = UpperRight 时列序翻转', () => {
    const { root, canvas } = createRoot();
    const container = root.create('grid', canvas);
    stretch(container);
    const grid = container.addComponent(new GridLayoutGroup());
    grid.constraint = 'FixedColumnCount';
    grid.constraintCount = 2;
    grid.cellSize = { width: 60, height: 40 };
    grid.startCorner = 'UpperRight';

    const c1 = root.create('c1', container);
    const c2 = root.create('c2', container);
    root.update(0.016);

    expect(c1.transform.worldRect.x).toBe(60);
    expect(c2.transform.worldRect.x).toBe(0);
  });
});

describe('嵌套布局（两遍 + 自底向上测量）', () => {
  it('外层读内层组的 preferred，内层按新尺寸摆子级', () => {
    const { root, canvas } = createRoot();
    const container = root.create('outer', canvas);
    stretch(container);
    container.addComponent(new HorizontalLayoutGroup());

    const inner = root.create('inner', container);
    const innerGroup = inner.addComponent(new VerticalLayoutGroup());
    innerGroup.spacing = 10;
    const ic1 = fixedChild(root, inner, 40, 30);
    const ic2 = fixedChild(root, inner, 40, 20);
    const sibling = fixedChild(root, container, 100, 50);
    root.update(0.016);

    // 内层组测量值：preferred = (40, 30+10+20)
    expect(innerGroup.preferredWidth).toBe(40);
    expect(innerGroup.preferredHeight).toBe(60);

    // 外层按内层 preferred 分配尺寸
    expect(inner.transform.worldRect).toEqual({ x: 0, y: 0, width: 40, height: 60 });
    expect(sibling.transform.worldRect).toEqual({ x: 40, y: 0, width: 100, height: 50 });

    // 内层子级按新尺寸排列
    expect(ic1.transform.worldRect).toEqual({ x: 0, y: 0, width: 40, height: 30 });
    expect(ic2.transform.worldRect).toEqual({ x: 0, y: 40, width: 40, height: 20 });

    // 布局树根是最上层控制器
    expect(LayoutRebuilder.findLayoutRoot(ic1)).toBe(container);
  });
});

describe('ContentSizeFitter / AspectRatioFitter / Text 布局', () => {
  it('Text + ContentSizeFitter 按内容收紧尺寸', () => {
    const { root, canvas } = createRoot();
    const label = root.create('label', canvas);
    const text = label.addComponent(new Text());
    text.text = 'abc';
    text.fontSize = 28;
    const fitter = label.addComponent(new ContentSizeFitter());
    fitter.horizontalFit = 'PreferredSize';
    fitter.verticalFit = 'PreferredSize';
    root.update(0.016);

    expect(label.transform.rect.width).toBe(30);
    expect(label.transform.rect.height).toBe(12);
    expect(text.preferredWidth).toBe(30);
  });

  it('按宽度换行后 preferredHeight 反映行数', () => {
    const { root, canvas } = createRoot();
    const label = root.create('label', canvas);
    label.transform.sizeDelta.x = 45;
    const text = label.addComponent(new Text());
    text.text = 'aaaa bb';
    const fitter = label.addComponent(new ContentSizeFitter());
    fitter.verticalFit = 'PreferredSize';
    root.update(0.016);

    expect([...text.lines]).toEqual(['aaaa', 'bb']);
    expect(text.preferredHeight).toBe(24);
    expect(label.transform.rect.height).toBe(24);
  });

  it('AspectRatioFitter 宽控高', () => {
    const { root, canvas } = createRoot();
    const element = root.create('aspect', canvas);
    element.transform.sizeDelta.x = 100;
    element.transform.sizeDelta.y = 50;
    const fitter = element.addComponent(new AspectRatioFitter());
    fitter.aspectMode = 'WidthControlsHeight';
    fitter.aspectRatio = 4;
    root.update(0.016);

    expect(element.transform.rect.width).toBe(100);
    expect(element.transform.rect.height).toBe(25);
  });

  it('BestFit 在区间内搜索能放下的最大字号', () => {
    const { root, canvas } = createRoot();
    const label = root.create('label', canvas);
    label.transform.sizeDelta.x = 15;
    label.transform.sizeDelta.y = 12;
    const text = label.addComponent(new Text());
    text.text = 'abc';
    text.fontSize = 28;
    text.bestFit = true;
    text.bestFitMinFontSize = 2;
    text.bestFitMaxFontSize = 28;
    root.update(0.016);

    // 宽 15：3 字符 × 10 × (字号/28) ≤ 15 → 最大字号 14
    expect(text.renderFontSize).toBe(14);
  });
});

describe('Toggle / ToggleGroup', () => {
  function createToggle(root: UGUIRoot, canvas: UGUIObject, name: string): { toggle: Toggle; check: UGUIObject } {
    const element = root.create(name, canvas);
    element.addComponent(new Image());
    const check = root.create(`${name}-check`, element);
    check.addComponent(new Image());
    const toggle = element.addComponent(new Toggle());
    toggle.toggleTransition = 'none';
    return { toggle, check };
  }

  it('set 翻转状态、触发回调、控制勾选图形显隐', () => {
    const { root, canvas } = createRoot();
    const { toggle, check } = createToggle(root, canvas, 't1');

    const received: boolean[] = [];
    toggle.onValueChanged.addListener((value) => received.push(value));

    expect(check.activeSelf).toBe(false);
    toggle.set(true);
    expect(toggle.isOn).toBe(true);
    expect(check.activeSelf).toBe(true);
    toggle.set(false);
    expect(toggle.isOn).toBe(false);
    expect(check.activeSelf).toBe(false);
    expect(received).toEqual([true, false]);

    // click 等价用户点按
    toggle.click();
    expect(toggle.isOn).toBe(true);
  });

  it('setIsOnWithoutNotify 不触发回调', () => {
    const { root, canvas } = createRoot();
    const { toggle } = createToggle(root, canvas, 't1');

    let called = 0;
    toggle.onValueChanged.addListener(() => called++);
    toggle.setIsOnWithoutNotify(true);
    expect(toggle.isOn).toBe(true);
    expect(called).toBe(0);
  });

  it('ToggleGroup 互斥：后开的把先开的关掉', () => {
    const { root, canvas } = createRoot();
    const groupHost = root.create('group', canvas);
    const group = groupHost.addComponent(new ToggleGroup());

    const t1 = createToggle(root, canvas, 't1');
    const t2 = createToggle(root, canvas, 't2');
    t1.toggle.group = group;
    t2.toggle.group = group;

    t1.toggle.set(true);
    expect(group.anyTogglesOn()).toBe(true);
    expect(group.activeToggles()).toEqual([t1.toggle]);

    t2.toggle.set(true);
    expect(t2.toggle.isOn).toBe(true);
    expect(t1.toggle.isOn).toBe(false);
    expect(group.activeToggles().length).toBe(1);
  });
});

describe('Selectable SpriteSwap 与特效协议', () => {
  it('SpriteSwap 按状态切 sprite，抬起回落 baseSprite', () => {
    const { root, canvas } = createRoot();
    const element = root.create('btn', canvas);
    const image = element.addComponent(new Image());
    image.sprite = 'base';
    const selectable = element.addComponent(new Selectable());
    selectable.transition = 'spriteSwap';
    selectable.spriteState.pressedSprite = 'pressed';
    root.update(0.016);

    expect(image.sprite).toBe('base');
    selectable.onPointerDown(pointer());
    expect(selectable.state).toBe('pressed');
    expect(image.sprite).toBe('pressed');
    selectable.onPointerUp(pointer());
    expect(image.sprite).toBe('base');
  });

  it('Shadow/Outline 进渲染协议，改颜色触发 diff', () => {
    const { root, canvas } = createRoot();
    const element = root.create('shadowed', canvas);
    element.addComponent(new Image());
    const shadow = element.addComponent(new Shadow());
    root.update(0.016);

    // 通过 UGUIRoot 内部 known 表校验下发的渲染节点（协议快照）
    const known = (root as unknown as { known: Map<number, { node: UGUIRenderNode }> }).known;
    const nodes = [...known.values()].map((entry) => entry.node);
    const shadowed = nodes.find((node) => node.effects !== undefined);
    expect(shadowed?.effects?.length).toBe(1);
    expect(shadowed?.effects?.[0]).toEqual({ x: 1, y: 1, color: { r: 0, g: 0, b: 0, a: 0.5 } });

    shadow.effectColor = { r: 255, g: 0, b: 0, a: 0.8 };
    root.update(0.016);
    // known 里的快照已更新为新颜色
    const updated = [...known.values()].map((entry) => entry.node).find((node) => node.effects !== undefined);
    expect(updated?.effects?.[0].color).toEqual({ r: 255, g: 0, b: 0, a: 0.8 });
  });

  it('Outline 下发四份叠加绘制', () => {
    const { root, canvas } = createRoot();
    const element = root.create('outlined', canvas);
    element.addComponent(new Text());
    element.addComponent(new Outline());
    root.update(0.016);

    const known = (root as unknown as { known: Map<number, { node: UGUIRenderNode }> }).known;
    const nodes = [...known.values()].map((entry) => entry.node);
    const outlined = nodes.find((node) => node.effects !== undefined);
    expect(outlined?.effects?.length).toBe(4);
    expect(new Set(outlined?.effects?.map((effect) => `${effect.x},${effect.y}`))).toEqual(
      new Set(['1,1', '-1,1', '1,-1', '-1,-1']),
    );
  });
});
