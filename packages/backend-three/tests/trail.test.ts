import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { TrailRenderer } from '@haots/core';
import { ThreeScene } from '../src/scene';

function frame(scene: ThreeScene): void {
  scene.lateUpdate({ dt: 1 / 60, elapsed: 0, frame: 0 });
}

describe('ThreeScene 拖尾', () => {
  it('建一个动态几何 Mesh，关掉视锥裁剪', () => {
    const scene = new ThreeScene();
    const trail = scene
      .createEntity('trail')
      .addComponent(new TrailRenderer({ segments: 4, width: 0.5 }));

    const object = scene.root.getObjectByName('trail')!;
    const mesh = object.children[0] as THREE.Mesh;

    expect(mesh).toBeInstanceOf(THREE.Mesh);
    expect(mesh.frustumCulled).toBe(false);
    expect(mesh.geometry.getAttribute('position').count).toBe((4 + 1) * 2);
    expect(trail.desc.customGeometry!.dynamic).toBe(true);
  });

  it('push 之后只重传顶点属性，不重建网格/材质', () => {
    const scene = new ThreeScene();
    const trail = scene
      .createEntity('trail')
      .addComponent(new TrailRenderer({ segments: 2, width: 1, minDistance: 0 }));

    const object = scene.root.getObjectByName('trail')!;
    const mesh = object.children[0] as THREE.Mesh;
    const geometry = mesh.geometry;
    const material = mesh.material;
    const attribute = geometry.getAttribute('position') as THREE.BufferAttribute;
    const before = attribute.version;

    trail.push({ x: 0, y: 0, z: 0 });
    trail.push({ x: 1, y: 0, z: 0 });
    frame(scene);

    expect(object.children[0]).toBe(mesh);
    expect(mesh.geometry).toBe(geometry);
    expect(mesh.material).toBe(material);
    expect(attribute.version).toBeGreaterThan(before);

    // 顶点写进了同一份 Float32Array：头部张开 0.5（width 1）
    expect(attribute.array[0]).toBeCloseTo(1, 6);
    expect(attribute.array[1]).toBeCloseTo(0.5, 6);
  });

  it('实体移动后顶点转成本地坐标（世界位置不变）', () => {
    const scene = new ThreeScene();
    const entity = scene.createEntity('trail');
    entity.transform.setPosition(5, 0, 0);
    const trail = entity.addComponent(new TrailRenderer({ segments: 2, minDistance: 0 }));

    trail.push({ x: 5, y: 1, z: 0 });
    frame(scene);

    const mesh = scene.root.getObjectByName('trail')!.children[0] as THREE.Mesh;
    const attribute = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;

    // 单个点：本地坐标 = 世界 - 实体位置 = (0,1,0)
    expect(attribute.array[0]).toBeCloseTo(0, 6);
    expect(attribute.array[1]).toBeCloseTo(1, 6);
  });
});
