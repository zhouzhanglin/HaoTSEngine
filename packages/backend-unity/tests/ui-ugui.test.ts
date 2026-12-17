import { describe, expect, it, vi } from 'vitest';
import { UnityUGUIRenderer } from '../src/ui-ugui';
import type { PuertsBridge } from '../src/bridge';
import type { UGUIRenderNode } from '@haots/core';

function createFakeBridge() {
  return {
    // 面板/屏幕尺寸：返回 0 让 UnityUGUIRenderer 的面板缩放退化为 1（画布系数原样下发）
    GetScreenWidth: vi.fn(() => 0),
    GetScreenHeight: vi.fn(() => 0),
    UGUIGetScreenWidth: vi.fn(() => 0),
    UGUIGetScreenHeight: vi.fn(() => 0),
    UGUICreateNode: vi.fn(),
    UGUIMoveNode: vi.fn(),
    UGUISetRect: vi.fn(),
    UGUISetScale: vi.fn(),
    UGUISetColor: vi.fn(),
    UGUISetSprite: vi.fn(),
    UGUISetTexture: vi.fn(),
    UGUISetUVRect: vi.fn(),
    UGUISetImage: vi.fn(),
    UGUISetMaterial: vi.fn(),
    UGUISetMesh: vi.fn(),
    UGUISetText: vi.fn(),
    UGUISetTextStyle: vi.fn(),
    UGUISetTextOverflow: vi.fn(),
    UGUISetTextOutline: vi.fn(),
    UGUISetCanvas: vi.fn(),
    UGUISetCanvasWorld: vi.fn(),
    UGUISetCanvasCamera: vi.fn(),
    UGUISetOrder: vi.fn(),
    UGUISetActive: vi.fn(),
    UGUISetGraphicVisible: vi.fn(),
    UGUISetEffects: vi.fn(),
    UGUISetClipRect: vi.fn(),
    UGUIRemoveNode: vi.fn(),
    UGUIClear: vi.fn(),
  } as unknown as PuertsBridge;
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

function imageNode(): UGUIRenderNode {
  return {
    id: 2,
    parentId: 1,
    type: 'image',
    rect: { x: 10, y: 20, width: 100, height: 50 },
    active: true,
    renderOrder: 1,
    color: { r: 255, g: 0, b: 0, a: 1 },
    sprite: 'res://ui/btn.png',
  };
}

describe('UnityUGUIRenderer', () => {
  it('createNode 全量下发：Canvas / rect / 颜色 / sprite / 顺序', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);

    renderer.createNode(canvasNode());
    renderer.createNode(imageNode());

    expect(bridge.UGUICreateNode).toHaveBeenNthCalledWith(1, 1, -1, 'canvas', true);
    expect(bridge.UGUICreateNode).toHaveBeenNthCalledWith(2, 2, 1, 'image', true);
    // Overlay(0) + sortOrder 0 + scaleFactor 1 + planeDistance 100 + overrideSorting false
    expect(bridge.UGUISetCanvas).toHaveBeenCalledWith(1, 0, 0, 1, 100, false);
    // rect 带 pivot（0..1，y 向下）：localScale 的缩放中心
    expect(bridge.UGUISetRect).toHaveBeenCalledWith(2, 10, 20, 100, 50, 0.5, 0.5);
    // 创建时对齐 localScale（core 默认 (1,1)）
    expect(bridge.UGUISetScale).toHaveBeenCalledWith(2, 1, 1);
    expect(bridge.UGUISetColor).toHaveBeenCalledWith(2, 1, 0, 0, 1);
    expect(bridge.UGUISetSprite).toHaveBeenCalledWith(2, 'res://ui/btn.png');
    // Simple + 无边框 + 填满
    expect(bridge.UGUISetImage).toHaveBeenCalledWith(2, 0, 0, 0, 1, false, 0, 0, 0, 0);
    // 兄弟内顺序由创建序维护，renderOrder（全局序号）不下发
    expect(bridge.UGUISetOrder).not.toHaveBeenCalled();
    // Mask.showMaskGraphic 缺省可见
    expect(bridge.UGUISetGraphicVisible).toHaveBeenCalledWith(2, true);
  });

  it('rawImage 节点下发 texture 与 uvRect', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);
    renderer.createNode({
      ...imageNode(),
      type: 'rawImage',
      sprite: undefined,
      texture: 'res://tex/logo.png',
      uvRect: { x: 0.5, y: 0, width: 0.5, height: 1 },
    });

    expect(bridge.UGUISetTexture).toHaveBeenCalledWith(2, 'res://tex/logo.png');
    expect(bridge.UGUISetUVRect).toHaveBeenCalledWith(2, 0.5, 0, 0.5, 1);
    expect(bridge.UGUISetSprite).not.toHaveBeenCalled();
    expect(bridge.UGUISetImage).not.toHaveBeenCalled();

    renderer.updateNode(2, { texture: null, uvRect: { x: 0, y: 0, width: 1, height: 1 } });
    expect(bridge.UGUISetTexture).toHaveBeenLastCalledWith(2, '');
    expect(bridge.UGUISetUVRect).toHaveBeenLastCalledWith(2, 0, 0, 1, 1);
  });

  it('mesh 节点下发 UGUISetMesh 与贴图', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);
    renderer.createNode({
      ...imageNode(),
      id: 3,
      type: 'mesh',
      sprite: 'res://ui/hex.png',
      mesh: {
        positions: [0, 0, 1, 0, 0.5, 1],
        indices: [0, 1, 2],
        uvs: [0, 1, 1, 1, 0.5, 0],
        colors: [1, 1, 1, 1, 1, 0, 0, 1, 0, 0, 1, 0.5],
        coordinateSpace: 'normalized',
        version: 2,
      },
    });

    expect(bridge.UGUICreateNode).toHaveBeenCalledWith(3, 1, 'mesh', true);
    expect(bridge.UGUISetSprite).toHaveBeenCalledWith(3, 'res://ui/hex.png');
    expect(bridge.UGUISetMesh).toHaveBeenCalledWith(
      3,
      'AAAAAAAAAAAAAIA/AAAAAAAAAD8AAIA/',
      'AAAAAAAAgD8AAIA/AACAPwAAAD8AAAAA',
      'AACAPwAAgD8AAIA/AACAPwAAgD8AAAAAAAAAAAAAgD8AAAAAAAAAAAAAgD8AAAA/',
      'AAAAAAEAAAACAAAA',
      true,
    );

    renderer.updateNode(3, {
      mesh: {
        positions: [10, 20, 30, 40, 50, 60],
        indices: [0, 1, 2],
        coordinateSpace: 'pixel',
        version: 3,
      },
    });
    expect(bridge.UGUISetMesh).toHaveBeenLastCalledWith(
      3,
      'AAAgQQAAoEEAAPBBAAAgQgAASEIAAHBC',
      '',
      '',
      'AAAAAAEAAAACAAAA',
      false,
    );
  });

  it('材质预设名下发与清除', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);
    renderer.createNode({ ...imageNode(), material: 'Additive' });
    expect(bridge.UGUISetMaterial).toHaveBeenCalledWith(2, 'Additive');

    renderer.updateNode(2, { material: null });
    expect(bridge.UGUISetMaterial).toHaveBeenLastCalledWith(2, '');
  });

  it('ScreenSpaceCamera 画布下发 UGUISetCanvasCamera（注入后生效，Overlay 不发）', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);
    renderer.setCanvasCamera(7);

    renderer.createNode({
      ...imageNode(),
      id: 10,
      type: 'canvas',
      parentId: -1,
      canvas: { renderMode: 'ScreenSpaceCamera', scaleFactor: 1, sortOrder: 0, planeDistance: 100 },
    });
    expect(bridge.UGUISetCanvasCamera).toHaveBeenCalledWith(10, 7);

    renderer.updateNode(10, { canvas: { renderMode: 'Overlay', scaleFactor: 1, sortOrder: 0 } });
    expect(bridge.UGUISetCanvasCamera).toHaveBeenCalledTimes(1);

    // 未注入相机：ScreenSpaceCamera 也不下发
    const plain = new UnityUGUIRenderer(createFakeBridge());
    plain.createNode({
      ...imageNode(),
      id: 11,
      type: 'canvas',
      parentId: -1,
      canvas: { renderMode: 'ScreenSpaceCamera', scaleFactor: 1, sortOrder: 0, planeDistance: 100 },
    });
    expect(plain['bridge'].UGUISetCanvasCamera).not.toHaveBeenCalled();
  });

  it('Radial360 填充下发：FillMethod=2，origin 用 Unity 四向序号', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);

    renderer.createNode({ ...imageNode(), imageType: 'Filled', fillMethod: 'Radial360', fillOrigin: 'Left', fillAmount: 0.3 });
    expect(bridge.UGUISetImage).toHaveBeenCalledWith(2, 3, 2, 3, 0.3, false, 0, 0, 0, 0);

    renderer.updateNode(2, { fillOrigin: 'Bottom' });
    expect(bridge.UGUISetImage).toHaveBeenLastCalledWith(2, 3, 2, 0, 0.3, false, 0, 0, 0, 0);

    // 横向填充仍是 0/1 序号
    renderer.updateNode(2, { fillMethod: 'Horizontal', fillOrigin: 'Right' });
    expect(bridge.UGUISetImage).toHaveBeenLastCalledWith(2, 3, 0, 1, 0.3, false, 0, 0, 0, 0);
  });

  it('文本字体样式下发（font/FontStyle/富文本开关）', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);

    renderer.createNode({
      ...imageNode(),
      type: 'text',
      text: '<b>hi</b>',
      font: 'Microsoft YaHei',
      fontStyle: 'BoldAndItalic',
      supportRichText: true,
    });
    // FontStyle 枚举序号：BoldAndItalic = 3
    expect(bridge.UGUISetTextStyle).toHaveBeenCalledWith(2, 'Microsoft YaHei', 3, true);
    // 默认 Wrap + Truncate（对齐 Unity Text 原生默认）
    expect(bridge.UGUISetTextOverflow).toHaveBeenCalledWith(2, 0, 0);

    renderer.updateNode(2, { font: '', fontStyle: 'Normal', supportRichText: false });
    expect(bridge.UGUISetTextStyle).toHaveBeenLastCalledWith(2, '', 0, false);

    renderer.updateNode(2, { horizontalOverflow: 'Overflow', verticalOverflow: 'Overflow' });
    expect(bridge.UGUISetTextOverflow).toHaveBeenLastCalledWith(2, 1, 1);
  });

  it('文本描边下发：rgba 归一化，0 = 关闭（走 SDF 材质通道）', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);

    renderer.createNode({
      ...imageNode(),
      type: 'text',
      text: 'hi',
      textOutline: { width: 1.5, color: { r: 0, g: 0, b: 0, a: 0.8 } },
    });
    expect(bridge.UGUISetTextOutline).toHaveBeenCalledWith(2, 1.5, 0, 0, 0, 0.8);

    // 只改描边也要重下发（不重建节点）
    renderer.updateNode(2, { textOutline: { width: 2, color: { r: 255, g: 0, b: 0, a: 1 } } });
    expect(bridge.UGUISetTextOutline).toHaveBeenLastCalledWith(2, 2, 1, 0, 0, 1);

    // 取消描边
    renderer.updateNode(2, { textOutline: null });
    expect(bridge.UGUISetTextOutline).toHaveBeenLastCalledWith(2, 0, 0, 0, 0, 0);
  });

  it('Canvas 模式与 WorldSpace 摆放下发', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);

    renderer.createNode({
      ...canvasNode(),
      canvas: { renderMode: 'ScreenSpaceCamera', scaleFactor: 1, sortOrder: 2, planeDistance: 200 },
    });
    expect(bridge.UGUISetCanvas).toHaveBeenCalledWith(1, 1, 2, 1, 200, false);

    renderer.createNode({
      ...canvasNode(),
      id: 3,
      canvas: {
        renderMode: 'WorldSpace',
        scaleFactor: 1,
        sortOrder: 0,
        world: { position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 90, z: 0 }, size: { width: 4, height: 2 } },
      },
    });
    expect(bridge.UGUISetCanvas).toHaveBeenLastCalledWith(3, 2, 0, 1, 100, false);
    expect(bridge.UGUISetCanvasWorld).toHaveBeenCalledWith(3, 1, 2, 3, 0, 90, 0, 4, 2);
  });

  it('Image 模式/填充/边框变化逐项下发', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);
    renderer.createNode(canvasNode());
    renderer.createNode(imageNode());
    vi.mocked(bridge.UGUISetImage).mockClear();
    vi.mocked(bridge.UGUISetSprite).mockClear();

    renderer.updateNode(2, {
      imageType: 'Sliced',
      spriteBorder: { left: 4, top: 6, right: 8, bottom: 10 },
    });
    // 边框顺序 left/top/right/bottom；边框参与 Sprite.Create，需要重建贴图
    expect(bridge.UGUISetImage).toHaveBeenCalledWith(2, 1, 0, 0, 1, false, 4, 6, 8, 10);
    expect(bridge.UGUISetSprite).toHaveBeenCalledWith(2, 'res://ui/btn.png');

    renderer.updateNode(2, { imageType: 'Filled', fillMethod: 'Vertical', fillOrigin: 'Bottom', fillAmount: 0.3 });
    expect(bridge.UGUISetImage).toHaveBeenLastCalledWith(2, 3, 1, 0, 0.3, false, 4, 6, 8, 10);
  });

  it('updateNode 只转发变化字段，text 局部变化会补全整份参数', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);
    renderer.createNode({
      ...imageNode(),
      type: 'text',
      sprite: undefined,
      text: 'abc',
      fontSize: 28,
      alignment: 'MiddleLeft',
    });
    vi.mocked(bridge.UGUISetText).mockClear();
    vi.mocked(bridge.UGUISetRect).mockClear();
    vi.mocked(bridge.UGUISetColor).mockClear();

    renderer.updateNode(2, { fontSize: 32 });
    expect(bridge.UGUISetText).toHaveBeenCalledWith(2, 'abc', 32, 'MiddleLeft');
    expect(bridge.UGUISetRect).not.toHaveBeenCalled();
    expect(bridge.UGUISetColor).not.toHaveBeenCalled();

    renderer.updateNode(2, { active: false, renderOrder: 5 });
    expect(bridge.UGUISetActive).toHaveBeenCalledWith(2, false);
    // 全局 renderOrder 与兄弟索引不同域，不下发（见 updateNode 注释）
    expect(bridge.UGUISetOrder).not.toHaveBeenCalled();
  });

  it('clipRect 下发与清除', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);

    renderer.createNode({ ...imageNode(), clipRect: { x: 10, y: 20, width: 100, height: 50 } });
    expect(bridge.UGUISetClipRect).toHaveBeenCalledWith(2, 10, 20, 100, 50, true);

    // 无裁剪节点也要显式关闭，避免残留
    renderer.createNode(canvasNode());
    expect(bridge.UGUISetClipRect).toHaveBeenCalledWith(1, 0, 0, 0, 0, false);

    vi.mocked(bridge.UGUISetClipRect).mockClear();
    renderer.updateNode(2, { clipRect: null });
    expect(bridge.UGUISetClipRect).toHaveBeenCalledWith(2, 0, 0, 0, 0, false);
  });

  it('move/remove/clear 桥接调用', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);
    renderer.createNode(canvasNode());
    renderer.createNode(imageNode());

    renderer.moveNode(2, 1, 0);
    expect(bridge.UGUIMoveNode).toHaveBeenCalledWith(2, 1, 0);

    renderer.removeNode(2);
    expect(bridge.UGUIRemoveNode).toHaveBeenCalledWith(2);

    renderer.clear();
    expect(bridge.UGUIClear).toHaveBeenCalled();
  });

  it('localScale diff 下发 UGUISetScale；pivot 变化重发 UGUISetRect', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);
    renderer.createNode(canvasNode());
    renderer.createNode(imageNode());
    vi.mocked(bridge.UGUISetRect).mockClear();
    vi.mocked(bridge.UGUISetScale).mockClear();

    // 得分/连击脉冲、按压回弹走 localScale（两端同一条曲线）
    renderer.updateNode(2, { scale: { x: 1.2, y: 1.2 } });
    expect(bridge.UGUISetScale).toHaveBeenCalledWith(2, 1.2, 1.2);
    expect(bridge.UGUISetRect).not.toHaveBeenCalled();

    // pivot 是缩放中心：变化时 rect 要按新 pivot 重新摆放
    renderer.updateNode(2, { pivot: { x: 0, y: 0.5 } });
    expect(bridge.UGUISetRect).toHaveBeenCalledWith(2, 10, 20, 100, 50, 0, 0.5);
    expect(bridge.UGUISetScale).toHaveBeenCalledTimes(1);
  });

  it('父节点 localScale 变化时，逻辑子节点同步合成缩放与围绕父 pivot 的位置', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);
    renderer.createNode(canvasNode());
    // 弹窗底板：中心 (540, 960)，尺寸 600×400，pivot (0.5, 0.5)
    renderer.createNode({
      ...imageNode(),
      id: 2,
      parentId: 1,
      rect: { x: 240, y: 760, width: 600, height: 400 },
      pivot: { x: 0.5, y: 0.5 },
      scale: { x: 1, y: 1 },
    });
    // 弹窗内按钮：中心 (540, 1160)（在底板中心下方 200px），尺寸 300×100
    renderer.createNode({
      ...imageNode(),
      id: 3,
      parentId: 2,
      rect: { x: 390, y: 1110, width: 300, height: 100 },
      pivot: { x: 0.5, y: 0.5 },
      scale: { x: 1, y: 1 },
    });
    vi.mocked(bridge.UGUISetRect).mockClear();
    vi.mocked(bridge.UGUISetScale).mockClear();

    renderer.updateNode(2, { scale: { x: 0.5, y: 0.5 } });

    expect(bridge.UGUISetScale).toHaveBeenCalledWith(2, 0.5, 0.5);
    // 子按钮中心应缩到 960 + 200 * 0.5 = 1060 → top-left y = 1060 - 50 = 1010
    expect(bridge.UGUISetRect).toHaveBeenCalledWith(3, 390, 1010, 300, 100, 0.5, 0.5);
    expect(bridge.UGUISetScale).toHaveBeenCalledWith(3, 0.5, 0.5);
  });

  it('MeshGraphic 通过 Base64 二进制协议下发，空网格传空串清空', () => {
    const bridge = createFakeBridge();
    const renderer = new UnityUGUIRenderer(bridge);
    renderer.createNode(canvasNode());
    renderer.createNode({
      ...imageNode(),
      id: 4,
      parentId: 1,
      type: 'mesh',
      mesh: {
        positions: [0, 0, 100, 0, 50, 100],
        indices: [0, 1, 2],
        coordinateSpace: 'pixel',
        version: 1,
      },
    });

    const firstCall = vi.mocked(bridge.UGUISetMesh).mock.calls[0];
    expect(firstCall[0]).toBe(4);
    expect(typeof firstCall[1]).toBe('string');
    expect((firstCall[1] as string).length).toBeGreaterThan(0);
    expect(typeof firstCall[4]).toBe('string');
    expect((firstCall[4] as string).length).toBeGreaterThan(0);
    expect(firstCall[5]).toBe(false);

    vi.mocked(bridge.UGUISetMesh).mockClear();
    renderer.updateNode(4, { mesh: { positions: [], indices: [], coordinateSpace: 'pixel', version: 2 } });
    expect(bridge.UGUISetMesh).toHaveBeenCalledWith(4, '', '', '', '', false);
  });
});
