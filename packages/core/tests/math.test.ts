import { describe, expect, it } from 'vitest';
import { Mat4, Quat, Vec3 } from '../src/index';

const HALF_PI = Math.PI / 2;

describe('Vec3', () => {
  it('支持基础运算且不产生 NaN', () => {
    const a = new Vec3(1, 2, 3);
    const b = new Vec3(4, 5, 6);

    expect(a.clone().add(b).toJSON()).toEqual([5, 7, 9]);
    expect(a.dot(b)).toBe(32);
    expect(a.clone().cross(b).toJSON()).toEqual([-3, 6, -3]);
    expect(new Vec3(3, 0, 4).length()).toBe(5);
    expect(new Vec3(3, 0, 4).normalize().length()).toBeCloseTo(1, 10);
    expect(new Vec3().normalize().toJSON()).toEqual([0, 0, 0]);
  });

  it('长度与距离在浮点误差内一致', () => {
    const a = new Vec3(1, 2, 2);
    expect(a.lengthSq()).toBe(9);
    expect(a.distanceTo(new Vec3(1, 2, 2))).toBe(0);
    expect(a.distanceTo(new Vec3(4, 6, 2))).toBe(5);
  });
});

describe('Quat', () => {
  it('绕 Y 轴 90 度后，-Z 前方变为 -X', () => {
    const q = new Quat().setFromEuler(0, HALF_PI, 0);
    const forward = new Vec3(0, 0, -1).applyQuat(q);
    expect(forward.x).toBeCloseTo(-1, 6);
    expect(forward.y).toBeCloseTo(0, 6);
    expect(forward.z).toBeCloseTo(0, 6);
  });

  it('四元数与旋转矩阵互相转换保持一致', () => {
    const q = new Quat().setFromEuler(0.3, -0.7, 0.2, 'XYZ');
    const m = new Mat4().compose(new Vec3(0, 0, 0), q, new Vec3(1, 1, 1));
    const back = m.toQuat();

    // 四元数 q 与 -q 表示同一旋转
    const same = q.equals(back, 1e-6) || q.equals({ x: -back.x, y: -back.y, z: -back.z, w: -back.w }, 1e-6);
    expect(same).toBe(true);
  });

  it('逆旋转可以还原向量', () => {
    const q = new Quat().setFromEuler(0.4, 0.9, -0.2);
    const v = new Vec3(1, 2, 3);
    const rotated = v.clone().applyQuat(q);
    const restored = rotated.applyQuat(q.clone().invert());

    expect(restored.x).toBeCloseTo(1, 5);
    expect(restored.y).toBeCloseTo(2, 5);
    expect(restored.z).toBeCloseTo(3, 5);
  });
});

describe('Mat4', () => {
  it('compose 后 invert 能还原点坐标', () => {
    const m = new Mat4().compose(
      new Vec3(3, -4, 5),
      new Quat().setFromEuler(0.2, 0.5, 0.1),
      new Vec3(2, 2, 2),
    );
    const p = new Vec3(1, 1, 1);
    const world = p.clone().applyMat4(m);
    const local = world.clone().applyMat4(m.clone().invert());

    expect(local.x).toBeCloseTo(1, 4);
    expect(local.y).toBeCloseTo(1, 4);
    expect(local.z).toBeCloseTo(1, 4);
  });

  it('lookAt 使 -Z 指向目标', () => {
    const m = new Mat4().lookAt(new Vec3(0, 0, 0), new Vec3(0, 0, -5));
    const forward = new Vec3(0, 0, -1).applyMat4(m);
    expect(forward.x).toBeCloseTo(0, 6);
    expect(forward.y).toBeCloseTo(0, 6);
    expect(forward.z).toBeCloseTo(-1, 6);
  });

  it('单位矩阵不改变点', () => {
    const p = new Vec3(7, -3, 2);
    expect(p.clone().applyMat4(new Mat4()).toJSON()).toEqual([7, -3, 2]);
  });
});
