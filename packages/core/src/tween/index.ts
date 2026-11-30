/**
 * 补间模块（DOTween 风格）。
 *
 * 全部逻辑位于 core，不依赖 three / UnityEngine：
 * 游戏对象写 Transform，UI 写动态样式函数，两端由各自的同步层落到引擎。
 */

export { Ease, clamp01, easeWith, evaluateEase, resolveEase } from './ease';
export type { EaseFunction, EaseName, EaseParams } from './ease';

export { ActionTween, Sequence, Tween, TweenBase, tweenTo } from './tween';
export type { LoopType, TweenOptions } from './tween';

export { TweenSystem } from './system';
export type {
  JumpOptions,
  MoveOptions,
  PunchOptions,
  RotateOptions,
  ShakeOptions,
  TransformTarget,
} from './system';

export { UIStyleTween } from './ui';
export type { UIColorOptions, UIStyleState } from './ui';

export { UGUITweenHandle } from './ugui';
export type { UGUIColorLike } from './ugui';

export { addValue, cloneValue, formatColor, lerpValue, parseColor } from './interpolate';
export type { QuatValue, RGBA, Vec3Value } from './interpolate';
