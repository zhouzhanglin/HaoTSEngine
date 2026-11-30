/**
 * Slider / Scrollbar 共用的方向与数值工具。
 *
 * 方向枚举与 Unity 同名（LeftToRight / RightToLeft / BottomToTop / TopToBottom）。
 * 注意坐标系差异：core 的 y 轴向下，Unity 的 y 轴向上——
 * 因此「值增大方向」在 y 轴上的映射需要按 y 朝下来推导，
 * 两端渲染拿到的都是 core 算好的最终 rect，不存在二次换算。
 */
export type ControlDirection = 'LeftToRight' | 'RightToLeft' | 'BottomToTop' | 'TopToBottom';

export interface AxisInfo {
  /** 0 = 水平（x），1 = 垂直（y） */
  axis: 0 | 1;
  /** true = 值增大方向与 UI 坐标增大方向相反 */
  inverse: boolean;
}

/**
 * 方向 → 轴 + 是否反向。
 * - LeftToRight：x 递增（inverse=false）
 * - RightToLeft：x 递减（inverse=true）
 * - TopToBottom：y 向下递增（inverse=false，因为 core 的 y 向下）
 * - BottomToTop：y 递减（inverse=true）
 */
export function directionAxis(direction: ControlDirection): AxisInfo {
  switch (direction) {
    case 'RightToLeft':
      return { axis: 0, inverse: true };
    case 'BottomToTop':
      return { axis: 1, inverse: true };
    case 'TopToBottom':
      return { axis: 1, inverse: false };
    case 'LeftToRight':
    default:
      return { axis: 0, inverse: false };
  }
}

/** 归一化位置 → 锚点值（反向方向取 1 - t） */
export function anchorFraction(fraction: number, inverse: boolean): number {
  return inverse ? 1 - fraction : fraction;
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function nearlyEqual(a: number, b: number, epsilon = 1e-5): boolean {
  return Math.abs(a - b) <= epsilon;
}
