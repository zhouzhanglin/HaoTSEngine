import type { Mat4Like, QuatLike, Vec3Like } from './types';
import { Vec3 } from './vec3';

/**
 * 欧拉角顺序。
 *
 * 只提供两种最常用顺序，避免手写公式出错：
 * - 'XYZ'：three.js 的默认顺序
 * - 'YXZ'：第一人称/第三人称相机常用（先偏航再俯仰）
 */
export type EulerOrder = 'XYZ' | 'YXZ';

/** 四元数（用于旋转，避免万向锁） */
export class Quat implements QuatLike {
  constructor(
    public x = 0,
    public y = 0,
    public z = 0,
    public w = 1,
  ) {}

  set(x: number, y: number, z: number, w: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    return this;
  }

  copy(q: QuatLike): this {
    return this.set(q.x, q.y, q.z, q.w);
  }

  clone(): Quat {
    return new Quat(this.x, this.y, this.z, this.w);
  }

  identity(): this {
    return this.set(0, 0, 0, 1);
  }

  /** 由欧拉角（弧度）构造 */
  setFromEuler(x: number, y: number, z: number, order: EulerOrder = 'YXZ'): this {
    const c1 = Math.cos(x / 2);
    const c2 = Math.cos(y / 2);
    const c3 = Math.cos(z / 2);
    const s1 = Math.sin(x / 2);
    const s2 = Math.sin(y / 2);
    const s3 = Math.sin(z / 2);

    if (order === 'XYZ') {
      this.x = s1 * c2 * c3 + c1 * s2 * s3;
      this.y = c1 * s2 * c3 - s1 * c2 * s3;
      this.z = c1 * c2 * s3 + s1 * s2 * c3;
      this.w = c1 * c2 * c3 - s1 * s2 * s3;
    } else {
      // YXZ
      this.x = s1 * c2 * c3 + c1 * s2 * s3;
      this.y = c1 * s2 * c3 - s1 * c2 * s3;
      this.z = c1 * c2 * s3 - s1 * s2 * c3;
      this.w = c1 * c2 * c3 + s1 * s2 * s3;
    }
    return this;
  }

  setFromAxisAngle(axis: Vec3Like, angle: number): this {
    const half = angle / 2;
    const s = Math.sin(half);
    const len = Math.sqrt(axis.x * axis.x + axis.y * axis.y + axis.z * axis.z) || 1;
    return this.set(
      (axis.x / len) * s,
      (axis.y / len) * s,
      (axis.z / len) * s,
      Math.cos(half),
    );
  }

  /** 由旋转矩阵（仅取旋转部分）构造 */
  setFromRotationMatrix(m: Mat4Like): this {
    const te = m.elements;
    const m11 = te[0];
    const m12 = te[4];
    const m13 = te[8];
    const m21 = te[1];
    const m22 = te[5];
    const m23 = te[9];
    const m31 = te[2];
    const m32 = te[6];
    const m33 = te[10];
    const trace = m11 + m22 + m33;

    if (trace > 0) {
      const s = 0.5 / Math.sqrt(trace + 1.0);
      this.w = 0.25 / s;
      this.x = (m32 - m23) * s;
      this.y = (m13 - m31) * s;
      this.z = (m21 - m12) * s;
    } else if (m11 > m22 && m11 > m33) {
      const s = 2.0 * Math.sqrt(1.0 + m11 - m22 - m33);
      this.w = (m32 - m23) / s;
      this.x = 0.25 * s;
      this.y = (m12 + m21) / s;
      this.z = (m13 + m31) / s;
    } else if (m22 > m33) {
      const s = 2.0 * Math.sqrt(1.0 + m22 - m11 - m33);
      this.w = (m13 - m31) / s;
      this.x = (m12 + m21) / s;
      this.y = 0.25 * s;
      this.z = (m23 + m32) / s;
    } else {
      const s = 2.0 * Math.sqrt(1.0 + m33 - m11 - m22);
      this.w = (m21 - m12) / s;
      this.x = (m13 + m31) / s;
      this.y = (m23 + m32) / s;
      this.z = 0.25 * s;
    }
    return this;
  }

  /** this = this * q */
  multiply(q: QuatLike): this {
    return this.multiplyQuats(this, q);
  }

  /** this = q * this */
  premultiply(q: QuatLike): this {
    return this.multiplyQuats(q, this);
  }

  multiplyQuats(a: QuatLike, b: QuatLike): this {
    const qax = a.x;
    const qay = a.y;
    const qaz = a.z;
    const qaw = a.w;
    const qbx = b.x;
    const qby = b.y;
    const qbz = b.z;
    const qbw = b.w;

    this.x = qax * qbw + qaw * qbx + qay * qbz - qaz * qby;
    this.y = qay * qbw + qaw * qby + qaz * qbx - qax * qbz;
    this.z = qaz * qbw + qaw * qbz + qax * qby - qay * qbx;
    this.w = qaw * qbw - qax * qbx - qay * qby - qaz * qbz;
    return this;
  }

  conjugate(): this {
    return this.set(-this.x, -this.y, -this.z, this.w);
  }

  invert(): this {
    const dot = this.x * this.x + this.y * this.y + this.z * this.z + this.w * this.w;
    if (dot === 0) return this.set(0, 0, 0, 1);
    return this.set(-this.x / dot, -this.y / dot, -this.z / dot, this.w / dot);
  }

  length(): number {
    return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z + this.w * this.w);
  }

  normalize(): this {
    const len = this.length();
    if (len === 0) return this.identity();
    const inv = 1 / len;
    this.x *= inv;
    this.y *= inv;
    this.z *= inv;
    this.w *= inv;
    return this;
  }

  dot(q: QuatLike): number {
    return this.x * q.x + this.y * q.y + this.z * q.z + this.w * q.w;
  }

  slerp(q: QuatLike, t: number): this {
    if (t === 0) return this;
    if (t === 1) return this.copy(q);

    let cosHalfTheta = this.dot(q);
    let { x, y, z, w } = q as QuatLike;

    if (cosHalfTheta < 0) {
      cosHalfTheta = -cosHalfTheta;
      x = -x;
      y = -y;
      z = -z;
      w = -w;
    }

    if (cosHalfTheta >= 1.0) return this;

    const sqrSinHalfTheta = 1.0 - cosHalfTheta * cosHalfTheta;
    if (sqrSinHalfTheta <= Number.EPSILON) {
      const s = 1 - t;
      this.w = s * this.w + t * w;
      this.x = s * this.x + t * x;
      this.y = s * this.y + t * y;
      this.z = s * this.z + t * z;
      return this.normalize();
    }

    const sinHalfTheta = Math.sqrt(sqrSinHalfTheta);
    const halfTheta = Math.atan2(sinHalfTheta, cosHalfTheta);
    const ratioA = Math.sin((1 - t) * halfTheta) / sinHalfTheta;
    const ratioB = Math.sin(t * halfTheta) / sinHalfTheta;

    this.w = this.w * ratioA + w * ratioB;
    this.x = this.x * ratioA + x * ratioB;
    this.y = this.y * ratioA + y * ratioB;
    this.z = this.z * ratioA + z * ratioB;
    return this;
  }

  equals(q: QuatLike, epsilon = 1e-6): boolean {
    return (
      Math.abs(this.x - q.x) <= epsilon &&
      Math.abs(this.y - q.y) <= epsilon &&
      Math.abs(this.z - q.z) <= epsilon &&
      Math.abs(this.w - q.w) <= epsilon
    );
  }

  /** 旋转一个向量，返回新向量（不修改入参） */
  rotateVec3(v: Vec3Like, out = new Vec3()): Vec3 {
    return out.copy(v).applyQuat(this);
  }

  toArray(out: number[] = [], offset = 0): number[] {
    out[offset] = this.x;
    out[offset + 1] = this.y;
    out[offset + 2] = this.z;
    out[offset + 3] = this.w;
    return out;
  }

  toJSON(): [number, number, number, number] {
    return [this.x, this.y, this.z, this.w];
  }
}
