import { describe, expect, it } from 'vitest';
import { SceneBase, TrailRenderer } from '../src/index';

class TestScene extends SceneBase {}

function vert(positions: Float32Array, index: number): [number, number, number] {
  const o = index * 3;
  return [positions[o], positions[o + 1], positions[o + 2]];
}

function expectVertex(positions: Float32Array, index: number, x: number, y: number, z: number): void {
  const [vx, vy, vz] = vert(positions, index);
  expect(vx).toBeCloseTo(x, 6);
  expect(vy).toBeCloseTo(y, 6);
  expect(vz).toBeCloseTo(z, 6);
}

describe('TrailRenderer 几何', () => {
  it('顶点/索引数固定，UV 沿长度 0→1，材质走 unlit + additive', () => {
    const trail = new TrailRenderer({ segments: 4 });
    const geo = trail.desc.customGeometry!;

    expect(geo.positions.length).toBe((4 + 1) * 2 * 3);
    expect(geo.normals.length).toBe(geo.positions.length);
    expect(geo.uvs.length).toBe((4 + 1) * 2 * 2);
    expect(geo.indices.length).toBe(4 * 6);
    expect(geo.dynamic).toBe(true);

    expect(trail.desc.unlit).toBe(true);
    expect(trail.desc.blending).toBe('additive');
    expect(trail.desc.castShadow).toBe(false);

    expect(geo.uvs[1]).toBe(0); // 头：v = 0
    expect(geo.uvs[4 * 4 + 1]).toBe(1); // 尾：v = 1
  });

  it('只有一个点时整条带压成一个点（不出横向色块）', () => {
    const trail = new TrailRenderer({ segments: 2, width: 1 });
    const positions = trail.desc.customGeometry!.positions;

    trail.push({ x: 1, y: 2, z: 3 });
    expect(trail.pointCount).toBe(1);

    for (let i = 0; i < 6; i++) expectVertex(positions, i, 1, 2, 3);
  });

  it('头部按 width 向两侧展开，宽度方向 = 切线 × up', () => {
    const trail = new TrailRenderer({
      segments: 2,
      width: 1,
      taper: false,
      minDistance: 0,
      up: { x: 0, y: 0, z: 1 },
    });
    const positions = trail.desc.customGeometry!.positions;

    trail.push({ x: 0, y: 0, z: 0 });
    trail.push({ x: 1, y: 0, z: 0 });

    // 头点是 (1,0,0)，切线 = 旧点 - 头点 = (-1,0,0)，side = (0,1,0) → y 上张开 0.5
    expectVertex(positions, 0, 1, 0.5, 0);
    expectVertex(positions, 1, 1, -0.5, 0);
  });

  it('taper 打开时尾部宽度收到 0', () => {
    const trail = new TrailRenderer({ segments: 2, width: 1, minDistance: 0 });
    const positions = trail.desc.customGeometry!.positions;

    trail.push({ x: 0, y: 0, z: 0 });
    trail.push({ x: 2, y: 0, z: 0 });

    expectVertex(positions, 4, 0, 0, 0);
    expectVertex(positions, 5, 0, 0, 0);
  });

  it('小于 minDistance 的移动被丢掉', () => {
    const trail = new TrailRenderer({ segments: 4, minDistance: 0.1 });

    expect(trail.push({ x: 0, y: 0, z: 0 })).toBe(true);
    expect(trail.push({ x: 0.05, y: 0, z: 0 })).toBe(false);
    expect(trail.pointCount).toBe(1);

    expect(trail.push({ x: 0.2, y: 0, z: 0 })).toBe(true);
    expect(trail.pointCount).toBe(2);
  });

  it('点数封顶在 segments + 1（定长缓冲）', () => {
    const trail = new TrailRenderer({ segments: 3, minDistance: 0 });

    for (let i = 0; i < 20; i++) trail.push({ x: i, y: 0, z: 0 });

    expect(trail.pointCount).toBe(4);
    // 头部仍然是最新的点（默认 width 0.2、taper 打开 → 头部半宽 0.1）
    expectVertex(trail.desc.customGeometry!.positions, 0, 19, 0.1, 0);
  });

  it('顶点写的是实体本地坐标（实体位移后尾巴留在世界原位）', () => {
    const scene = new TestScene();
    const entity = scene.createEntity('trail');
    entity.transform.setPosition(10, 0, 0);

    const trail = entity.addComponent(
      new TrailRenderer({ segments: 2, width: 1, taper: false, minDistance: 0 }),
    );
    trail.push({ x: 10, y: 0, z: 0 });

    // 世界 (10,0,0) 落在实体本地原点
    expectVertex(trail.desc.customGeometry!.positions, 0, 0, 0, 0);
  });

  it('push 只涨 geometryVersion，不动材质 version；clear 清空顶点', () => {
    const trail = new TrailRenderer({ segments: 2, minDistance: 0 });
    const positions = trail.desc.customGeometry!.positions;

    const version = trail.version;
    const geometryVersion = trail.geometryVersion;

    trail.push({ x: 0, y: 0, z: 0 });
    expect(trail.geometryVersion).toBe(geometryVersion + 1);
    expect(trail.version).toBe(version);

    trail.setColor(0xff0000);
    expect(trail.version).toBe(version + 1);
    expect(trail.desc.color).toBe(0xff0000);

    trail.clear();
    expect(trail.pointCount).toBe(0);
    expect(positions.every((value) => value === 0)).toBe(true);
  });

  it('lifetime 到点就把尾巴淘汰（onUpdate 驱动时钟）', () => {
    const trail = new TrailRenderer({ segments: 4, minDistance: 0, lifetime: 0.5 });

    trail.push({ x: 0, y: 0, z: 0 });
    trail.onUpdate({ dt: 0.2, elapsed: 0.2, frame: 1 });
    trail.push({ x: 1, y: 0, z: 0 });
    expect(trail.pointCount).toBe(2);
    expect(trail.time).toBeCloseTo(0.2, 6);

    // 时钟 (0.51) - 尾点采样时刻 (0) > 0.5 → 淘汰；头点年龄 0.31 仍保留
    trail.onUpdate({ dt: 0.31, elapsed: 0.51, frame: 2 });
    expect(trail.pointCount).toBe(1);
  });

  it('超过 breakDistance 时断开，不拉出一条长带', () => {
    const trail = new TrailRenderer({
      segments: 3,
      width: 1,
      taper: false,
      minDistance: 0,
      breakDistance: 1,
    });
    const positions = trail.desc.customGeometry!.positions;

    trail.push({ x: 0, y: 0, z: 0 });
    trail.push({ x: 5, y: 0, z: 0 }); // 距离 5 > 1 → 断开

    // 断开段的两个端点都压成 0 宽
    expectVertex(positions, 0, 5, 0, 0);
    expectVertex(positions, 1, 5, 0, 0);
    expectVertex(positions, 2, 0, 0, 0);
    expectVertex(positions, 3, 0, 0, 0);
  });

  it('没有 breakDistance 时同样的两点会连成一条带', () => {
    const trail = new TrailRenderer({ segments: 3, width: 1, taper: false, minDistance: 0 });
    const positions = trail.desc.customGeometry!.positions;

    trail.push({ x: 0, y: 0, z: 0 });
    trail.push({ x: 5, y: 0, z: 0 });

    expectVertex(positions, 0, 5, 0.5, 0);
    expectVertex(positions, 1, 5, -0.5, 0);
  });

  it('setWidth / setUp 会重算顶点', () => {
    const trail = new TrailRenderer({ segments: 2, width: 1, taper: false, minDistance: 0 });
    const positions = trail.desc.customGeometry!.positions;

    trail.push({ x: 0, y: 0, z: 0 });
    trail.push({ x: 1, y: 0, z: 0 });
    expectVertex(positions, 0, 1, 0.5, 0);

    trail.setWidth(2);
    expectVertex(positions, 0, 1, 1, 0);

    // up 换成 +Y：宽度方向变成切线 × up = (-1,0,0) × (0,1,0) = (0,0,-1)
    trail.setUp({ x: 0, y: 1, z: 0 });
    expectVertex(positions, 0, 1, 0, -1);
  });
});
