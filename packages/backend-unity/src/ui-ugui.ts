import type {
  IUGUIRenderer,
  UGUICanvasState,
  UGUIEffectParams,
  UGUIImageFillMethod,
  UGUIImageFillOrigin,
  UGUIImageType,
  UGUIPropertyDiff,
  UGUIRenderNode,
} from '@haots/core';
import type { PuertsBridge } from './bridge';

/** 渲染模式 → Unity Canvas.renderMode 枚举序号（Overlay / Camera / WorldSpace） */
const CANVAS_MODE_INDEX: Record<string, number> = {
  Overlay: 0,
  ScreenSpaceCamera: 1,
  WorldSpace: 2,
};

/**
 * UGUI 复刻的 Unity 渲染器。
 *
 * core 已经算好最终 rect / 颜色 / 文本，这里只做「数值 → UnityEngine.UI」：
 * Canvas 为 ScreenSpaceOverlay，子节点不挂任何 LayoutGroup，
 * 坐标直接用 core 的世界 rect（Overlay 左上原点，y 向下）。
 */
export class UnityUGUIRenderer implements IUGUIRenderer {
  private readonly nodes = new Map<number, UGUIRenderNode>();
  /** ScreenSpaceCamera 模式的渲染相机（引擎实体 id），由 setCanvasCamera 注入 */
  private canvasCameraEntityId: number | null = null;
  /** 已下发给 C# 的最近一次「画布单位 → 屏幕像素」系数（面板缩放） */
  private lastScreenScale: number | null = null;

  constructor(private readonly bridge: PuertsBridge) {}

  /**
   * 面板缩放 = 屏幕像素 / 面板像素（UGUIGetScreenWidth 是屏幕像素，
   * GetScreenWidth 是面板像素）。core 侧的视口/指针/画布统一是面板像素口径
   * （见 engine.ts 的 UGUIRoot 装配注释），而 C# 的 Screen Space Canvas 需要
   * 「画布单位 × scaleFactor = 屏幕像素」，所以下发时补乘该系数。
   * 面板未就绪时两值相等，系数退化为 1。
   */
  private panelToScreenScale(): number {
    const panelWidth = this.bridge.GetScreenWidth();
    return panelWidth > 1 ? this.bridge.UGUIGetScreenWidth() / panelWidth : 1;
  }

  /**
   * ScreenSpaceCamera 画布的渲染相机（引擎实体 id，即 addComponent(Camera) 的实体）。
   * 与 three 端 ThreeUGUIRenderer.setWorldCamera 对称；注入后对所有
   * ScreenSpaceCamera 画布生效（WorldSpace 的指针命中仍由应用侧 EventSystem 接线）。
   */
  setCanvasCamera(entityId: number): void {
    this.canvasCameraEntityId = entityId;
  }

  createNode(node: UGUIRenderNode): void {
    if (this.nodes.has(node.id)) return;

    this.bridge.UGUICreateNode(node.id, node.parentId, node.type, node.active);
    this.nodes.set(node.id, node);
    this.applyAll(node);
  }

  moveNode(id: number, parentId: number, siblingIndex: number): void {
    const node = this.nodes.get(id);
    if (!node) return;
    node.parentId = parentId;
    this.bridge.UGUIMoveNode(id, parentId, siblingIndex);
  }

  updateNode(id: number, changes: UGUIPropertyDiff): void {
    const node = this.nodes.get(id);
    if (!node) return;

    const merged: UGUIRenderNode = {
      ...node,
      ...clean(changes),
    };

    if (changes.active !== undefined) this.bridge.UGUISetActive(id, changes.active);
    if (changes.graphicVisible !== undefined) this.bridge.UGUISetGraphicVisible(id, changes.graphicVisible);
    // renderOrder 不下发：它是多画布排序后的全局序号，兄弟内相对顺序在稳定排序下
    // 永远不变（Unity 端由创建序/UGUIMoveNode 维护，跨画布叠放由 canvas sortingOrder 处理）；
    // 若把全局序号塞给 UGUISetOrder（SetSiblingIndex）反而会打乱兄弟顺序。
    if (changes.canvas) this.applyCanvas(id, changes.canvas);
    // rect / pivot 都走 UGUISetRect：pivot 决定 localScale 的缩放中心，
    // 必须与 rect 同步摆放（C# 端 anchoredPosition 按 pivot 反推）
    if (changes.rect || changes.pivot) {
      this.bridge.UGUISetRect(
        id,
        merged.rect.x,
        merged.rect.y,
        merged.rect.width,
        merged.rect.height,
        merged.pivot?.x ?? 0.5,
        merged.pivot?.y ?? 0.5,
      );
    }
    if (changes.scale) {
      this.bridge.UGUISetScale(id, changes.scale.x, changes.scale.y);
    }
    if (changes.color) {
      this.bridge.UGUISetColor(
        id,
        changes.color.r / 255,
        changes.color.g / 255,
        changes.color.b / 255,
        changes.color.a,
      );
    }
    if (changes.sprite !== undefined) this.bridge.UGUISetSprite(id, changes.sprite ?? '');
    if (changes.material !== undefined) this.bridge.UGUISetMaterial(id, changes.material ?? '');
    if (changes.texture !== undefined) this.bridge.UGUISetTexture(id, changes.texture ?? '');
    if (changes.mesh !== undefined && merged.type === 'mesh') {
      this.applyMesh(id, merged);
    }
    if (changes.uvRect) {
      this.bridge.UGUISetUVRect(id, changes.uvRect.x, changes.uvRect.y, changes.uvRect.width, changes.uvRect.height);
    }
    if (
      changes.imageType !== undefined ||
      changes.preserveAspect !== undefined ||
      changes.spriteBorder !== undefined ||
      changes.fillMethod !== undefined ||
      changes.fillOrigin !== undefined ||
      changes.fillAmount !== undefined
    ) {
      this.applyImage(merged);
      // 九宫格边框参与 Sprite.Create，参数变化后要用最新边框重建贴图
      if (changes.spriteBorder !== undefined && merged.sprite) {
        this.bridge.UGUISetSprite(id, merged.sprite);
      }
    }
    if (
      changes.text !== undefined ||
      changes.fontSize !== undefined ||
      changes.alignment !== undefined ||
      changes.font !== undefined ||
      changes.fontStyle !== undefined ||
      changes.supportRichText !== undefined ||
      changes.horizontalOverflow !== undefined ||
      changes.verticalOverflow !== undefined
    ) {
      this.bridge.UGUISetText(id, merged.text ?? '', merged.fontSize ?? 28, merged.alignment ?? 'MiddleCenter');
      this.applyTextOverflow(id, merged);
      this.applyTextStyle(id, merged);
      // 字号/字体变化会影响 SDF 描边宽度，必须跟着重下发
      this.applyTextOutline(id, merged);
    }
    if (changes.textOutline !== undefined) {
      this.applyTextOutline(id, merged);
    }
    if (changes.effects !== undefined) {
      this.bridge.UGUISetEffects(id, flattenEffects(changes.effects));
    }
    if (changes.clipRect !== undefined) {
      const rect = changes.clipRect;
      this.bridge.UGUISetClipRect(id, rect?.x ?? 0, rect?.y ?? 0, rect?.width ?? 0, rect?.height ?? 0, rect != null);
    }

    this.nodes.set(id, merged);
  }

  removeNode(id: number): void {
    if (!this.nodes.has(id)) return;
    this.nodes.delete(id);
    this.bridge.UGUIRemoveNode(id);
  }

  flush(): void {
    // 分辨率 / 面板缩放变化时，core 端画布数值（面板像素口径）不变、不会产生
    // diff，但 C# 需要的「画布单位 → 屏幕像素」系数变了，这里检测并补发。
    const scale = this.panelToScreenScale();
    if (this.lastScreenScale !== null && scale === this.lastScreenScale) return;
    const changed = this.lastScreenScale !== null;
    this.lastScreenScale = scale;
    if (!changed) return;
    for (const [id, node] of this.nodes) {
      if (node.canvas) this.applyCanvas(id, node.canvas);
    }
  }

  clear(): void {
    this.nodes.clear();
    this.bridge.UGUIClear();
  }

  dispose(): void {
    this.clear();
  }

  /** 自定义 UI Mesh 下发给 C# HaoTSMeshGraphic */
  private applyMesh(id: number, node: UGUIRenderNode): void {
    const mesh = node.mesh;
    if (!mesh) {
      this.bridge.UGUISetMesh?.(id, [], [], [], [], false);
      return;
    }
    this.bridge.UGUISetMesh?.(
      id,
      mesh.positions,
      mesh.uvs ?? [],
      mesh.colors ?? [],
      mesh.indices,
      mesh.coordinateSpace === 'normalized',
    );
  }

  /** Image 绘制参数下发（类型/填充/九宫格边框），C# 侧落到 Image 与特效副本 */
  private applyImage(node: UGUIRenderNode): void {
    const border = node.spriteBorder ?? { left: 0, top: 0, right: 0, bottom: 0 };
    const method = node.fillMethod ?? 'Horizontal';
    this.bridge.UGUISetImage(
      node.id,
      IMAGE_TYPE_INDEX[node.imageType ?? 'Simple'],
      FILL_METHOD_INDEX[method],
      fillOriginIndex(method, node.fillOrigin ?? 'Left'),
      node.fillAmount ?? 1,
      node.preserveAspect ?? false,
      border.left,
      border.top,
      border.right,
      border.bottom,
    );
  }

  /** 字体样式下发：字体族 / FontStyle / 富文本开关（枚举序号与 Unity FontStyle 一致） */
  private applyTextStyle(id: number, node: UGUIRenderNode): void {
    this.bridge.UGUISetTextStyle(
      id,
      node.font ?? '',
      FONT_STYLE_INDEX[node.fontStyle ?? 'Normal'],
      node.supportRichText ?? true,
    );
  }

  /**
   * 溢出模式下发：水平 0=Wrap/1=Overflow，垂直 0=Truncate/1=Overflow
   * （与 Unity HorizontalWrapMode / VerticalWrapMode 一一对应）。
   */
  private applyTextOverflow(id: number, node: UGUIRenderNode): void {
    this.bridge.UGUISetTextOverflow(
      id,
      node.horizontalOverflow === 'Overflow' ? 1 : 0,
      node.verticalOverflow === 'Overflow' ? 1 : 0,
    );
  }

  /**
   * 文本描边下发：宽度 0 / 无描边时恢复字体资产默认材质。
   * C# 侧按 (字体资产, 量化宽度, 字号, 颜色) 缓存 SDF 材质模板，不会每节点新建。
   */
  private applyTextOutline(id: number, node: UGUIRenderNode): void {
    const outline = node.textOutline ?? null;
    if (!outline || outline.width <= 0) {
      this.bridge.UGUISetTextOutline(id, 0, 0, 0, 0, 0);
      return;
    }
    this.bridge.UGUISetTextOutline(
      id,
      outline.width,
      outline.color.r / 255,
      outline.color.g / 255,
      outline.color.b / 255,
      outline.color.a,
    );
  }

  /** Canvas 状态：模式/排序/缩放/相机距离 + WorldSpace 的 3D 摆放 */
  private applyCanvas(id: number, canvas: UGUICanvasState): void {
    const screenScale = this.panelToScreenScale();
    this.lastScreenScale = screenScale;
    // WorldSpace 不补面板缩放：它是 3D 物体，尺寸语义由 UGUISetCanvasWorld 决定；
    // Screen Space（Overlay/Camera）需要「画布单位 × 系数 = 屏幕像素」。
    this.bridge.UGUISetCanvas(
      id,
      CANVAS_MODE_INDEX[canvas.renderMode] ?? 0,
      canvas.sortOrder,
      canvas.renderMode === 'WorldSpace' ? canvas.scaleFactor : canvas.scaleFactor * screenScale,
      canvas.planeDistance ?? 100,
      canvas.overrideSorting ?? false,
    );
    if (canvas.renderMode === 'WorldSpace' && canvas.world) {
      this.bridge.UGUISetCanvasWorld(
        id,
        canvas.world.position.x,
        canvas.world.position.y,
        canvas.world.position.z,
        canvas.world.rotation.x,
        canvas.world.rotation.y,
        canvas.world.rotation.z,
        canvas.world.size.width,
        canvas.world.size.height,
      );
    }
    // ScreenSpaceCamera：把应用侧相机实体赋给 Canvas.worldCamera（未注入时 Unity 用 Camera.main 兜底）
    if (canvas.renderMode === 'ScreenSpaceCamera' && this.canvasCameraEntityId !== null) {
      this.bridge.UGUISetCanvasCamera(id, this.canvasCameraEntityId);
    }
  }

  private applyAll(node: UGUIRenderNode): void {
    if (node.canvas) this.applyCanvas(node.id, node.canvas);
    // renderOrder 不下发（见 updateNode 注释）：创建序即兄弟序
    this.bridge.UGUISetGraphicVisible(node.id, node.graphicVisible !== false);
    if (node.type !== 'canvas' && node.rect) {
      this.bridge.UGUISetRect(
        node.id,
        node.rect.x,
        node.rect.y,
        node.rect.width,
        node.rect.height,
        node.pivot?.x ?? 0.5,
        node.pivot?.y ?? 0.5,
      );
    }
    // localScale：创建时对齐一次（core 默认 (1,1)，与 Unity 初始值一致，无副作用）
    this.bridge.UGUISetScale(node.id, node.scale?.x ?? 1, node.scale?.y ?? 1);
    if (node.color) {
      this.bridge.UGUISetColor(
        node.id,
        node.color.r / 255,
        node.color.g / 255,
        node.color.b / 255,
        node.color.a,
      );
    }
    // 先下发 Image 参数（九宫格边框要参与 Sprite.Create），再设置贴图
    if (node.type === 'image') this.applyImage(node);
    if (node.type === 'image' && node.sprite !== undefined) {
      this.bridge.UGUISetSprite(node.id, node.sprite ?? '');
    }
    if (node.type === 'rawImage') {
      this.bridge.UGUISetTexture(node.id, node.texture ?? '');
      const uv = node.uvRect ?? { x: 0, y: 0, width: 1, height: 1 };
      this.bridge.UGUISetUVRect(node.id, uv.x, uv.y, uv.width, uv.height);
    }
    if (node.type === 'mesh') {
      if (node.sprite) this.bridge.UGUISetSprite(node.id, node.sprite);
      else if (node.texture) this.bridge.UGUISetTexture(node.id, node.texture);
      this.applyMesh(node.id, node);
    }
    // 材质预设（Graphic 基类级，Image/RawImage/Text 通用；空 = 恢复默认）
    if (node.material) this.bridge.UGUISetMaterial(node.id, node.material);
    if (node.type === 'text') {
      this.bridge.UGUISetText(node.id, node.text ?? '', node.fontSize ?? 28, node.alignment ?? 'MiddleCenter');
      this.applyTextOverflow(node.id, node);
      this.applyTextStyle(node.id, node);
      this.applyTextOutline(node.id, node);
    }
    if (node.effects !== undefined) {
      this.bridge.UGUISetEffects(node.id, flattenEffects(node.effects));
    }
    const clip = node.clipRect ?? null;
    this.bridge.UGUISetClipRect(node.id, clip?.x ?? 0, clip?.y ?? 0, clip?.width ?? 0, clip?.height ?? 0, clip != null);
  }
}

/** 与 Unity Image.Type 枚举顺序一致 */
const IMAGE_TYPE_INDEX: Record<UGUIImageType, number> = {
  Simple: 0,
  Sliced: 1,
  Tiled: 2,
  Filled: 3,
};

/** 与 Unity Image.FillMethod 枚举顺序一致（Horizontal/Vertical/Radial360 = 0/1/2） */
const FILL_METHOD_INDEX: Record<UGUIImageFillMethod, number> = {
  Horizontal: 0,
  Vertical: 1,
  Radial360: 2,
};

/**
 * fillOrigin 枚举序号：Horizontal/Vertical 是 0/1（Left|Bottom=0，Right|Top=1）；
 * Radial360 用 Unity 自己的四向序号（Bottom=0 Right=1 Top=2 Left=3）。
 */
function fillOriginIndex(method: UGUIImageFillMethod, origin: UGUIImageFillOrigin): number {
  if (method === 'Radial360') return { Bottom: 0, Right: 1, Top: 2, Left: 3 }[origin];
  return origin === 'Right' || origin === 'Top' ? 1 : 0;
}

/** 与 Unity FontStyle 枚举顺序一致（Normal/Bold/Italic/BoldAndItalic） */
const FONT_STYLE_INDEX: Record<string, number> = {
  Normal: 0,
  Bold: 1,
  Italic: 2,
  BoldAndItalic: 3,
};

/** effects 摊平成 [x0,y0,r,g,b,a, x1,y1,...] 传给 C#（float[] 跨语言最省事） */
function flattenEffects(effects: UGUIEffectParams[]): number[] {
  const data: number[] = [];
  for (const effect of effects) {
    data.push(
      effect.x,
      effect.y,
      effect.color.r / 255,
      effect.color.g / 255,
      effect.color.b / 255,
      effect.color.a,
    );
  }
  return data;
}

/** 去掉 diff 里值为 undefined 的字段，避免把已有值覆盖掉 */
function clean(changes: UGUIPropertyDiff): Partial<UGUIRenderNode> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(changes)) {
    if (value !== undefined) result[key] = value;
  }
  return result as Partial<UGUIRenderNode>;
}
