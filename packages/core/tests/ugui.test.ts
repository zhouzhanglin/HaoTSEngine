import { describe, expect, it } from 'vitest';
import {
  Button,
  CanvasScaler,
  CanvasScalerMode,
  CanvasPhysicalUnit,
  CanvasScreenMatchMode,
  GraphicRaycaster,
  Image,
  InputState,
  RectTransform,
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
  readonly moved: Array<{ id: number; parentId: number; siblingIndex: number }> = [];
  readonly removed: number[] = [];

  createNode(node: UGUIRenderNode): void {
    this.created.push(node);
  }

  moveNode(id: number, parentId: number, siblingIndex: number): void {
    this.moved.push({ id, parentId, siblingIndex });
  }

  updateNode(id: number, changes: UGUIPropertyDiff): void {
    this.updated.push({ id, changes: { ...changes } });
  }

  removeNode(id: number): void {
    this.removed.push(id);
  }

  clear(): void {
    this.created.length = 0;
    this.updated.length = 0;
    this.moved.length = 0;
    this.removed.length = 0;
  }

  dispose(): void {}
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

describe('RectTransform 锚点解析', () => {
  it('拉伸锚点 + sizeDelta + pivot 的组合解析', () => {
    const t = new RectTransform();
    t.anchorMin.x = 0;
    t.anchorMin.y = 0;
    t.anchorMax.x = 0.5;
    t.anchorMax.y = 0.5;
    t.pivot.x = 0.5;
    t.pivot.y = 0.5;
    t.anchoredPosition.x = 10;
    t.anchoredPosition.y = 20;
    t.sizeDelta.x = 100;
    t.sizeDelta.y = 50;

    t.resolve(0, 0, 400, 300);

    // 尺寸 = 锚点区间 + sizeDelta
    expect(t.rect.width).toBe(300);
    expect(t.rect.height).toBe(200);
    // rect 相对 pivot：左上角 = -pivot * size
    expect(t.rect.x).toBe(-150);
    expect(t.rect.y).toBe(-100);
    // 世界左上角 = 锚点基准 + offsetMin
    expect(t.worldRect.x).toBe(-40);
    expect(t.worldRect.y).toBe(-5);
    expect(t.offsetMin).toEqual({ x: -40, y: -5 });
    expect(t.offsetMax).toEqual({ x: 60, y: 45 });
  });

  it('offsetMin/offsetMax setter 反写 anchoredPosition 与 sizeDelta', () => {
    const t = new RectTransform();
    // 默认居中锚点 100x100：offsetMin=(-50,-50) offsetMax=(50,50)
    t.offsetMin = { x: -100, y: 0 };

    expect(t.sizeDelta.x).toBe(150);
    expect(t.sizeDelta.y).toBe(50);
    expect(t.anchoredPosition.x).toBe(-25);
    expect(t.anchoredPosition.y).toBe(25);
    expect(t.offsetMin.x).toBe(-100);
    expect(t.offsetMax.x).toBe(50);
  });

  it('localScale 默认 (1,1)：resolve 不改变 rect/worldRect（布局与缩放解耦）', () => {
    const t = new RectTransform();
    t.sizeDelta.x = 100;
    t.sizeDelta.y = 50;
    t.resolve(0, 0, 400, 300);
    const unscaled = { ...t.worldRect };

    t.localScale.x = 2;
    t.localScale.y = 0.5;
    t.resolve(0, 0, 400, 300);
    // worldRect 仍是未缩放值：布局不变，渲染端围绕 pivot 应用缩放
    expect(t.worldRect).toEqual(unscaled);
  });

  it('contains：命中区域随 localScale 围绕 pivot 缩放（与渲染端一致）', () => {
    const t = new RectTransform();
    t.sizeDelta.x = 100;
    t.sizeDelta.y = 100;
    t.resolve(0, 0, 400, 300);
    // 默认 pivot (0.5,0.5)：rect x,y = (-50,-50)，世界 (150,100)~(250,200)

    expect(t.contains(200, 150)).toBe(true);
    expect(t.contains(260, 150)).toBe(false);

    // 放大 2 倍（围绕中心）：视觉区域翻倍到 (100,50)~(300,250)，命中跟着变大
    t.localScale.x = 2;
    t.localScale.y = 2;
    expect(t.contains(110, 150)).toBe(true); // 未缩放时在界外
    expect(t.contains(270, 150)).toBe(true);
    expect(t.contains(90, 150)).toBe(false);
    expect(t.contains(310, 150)).toBe(false);

    // pivot 左上 (0,0)：anchoredPosition 不变时 rect 左上角即锚点基准 (200,150)，
    // 缩放围绕该点，只向右/下方向扩展到 (400,350)
    t.pivot.x = 0;
    t.pivot.y = 0;
    t.resolve(0, 0, 400, 300); // rect (200,150)~(300,250)
    expect(t.contains(330, 150)).toBe(true);
    expect(t.contains(405, 150)).toBe(false);
    expect(t.contains(220, 130)).toBe(false); // 上边界外
  });

  it('命中区域继承父节点的缩放', () => {
    const root = new UGUIRoot(new RecordingUGUIRenderer(), { viewport: { width: 400, height: 300 } });
    const parent = root.create('parent');
    parent.transform.pivot.x = 0;
    parent.transform.pivot.y = 0;
    parent.transform.anchoredPosition.x = -200;
    parent.transform.anchoredPosition.y = -150;
    parent.transform.sizeDelta.x = 200;
    parent.transform.sizeDelta.y = 200;
    parent.transform.localScale.x = 0.5;
    parent.transform.localScale.y = 0.5;
    const child = root.create('child', parent);
    child.transform.pivot.x = 0;
    child.transform.pivot.y = 0;
    child.transform.anchorMin.x = child.transform.anchorMax.x = 0;
    child.transform.anchorMin.y = child.transform.anchorMax.y = 0;
    child.transform.anchoredPosition.x = 100;
    child.transform.anchoredPosition.y = 100;
    child.transform.sizeDelta.x = 20;
    child.transform.sizeDelta.y = 20;
    root.update();
    expect(child.transform.contains(55, 55)).toBe(true);
    expect(child.transform.contains(105, 105)).toBe(false);
  });

  it('setParent(worldPositionStays=true) 保持世界位置', () => {
    const renderer = new RecordingUGUIRenderer();
    const root = new UGUIRoot(renderer, { viewport: { width: 200, height: 100 } });
    const a = root.create('a');
    const b = root.create('b');
    a.transform.anchoredPosition.x = 0;
    a.transform.anchoredPosition.y = 0;
    a.transform.sizeDelta.x = 100;
    a.transform.sizeDelta.y = 100;
    b.transform.anchoredPosition.x = 100;
    b.transform.anchoredPosition.y = 0;
    b.transform.sizeDelta.x = 100;
    b.transform.sizeDelta.y = 100;

    const child = root.create('child', a);
    child.transform.anchoredPosition.x = 0;
    child.transform.anchoredPosition.y = 0;
    root.update(0);
    const before = child.transform.getWorldPivot();

    child.setParent(b, true);
    root.update(0);
    const after = child.transform.getWorldPivot();
    expect(after.x).toBeCloseTo(before.x, 5);
    expect(after.y).toBeCloseTo(before.y, 5);
  });

  it('siblingIndex 操作会调整兄弟顺序', () => {
    const renderer = new RecordingUGUIRenderer();
    const root = new UGUIRoot(renderer);
    const parent = root.create('parent');
    const a = root.create('a', parent);
    root.create('b', parent);
    const c = root.create('c', parent);

    expect(a.transform.siblingIndex).toBe(0);
    a.setAsLastSibling();
    expect(parent.children.map((child) => child.name)).toEqual(['b', 'c', 'a']);
    c.setSiblingIndex(0);
    expect(parent.children.map((child) => child.name)).toEqual(['c', 'b', 'a']);
    expect(a.transform.siblingIndex).toBe(2);
  });
});

describe('CanvasScaler', () => {
  it('ScaleWithScreenSize 按对数插值适配', () => {
    const scaler = new CanvasScaler();
    scaler.referenceResolution = { width: 1280, height: 720 };

    scaler.matchWidthOrHeight = 0;
    expect(scaler.updateScaleFactor({ width: 1920, height: 1200 })).toBeCloseTo(1.5, 5);

    scaler.matchWidthOrHeight = 1;
    expect(scaler.updateScaleFactor({ width: 1920, height: 1200 })).toBeCloseTo(1200 / 720, 5);

    scaler.matchWidthOrHeight = 0.5;
    expect(scaler.updateScaleFactor({ width: 1920, height: 1080 })).toBeCloseTo(1.5, 5);
  });

  it('Expand 取较小缩放，保证参考区域全部可见', () => {
    const scaler = new CanvasScaler();
    scaler.referenceResolution = { width: 1280, height: 720 };
    scaler.screenMatchMode = CanvasScreenMatchMode.Expand;

    // 超宽视口（2.0 vs 1.5）：按高缩（1.5），宽方向多出的区域留给内容
    scaler.matchWidthOrHeight = 0.3;
    expect(scaler.updateScaleFactor({ width: 2560, height: 1080 })).toBeCloseTo(1.5, 5);
    // 更「高」的视口（1.25 vs 1.6667）：按宽缩（1.25）
    expect(scaler.updateScaleFactor({ width: 1600, height: 1200 })).toBeCloseTo(1.25, 5);
    // matchWidthOrHeight 在 Expand 下被忽略
    scaler.matchWidthOrHeight = 0.9;
    expect(scaler.updateScaleFactor({ width: 2560, height: 1080 })).toBeCloseTo(1.5, 5);
  });

  it('Shrink 取较大缩放，参考区域铺满屏幕', () => {
    const scaler = new CanvasScaler();
    scaler.referenceResolution = { width: 1280, height: 720 };
    scaler.screenMatchMode = CanvasScreenMatchMode.Shrink;

    // 超宽视口：按宽放大（2.0），高方向溢出被裁
    scaler.matchWidthOrHeight = 0.3;
    expect(scaler.updateScaleFactor({ width: 2560, height: 1080 })).toBeCloseTo(2, 5);
    scaler.matchWidthOrHeight = 0.9;
    expect(scaler.updateScaleFactor({ width: 2560, height: 1080 })).toBeCloseTo(2, 5);
  });

  it('ConstantPixelSize 使用固定系数', () => {
    const scaler = new CanvasScaler();
    scaler.uiScaleMode = CanvasScalerMode.ConstantPixelSize;
    scaler.scaleFactor = 2;
    expect(scaler.updateScaleFactor({ width: 100, height: 100 })).toBe(2);
  });

  it('ConstantPhysicalSize 按设备 DPI 换算物理单位（Centimeters / Points）', () => {
    const scaler = new CanvasScaler();
    scaler.uiScaleMode = CanvasScalerMode.ConstantPhysicalSize;

    // Unity HandleConstantPhysicalSize：
    // scaleFactor = (dpi / unitInches) / (referenceDPI / referencePixelsPerUnit)
    // 默认 referenceDPI=96、referencePixelsPerUnit=100、physicalUnit=Centimeters
    scaler.physicalUnit = CanvasPhysicalUnit.Centimeters;
    expect(scaler.updateScaleFactor({ width: 1920, height: 1080, dpi: 192 })).toBeCloseTo(
      (192 / CanvasPhysicalUnit.Centimeters) / (96 / 100),
      5,
    );

    // Points（1pt = 1/72in）：dpi=144 → 每磅 2 设备像素
    scaler.physicalUnit = CanvasPhysicalUnit.Points;
    expect(scaler.updateScaleFactor({ width: 1920, height: 1080, dpi: 144 })).toBeCloseTo(
      (144 / CanvasPhysicalUnit.Points) / (96 / 100),
      5,
    );
  });

  it('ConstantPhysicalSize：dpi 缺失或为 0 时回落 fallbackScreenDPI', () => {
    const scaler = new CanvasScaler();
    scaler.uiScaleMode = CanvasScalerMode.ConstantPhysicalSize;

    // viewport.dpi 缺省（旧后端未提供）：对齐 Unity Screen.dpi==0 的回落
    expect(scaler.updateScaleFactor({ width: 1920, height: 1080 })).toBeCloseTo(
      (96 / CanvasPhysicalUnit.Centimeters) / (96 / 100),
      5,
    );
    // dpi=0（未知设备）同样回落
    expect(scaler.updateScaleFactor({ width: 1920, height: 1080, dpi: 0 })).toBeCloseTo(
      (96 / CanvasPhysicalUnit.Centimeters) / (96 / 100),
      5,
    );
    // 回落值可配置（对齐 Unity fallbackScreenDPI 语义）
    scaler.fallbackScreenDPI = 326;
    expect(scaler.updateScaleFactor({ width: 1920, height: 1080 })).toBeCloseTo(
      (326 / CanvasPhysicalUnit.Centimeters) / (96 / 100),
      5,
    );
  });

  it('ConstantPhysicalSize：scaleFactor 随 dpi 线性增大（物理尺寸恒定语义）', () => {
    const scaler = new CanvasScaler();
    scaler.uiScaleMode = CanvasScalerMode.ConstantPhysicalSize;

    const low = scaler.updateScaleFactor({ width: 1920, height: 1080, dpi: 96 });
    const high = scaler.updateScaleFactor({ width: 1920, height: 1080, dpi: 192 });
    // dpi 翻倍 → scaleFactor 翻倍：高密度屏上更多设备像素被换算到同一物理尺寸
    expect(high / low).toBeCloseTo(2, 5);
    expect(high).toBeGreaterThan(low);
  });
});

describe('多指输入', () => {
  it('每个 pointerId 独立状态，pointer 跟随主指针', () => {
    const input = new InputState();

    input.pointerPress(10, 10, 0);
    input.pointerPress(20, 20, 1);
    expect(input.activePointers).toContain(0);
    expect(input.activePointers).toContain(1);
    expect(input.pointer.down).toBe(true);
    expect(input.pointer.downX).toBe(10);

    input.pointerRelease(0);
    // 0 抬起后主指针切到仍按下的 1
    expect(input.pointer.downX).toBe(20);
    input.endFrame();

    input.pointerRelease(1);
    input.endFrame();
    expect(input.pointer.down).toBe(false);
    expect(input.activePointers).not.toContain(1);
  });

  it('不带 id 的调用保持旧的单指（鼠标）语义', () => {
    const input = new InputState();
    input.pointerPress(5, 6);
    expect(input.pointer.down).toBe(true);
    expect(input.pointer.downX).toBe(5);
    input.pointerMove(7, 8);
    expect(input.pointer.x).toBe(7);
    input.pointerRelease();
    expect(input.pointer.released).toBe(true);
  });
});

describe('UGUIRoot 渲染协议', () => {
  it('首次 update 全量创建，之后只下发 diff', () => {
    const renderer = new RecordingUGUIRenderer();
    const root = new UGUIRoot(renderer, { viewport: { width: 200, height: 100 } });
    const canvas = root.createCanvas();
    const imageObject = root.create('image', canvas);
    stretch(imageObject);
    const image = imageObject.addComponent(new Image());
    image.sprite = 'res://ui/btn.png';

    root.update(0);
    expect(renderer.created.map((node) => node.type)).toEqual(['canvas', 'image']);
    expect(renderer.created[1].sprite).toBe('res://ui/btn.png');
    expect(renderer.updated).toHaveLength(0);

    image.color = { r: 255, g: 0, b: 0, a: 1 };
    root.update(0);
    expect(renderer.updated).toHaveLength(1);
    expect(renderer.updated[0].changes.color).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(renderer.updated[0].changes.rect).toBeUndefined();

    // 无变化帧不产生任何调用
    root.update(0);
    expect(renderer.updated).toHaveLength(1);
  });

  it('结构变化：新增下发 create，销毁下发 remove（先子后父）', () => {
    const renderer = new RecordingUGUIRenderer();
    const root = new UGUIRoot(renderer);
    const canvas = root.createCanvas();
    root.update(0);
    renderer.clear();

    const child = root.create('child', canvas);
    const grandchild = root.create('grandchild', child);
    root.update(0);
    expect(renderer.created.map((node) => node.id)).toEqual([child.id, grandchild.id]);

    renderer.clear();
    child.destroy();
    root.update(0);
    expect(renderer.removed).toEqual([grandchild.id, child.id]);
  });

  it('注入 ITextMeasurer：Text 测量只发生在 TS 侧', () => {
    const renderer = new RecordingUGUIRenderer();
    const root = new UGUIRoot(renderer, {
      textMeasurer: {
        measure: (text, options) => ({ width: text.length * options.fontSize, height: options.fontSize * 1.5 }),
      },
    });
    const canvas = root.createCanvas();
    const textObject = root.create('label', canvas);
    const label = textObject.addComponent(new Text());
    label.text = 'abc';

    root.update(0);
    expect(label.preferredWidth).toBe(3 * label.fontSize);
    expect(label.preferredHeight).toBeCloseTo(label.fontSize * 1.5, 5);
  });

  it('setViewport 透传 dpi，ConstantPhysicalSize 用真实设备 DPI 而非兜底值', () => {
    const renderer = new RecordingUGUIRenderer();
    const root = new UGUIRoot(renderer);
    const canvas = root.createCanvas();
    const scaler = canvas.addComponent(new CanvasScaler());
    scaler.uiScaleMode = CanvasScalerMode.ConstantPhysicalSize;
    scaler.physicalUnit = CanvasPhysicalUnit.Centimeters;

    // 未传 dpi：回落 fallbackScreenDPI=96
    root.setViewport(1280, 720);
    root.update(0);
    expect(scaler.currentScaleFactor).toBeCloseTo(96 / 2.54 / 0.96, 4);

    // 传入 dpi=192：走真实值
    root.setViewport(1280, 720, 192);
    root.update(0);
    expect(scaler.currentScaleFactor).toBeCloseTo(192 / 2.54 / 0.96, 4);

    // 非法 dpi：回落兜底
    root.setViewport(1280, 720, 0);
    root.update(0);
    expect(scaler.currentScaleFactor).toBeCloseTo(96 / 2.54 / 0.96, 4);
  });
});

describe('EventSystem 多指事件', () => {
  function createButton(
    root: UGUIRoot,
    parent: UGUIObject,
    name: string,
    x: number,
    width: number,
    clicks: number[],
  ): { object: UGUIObject; button: Button } {
    const object = root.create(name, parent);
    const t = object.transform;
    t.anchorMin.x = 0;
    t.anchorMin.y = 0;
    t.anchorMax.x = 0;
    t.anchorMax.y = 0;
    t.pivot.x = 0;
    t.pivot.y = 0;
    t.anchoredPosition.x = x;
    t.anchoredPosition.y = 50;
    t.sizeDelta.x = width;
    t.sizeDelta.y = 100;

    object.addComponent(new Image());
    const button = object.addComponent(new Button());
    button.onClick.addListener(() => clicks.push(1));
    return { object, button };
  }

  it('两根手指各自完成 Down/Up/Click，互不干扰', () => {
    const renderer = new RecordingUGUIRenderer();
    const input = new InputState();
    const root = new UGUIRoot(renderer, { viewport: { width: 200, height: 200 }, input });
    const canvas = root.createCanvas();

    const leftClicks: number[] = [];
    const rightClicks: number[] = [];
    const left = createButton(root, canvas, 'left', 0, 100, leftClicks);
    const right = createButton(root, canvas, 'right', 100, 100, rightClicks);

    // 两指同时按下
    input.pointerPress(50, 100, 0);
    input.pointerPress(150, 100, 1);
    root.update(0);
    expect(left.button.state).toBe('pressed');
    expect(right.button.state).toBe('pressed');
    input.endFrame();

    // 抬起其中一根，另一根仍保持按下
    input.pointerRelease(0);
    root.update(0);
    input.endFrame();
    expect(leftClicks).toHaveLength(1);
    expect(right.button.state).toBe('pressed');

    input.pointerRelease(1);
    root.update(0);
    input.endFrame();
    expect(rightClicks).toHaveLength(1);
  });

  it('命中按渲染顺序取最上层 Graphic', () => {
    const renderer = new RecordingUGUIRenderer();
    const root = new UGUIRoot(renderer, { viewport: { width: 200, height: 200 } });
    const canvas = root.createCanvas();
    const bottom = root.create('bottom', canvas);
    stretch(bottom);
    bottom.addComponent(new Image());
    const top = root.create('top', canvas);
    stretch(top);
    top.addComponent(new Image());

    root.update(0);

    const raycaster = canvas.getComponent(GraphicRaycaster);
    expect(raycaster).not.toBeNull();
    const hit = raycaster!.raycast({ x: 100, y: 100 })[0];
    expect(hit.element).toBe(top);
  });

  it('按下移出再抬起不触发 Click（Unity 语义）', () => {
    const renderer = new RecordingUGUIRenderer();
    const input = new InputState();
    const root = new UGUIRoot(renderer, { viewport: { width: 200, height: 200 }, input });
    const canvas = root.createCanvas();

    const clicks: number[] = [];
    const button = createButton(root, canvas, 'btn', 0, 100, clicks);

    input.pointerPress(50, 100, 0);
    root.update(0);
    input.endFrame();

    input.pointerMove(150, 100, 0);
    root.update(0);
    input.endFrame();

    input.pointerRelease(0);
    root.update(0);
    input.endFrame();

    expect(clicks).toHaveLength(0);
    expect(button.button.state).not.toBe('pressed');
  });
});
