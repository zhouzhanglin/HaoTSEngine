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
import { encodeFloats, encodeInt32 } from './geometry';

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
  /** 逻辑父子索引：Unity 侧节点平铺挂在 Canvas 下，父级缩放变化时靠它把缩放与缩放中心级联给子树 */
  private readonly childrenByParent = new Map<number, Set<number>>();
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

  private linkParent(id: number, parentId: number): void {
    let set = this.childrenByParent.get(parentId);
    if (!set) {
      set = new Set<number>();
      this.childrenByParent.set(parentId, set);
    }
    set.add(id);
  }

  private unlinkParent(id: number, parentId: number): void {
    const set = this.childrenByParent.get(parentId);
    if (!set) return;
    set.delete(id);
    if (set.size === 0) this.childrenByParent.delete(parentId);
  }

  /**
   * 合成祖先链上的 localScale 与缩放中心（到 Canvas 为止，Canvas 自身由原生 Transform 缩放）。
   * Unity 端节点平铺挂在 Canvas 下，合成后与 Web 端父子嵌套缩放完全一致。
   */
  private computeEffectiveTransform(node: UGUIRenderNode): {
    x: number;
    y: number;
    width: number;
    height: number;
    pivotX: number;
    pivotY: number;
    scaleX: number;
    scaleY: number;
  } {
    const pivotX = node.pivot?.x ?? 0.5;
    const pivotY = node.pivot?.y ?? 0.5;
    const width = node.rect?.width ?? 0;
    const height = node.rect?.height ?? 0;
    let scaleX = node.scale?.x ?? 1;
    let scaleY = node.scale?.y ?? 1;

    if (node.type === 'canvas') {
      return { x: 0, y: 0, width, height, pivotX, pivotY, scaleX, scaleY };
    }

    let worldPivotX = (node.rect?.x ?? 0) + pivotX * width;
    let worldPivotY = (node.rect?.y ?? 0) + pivotY * height;

    let parentId = node.parentId;
    while (parentId >= 0) {
      const parent = this.nodes.get(parentId);
      if (!parent || parent.type === 'canvas') break;
      const aScaleX = parent.scale?.x ?? 1;
      const aScaleY = parent.scale?.y ?? 1;
      if (aScaleX !== 1 || aScaleY !== 1) {
        const aPivotX = (parent.rect?.x ?? 0) + (parent.pivot?.x ?? 0.5) * (parent.rect?.width ?? 0);
        const aPivotY = (parent.rect?.y ?? 0) + (parent.pivot?.y ?? 0.5) * (parent.rect?.height ?? 0);
        worldPivotX = aPivotX + (worldPivotX - aPivotX) * aScaleX;
        worldPivotY = aPivotY + (worldPivotY - aPivotY) * aScaleY;
        scaleX *= aScaleX;
        scaleY *= aScaleY;
      }
      parentId = parent.parentId;
    }

    return {
      x: worldPivotX - pivotX * width,
      y: worldPivotY - pivotY * height,
      width,
      height,
      pivotX,
      pivotY,
      scaleX,
      scaleY,
    };
  }

  private pushEffectiveTransform(node: UGUIRenderNode, pushRect: boolean, pushScale: boolean): void {
    const eff = this.computeEffectiveTransform(node);
    if (pushRect && node.type !== 'canvas' && node.rect) {
      this.bridge.UGUISetRect(node.id, eff.x, eff.y, eff.width, eff.height, eff.pivotX, eff.pivotY);
    }
    if (pushScale) {
      this.bridge.UGUISetScale(node.id, eff.scaleX, eff.scaleY);
    }
  }

  private propagateDescendantsTransform(parentId: number): void {
    const children = this.childrenByParent.get(parentId);
    if (!children || children.size === 0) return;
    for (const childId of children) {
      const child = this.nodes.get(childId);
      if (!child || child.type === 'canvas') continue;
      this.pushEffectiveTransform(child, true, true);
      this.propagateDescendantsTransform(childId);
    }
  }

  createNode(node: UGUIRenderNode): void {
    if (this.nodes.has(node.id)) return;

    this.bridge.UGUICreateNode(node.id, node.parentId, node.type, node.active);
    this.nodes.set(node.id, node);
    this.linkParent(node.id, node.parentId);
    this.applyAll(node);
  }

  moveNode(id: number, parentId: number, siblingIndex: number): void {
    const node = this.nodes.get(id);
    if (!node) return;
    const prevParentId = node.parentId;
    if (prevParentId !== parentId) {
      this.unlinkParent(id, prevParentId);
      node.parentId = parentId;
      this.linkParent(id, parentId);
    }
    this.bridge.UGUIMoveNode(id, parentId, siblingIndex);
    if (prevParentId !== parentId && node.type !== 'canvas') {
      this.pushEffectiveTransform(node, true, true);
      this.propagateDescendantsTransform(id);
    }
  }

  updateNode(id: number, changes: UGUIPropertyDiff): void {
    const node = this.nodes.get(id);
    if (!node) return;

    const merged: UGUIRenderNode = {
      ...node,
      ...clean(changes),
    };
    this.nodes.set(id, merged);

    if (changes.active !== undefined) this.bridge.UGUISetActive(id, changes.active);
    if (changes.graphicVisible !== undefined) this.bridge.UGUISetGraphicVisible(id, changes.graphicVisible);
    // renderOrder 不下发：它是多画布排序后的全局序号，兄弟内相对顺序在稳定排序下
    // 永远不变（Unity 端由创建序/UGUIMoveNode 维护，跨画布叠放由 canvas sortingOrder 处理）；
    // 若把全局序号塞给 UGUISetOrder（SetSiblingIndex）反而会打乱兄弟顺序。
    if (changes.canvas) this.applyCanvas(id, changes.canvas);
    // rect / pivot / scale 统一经祖先缩放合成下发，保证弹窗等父级缩放时子节点同步围绕父 pivot 缩放
    const rectChanged = Boolean(changes.rect || changes.pivot);
    const scaleChanged = Boolean(changes.scale);
    if (rectChanged || scaleChanged) {
      this.pushEffectiveTransform(merged, rectChanged, scaleChanged);
      const hasNonUnitScale =
        (merged.scale?.x ?? 1) !== 1 ||
        (merged.scale?.y ?? 1) !== 1 ||
        (node.scale?.x ?? 1) !== 1 ||
        (node.scale?.y ?? 1) !== 1;
      if (merged.type !== 'canvas' && (scaleChanged || (rectChanged && hasNonUnitScale))) {
        this.propagateDescendantsTransform(id);
      }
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
  }

  removeNode(id: number): void {
    const node = this.nodes.get(id);
    if (!node) return;
    this.unlinkParent(id, node.parentId);
    this.childrenByParent.delete(id);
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
    this.childrenByParent.clear();
    this.bridge.UGUIClear();
  }

  dispose(): void {
    this.clear();
  }

  /** 自定义 UI Mesh 下发给 C# HaoTSMeshGraphic（Base64 二进制缓冲，空串清空旧网格） */
  private applyMesh(id: number, node: UGUIRenderNode): void {
    const mesh = node.mesh;
    if (!mesh || mesh.positions.length === 0 || mesh.indices.length === 0) {
      this.bridge.UGUISetMesh?.(id, '', '', '', '', false);
      return;
    }
    this.bridge.UGUISetMesh?.(
      id,
      encodeFloats(mesh.positions),
      mesh.uvs && mesh.uvs.length > 0 ? encodeFloats(mesh.uvs) : '',
      mesh.colors && mesh.colors.length > 0 ? encodeFloats(mesh.colors) : '',
      encodeInt32(mesh.indices),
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
    this.pushEffectiveTransform(node, true, true);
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
