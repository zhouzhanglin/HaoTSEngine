import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { UGUIRenderNode } from '@haots/core';
import { ThreeUGUIRenderer } from '../src/ugui';

/** 渲染器只需要 domElement 尺寸；渲染调用本身用不到真实 WebGL */
function fakeRenderer(): THREE.WebGLRenderer {
  return {
    domElement: { clientWidth: 640, clientHeight: 360 },
    render: () => {},
    clearDepth: () => {},
    localClippingEnabled: false,
    autoClear: true,
  } as unknown as THREE.WebGLRenderer;
}

/** 图集需要一个 2D canvas：给个够用的假上下文（本文件不涉及文本光栅内容） */
function installFakeCanvas(): void {
  const context = {
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    lineJoin: 'round',
    lineCap: 'round',
    textBaseline: 'alphabetic',
    measureText: (text: string) => ({ width: text.length * 10 }),
    fillText: () => {},
    strokeText: () => {},
    fillRect: () => {},
    clearRect: () => {},
    drawImage: () => {},
    setTransform: () => {},
    scale: () => {},
    translate: () => {},
    save: () => {},
    restore: () => {},
  };
  vi.stubGlobal('document', {
    createElement: (tag: string) => ({ tag, width: 0, height: 0, getContext: () => context }),
  });
  vi.stubGlobal('window', { location: { href: 'http://localhost/', origin: 'http://localhost' } });
}

function canvasNode(): UGUIRenderNode {
  return {
    id: 1,
    parentId: -1,
    type: 'canvas',
    rect: { x: 0, y: 0, width: 640, height: 360 },
    active: true,
    renderOrder: 0,
    canvas: { renderMode: 'Overlay', scaleFactor: 1, sortOrder: 0 },
  };
}

function imageNode(id: number, order: number, x: number): UGUIRenderNode {
  return {
    id,
    parentId: 1,
    type: 'image',
    rect: { x, y: 20, width: 100, height: 50 },
    active: true,
    renderOrder: order,
    color: { r: 255, g: 0, b: 0, a: 1 },
    sprite: null,
  };
}

describe('合批重建粒度', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('颜色变化只重烘批次几何，不重建分段（批次实例复用）', () => {
    installFakeCanvas();
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    renderer.createNode(imageNode(2, 1, 10));
    renderer.createNode(imageNode(3, 2, 120));
    renderer.render();

    // 两个相邻同材质图片合成一批
    expect(renderer['batches'].size).toBe(1);
    const before = [...renderer['batches'].values()][0];
    const oldGeometry = before.geometry;

    renderer.updateNode(2, { color: { r: 0, g: 255, b: 0, a: 1 } });
    renderer.render();

    const batch = [...renderer['batches'].values()][0];
    // 同一个 BatchRecord（分段没变），几何重新合并过（顶点色更新）
    expect(batch).toBe(before);
    expect(batch.geometry).not.toBe(oldGeometry);
    const colors = batch.geometry.getAttribute('color') as THREE.BufferAttribute;
    expect(colors.getY(0)).toBeCloseTo(1, 2); // 第一个成员是绿色（linear g≈1）
  });

  it('裁剪矩形平移（同一裁剪源）不换材质', () => {
    installFakeCanvas();
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    renderer.createNode({
      ...imageNode(2, 1, 10),
      clipRect: { x: 0, y: 0, width: 300, height: 200 },
      clipKey: '7',
    });
    renderer.render();

    const material = renderer['records'].get(2)!.material!;
    expect(material.clippingPlanes).not.toBeNull();

    // 滚动：矩形平移，但裁剪来源不变
    renderer.updateNode(2, {
      clipRect: { x: 0, y: 40, width: 300, height: 200 },
      clipKey: '7',
    });
    renderer.render();

    const record = renderer['records'].get(2)!;
    expect(record.material).toBe(material);
    expect(material.clippingPlanes?.[0]?.constant).not.toBeNull();
  });
});

describe('不可见 UI 剔除（Mask / RectMask2D 外不提交）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const clip = { x: 0, y: 0, width: 300, height: 200 };

  it('滚出遮罩的节点不提交，滚回后恢复', () => {
    installFakeCanvas();
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    renderer.createNode({
      ...imageNode(2, 1, 10),
      rect: { x: 10, y: 300, width: 100, height: 50 }, // 完全在遮罩下方
      clipRect: clip,
      clipKey: '7',
    });
    renderer.render();
    expect(renderer['records'].get(2)!.mesh!.visible).toBe(false);

    renderer.updateNode(2, { rect: { x: 10, y: 40, width: 100, height: 50 } });
    renderer.render();
    expect(renderer['records'].get(2)!.mesh!.visible).toBe(true);
  });

  it('贴着遮罩边缘的节点有冗余（cullMargin），不会被误剔', () => {
    installFakeCanvas();
    // 分开两个渲染器，避免两个图片被合进同一批次（合批成员的 mesh 本来就是隐藏的）
    const near = new ThreeUGUIRenderer(fakeRenderer());
    near.createNode(canvasNode());
    // 遮罩下边界 200，y=260 已出遮罩但在 cullMargin(96) 之内
    near.createNode({
      ...imageNode(2, 1, 10),
      rect: { x: 10, y: 260, width: 100, height: 50 },
      clipRect: clip,
      clipKey: '7',
    });
    near.render();
    expect(near['records'].get(2)!.mesh!.visible).toBe(true);

    const far = new ThreeUGUIRenderer(fakeRenderer());
    far.createNode(canvasNode());
    far.createNode({
      ...imageNode(2, 1, 10),
      rect: { x: 10, y: 1000, width: 100, height: 50 },
      clipRect: clip,
      clipKey: '7',
    });
    far.render();
    expect(far['records'].get(2)!.mesh!.visible).toBe(false);
  });

  it('尺寸为 0（布局未就绪）的节点不剔除', () => {
    installFakeCanvas();
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    renderer.createNode({
      ...imageNode(2, 1, 10),
      rect: { x: 0, y: 900, width: 0, height: 0 },
      clipRect: clip,
      clipKey: '7',
    });
    renderer.render();
    expect(renderer['records'].get(2)!.mesh!.visible).toBe(true);
  });

  it('没有遮罩的节点即使远离屏幕也不剔除（固定 header / HUD 场景）', () => {
    installFakeCanvas();
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    // y=5000 完全在屏幕外，但没有 Mask：不做剔除（避免固定 header 压在边界外被误杀）
    renderer.createNode({ ...imageNode(2, 1, 10), rect: { x: 10, y: 5000, width: 100, height: 50 } });
    renderer.render();
    expect(renderer['records'].get(2)!.mesh!.visible).toBe(true);
  });
});

describe('文本图集分页', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('一页放不下时自动开新页，最多 3 页后回落独立纹理', () => {
    installFakeCanvas();
    // 把单页缩到 64²，方便在单测里填满
    const renderer = new ThreeUGUIRenderer(fakeRenderer(), { textAtlasSize: 64 });

    const first = renderer['allocateTextSlot'](60, 60);
    const second = renderer['allocateTextSlot'](60, 60);
    const third = renderer['allocateTextSlot'](60, 60);

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(third).not.toBeNull();
    expect(second!.page).not.toBe(first!.page);
    expect(third!.page).not.toBe(second!.page);
    expect(renderer['textAtlasPages'].length).toBe(3);
    // 已到页数上限：调用方会回落独立纹理
    expect(renderer['allocateTextSlot'](60, 60)).toBeNull();
  });

  it('超过单页尺寸的文本直接回落独立纹理', () => {
    installFakeCanvas();
    const renderer = new ThreeUGUIRenderer(fakeRenderer(), { textAtlasSize: 64 });
    expect(renderer['allocateTextSlot'](128, 32)).toBeNull();
  });
});

describe('拆批次后成员恢复显示', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('disposeBatch 后成员 mesh 重新可见（否则会一直隐到下次分段）', () => {
    installFakeCanvas();
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    renderer.createNode(imageNode(2, 1, 10));
    renderer.createNode(imageNode(3, 2, 120));
    renderer.render();

    const batch = [...renderer['batches'].values()][0];
    expect(batch).toBeDefined();
    // 合批期间成员 mesh 刻意隐藏
    expect(renderer['records'].get(2)!.mesh!.visible).toBe(false);

    renderer['disposeBatch'](batch);

    expect(renderer['records'].get(2)!.batch).toBeNull();
    expect(renderer['records'].get(2)!.mesh!.visible).toBe(true);
    expect(renderer['records'].get(3)!.mesh!.visible).toBe(true);
  });
});

describe('按画布分区（Unity 的 per-Canvas 语义）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function buildTwoCanvases(): ThreeUGUIRenderer {
    installFakeCanvas();
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    // 画布 A（id 1，sortOrder 0）
    renderer.createNode(canvasNode());
    renderer.createNode(imageNode(2, 1, 10));
    renderer.createNode(imageNode(3, 2, 60));
    // 画布 B（id 4，sortOrder 10，模拟 HUD）
    renderer.createNode({
      ...canvasNode(),
      id: 4,
      renderOrder: 10,
      canvas: { renderMode: 'Overlay', scaleFactor: 1, sortOrder: 10 },
    });
    renderer.createNode({ ...imageNode(5, 11, 10), parentId: 4 });
    renderer.createNode({ ...imageNode(6, 12, 60), parentId: 4 });
    renderer.render();
    return renderer;
  }

  it('只改 A 画布时，B 画布的批次不重烘', () => {
    const renderer = buildTwoCanvases();
    expect(renderer['batches'].size).toBe(2);

    const before = new Map<number, unknown>();
    for (const batch of renderer['batches'].values()) before.set(batch.canvasRootId, batch.geometry);

    // 只动画布 A 里的一个节点
    renderer.updateNode(2, { rect: { x: 10, y: 30, width: 100, height: 50 } });
    renderer.render();

    for (const batch of renderer['batches'].values()) {
      const prev = before.get(batch.canvasRootId);
      if (batch.canvasRootId === 1) {
        // A 画布：位置变了 → 批次几何重烘（对象引用换了）
        expect(batch.geometry).not.toBe(prev);
      } else {
        // B 画布：完全静止 → 连哈希都没算，几何对象原样复用
        expect(batch.geometry).toBe(prev);
      }
    }
  });

  it('全量变化（节点增删）仍会整树重算', () => {
    const renderer = buildTwoCanvases();
    const before = new Map<number, unknown>();
    for (const batch of renderer['batches'].values()) before.set(batch.canvasRootId, batch.geometry);

    // 新增节点 = 结构变化 → 整树重算 + 全部批次重烘
    renderer.createNode({ ...imageNode(7, 3, 10), parentId: 1 });
    renderer.render();

    const after = [...renderer['batches'].values()].map((batch) => batch.geometry);
    expect(after.length).toBeGreaterThan(0);
    // 画布 B 的批次也被重建（结构变化语义）
    const bBatch = [...renderer['batches'].values()].find((batch) => batch.canvasRootId === 4);
    if (bBatch) expect(bBatch.geometry).not.toBe(before.get(4));
  });
});

describe('RawImage uvRect 取样区域', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function rawImageNode(uvRect: { x: number; y: number; width: number; height: number }): UGUIRenderNode {
    return {
      id: 2,
      parentId: 1,
      type: 'rawImage',
      rect: { x: 0, y: 0, width: 100, height: 100 },
      active: true,
      renderOrder: 1,
      color: { r: 255, g: 255, b: 255, a: 1 },
      texture: 'res://icons.png',
      uvRect,
    } as UGUIRenderNode;
  }

  async function flush(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('未入图集时 uvRect 直接映射到 0..1', async () => {
    installFakeCanvas();
    // 跨域 src → 不会被打进图集（走独立纹理）
    const texture = new THREE.Texture({
      width: 64,
      height: 64,
      src: 'http://cdn.example.com/icons.png',
    } as unknown as HTMLImageElement);
    const renderer = new ThreeUGUIRenderer(fakeRenderer(), { loadTexture: async () => texture });
    renderer.createNode(canvasNode());
    renderer.createNode(rawImageNode({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 }));
    await flush();
    renderer.render();

    const uv = renderer['records'].get(2)!.geometry!.getAttribute('uv') as THREE.BufferAttribute;
    expect(uv.getX(0)).toBeCloseTo(0.5, 3); // 左上 u
    expect(uv.getY(0)).toBeCloseTo(1, 3); // 左上 v
    expect(uv.getX(3)).toBeCloseTo(1, 3); // 右下 u
    expect(uv.getY(3)).toBeCloseTo(0.5, 3); // 右下 v
  });

  it('入图集后 uvRect 映射进图集槽位（不是图集整页）', async () => {
    installFakeCanvas();
    const texture = new THREE.Texture({
      width: 64,
      height: 64,
      src: 'http://localhost/icons.png',
    } as unknown as HTMLImageElement);
    const renderer = new ThreeUGUIRenderer(fakeRenderer(), { loadTexture: async () => texture });
    renderer.createNode(canvasNode());
    renderer.createNode(rawImageNode({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 }));
    await flush();
    renderer.render();

    const record = renderer['records'].get(2)!;
    const win = record.uvWindow!;
    expect(win).not.toBeNull();
    const uv = record.geometry!.getAttribute('uv') as THREE.BufferAttribute;
    const spanU = win.u1 - win.u0;
    const spanV = win.v1 - win.v0;
    expect(uv.getX(0)).toBeCloseTo(win.u0 + spanU * 0.5, 3);
    expect(uv.getY(0)).toBeCloseTo(win.v1, 3);
    expect(uv.getX(3)).toBeCloseTo(win.u1, 3);
    expect(uv.getY(3)).toBeCloseTo(win.v0 + spanV * 0.5, 3);
  });
});

describe('画布 pass 缓存', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('静止帧复用缓存，结构变化才重建', () => {
    installFakeCanvas();
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    renderer.createNode(imageNode(2, 1, 10));
    renderer.render();

    const built = renderer['canvasPassRebuilds'] as number;
    expect(built).toBe(1);

    renderer.render();
    renderer.render();
    expect(renderer['canvasPassRebuilds']).toBe(built); // 没有重建

    renderer.createNode(imageNode(3, 2, 60));
    renderer.render();
    expect(renderer['canvasPassRebuilds']).toBe(built + 1);
  });

  it('sortOrder 变化后 pass 顺序跟着更新', () => {
    installFakeCanvas();
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode()); // id 1, sortOrder 0
    renderer.createNode({
      ...canvasNode(),
      id: 4,
      canvas: { renderMode: 'Overlay', scaleFactor: 1, sortOrder: 10 },
    });
    renderer.render();

    const order = (): number[] =>
      (renderer['rootCanvasPasses']() as Array<{ root: { id: number } | null }>).map(
        (pass) => pass.root?.id ?? -1,
      );
    expect(order()).toEqual([1, 4]);

    renderer.updateNode(4, { canvas: { renderMode: 'Overlay', scaleFactor: 1, sortOrder: -5 } });
    renderer.render();
    expect(order()).toEqual([4, 1]);
  });
});

describe('UGUI rotation rendering', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('applies pivot rotation and updates batches when rotation changes', () => {
    installFakeCanvas();
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    renderer.createNode({ ...imageNode(2, 1, 10), pivot: { x: 0, y: 0 }, rotation: 90, scale: { x: 2, y: 1 } });
    renderer.createNode(imageNode(3, 2, 120));
    renderer.render();
    const record = renderer['records'].get(2)!;
    expect(record.object.rotation.z).toBeCloseTo(-Math.PI / 2);
    expect(record.object.position.x).toBeCloseTo(-335);
    expect(record.object.position.y).toBeCloseTo(60);
    renderer.updateNode(2, { rotation: 0 });
    renderer.render();
    expect(record.object.rotation.z).toBeCloseTo(0);
    expect(renderer['batches'].size).toBeGreaterThan(0);
  });

  it('clips against rotated and mirrored mask edges', () => {
    installFakeCanvas();
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode(canvasNode());
    renderer.createNode({
      ...imageNode(2, 1, 10), clipRect: { x: 0, y: 0, width: 20, height: 20 }, clipKey: '9',
      clipQuads: [[{ x: 10, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 20 }, { x: 20, y: 10 }]],
    });
    renderer.render();
    const planes = renderer['records'].get(2)!.clipPlanes!;
    expect(planes).toHaveLength(4);
    expect(planes.every(p => p.distanceToPoint(new THREE.Vector3(10, -10, 0)) >= 0)).toBe(true);
    expect(planes.some(p => p.distanceToPoint(new THREE.Vector3(0, 0, 0)) < 0)).toBe(true);
  });
});
