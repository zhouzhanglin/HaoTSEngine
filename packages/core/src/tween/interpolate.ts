/**
 * 补间插值：数字、数组、向量、四元数、颜色。
 *
 * 全部在 core 里实现，两端拿到的是逐帧相同的数值：
 * - 四元数用 slerp（避免欧拉插值在 180° 附近翻转）；
 * - 颜色在 **sRGB** 空间插值。DOTween 在 Unity 里按 Linear 空间插值，
 *   这里刻意按 sRGB 是为了和 CSS 一致，两端观感统一。
 */

export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface Vec3Value {
  x: number;
  y: number;
  z: number;
}

export interface QuatValue {
  x: number;
  y: number;
  z: number;
  w: number;
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'number');
}

function isVec3(value: unknown): value is Vec3Value {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.x === 'number' && typeof v.y === 'number' && typeof v.z === 'number' && v.w === undefined;
}

function isQuat(value: unknown): value is QuatValue {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.x === 'number' &&
    typeof v.y === 'number' &&
    typeof v.z === 'number' &&
    typeof v.w === 'number'
  );
}

/** 解析 CSS 颜色：#RGB / #RGBA / #RRGGBB / #RRGGBBAA / rgb() / rgba() */
export function parseColor(value: string): RGBA | null {
  const text = value.trim().toLowerCase();
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

  if (text.startsWith('#')) {
    const hex = text.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if ([r, g, b].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }
    return null;
  }

  const match = /^rgba?\(([^)]+)\)$/.exec(text);
  if (!match) return null;
  const parts = match[1].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const channel = (raw: string): number => {
    const numeric = parseFloat(raw);
    if (Number.isNaN(numeric)) return 0;
    return raw.endsWith('%') ? (numeric / 100) * 255 : numeric;
  };
  const alphaRaw = parts[3];
  const alpha = alphaRaw === undefined ? 1 : alphaRaw.endsWith('%') ? parseFloat(alphaRaw) / 100 : parseFloat(alphaRaw);
  return {
    r: channel(parts[0]),
    g: channel(parts[1]),
    b: channel(parts[2]),
    a: Number.isNaN(alpha) ? 1 : alpha,
  };
}

/** 颜色格式化：alpha < 1 输出 rgba()，否则输出 #rrggbb（两端解析器都支持） */
export function formatColor(color: RGBA): string {
  const r = Math.round(Math.min(255, Math.max(0, color.r)));
  const g = Math.round(Math.min(255, Math.max(0, color.g)));
  const b = Math.round(Math.min(255, Math.max(0, color.b)));
  const a = Math.min(1, Math.max(0, color.a));
  if (a >= 0.999) {
    return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
  }
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** 四元数球面插值（与 Quat.slerp 同语义，输出新对象避免原地污染） */
function slerp(a: QuatValue, b: QuatValue, t: number): QuatValue {
  let bx = b.x;
  let by = b.y;
  let bz = b.z;
  let bw = b.w;

  let cos = a.x * bx + a.y * by + a.z * bz + a.w * bw;
  if (cos < 0) {
    cos = -cos;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }

  if (cos > 0.9995) {
    const x = lerp(a.x, bx, t);
    const y = lerp(a.y, by, t);
    const z = lerp(a.z, bz, t);
    const w = lerp(a.w, bw, t);
    const len = Math.sqrt(x * x + y * y + z * z + w * w) || 1;
    return { x: x / len, y: y / len, z: z / len, w: w / len };
  }

  const theta = Math.acos(cos);
  const sinTheta = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / sinTheta;
  const wb = Math.sin(t * theta) / sinTheta;
  return {
    x: a.x * wa + bx * wb,
    y: a.y * wa + by * wb,
    z: a.z * wa + bz * wb,
    w: a.w * wa + bw * wb,
  };
}

/**
 * 按值的运行时形态插值，返回同形态的新值。
 *
 * 不支持的值（布尔、函数等）在 t < 1 时保持起始值，到终点直接取目标值。
 */
export function lerpValue<T>(from: T, to: T, t: number, snapping = false): T {
  if (typeof from === 'number' && typeof to === 'number') {
    const value = lerp(from, to, t);
    return (snapping ? Math.round(value) : value) as unknown as T;
  }

  if (isNumberArray(from) && isNumberArray(to) && from.length === to.length) {
    return from.map((item, index) => {
      const value = lerp(item, to[index], t);
      return snapping ? Math.round(value) : value;
    }) as unknown as T;
  }

  if (isVec3(from) && isVec3(to)) {
    const value = {
      x: lerp(from.x, to.x, t),
      y: lerp(from.y, to.y, t),
      z: lerp(from.z, to.z, t),
    };
    if (snapping) {
      value.x = Math.round(value.x);
      value.y = Math.round(value.y);
      value.z = Math.round(value.z);
    }
    return value as unknown as T;
  }

  if (isQuat(from) && isQuat(to)) {
    return slerp(from, to, t) as unknown as T;
  }

  if (typeof from === 'string' && typeof to === 'string') {
    const a = parseColor(from);
    const b = parseColor(to);
    if (a && b) {
      return formatColor({
        r: lerp(a.r, b.r, t),
        g: lerp(a.g, b.g, t),
        b: lerp(a.b, b.b, t),
        a: lerp(a.a, b.a, t),
      }) as unknown as T;
    }
  }

  return (t >= 1 ? to : from) as T;
}

/** 深拷贝补间会用到的值形态（避免把外部对象引用存进 start 快照） */
export function cloneValue<T>(value: T): T {
  if (isNumberArray(value)) return [...value] as unknown as T;
  if (isQuat(value)) return { ...value } as T;
  if (isVec3(value)) return { ...value } as T;
  return value;
}

/** 相对补间：起始值 + 增量，支持数字 / 数组 / 三维向量 */
export function addValue<T>(from: T, delta: T): T {
  if (typeof from === 'number' && typeof delta === 'number') {
    return (from + delta) as unknown as T;
  }
  if (isNumberArray(from) && isNumberArray(delta) && from.length === delta.length) {
    return from.map((item, index) => item + delta[index]) as unknown as T;
  }
  if (isVec3(from) && isVec3(delta)) {
    return { x: from.x + delta.x, y: from.y + delta.y, z: from.z + delta.z } as unknown as T;
  }
  return delta;
}
