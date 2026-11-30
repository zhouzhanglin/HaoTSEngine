import { describe, expect, it } from 'vitest';
import { PARTICLE_STRIDE, ParticleSystem } from '../src/index';

const time = (dt: number) => ({ dt, elapsed: 0, frame: 0 });

describe('ParticleSystem', () => {
  it('构造出定长粒子缓冲与固定拓扑的 billboard 几何', () => {
    const fx = new ParticleSystem({ capacity: 8, seed: 7 });
    expect(fx.buffer.length).toBe(8 * PARTICLE_STRIDE);

    const geo = fx.geometry;
    expect(geo.positions.length).toBe(8 * 4 * 3);
    expect(geo.normals.length).toBe(geo.positions.length);
    expect(geo.colors!.length).toBe(geo.positions.length);
    expect(geo.uvs.length).toBe(8 * 4 * 2);
    expect(geo.indices.length).toBe(8 * 6);
    expect(geo.dynamic).toBe(true);
    expect(fx.count).toBe(0);
  });

  it('emit 把粒子写进 buffer，颜色按 alpha 预乘（Unity 顶点色只有 RGB）', () => {
    const fx = new ParticleSystem({
      capacity: 2,
      color: 0xff8040,
      size: 0.4,
      endSize: 0,
      speed: 0,
      lifetime: 1,
      opacity: 1,
      seed: 3,
    });
    fx.emit(1, 1, 2, 3);

    expect(fx.count).toBe(1);
    expect(fx.buffer[0]).toBeCloseTo(1, 6);
    expect(fx.buffer[1]).toBeCloseTo(2, 6);
    expect(fx.buffer[2]).toBeCloseTo(3, 6);
    // 255,128,64 → 1, 0.502, 0.251；t=0 时 alpha=1
    expect(fx.buffer[3]).toBeCloseTo(1, 6);
    expect(fx.buffer[4]).toBeCloseTo(128 / 255, 6);
    expect(fx.buffer[5]).toBeCloseTo(64 / 255, 6);
    expect(fx.buffer[6]).toBeCloseTo(1, 6);
    expect(fx.buffer[7]).toBeCloseTo(0.4, 6);

    // 四个顶点围成初始尺寸的方块，索引首尾相接
    expect(fx.geometry.positions[0]).toBeCloseTo(0.8, 6);
    expect(fx.geometry.positions[3]).toBeCloseTo(1.2, 6);
    expect(fx.geometry.colors![0]).toBeCloseTo(fx.buffer[3], 6);
  });

  it('onUpdate 推进位置、按寿命回收，并让 geometryVersion 每帧增长', () => {
    const fx = new ParticleSystem({ capacity: 4, speed: 0, gravity: { x: 0, y: -2, z: 0 }, lifetime: 0.5, seed: 9 });
    fx.emit(2);
    const before = fx.geometryVersion;

    fx.onUpdate(time(0.25));
    expect(fx.count).toBe(2);
    expect(fx.buffer[1]).toBeLessThan(0);
    expect(fx.geometryVersion).toBe(before + 1);

    fx.onUpdate(time(0.3));
    expect(fx.count).toBe(0);
    expect(fx.buffer[PARTICLE_STRIDE]).toBe(0);
  });

  it('rate 按 dt 自动发射；dt = 0 的暂停帧不推进', () => {
    const fx = new ParticleSystem({ capacity: 32, rate: 10, lifetime: 1, seed: 11 });
    fx.onUpdate(time(0));
    expect(fx.count).toBe(0);

    fx.onUpdate(time(0.5));
    expect(fx.count).toBe(5);

    fx.onUpdate(time(0));
    expect(fx.count).toBe(5);
  });

  it('clear 熄灭全部粒子并把缓冲清零', () => {
    const fx = new ParticleSystem({ capacity: 4, seed: 5 });
    fx.emit(3);
    fx.clear();
    expect(fx.count).toBe(0);
    expect(fx.buffer.every((value) => value === 0)).toBe(true);
    expect(fx.geometry.colors!.every((value) => value === 0)).toBe(true);
  });

  it('colors / sizeVariance 让同一簇粒子有颜色与尺寸层次', () => {
    const fx = new ParticleSystem({
      capacity: 8,
      seed: 4,
      speed: 0,
      lifetime: 1,
      size: 0.4,
      sizeVariance: 0.2,
      colors: [0xff0000, 0x00ff00],
      endColors: [0x880000, 0x008800],
    });
    fx.emit(6);

    const reds = new Set<number>();
    const sizes = new Set<number>();
    for (let i = 0; i < 6; i++) {
      reds.add(fx.buffer[i * PARTICLE_STRIDE + 3]);
      sizes.add(fx.buffer[i * PARTICLE_STRIDE + 7]);
    }
    expect(reds.size).toBeGreaterThan(1);
    expect(sizes.size).toBeGreaterThan(1);
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(0.2);
    for (const size of sizes) expect(size).toBeLessThanOrEqual(0.6);
  });
});
