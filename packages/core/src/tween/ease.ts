/**
 * DOTween 兼容缓动曲线。
 *
 * 30 条曲线与 DOTween 的 `Ease` 枚举一一对应（In/Out/InOut × Sine/Quad/Cubic/
 * Quart/Quint/Expo/Circ/Back/Elastic/Bounce），另加 `Linear`。
 *
 * 公式逐行对齐 DOTween 的 `EaseManager`：两端跑的是同一份 TypeScript，
 * 因此不需要在 C# 侧再实现一遍缓动，数值天然一致。
 */

export type EaseName =
  | 'Linear'
  | 'InSine'
  | 'OutSine'
  | 'InOutSine'
  | 'InQuad'
  | 'OutQuad'
  | 'InOutQuad'
  | 'InCubic'
  | 'OutCubic'
  | 'InOutCubic'
  | 'InQuart'
  | 'OutQuart'
  | 'InOutQuart'
  | 'InQuint'
  | 'OutQuint'
  | 'InOutQuint'
  | 'InExpo'
  | 'OutExpo'
  | 'InOutExpo'
  | 'InCirc'
  | 'OutCirc'
  | 'InOutCirc'
  | 'InBack'
  | 'OutBack'
  | 'InOutBack'
  | 'InElastic'
  | 'OutElastic'
  | 'InOutElastic'
  | 'InBounce'
  | 'OutBounce'
  | 'InOutBounce';

/** Back 的过冲量、Elastic 的振幅/周期（与 DOTween 的 SetEase 重载对应） */
export interface EaseParams {
  /** InBack/OutBack/InOutBack 过冲量，DOTween 默认 1.70158 */
  overshoot?: number;
  /** InElastic/OutElastic/InOutElastic 振幅，DOTween 默认 1 */
  amplitude?: number;
  /** InElastic/OutElastic/InOutElastic 周期，DOTween 默认 0.3 */
  period?: number;
}

export type EaseFunction = (t: number, params?: EaseParams) => number;

const PI = Math.PI;
const TAU = PI * 2;
const DEFAULT_OVERSHOOT = 1.70158;
const DEFAULT_PERIOD = 0.3;

/** `Ease` 常量表：`Ease.OutBack` 与 DOTween 写法一致 */
export const Ease = {
  Linear: 'Linear',
  InSine: 'InSine',
  OutSine: 'OutSine',
  InOutSine: 'InOutSine',
  InQuad: 'InQuad',
  OutQuad: 'OutQuad',
  InOutQuad: 'InOutQuad',
  InCubic: 'InCubic',
  OutCubic: 'OutCubic',
  InOutCubic: 'InOutCubic',
  InQuart: 'InQuart',
  OutQuart: 'OutQuart',
  InOutQuart: 'InOutQuart',
  InQuint: 'InQuint',
  OutQuint: 'OutQuint',
  InOutQuint: 'InOutQuint',
  InExpo: 'InExpo',
  OutExpo: 'OutExpo',
  InOutExpo: 'InOutExpo',
  InCirc: 'InCirc',
  OutCirc: 'OutCirc',
  InOutCirc: 'InOutCirc',
  InBack: 'InBack',
  OutBack: 'OutBack',
  InOutBack: 'InOutBack',
  InElastic: 'InElastic',
  OutElastic: 'OutElastic',
  InOutElastic: 'InOutElastic',
  InBounce: 'InBounce',
  OutBounce: 'OutBounce',
  InOutBounce: 'InOutBounce',
} as const satisfies Record<string, EaseName>;

export function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

const linear: EaseFunction = (t) => t;

const inSine: EaseFunction = (t) => 1 - Math.cos((t * PI) / 2);
const outSine: EaseFunction = (t) => Math.sin((t * PI) / 2);

const inQuad: EaseFunction = (t) => t * t;
const outQuad: EaseFunction = (t) => 1 - (1 - t) * (1 - t);

const inCubic: EaseFunction = (t) => t * t * t;
const outCubic: EaseFunction = (t) => 1 - Math.pow(1 - t, 3);

const inQuart: EaseFunction = (t) => t * t * t * t;
const outQuart: EaseFunction = (t) => 1 - Math.pow(1 - t, 4);

const inQuint: EaseFunction = (t) => t * t * t * t * t;
const outQuint: EaseFunction = (t) => 1 - Math.pow(1 - t, 5);

const inExpo: EaseFunction = (t) => (t === 0 ? 0 : Math.pow(2, 10 * t - 10));
const outExpo: EaseFunction = (t) => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t));

const inCirc: EaseFunction = (t) => 1 - Math.sqrt(1 - t * t);
const outCirc: EaseFunction = (t) => Math.sqrt(1 - Math.pow(t - 1, 2));

const inBack: EaseFunction = (t, p) => {
  const o = p?.overshoot ?? DEFAULT_OVERSHOOT;
  return t * t * ((o + 1) * t - o);
};
const outBack: EaseFunction = (t, p) => {
  const o = p?.overshoot ?? DEFAULT_OVERSHOOT;
  const u = t - 1;
  return u * u * ((o + 1) * u + o) + 1;
};

const inElastic: EaseFunction = (t, p) => {
  if (t === 0) return 0;
  if (t === 1) return 1;
  const period = p?.period && p.period !== 0 ? p.period : DEFAULT_PERIOD;
  let amplitude = p?.amplitude ?? 1;
  let s: number;
  if (amplitude < 1) {
    amplitude = 1;
    s = period / 4;
  } else {
    s = (period / TAU) * Math.asin(1 / amplitude);
  }
  const u = t - 1;
  return -(amplitude * Math.pow(2, 10 * u) * Math.sin((u - s) * (TAU / period)));
};

const outElastic: EaseFunction = (t, p) => {
  if (t === 0) return 0;
  if (t === 1) return 1;
  const period = p?.period && p.period !== 0 ? p.period : DEFAULT_PERIOD;
  let amplitude = p?.amplitude ?? 1;
  let s: number;
  if (amplitude < 1) {
    amplitude = 1;
    s = period / 4;
  } else {
    s = (period / TAU) * Math.asin(1 / amplitude);
  }
  return amplitude * Math.pow(2, -10 * t) * Math.sin((t - s) * (TAU / period)) + 1;
};

const inOutElastic: EaseFunction = (t, p) => {
  if (t === 0) return 0;
  if (t === 1) return 1;
  const period = p?.period && p.period !== 0 ? p.period : DEFAULT_PERIOD;
  let amplitude = p?.amplitude ?? 1;
  let s: number;
  if (amplitude < 1) {
    amplitude = 1;
    s = period / 4;
  } else {
    s = (period / TAU) * Math.asin(1 / amplitude);
  }
  let u = t * 2;
  if (u < 1) {
    const v = u - 1;
    return -0.5 * (amplitude * Math.pow(2, 10 * v) * Math.sin((v - s) * (TAU / period)));
  }
  u -= 1;
  return amplitude * Math.pow(2, -10 * u) * Math.sin((u - s) * (TAU / period)) * 0.5 + 1;
};

const N1 = 7.5625;
const D1 = 2.75;

const outBounce: EaseFunction = (t) => {
  let u = t;
  if (u < 1 / D1) return N1 * u * u;
  if (u < 2 / D1) {
    u -= 1.5 / D1;
    return N1 * u * u + 0.75;
  }
  if (u < 2.5 / D1) {
    u -= 2.25 / D1;
    return N1 * u * u + 0.9375;
  }
  u -= 2.625 / D1;
  return N1 * u * u + 0.984375;
};

const inBounce: EaseFunction = (t) => 1 - outBounce(1 - t);

/** InOut 的统一构造：前一半压 In、后一半接 Out，与 DOTween 的对称定义一致 */
function mirrorInOut(inFn: EaseFunction, outFn: EaseFunction): EaseFunction {
  return (t, p) => (t < 0.5 ? inFn(t * 2, p) * 0.5 : outFn(t * 2 - 1, p) * 0.5 + 0.5);
}

const EASES: Record<string, EaseFunction> = {
  linear,
  insine: inSine,
  outsine: outSine,
  inoutsine: mirrorInOut(inSine, outSine),
  inquad: inQuad,
  outquad: outQuad,
  inoutquad: mirrorInOut(inQuad, outQuad),
  incubic: inCubic,
  outcubic: outCubic,
  inoutcubic: mirrorInOut(inCubic, outCubic),
  inquart: inQuart,
  outquart: outQuart,
  inoutquart: mirrorInOut(inQuart, outQuart),
  inquint: inQuint,
  outquint: outQuint,
  inoutquint: mirrorInOut(inQuint, outQuint),
  inexpo: inExpo,
  outexpo: outExpo,
  inoutexpo: mirrorInOut(inExpo, outExpo),
  incirc: inCirc,
  outcirc: outCirc,
  inoutcirc: mirrorInOut(inCirc, outCirc),
  inback: inBack,
  outback: outBack,
  inoutback: mirrorInOut(inBack, outBack),
  inelastic: inElastic,
  outelastic: outElastic,
  inoutelastic: inOutElastic,
  inbounce: inBounce,
  outbounce: outBounce,
  inoutbounce: mirrorInOut(inBounce, outBounce),
};

/**
 * 解析曲线名。除了 `InSine` 这种 DOTween 写法，也接受图片里的
 * `easeInSine` 以及全小写形式，避免调用方记错大小写。
 */
export function resolveEase(name: EaseName | string): EaseFunction {
  const key = name.replace(/^ease/i, '').toLowerCase();
  const fn = EASES[key];
  if (!fn) {
    throw new Error(`[HaoTSGame] 未知缓动曲线 "${name}"`);
  }
  return fn;
}

/** 求值：t 会被夹到 [0, 1]，Back/Elastic 的过冲仍然保留 */
export function evaluateEase(
  name: EaseName | string,
  t: number,
  params?: EaseParams,
): number {
  if (name === 'Linear') return clamp01(t);
  return resolveEase(name)(clamp01(t), params);
}

/** 绑定参数的曲线工厂：`easeWith('OutBack', { overshoot: 3 })` */
export function easeWith(name: EaseName | string, params?: EaseParams): EaseFunction {
  const fn = resolveEase(name);
  return (t) => fn(clamp01(t), params);
}
