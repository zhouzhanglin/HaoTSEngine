import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { LineSet, MeshRenderer } from '@haots/core';
import { ThreeScene } from '../src/scene';

function frame(scene: ThreeScene): void {
  scene.lateUpdate({ dt: 1 / 60, elapsed: 0, frame: 0 });
}

/** 列主序单位旋转 + 平移 */
function translationMatrix(x: number, y: number, z: number): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
}

describe('ThreeScene 线段', () => {
  it('segments 拓扑建 LineSegments，strip 拓扑建 Line', () => {
    const scene = new ThreeScene();

    const segments = scene.createEntity('segments');
    segments.addComponent(new LineSet({ positions: new Float32Array([0, 0, 0, 1, 0, 0]) }));

    const strip = scene.createEntity('strip');
    strip.addComponent(
      new LineSet({ positions: new Float32Array([0, 0, 0, 1, 0, 0]), topology: 'strip' }),
    );

    const segmentsObject = scene.root.getObjectByName('segments')!;
    const stripObject = scene.root.getObjectByName('strip')!;

    expect(segmentsObject.children[0]).toBeInstanceOf(THREE.LineSegments);
    expect(stripObject.children[0]).toBeInstanceOf(THREE.Line);
    expect(stripObject.children[0]).not.toBeInstanceOf(THREE.LineSegments);
  });

  it('切换拓扑会重建对象（两个类不能互转）', () => {
    const scene = new ThreeScene();
    const entity = scene.createEntity('lines');
    const line = entity.addComponent(new LineSet({ positions: new Float32Array([0, 0, 0, 1, 1, 1]) }));

    const object = scene.root.getObjectByName('lines')!;
    expect(object.children[0]).toBeInstanceOf(THREE.LineSegments);

    line.desc = { topology: 'strip' };
    frame(scene);

    expect(object.children[0]).toBeInstanceOf(THREE.Line);
  });

  it('顶点色会开 vertexColors 并写入 color 属性', () => {
    const scene = new ThreeScene();
    const entity = scene.createEntity('colored');
    entity.addComponent(
      new LineSet({
        positions: new Float32Array([0, 0, 0, 1, 0, 0]),
        colors: new Float32Array([1, 0, 0, 0, 1, 0]),
      }),
    );

    const line = scene.root.getObjectByName('colored')!.children[0] as THREE.LineSegments;
    const material = line.material as THREE.LineBasicMaterial;

    expect(material.vertexColors).toBe(true);
    expect(line.geometry.getAttribute('color')).toBeDefined();
  });

  it('就地改写顶点数组只标记重传，不重建几何', () => {
    const scene = new ThreeScene();
    const positions = new Float32Array([0, 0, 0, 1, 0, 0]);
    const entity = scene.createEntity('trail');
    const line = entity.addComponent(new LineSet({ positions }));

    const geometry = (scene.root.getObjectByName('trail')!.children[0] as THREE.LineSegments).geometry;
    const attribute = geometry.getAttribute('position') as THREE.BufferAttribute;
    // three 的 BufferAttribute.needsUpdate 是只写 setter（读出来是 undefined），用 version 判断
    const version = attribute.version;

    positions[3] = 2;
    line.markDirty();
    frame(scene);

    expect(geometry.getAttribute('position')).toBe(attribute);
    expect(attribute.version).toBeGreaterThan(version);
  });
});

describe('ThreeScene 实例化', () => {
  it('instances 建 InstancedMesh，矩阵按实例写入', () => {
    const scene = new ThreeScene();
    const matrices = new Float32Array([
      ...translationMatrix(1, 2, 3),
      ...translationMatrix(-4, 5, 6),
    ]);

    const entity = scene.createEntity('rocks');
    entity.addComponent(new MeshRenderer({ primitive: 'box', instances: { matrices } }));

    const mesh = scene.root.getObjectByName('rocks')!.children[0] as THREE.InstancedMesh;
    expect(mesh).toBeInstanceOf(THREE.InstancedMesh);
    expect(mesh.count).toBe(2);

    const matrix = new THREE.Matrix4();
    mesh.getMatrixAt(0, matrix);
    expect(matrix.elements[12]).toBeCloseTo(1, 6);
    expect(matrix.elements[13]).toBeCloseTo(2, 6);

    mesh.getMatrixAt(1, matrix);
    expect(matrix.elements[12]).toBeCloseTo(-4, 6);
  });

  it('实例数变化会重建对象（InstancedMesh 的 count 构造后固定）', () => {
    const scene = new ThreeScene();
    const entity = scene.createEntity('rocks');
    const renderer = entity.addComponent(
      new MeshRenderer({
        primitive: 'box',
        instances: { matrices: new Float32Array(translationMatrix(0, 0, 0)) },
      }),
    );

    const object = scene.root.getObjectByName('rocks')!;
    const before = object.children[0] as THREE.InstancedMesh;
    expect(before.count).toBe(1);

    renderer.desc = {
      instances: {
        matrices: new Float32Array([...translationMatrix(0, 0, 0), ...translationMatrix(1, 0, 0)]),
      },
    };
    frame(scene);

    const after = object.children[0] as THREE.InstancedMesh;
    expect(after).not.toBe(before);
    expect(after.count).toBe(2);
  });

  it('没有 instances 时仍是普通 Mesh', () => {
    const scene = new ThreeScene();
    const entity = scene.createEntity('plain');
    entity.addComponent(new MeshRenderer({ primitive: 'box' }));

    const mesh = scene.root.getObjectByName('plain')!.children[0];
    expect(mesh).toBeInstanceOf(THREE.Mesh);
    expect(mesh).not.toBeInstanceOf(THREE.InstancedMesh);
  });
});
