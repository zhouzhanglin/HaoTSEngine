import type { UGUIObject } from './object';
import { UGUIComponent } from './component';
import { UGUIRenderMode, type UGUICanvasState, type UGUIRenderMode as UGUIRenderModeValue } from './types';
import type { IViewport } from '../input';

/**
 * Canvas：UI 面板根。
 *
 * 支持三种渲染模式（详见 types.ts 的 UGUIRenderMode 注释）：
 * - Overlay：屏幕空间叠加（three 用正交 UI 相机；Unity 原生）；
 * - ScreenSpaceCamera：由相机渲染（three 用透视相机在 planeDistance 处；
 *   Unity 原生 RenderMode.ScreenSpaceCamera）；
 * - WorldSpace：3D 世界面板（three 按 world 摆放 + setWorldCamera 注入相机，
 *   指针命中由 hitTestWorld 支持；Unity 原生，3D 命中需应用侧接线）。
 */
export class Canvas extends UGUIComponent {
  renderMode: UGUIRenderModeValue = UGUIRenderMode.Overlay;
  /** 绘制顺序（多个 Overlay Canvas 时决定叠放） */
  sortOrder = 0;
  /**
   * 嵌套画布是否脱离父画布的排序、用 sortOrder 参与全局排序
   * （对齐 Unity Canvas.overrideSorting；对根画布无意义）。
   */
  overrideSorting = false;
  /** 由 CanvasScaler 驱动（ConstantPixelSize 时为其 scaleFactor） */
  scaleFactor = 1;
  /** ScreenSpaceCamera：相机到画布平面的距离（对齐 Unity Canvas.planeDistance） */
  planeDistance = 100;
  /** WorldSpace：画布的 3D 摆放（position/欧拉角/世界尺寸，尺寸 0 = 不额外缩放） */
  worldPosition = { x: 0, y: 0, z: 0 };
  worldEuler = { x: 0, y: 0, z: 0 };
  worldSize = { width: 0, height: 0 };
  /** WorldSpace：是否参与 3D 场景深度测试（true = 可被前方 3D 模型遮挡；默认 false = 穿透置顶） */
  worldDepthTest = false;

  /** 该 Canvas 是否为根级（Overlay Canvas 挂在 UI 树顶层） */
  get isRootCanvas(): boolean {
    return this.element?.parent === null || this.element?.parent === undefined;
  }

  /** 组装协议状态（root 下发用） */
  toState(): UGUICanvasState {
    return {
      renderMode: this.renderMode,
      scaleFactor: this.scaleFactor,
      sortOrder: this.sortOrder,
      overrideSorting: this.overrideSorting,
      planeDistance: this.planeDistance,
      world: {
        position: { ...this.worldPosition },
        rotation: { ...this.worldEuler },
        size: { ...this.worldSize },
      },
      worldDepthTest: this.worldDepthTest,
    };
  }
}

export const CanvasScalerMode = {
  ConstantPixelSize: 'ConstantPixelSize',
  ScaleWithScreenSize: 'ScaleWithScreenSize',
  ConstantPhysicalSize: 'ConstantPhysicalSize',
} as const;
export type CanvasScalerMode = (typeof CanvasScalerMode)[keyof typeof CanvasScalerMode];

/**
 * ConstantPhysicalSize 的物理单位（对齐 Unity CanvasScaler.Unit）。
 * 值 = 每个物理单位折合的英寸数（DPI 换算公式的除数）：
 * Centimeters=2.54、Millimeters=25.4、Inches=1、Points=72（1pt=1/72in）、Picas=6（1pc=1/6in）。
 */
export const CanvasPhysicalUnit = {
  Centimeters: 2.54,
  Millimeters: 25.4,
  Inches: 1,
  Points: 72,
  Picas: 6,
} as const;
export type CanvasPhysicalUnit = (typeof CanvasPhysicalUnit)[keyof typeof CanvasPhysicalUnit];

/**
 * ScaleWithScreenSize 的 Screen Match Mode（对齐 Unity CanvasScaler）：
 * - MatchWidthOrHeight：按 matchWidthOrHeight 在宽/高之间对数插值（滑杆语义）；
 * - Expand：取较小缩放（2^min(logW,logH)），保证参考分辨率区域全部可见（信封式）；
 * - Shrink：取较大缩放（2^max(logW,logH)），保证参考分辨率区域铺满屏幕（裁边式）。
 * Expand / Shrink 下 matchWidthOrHeight 被忽略（Unity 中该滑杆此时隐藏）。
 */
export const CanvasScreenMatchMode = {
  MatchWidthOrHeight: 'MatchWidthOrHeight',
  Expand: 'Expand',
  Shrink: 'Shrink',
} as const;
export type CanvasScreenMatchMode =
  (typeof CanvasScreenMatchMode)[keyof typeof CanvasScreenMatchMode];

/**
 * CanvasScaler：UI 适配缩放（三种模式对齐 Unity CanvasScaler）：
 * - ConstantPixelSize：固定 scaleFactor，UI 尺寸跟屏幕像素走；
 * - ScaleWithScreenSize：按参考分辨率对屏幕做对数插值适配；
 * - ConstantPhysicalSize：按设备 DPI 把物理单位（厘米/毫米/英寸等）换算成像素，
 *   「同一块 UI 在任何屏幕上占用相同的物理尺寸」。公式（Unity HandleConstantPhysicalSize）：
 *   scaleFactor = (dpi / unitInches) / (referenceDPI / referencePixelsPerUnit)
 *   即先算「每物理单位多少设备像素」，再按「参考 DPI 下 1 单位 = referencePixelsPerUnit 像素」
 *   归一；dpi 无效（缺省/NaN/≤0）时回落 fallbackScreenDPI（对齐 Unity Screen.dpi==0 的处理）。
 *
 * ScaleWithScreenSize 采用 Unity 的对数插值：
 *   scaleFactor = 2 ^ lerp(log2(w/refW), log2(h/refH), matchWidthOrHeight)
 * 保证任意宽高比下，match=0 完全按宽、match=1 完全按高，中间平滑过渡；
 * Expand / Shrink 则分别取 min / max（见 CanvasScreenMatchMode 注释）。
 */
export class CanvasScaler extends UGUIComponent {
  uiScaleMode: CanvasScalerMode = CanvasScalerMode.ScaleWithScreenSize;
  referenceResolution = { width: 1280, height: 720 };
  /** 0=按宽适配，1=按高适配（仅 MatchWidthOrHeight 模式生效） */
  matchWidthOrHeight = 0;
  /** Screen Match Mode（仅 ScaleWithScreenSize 模式生效） */
  screenMatchMode: CanvasScreenMatchMode = CanvasScreenMatchMode.MatchWidthOrHeight;
  /** ConstantPixelSize 模式下的固定缩放系数 */
  scaleFactor = 1;
  /** ConstantPhysicalSize：UI 设计时的参考屏幕密度（Unity referenceDPI） */
  referenceDPI = 96;
  /** ConstantPhysicalSize：设备 DPI 无效（0/未知）时的回落值（Unity fallbackScreenDPI） */
  fallbackScreenDPI = 96;
  /** ConstantPhysicalSize：物理单位（Unity Inspector 默认 Centimeters） */
  physicalUnit: CanvasPhysicalUnit = CanvasPhysicalUnit.Centimeters;
  /** ConstantPhysicalSize：参考 DPI 下 1 个 UI 单位折合的像素（Unity referencePixelsPerUnit） */
  referencePixelsPerUnit = 100;

  private _currentScaleFactor = 1;

  get currentScaleFactor(): number {
    return this._currentScaleFactor;
  }

  /** UGUIRoot 每帧根据视口刷新（布局解析前调用） */
  updateScaleFactor(viewport: IViewport): number {
    if (this.uiScaleMode === CanvasScalerMode.ConstantPixelSize) {
      this._currentScaleFactor = this.scaleFactor;
      return this._currentScaleFactor;
    }

    if (this.uiScaleMode === CanvasScalerMode.ConstantPhysicalSize) {
      const dpi = viewport.dpi;
      // NaN 的所有比较都是 false，Number.isFinite 一并挡掉；≤0 与缺省同视为未知设备
      const effectiveDpi =
        dpi !== undefined && Number.isFinite(dpi) && dpi > 0 ? dpi : this.fallbackScreenDPI;
      this._currentScaleFactor =
        (effectiveDpi / this.physicalUnit) / (this.referenceDPI / this.referencePixelsPerUnit);
      return this._currentScaleFactor;
    }

    const ref = this.referenceResolution;
    if (ref.width <= 0 || ref.height <= 0 || viewport.width <= 0 || viewport.height <= 0) {
      this._currentScaleFactor = 1;
      return 1;
    }

    const logWidth = Math.log2(viewport.width / ref.width);
    const logHeight = Math.log2(viewport.height / ref.height);
    if (this.screenMatchMode === CanvasScreenMatchMode.Expand) {
      this._currentScaleFactor = 2 ** Math.min(logWidth, logHeight);
      return this._currentScaleFactor;
    }
    if (this.screenMatchMode === CanvasScreenMatchMode.Shrink) {
      this._currentScaleFactor = 2 ** Math.max(logWidth, logHeight);
      return this._currentScaleFactor;
    }
    const logScale = logWidth + (logHeight - logWidth) * this.matchWidthOrHeight;
    this._currentScaleFactor = 2 ** logScale;
    return this._currentScaleFactor;
  }
}

/** 找到元素所在 Canvas（向上遍历，不含自身则从自身开始） */
export function findCanvas(element: UGUIObject | null): Canvas | null {
  let current: UGUIObject | null = element;
  while (current) {
    const canvas = current.getComponent(Canvas);
    if (canvas) return canvas;
    current = current.parent;
  }
  return null;
}
