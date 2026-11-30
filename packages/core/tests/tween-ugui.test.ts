import { describe, expect, it } from 'vitest';
import {
  CanvasGroup,
  Image,
  Text,
  UGUIObject,
  UGUIRoot,
  TweenSystem,
  type IUGUIRenderer,
  type UGUIPropertyDiff,
  type UGUIRenderNode,
} from '../src/index';

/** 收集 create/update 调用的假渲染器 */
function fakeRenderer(): IUGUIRenderer & {
  created: UGUIRenderNode[];
  updated: Array<{ id: number; changes: UGUIPropertyDiff }>;
} {
  const created: UGUIRenderNode[] = [];
  const updated: Array<{ id: number; changes: UGUIPropertyDiff }> = [];
  return {
    created,
    updated,
    createNode(node) {
      created.push(node);
    },
    moveNode() {},
    updateNode(id, changes) {
      updated.push({ id, changes });
    },
    removeNode() {},
    flush() {},
    clear() {
      created.length = 0;
      updated.length = 0;
    },
    dispose() {},
  };
}

function createRoot() {
  const renderer = fakeRenderer();
  const root = new UGUIRoot(renderer, {
    viewport: { width: 640, height: 360 },
  });
  const canvas = root.createCanvas();
  return { renderer, root, canvas };
}

describe('UGUI tween', () => {
  // 默认缓动是 OutQuad（DOTween 风格），断言线性进度需显式指定
  const linear = { ease: 'Linear' as const };

  it('moveTo/moveBy：补间 anchoredPosition', () => {
    const tweens = new TweenSystem();
    const object = new UGUIObject('panel');
    object.transform.sizeDelta.x = 100;
    object.transform.sizeDelta.y = 50;
    object.transform.anchoredPosition.x = 10;
    object.transform.anchoredPosition.y = 20;

    tweens.ugui(object).moveTo(50, 60, 1, linear);
    tweens.update(0.5);
    expect(object.transform.anchoredPosition.x).toBeCloseTo(30, 5);
    expect(object.transform.anchoredPosition.y).toBeCloseTo(40, 5);
    tweens.update(0.5);
    expect(object.transform.anchoredPosition.x).toBeCloseTo(50, 5);
    expect(object.transform.anchoredPosition.y).toBeCloseTo(60, 5);

    tweens.ugui(object).moveBy(10, -10, 0.5, linear);
    tweens.update(0.25);
    expect(object.transform.anchoredPosition.x).toBeCloseTo(55, 5);
    expect(object.transform.anchoredPosition.y).toBeCloseTo(55, 5);
  });

  it('sizeTo：补间 sizeDelta', () => {
    const tweens = new TweenSystem();
    const object = new UGUIObject('panel');
    tweens.ugui(object).sizeTo(200, 80, 1, linear);
    tweens.update(1);
    expect(object.transform.sizeDelta.x).toBeCloseTo(200, 5);
    expect(object.transform.sizeDelta.y).toBeCloseTo(80, 5);
  });

  it('scaleTo：补间 localScale（不影响布局 rect，围绕 pivot 缩放）', () => {
    const tweens = new TweenSystem();
    const object = new UGUIObject('panel');
    object.transform.sizeDelta.x = 100;
    object.transform.sizeDelta.y = 50;
    // rect 由 resolve() 填充：先解析一次记录布局基准
    object.transform.resolve(0, 0, 400, 300);
    const layoutBefore = { ...object.transform.rect };

    tweens.ugui(object).scaleTo(1.2, 1.35, 1, linear);
    tweens.update(0.5);
    expect(object.transform.localScale.x).toBeCloseTo(1.1, 5);
    expect(object.transform.localScale.y).toBeCloseTo(1.175, 5);
    tweens.update(0.5);
    expect(object.transform.localScale.x).toBeCloseTo(1.2, 5);
    expect(object.transform.localScale.y).toBeCloseTo(1.35, 5);
    // localScale 不参与布局解析：rect 保持未缩放值（与 Unity RectTransform.rect 一致）
    object.transform.resolve(0, 0, 400, 300);
    expect(object.transform.rect.width).toBeCloseTo(layoutBefore.width, 5);
    expect(object.transform.rect.height).toBeCloseTo(layoutBefore.height, 5);
    expect(object.transform.rect.width).toBeCloseTo(100, 5);
    expect(object.transform.rect.height).toBeCloseTo(50, 5);
  });

  it('scaleTo 的结果经 UGUIRoot.update 以 scale diff 下发', () => {
    const { renderer, root, canvas } = createRoot();
    const tweens = new TweenSystem();
    const panel = root.create('panel', canvas);
    root.update(0);
    renderer.updated.length = 0;

    tweens.ugui(panel).scaleTo(0.9, 0.9, 1, linear);
    tweens.update(1);
    root.update(0);

    const scaleDiff = renderer.updated.find((entry) => entry.changes.scale !== undefined);
    expect(scaleDiff?.changes.scale).toEqual({ x: 0.9, y: 0.9 });
  });

  it('fade：无 CanvasGroup 时自动挂载，补间 alpha', () => {
    const tweens = new TweenSystem();
    const object = new UGUIObject('panel');
    expect(object.getComponent(CanvasGroup)).toBeNull();

    tweens.ugui(object).fade(0, 1, linear);
    const group = object.getComponent(CanvasGroup)!;
    expect(group).not.toBeNull();
    tweens.update(0.5);
    expect(group.alpha).toBeCloseTo(0.5, 5);
  });

  it('colorTo：缺省分量保持当前值，补间 Graphic.color', () => {
    const tweens = new TweenSystem();
    const object = new UGUIObject('btn');
    const image = object.addComponent(new Image());
    image.color = { r: 0, g: 0, b: 0, a: 0 };

    tweens.ugui(object).colorTo({ r: 255, a: 1 }, 1, linear);
    tweens.update(0.5);
    expect(image.color.r).toBeCloseTo(127.5, 3);
    expect(image.color.g).toBeCloseTo(0, 5);
    expect(image.color.a).toBeCloseTo(0.5, 5);
  });

  it('colorTo：无 Graphic 时抛出可读错误', () => {
    const tweens = new TweenSystem();
    const object = new UGUIObject('bare');
    expect(() => tweens.ugui(object).colorTo({ a: 1 }, 0.3)).toThrowError(/Graphic/);
  });

  it('补间状态经 UGUIRoot.update 以 diff 下发（两端同步链无需改动）', () => {
    const { renderer, root, canvas } = createRoot();
    const tweens = new TweenSystem();
    const panel = root.create('panel', canvas);
    const image = panel.addComponent(new Image());
    image.color = { r: 255, g: 255, b: 255, a: 1 };
    root.update(0);
    renderer.updated.length = 0;

    tweens.ugui(panel).fade(0.4, 1, linear);
    tweens.ugui(panel).moveTo(30, 40, 1, linear);
    tweens.update(1);
    root.update(0);

    // CanvasGroup.alpha 在 core 直接乘进颜色（后端无需感知分组），diff 里看 color.a
    const colorDiff = renderer.updated.find((entry) => entry.changes.color !== undefined);
    expect(colorDiff?.changes.color?.a).toBeCloseTo(0.4, 4);
    const rectDiff = renderer.updated.find((entry) => entry.changes.rect !== undefined);
    expect(rectDiff).toBeDefined();
  });

  it('同一对象多通道并存（位置+透明度同时推进）', () => {
    const { root, canvas } = createRoot();
    const tweens = new TweenSystem();
    const panel = root.create('panel', canvas);
    panel.addComponent(new Text());
    root.update(0);

    const handle = tweens.ugui(panel);
    handle.moveTo(100, 0, 1, linear);
    handle.fade(0, 1, linear);
    tweens.update(1);
    expect(panel.transform.anchoredPosition.x).toBeCloseTo(100, 5);
    expect(panel.getComponent(CanvasGroup)!.alpha).toBeCloseTo(0, 5);
  });
});
