import type { IAssetManager } from '../assets';
import type { EngineTime } from '../lifecycle';
import type { IInput, IViewport } from '../input';
import type { RGBA } from '../tween/interpolate';
import { Canvas, CanvasScaler } from './canvas';
import { CanvasGroup } from './canvas-group';
import { EventSystem } from './event-system';
import { isEffectProvider } from './effects';
import { FallbackTextMeasurer, Graphic, Image, MeshGraphic, RawImage, Text, type ITextMeasurer } from './graphic';
import { collectLayoutRoots, LayoutRebuilder } from './layout';
import { intersectRect, Mask, RectMask2D } from './mask';
import {
  buildUGUIFromConfig,
  loadUGUIPrefab,
  type UGUILoadPrefabOptions,
  type UGUINodeSpec,
  type UGUIPrefabDoc,
  type UGUIPrefabInstance,
} from './prefab';
import { UGUIObject } from './object';
import { GraphicRaycaster } from './raycaster';
import {
  type IUGUIRenderer,
  type UGUICanvasState,
  type UGUIEffectParams,
  type UGUIMeshData,
  type UGUIPropertyDiff,
  type UGUIRect,
  type UGUIRenderNode,
  type UGUIRenderNodeType,
  type UGUITextOutline,
} from './types';

export interface UGUIRootOptions {
  viewport?: Partial<IViewport>;
  /** 提供后 EventSystem 自动驱动多指事件流 */
  input?: IInput;
  /** three 端注入 canvas measureText 实现；缺省用粗略兜底 */
  textMeasurer?: ITextMeasurer;
}

interface KnownNode {
  parentId: number;
  siblingIndex: number;
  node: UGUIRenderNode;
  /** 双缓冲的另一份快照：每帧原地改写，避免上千次对象分配 */
  spare: UGUIRenderNode;
}

/**
 * UGUIRoot：UI 树管理器 + 帧驱动器。
 *
 * 每帧顺序：
 *   1. CanvasScaler 刷新 scaleFactor
 *   2. 自顶向下解析全部 RectTransform
 *   3. 注入 TextMeasurer
 *   4. LayoutRebuilder 处理全部布局树（每轴先测量后应用，改写后即时重解析子树）
 *   5. EventSystem 派发多指事件（用最终 rect 做命中）
 *   6. 组件 update（Selectable 颜色渐变等）
 *   7. 结构同步（新增/移除/移动）+ 属性 diff 下发
 *
 * 渲染后端只消费 createNode/moveNode/updateNode/removeNode，
 * 不做任何布局或状态机计算。
 */
/** 每帧一次算好的节点上下文（见 `buildContexts`） */
interface NodeContext {
  active: boolean;
  clipRect: UGUIRect | null;
  clipQuads: Array<Array<{ x: number; y: number }>> | null;
  clipKey: string | null;
  groupAlpha: number;
  hiddenGraphic: boolean;
  graphic: Graphic | null;
  image: Image | null;
  rawImage: RawImage | null;
  text: Text | null;
  mesh: MeshGraphic | null;
  canvas: Canvas | null;
  type: UGUIRenderNodeType;
}

export class UGUIRoot {

  private readonly renderer: IUGUIRenderer;
  private readonly objects = new Set<UGUIObject>();
  private readonly known = new Map<number, KnownNode>();
  private readonly viewport: IViewport;
  private readonly inputState: IInput | null;
  /** Selectable.select() 等外部入口需要直接访问 */
  readonly eventSystem: EventSystem;
  private readonly textMeasurer: ITextMeasurer;

  /** 输入实例（Dropdown 等组件的自定义输入逻辑用；未注入时为 null） */
  get input(): IInput | null {
    return this.inputState;
  }

  constructor(renderer: IUGUIRenderer, options: UGUIRootOptions = {}) {
    this.renderer = renderer;
    this.viewport = {
      width: options.viewport?.width ?? 1280,
      height: options.viewport?.height ?? 720,
      dpi: options.viewport?.dpi,
    };
    this.inputState = options.input ?? null;
    this.eventSystem = new EventSystem(this);
    this.textMeasurer = options.textMeasurer ?? new FallbackTextMeasurer();
  }

  /** 创建 UI 元素并注册进树（parent=null 时为根级元素） */
  create(name: string, parent: UGUIObject | null = null): UGUIObject {
    const object = new UGUIObject(name, this);
    object.setParent(parent);
    return object;
  }

  /** 便捷方法：创建根级 Overlay Canvas（含 GraphicRaycaster） */
  createCanvas(name = 'Canvas'): UGUIObject {
    const canvasObject = this.create(name);
    canvasObject.addComponent(new Canvas());
    canvasObject.addComponent(new GraphicRaycaster());
    return canvasObject;
  }

  /** 根据 JSON 配置（UGUIPrefabDoc / UGUINodeSpec）实例化一棵 UGUI 界面树 */
  instantiate(
    config: UGUIPrefabDoc | UGUINodeSpec,
    parent: UGUIObject | null = null,
  ): UGUIPrefabInstance {
    return buildUGUIFromConfig(this, config, parent);
  }

  /**
   * 优先从 `res://...` 界面配置文件（`.ugui.json`）加载并实例化 UGUI 界面。
   * 推荐所有游戏界面先生成配置文件，再通过此方法加载并绑定逻辑。
   */
  loadPrefab(
    assets: IAssetManager,
    path: string,
    options?: UGUILoadPrefabOptions,
  ): Promise<UGUIPrefabInstance> {
    return loadUGUIPrefab(this, assets, path, options);
  }

  setViewport(width: number, height: number, dpi?: number): void {
    this.viewport.width = width;
    this.viewport.height = height;
    if (dpi !== undefined && Number.isFinite(dpi) && dpi > 0) {
      this.viewport.dpi = dpi;
    } else {
      delete this.viewport.dpi;
    }
  }

  getViewport(): IViewport {
    return { ...this.viewport };
  }

  /** 根级 Canvas 元素（Overlay 画布，EventSystem 命中测试用） */
  getCanvasObjects(): UGUIObject[] {
    const canvases: UGUIObject[] = [];
    for (const object of this.objects) {
      if (object.transform.parent || object.isDestroyed) continue;
      if (object.getComponent(Canvas)) canvases.push(object);
    }
    return canvases;
  }

  /** 当前渲染后端是否提供逐画布 WorldSpace 3D 射线命中能力 */
  get hasWorldCanvasHitTester(): boolean {
    return typeof this.renderer.hitTestWorldCanvas === 'function';
  }

  /** 将 UI 视口屏幕坐标投射到指定 WorldSpace 根画布 */
  hitTestWorldCanvas(
    canvasNodeId: number,
    viewportX: number,
    viewportY: number,
    allowOutside = false,
  ): { x: number; y: number; distance: number } | null {
    return this.renderer.hitTestWorldCanvas?.(canvasNodeId, viewportX, viewportY, allowOutside) ?? null;
  }

  /** 当前存活元素数（诊断/单测用） */
  get objectCount(): number {
    return this.objects.size;
  }

  /** 每帧驱动（EngineTime 或秒数） */
  update(time: EngineTime | number = 0): void {
    const dt = typeof time === 'number' ? time : time.dt;

    this.updateCanvasScale();

    const order: UGUIObject[] = [];
    this.resolveAll(order);

    for (const object of order) {
      for (const component of object.components) {
        if (component instanceof Text) {
          component.setMeasurer(this.textMeasurer);
          // 不在布局树里的 Text 也要自测（BestFit / 换行高度），
          // 布局树内的会在 LayoutRebuilder 里按两遍时序重算
          component.calculateLayoutInputHorizontal();
          component.calculateLayoutInputVertical();
        }
      }
    }

    // 布局树两遍处理（测量 → 应用），改写后子树即时重解析，事件/渲染拿最终 rect
    const layoutRoots = collectLayoutRoots(this.objects);
    if (layoutRoots.length > 0) {
      LayoutRebuilder.processLayoutTrees(layoutRoots, this.viewport);
    }

    if (this.inputState) this.eventSystem.update(this.inputState);

    for (const object of order) {
      if (!object.activeInHierarchy) continue;
      for (const component of object.components) {
        if (component.enabled) component.update(dt);
      }
    }

    // 事件与组件逻辑（ScrollRect 拖动/惯性等）会改写 rect，
    // 重新解析一遍保证本帧渲染与命中都用最新数值，不滞后一帧
    const finalOrder: UGUIObject[] = [];
    this.resolveAll(finalOrder);

    this.sync(finalOrder);
    this.renderer.flush?.();
  }

  /** 清空整棵 UI 树（保留 root 实例与 viewport 配置） */
  unmount(): void {
    for (const object of [...this.objects]) {
      object.destroy();
    }
    this.objects.clear();
    this.known.clear();
    this.renderer.clear();
  }

  dispose(): void {
    this.unmount();
    this.renderer.dispose();
  }

  // ---------------------------------------------------------------- 内部：注册

  /** UGUIObject 构造时调用 */
  register(object: UGUIObject): void {
    this.objects.add(object);
  }

  /** 把已存在的子树补注册（外部 new 的对象挂到注册父级下时） */
  registerSubtree(object: UGUIObject): void {
    if (!this.objects.has(object)) this.objects.add(object);
    for (const child of object.transform.children) {
      this.registerSubtree(child);
    }
  }

  /** 元素销毁时调用 */
  forget(object: UGUIObject): void {
    this.objects.delete(object);
  }

  // ---------------------------------------------------------------- 布局与同步

  private rootObjects(): UGUIObject[] {
    const roots: UGUIObject[] = [];
    for (const object of this.objects) {
      if (object.transform.parent || object.isDestroyed) continue;
      roots.push(object);
    }
    // Canvas.sortOrder 决定根级画布顺序；普通根元素保持创建顺序
    roots.sort((a, b) => {
      const orderA = a.getComponent(Canvas)?.sortOrder ?? 0;
      const orderB = b.getComponent(Canvas)?.sortOrder ?? 0;
      return orderA - orderB;
    });
    return roots;
  }

  private updateCanvasScale(): void {
    for (const canvasObject of this.getCanvasObjects()) {
      const canvas = canvasObject.getComponent(Canvas);
      if (!canvas) continue;
      const scaler = canvasObject.getComponent(CanvasScaler);
      canvas.scaleFactor = scaler ? scaler.updateScaleFactor(this.viewport) : 1;
    }
  }

  /** 自顶向下解析全部 RectTransform（order 收集 DFS 顺序） */
  private resolveAll(order: UGUIObject[]): void {
    order.length = 0;
    for (const object of this.rootObjects()) {
      this.resolveLayout(object, order);
    }
    this.applyCanvasSorting();
  }

  /**
   * 画布排序（多画布叠放，对齐 Unity 语义）：
   * 根 Canvas 与 overrideSorting 的嵌套 Canvas 是排序边界，边界生效序 = sortOrder，
   * 子孙继承最近的祖先边界；边界内按层级序（DFS）稳定排序，
   * 最终 renderOrder = 全局排序后的序号（three 端按它决定叠放）。
   */
  private applyCanvasSorting(): void {
    const decorated: Array<{ object: UGUIObject; dfsIndex: number; effective: number }> = [];
    let dfsIndex = 0;
    const walk = (object: UGUIObject, boundary: number): void => {
      if (object.isDestroyed) return;
      const canvas = object.getComponent(Canvas);
      const isRoot = object.transform.parent === null;
      const effective = canvas && (canvas.overrideSorting || isRoot) ? canvas.sortOrder : boundary;
      decorated.push({ object, dfsIndex: dfsIndex++, effective });
      for (const child of object.transform.children) walk(child, effective);
    };
    for (const root of this.rootObjects()) walk(root, 0);

    decorated.sort((a, b) => a.effective - b.effective || a.dfsIndex - b.dfsIndex);
    decorated.forEach((entry, index) => {
      entry.object.transform.renderOrder = index;
    });
  }

  private resolveLayout(object: UGUIObject, order: UGUIObject[]): void {
    if (object.isDestroyed) return;
    const transform = object.transform;
    transform.renderOrder = order.length;
    order.push(object);

    const canvas = object.getComponent(Canvas);
    const isRootCanvas = canvas !== null && object.transform.parent === null;
    if (isRootCanvas && canvas) {
      // Overlay 根画布：尺寸 = 视口 / scaleFactor，世界左上角固定在 (0,0)
      transform.applyDrivenRect(this.viewport.width / canvas.scaleFactor, this.viewport.height / canvas.scaleFactor);
    } else if (transform.parent) {
      const parentRect = transform.parent.transform.worldRect;
      transform.resolve(parentRect.x, parentRect.y, parentRect.width, parentRect.height);
    } else {
      transform.resolve(0, 0, this.viewport.width, this.viewport.height);
    }

    for (const child of transform.children) {
      this.resolveLayout(child, order);
    }
  }

  /**
   * 每帧一次性算好的节点上下文。
   *
   * 以前 `buildRenderNode` 对**每个节点**都要：向上找 Mask/RectMask2D（每个祖先两次
   * `getComponent` 线性扫描）、累乘 CanvasGroup alpha、判断 activeInHierarchy…
   * 1200 个节点就是上万次组件扫描，滚动时 core 同步因此飙到 11ms。
   * 这里改成按 DFS 顺序（父先于子）一次传播，每节点只扫一遍自身组件。
   */
  private buildContexts(order: UGUIObject[]): Map<number, NodeContext> {
    const contexts = new Map<number, NodeContext>();

    for (const object of order) {
      const parent = object.transform.parent;
      const parentCtx = parent ? contexts.get(parent.id) : undefined;

      let graphic: Graphic | null = null;
      let image: Image | null = null;
      let rawImage: RawImage | null = null;
      let text: Text | null = null;
      let mesh: MeshGraphic | null = null;
      let canvas: Canvas | null = null;
      let group: CanvasGroup | null = null;
      let rectMask: RectMask2D | null = null;
      let mask: Mask | null = null;
      for (const component of object.components) {
        if (component instanceof Canvas) canvas = component;
        else if (component instanceof RawImage) rawImage = component;
        else if (component instanceof Image) image = component;
        else if (component instanceof MeshGraphic) mesh = component;
        else if (component instanceof Text) text = component;
        else if (component instanceof CanvasGroup) group = component;
        else if (component instanceof RectMask2D) rectMask = component;
        else if (component instanceof Mask) mask = component;
        if (!graphic && component instanceof Graphic) graphic = component;
      }

      const active = (parentCtx ? parentCtx.active : true) && object.activeSelf;

      // 裁剪：父级结果 + 自身遮罩（与 clipRectFor / clipKeyFor 同一条链、同一顺序）
      let clipRect: UGUIRect | null = parentCtx ? parentCtx.clipRect : null;
      let clipKey: string | null = parentCtx ? parentCtx.clipKey : null;
      let clipQuads = parentCtx?.clipQuads ?? null;
      const masking = (rectMask?.enabled ?? false) || (mask?.enabled ?? false);
      if (masking && active) {
        const t = object.transform;
        const rect = t.worldRect;
        const quad = [
          t.localToWorldPoint(0, 0), t.localToWorldPoint(rect.width, 0),
          t.localToWorldPoint(rect.width, rect.height), t.localToWorldPoint(0, rect.height),
        ];
        const xs = quad.map(p => p.x), ys = quad.map(p => p.y);
        const x = Math.min(...xs), y = Math.min(...ys);
        const bounds = { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
        const axisAligned = quad.every((p, i) => {
          const q = quad[(i + 1) % 4];
          return Math.abs(p.x - q.x) < 1e-8 || Math.abs(p.y - q.y) < 1e-8;
        });
        if (clipQuads || !axisAligned) {
          // 未旋转的祖先可合并成一个矩形，旋转后保留各级真实边界。
          const previous = clipQuads ?? (clipRect ? [[
            { x: clipRect.x, y: clipRect.y },
            { x: clipRect.x + clipRect.width, y: clipRect.y },
            { x: clipRect.x + clipRect.width, y: clipRect.y + clipRect.height },
            { x: clipRect.x, y: clipRect.y + clipRect.height },
          ]] : []);
          clipQuads = [...previous, quad];
        }
        clipRect = clipRect ? intersectRect(clipRect, bounds) : bounds;
        clipKey = clipKey ? `${object.id},${clipKey}` : `${object.id}`;
      }

      // CanvasGroup：enabled 才生效；ignoreParentGroups 时不继承父级累积值
      const parentGroupAlpha = parentCtx ? parentCtx.groupAlpha : 1;
      const groupAlpha = group && group.enabled
        ? Math.max(0, Math.min(1, (group.ignoreParentGroups ? 1 : parentGroupAlpha) * group.alpha))
        : parentGroupAlpha;

      contexts.set(object.id, {
        active,
        clipRect,
        clipQuads,
        clipKey,
        groupAlpha,
        hiddenGraphic: mask !== null && mask.enabled && !mask.showMaskGraphic,
        graphic,
        image,
        rawImage,
        text,
        mesh,
        canvas,
        type: canvas ? 'canvas' : rawImage ? 'rawImage' : image ? 'image' : mesh ? 'mesh' : text ? 'text' : 'empty',
      });
    }

    return contexts;
  }

  private sync(order: UGUIObject[]): void {
    const contexts = this.buildContexts(order);
    // 单趟遍历：以前先建 current Map（每帧上千个中间对象 + 三次遍历），现在直接吃 DFS 顺序数组
    const roots = this.rootObjects();
    const seen = new Set<number>();

    for (const object of order) {
      const id = object.id;
      seen.add(id);
      const parent = object.transform.parent;
      const parentId = parent ? parent.id : -1;
      const siblingIndex = parent ? object.transform.siblingIndex : roots.indexOf(object);
      const ctx = contexts.get(id)!;
      const known = this.known.get(id);

      // 1. 新节点：按 DFS 顺序创建（父先于子）
      if (!known) {
        const node = this.buildRenderNode(object, parentId, ctx);
        this.renderer.createNode(node);
        // 双缓冲：另一份快照用于下一帧原地改写（不再每帧新建对象 → 少 GC 停顿）
        this.known.set(id, {
          parentId,
          siblingIndex,
          node,
          spare: this.buildRenderNode(object, parentId, ctx),
        });
        continue;
      }

      // 2. 层级/顺序变化
      if (known.parentId !== parentId || known.siblingIndex !== siblingIndex) {
        this.renderer.moveNode(id, parentId, siblingIndex);
        known.parentId = parentId;
        known.siblingIndex = siblingIndex;
      }

      // 3. 属性 diff（类型变化走重建：后端节点结构不同，如容器挂上 Canvas / Graphic）
      const next = this.fillRenderNode(known.spare, object, parentId, ctx);
      if (next.type !== known.node.type) {
        this.renderer.removeNode(id);
        const created = this.buildRenderNode(object, parentId, ctx);
        this.renderer.createNode(created);
        known.node = created;
        known.spare = this.buildRenderNode(object, parentId, ctx);
        continue;
      }
      const changes = this.diffNodes(known.node, next);
      if (changes) {
        this.renderer.updateNode(id, changes);
        // 交换双缓冲：next 成为当前状态，旧节点留作下一帧的改写目标
        known.spare = known.node;
        known.node = next;
      }
    }

    // 4. 移除节点：先子后父（按已知层级深度倒序）
    const removed: number[] = [];
    for (const id of this.known.keys()) {
      if (!seen.has(id)) removed.push(id);
    }
    if (removed.length > 0) {
      const depth = (id: number): number => {
        const known = this.known.get(id);
        if (!known || known.parentId < 0) return 0;
        return 1 + depth(known.parentId);
      };
      removed.sort((a, b) => depth(b) - depth(a));
      for (const id of removed) {
        this.renderer.removeNode(id);
        this.known.delete(id);
      }
    }

  }

  /** 空快照骨架（双缓冲的初始对象） */
  private emptyRenderNode(): UGUIRenderNode {
    return {
      id: 0,
      parentId: -1,
      type: 'empty',
      rect: { x: 0, y: 0, width: 0, height: 0 },
      pivot: { x: 0.5, y: 0.5 },
      scale: { x: 1, y: 1 },
      active: true,
      renderOrder: 0,
      clipRect: null,
      clipKey: null,
    };
  }

  private buildRenderNode(
    object: UGUIObject,
    parentId: number,
    ctx: NodeContext,
  ): UGUIRenderNode {
    return this.fillRenderNode(this.emptyRenderNode(), object, parentId, ctx);
  }

  /**
   * 把当前状态写进 `target`（原地改写，复用 rect/pivot/scale/color 等嵌套对象）。
   *
   * 每帧为 1200 个节点新建快照 ≈ 上万次小对象分配，手机上 GC 停顿会直接吃掉 8~10ms。
   * 双缓冲（`known.node` / `known.spare`）保证 `diffNodes` 始终比较两份**不同**的对象，
   * 语义不变，分配降为零。
   */
  private fillRenderNode(
    target: UGUIRenderNode,
    object: UGUIObject,
    parentId: number,
    ctx: NodeContext,
  ): UGUIRenderNode {
    target.id = object.id;
    target.parentId = parentId;
    target.type = ctx.type;

    const world = object.transform.worldRect;
    const rect = target.rect;
    rect.x = world.x;
    rect.y = world.y;
    rect.width = world.width;
    rect.height = world.height;

    const pivotSource = object.transform.pivot;
    const pivot = target.pivot ?? (target.pivot = { x: 0.5, y: 0.5 });
    pivot.x = pivotSource.x;
    pivot.y = pivotSource.y;

    const scaleSource = object.transform.localScale;
    const scale = target.scale ?? (target.scale = { x: 1, y: 1 });
    scale.x = scaleSource.x;
    scale.y = scaleSource.y;
    target.rotation = object.transform.localRotation;

    target.active = ctx.active;
    target.renderOrder = object.transform.renderOrder;

    if (ctx.clipRect) {
      const clip = target.clipRect ?? (target.clipRect = { x: 0, y: 0, width: 0, height: 0 });
      clip.x = ctx.clipRect.x;
      clip.y = ctx.clipRect.y;
      clip.width = ctx.clipRect.width;
      clip.height = ctx.clipRect.height;
    } else {
      target.clipRect = null;
    }
    target.clipQuads = ctx.clipQuads;
    target.clipKey = ctx.clipKey;

    // 先清掉可选字段，避免上一帧的残留被 diff 当成「没变」
    target.graphicVisible = undefined;
    target.material = undefined;
    target.sprite = undefined;
    target.imageType = undefined;
    target.preserveAspect = undefined;
    target.spriteBorder = undefined;
    target.fillMethod = undefined;
    target.fillOrigin = undefined;
    target.fillAmount = undefined;
    target.texture = undefined;
    target.uvRect = undefined;
    target.text = undefined;
    target.fontSize = undefined;
    target.alignment = undefined;
    target.font = undefined;
    target.fontStyle = undefined;
    target.supportRichText = undefined;
    target.horizontalOverflow = undefined;
    target.verticalOverflow = undefined;
    target.textOutline = undefined;
    target.mesh = undefined;
    target.effects = undefined;
    target.canvas = undefined;

    // Mask.showMaskGraphic=false：遮罩图形本身不绘制，但仍参与命中测试
    if (ctx.hiddenGraphic) target.graphicVisible = false;
    if (ctx.graphic) {
      const source = ctx.graphic.color;
      const color = target.color ?? (target.color = { r: 0, g: 0, b: 0, a: 1 });
      color.r = source.r;
      color.g = source.g;
      color.b = source.b;
      color.a = source.a * ctx.groupAlpha;
      target.material = ctx.graphic.material;
    } else {
      target.color = undefined;
    }

    if (ctx.type === 'image' && ctx.image) {
      const image = ctx.image;
      target.sprite = image.sprite;
      target.imageType = image.type;
      target.preserveAspect = image.preserveAspect;
      const border = image.spriteBorder;
      const spriteBorder =
        target.spriteBorder ??
        (target.spriteBorder = { left: 0, top: 0, right: 0, bottom: 0 });
      spriteBorder.left = border.left;
      spriteBorder.top = border.top;
      spriteBorder.right = border.right;
      spriteBorder.bottom = border.bottom;
      target.fillMethod = image.fillMethod;
      target.fillOrigin = image.fillOrigin;
      target.fillAmount = image.fillAmount;
    }

    if (ctx.type === 'rawImage' && ctx.rawImage) {
      target.texture = ctx.rawImage.texture;
      const uvRect = ctx.rawImage.uvRect;
      const targetUv = target.uvRect ?? (target.uvRect = { x: 0, y: 0, width: 1, height: 1 });
      targetUv.x = uvRect.x;
      targetUv.y = uvRect.y;
      targetUv.width = uvRect.width;
      targetUv.height = uvRect.height;
    }

    if (ctx.type === 'mesh' && ctx.mesh) {
      target.sprite = ctx.mesh.sprite;
      target.texture = ctx.mesh.texture;
      target.mesh = ctx.mesh.toMeshData();
    }

    if (ctx.type === 'text' && ctx.text) {
      const text = ctx.text;
      target.text = text.text;
      target.fontSize = text.renderFontSize;
      target.alignment = text.alignment;
      target.font = text.font;
      target.fontStyle = text.fontStyle;
      target.supportRichText = text.supportRichText;
      target.horizontalOverflow = text.horizontalOverflow;
      target.verticalOverflow = text.verticalOverflow;
      // 文本描边走专用通道；关闭时显式给 null（否则 diff 会漏发关闭）
      if (text.outlineWidth > 0) {
        const outlineColor = text.outlineColor;
        target.textOutline = {
          width: text.outlineWidth,
          color: { ...outlineColor, a: outlineColor.a * ctx.groupAlpha },
        };
      } else {
        target.textOutline = null;
      }
    }

    // Shadow / Outline 等叠加绘制效果（graphicVisible=false 时随主图一起隐藏）
    const providers = object.components.filter(isEffectProvider);
    if (providers.length > 0) {
      const base = ctx.graphic ? ctx.graphic.color : { r: 255, g: 255, b: 255, a: 1 };
      const effects = providers.flatMap((provider) => provider.getEffects(base));
      target.effects =
        ctx.groupAlpha !== 1
          ? effects.map((effect) => ({
              ...effect,
              color: { ...effect.color, a: effect.color.a * ctx.groupAlpha },
            }))
          : effects;
    }

    if (ctx.type === 'canvas' && ctx.canvas) {
      target.canvas = ctx.canvas.toState();
    }

    return target;
  }

  private diffNodes(prev: UGUIRenderNode, next: UGUIRenderNode): UGUIPropertyDiff | null {
    const changes: UGUIPropertyDiff = {};

    const a = prev.rect;
    const b = next.rect;
    if (a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height) {
      changes.rect = { ...b };
    }

    // pivot / localScale：仅变化时下发（tween 直改 transform.localScale 也会被这里捕获）
    if (!sameVec2(prev.pivot, next.pivot)) changes.pivot = next.pivot ? { ...next.pivot } : undefined;
    if (prev.rotation !== next.rotation) changes.rotation = next.rotation ?? 0;
    if (!sameVec2(prev.scale, next.scale)) changes.scale = next.scale ? { ...next.scale } : undefined;

    if (prev.active !== next.active) changes.active = next.active;
    if (prev.renderOrder !== next.renderOrder) changes.renderOrder = next.renderOrder;

    if (!sameRGBA(prev.color, next.color)) changes.color = next.color ? { ...next.color } : undefined;
    if ((prev.graphicVisible ?? true) !== (next.graphicVisible ?? true)) {
      changes.graphicVisible = next.graphicVisible ?? true;
    }
    if (prev.sprite !== next.sprite) changes.sprite = next.sprite;
    if (prev.material !== next.material) changes.material = next.material;
    if (prev.texture !== next.texture) changes.texture = next.texture;
    if (!sameRect(prev.uvRect, next.uvRect)) {
      changes.uvRect = next.uvRect ? { ...next.uvRect } : undefined;
    }
    if (prev.imageType !== next.imageType) changes.imageType = next.imageType;
    if (prev.preserveAspect !== next.preserveAspect) changes.preserveAspect = next.preserveAspect;
    if (!sameBorder(prev.spriteBorder, next.spriteBorder)) {
      changes.spriteBorder = next.spriteBorder ? { ...next.spriteBorder } : undefined;
    }
    if (prev.fillMethod !== next.fillMethod) changes.fillMethod = next.fillMethod;
    if (prev.fillOrigin !== next.fillOrigin) changes.fillOrigin = next.fillOrigin;
    if (prev.fillAmount !== next.fillAmount) changes.fillAmount = next.fillAmount;
    if (prev.text !== next.text) changes.text = next.text;
    if (prev.fontSize !== next.fontSize) changes.fontSize = next.fontSize;
    if (prev.alignment !== next.alignment) changes.alignment = next.alignment;
    if (prev.font !== next.font) changes.font = next.font;
    if (prev.fontStyle !== next.fontStyle) changes.fontStyle = next.fontStyle;
    if (prev.supportRichText !== next.supportRichText) changes.supportRichText = next.supportRichText;
    if (prev.horizontalOverflow !== next.horizontalOverflow) changes.horizontalOverflow = next.horizontalOverflow;
    if (prev.verticalOverflow !== next.verticalOverflow) changes.verticalOverflow = next.verticalOverflow;
    if (!sameTextOutline(prev.textOutline, next.textOutline)) changes.textOutline = next.textOutline;
    if (!sameMesh(prev.mesh, next.mesh)) changes.mesh = next.mesh;
    if (!sameEffects(prev.effects, next.effects)) changes.effects = next.effects;
    if (!sameClipRect(prev.clipRect, next.clipRect)) changes.clipRect = next.clipRect;
    // 裁剪来源变了才需要换材质；矩形平移（滚动）只更新裁剪平面
    if (!sameClipQuads(prev.clipQuads, next.clipQuads)) {
      changes.clipQuads = next.clipQuads ?? null;
    }
    if (prev.clipKey !== next.clipKey) changes.clipKey = next.clipKey ?? null;

    if (!sameCanvas(prev.canvas, next.canvas)) changes.canvas = next.canvas;

    return Object.keys(changes).length > 0 ? changes : null;
  }
}

function sameRGBA(a: RGBA | undefined, b: RGBA | undefined): boolean {
  if (!a || !b) return a === b;
  return a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
}

function sameCanvas(
  a: UGUICanvasState | undefined,
  b: UGUICanvasState | undefined,
): boolean {
  if (!a || !b) return a === b;
  if (
    a.renderMode !== b.renderMode ||
    a.scaleFactor !== b.scaleFactor ||
    a.sortOrder !== b.sortOrder ||
    (a.overrideSorting ?? false) !== (b.overrideSorting ?? false) ||
    (a.planeDistance ?? 100) !== (b.planeDistance ?? 100) ||
    (a.worldDepthTest ?? false) !== (b.worldDepthTest ?? false)
  ) {
    return false;
  }
  const wa = a.world;
  const wb = b.world;
  if (!wa || !wb) return wa === wb;
  return (
    wa.position.x === wb.position.x &&
    wa.position.y === wb.position.y &&
    wa.position.z === wb.position.z &&
    wa.rotation.x === wb.rotation.x &&
    wa.rotation.y === wb.rotation.y &&
    wa.rotation.z === wb.rotation.z &&
    wa.size.width === wb.size.width &&
    wa.size.height === wb.size.height
  );
}

function sameEffects(a: UGUIEffectParams[] | undefined, b: UGUIEffectParams[] | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].x !== b[i].x || a[i].y !== b[i].y) return false;
    if (!sameRGBA(a[i].color, b[i].color)) return false;
  }
  return true;
}

function sameTextOutline(a: UGUITextOutline | null | undefined, b: UGUITextOutline | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.width === b.width && sameRGBA(a.color, b.color);
}

function sameMesh(a: UGUIMeshData | null | undefined, b: UGUIMeshData | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.version === b.version;
}

function sameClipQuads(a: UGUIRenderNode['clipQuads'], b: UGUIRenderNode['clipQuads']): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((quad, i) => quad.length === b[i].length &&
    quad.every((p, j) => p.x === b[i][j].x && p.y === b[i][j].y));
}

function sameClipRect(a: UGUIRect | null | undefined, b: UGUIRect | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function sameRect(a: UGUIRect | undefined, b: UGUIRect | undefined): boolean {
  if (!a || !b) return a === b;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function sameVec2(a: { x: number; y: number } | undefined, b: { x: number; y: number } | undefined): boolean {
  if (!a || !b) return a === b;
  return a.x === b.x && a.y === b.y;
}

function sameBorder(
  a: { left: number; top: number; right: number; bottom: number } | undefined,
  b: { left: number; top: number; right: number; bottom: number } | undefined,
): boolean {
  if (!a || !b) return a === b;
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}
