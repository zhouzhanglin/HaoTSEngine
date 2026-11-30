import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ParticleSystem } from '@haots/core';
import { ThreeScene } from '../src/scene';

function frame(scene: ThreeScene): void {
  scene.lateUpdate({ dt: 1 / 60, elapsed: 0, frame: 0 });
}

describe('ThreeScene 粒子', () => {
  it('建常驻 Points，直接引用 core 的 buffer，关闭视锥裁剪', () => {
    const scene = new ThreeScene();
    const fx = scene
      .createEntity('fx')
      .addComponent(new ParticleSystem({ capacity: 8, seed: 1 }));

    const points = scene.root.getObjectByName('fx')!.children[0] as THREE.Points;
    expect(points).toBeInstanceOf(THREE.Points);
    expect(points.frustumCulled).toBe(false);
    expect(points.geometry.getAttribute('position').count).toBe(8);
    expect(points.geometry.getAttribute('aSize')).toBeDefined();

    const position = points.geometry.getAttribute('position') as THREE.InterleavedBufferAttribute;
    expect(position.array).toBe(fx.buffer);
  });

  it('发射后只标脏缓冲并更新绘制数量，不重建 Points/材质', () => {
    const scene = new ThreeScene();
    const fx = scene
      .createEntity('fx')
      .addComponent(new ParticleSystem({ capacity: 4, seed: 2 }));

    const points = scene.root.getObjectByName('fx')!.children[0] as THREE.Points;
    const geometry = points.geometry;
    const material = points.material;
    const position = geometry.getAttribute('position') as THREE.InterleavedBufferAttribute;
    const before = position.data.version;

    fx.emit(2, 3, 4, 5);
    frame(scene);

    expect(scene.root.getObjectByName('fx')!.children[0]).toBe(points);
    expect(points.geometry).toBe(geometry);
    expect(points.material).toBe(material);
    expect(position.data.version).toBeGreaterThan(before);
    expect(geometry.drawRange.count).toBe(2);
    expect(position.array[0]).toBeCloseTo(3, 6);
    expect(position.array[1]).toBeCloseTo(4, 6);
    expect(position.array[2]).toBeCloseTo(5, 6);
  });

  it('抬组件后 Points 被移除', () => {
    const scene = new ThreeScene();
    const entity = scene.createEntity('fx');
    const fx = entity.addComponent(new ParticleSystem({ capacity: 2 }));
    const object = scene.root.getObjectByName('fx')!;
    expect(object.children).toHaveLength(1);

    entity.removeComponent(fx);
    expect(object.children).toHaveLength(0);
  });
});
