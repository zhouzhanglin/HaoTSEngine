import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { UGUIRenderNode } from '@haots/core';
import { ThreeUGUIRenderer } from '../src/ugui';

function fakeRenderer(): THREE.WebGLRenderer {
  return {
    domElement: { clientWidth: 640, clientHeight: 360 },
    render: () => {},
    clearDepth: () => {},
    autoClear: true,
    localClippingEnabled: false,
    getPixelRatio: () => 1,
  } as unknown as THREE.WebGLRenderer;
}

describe('ThreeUGUIRenderer custom mesh node', () => {
  it('builds BufferGeometry with pixel/normalized coords, indices, and multiplied vertex colors', () => {
    const renderer = new ThreeUGUIRenderer(fakeRenderer());
    renderer.createNode({
      id: 1,
      parentId: -1,
      type: 'canvas',
      rect: { x: 0, y: 0, width: 640, height: 360 },
      active: true,
      renderOrder: 0,
      canvas: { renderMode: 'Overlay', scaleFactor: 1, sortOrder: 0 },
    });

    const node: UGUIRenderNode = {
      id: 2,
      parentId: 1,
      type: 'mesh',
      rect: { x: 0, y: 0, width: 200, height: 100 },
      active: true,
      renderOrder: 1,
      color: { r: 255, g: 255, b: 255, a: 0.5 },
      mesh: {
        positions: [0, 0, 200, 0, 100, 100],
        indices: [0, 1, 2],
        uvs: [0, 1, 1, 1, 0.5, 0],
        colors: [1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 0.5],
        coordinateSpace: 'pixel',
        version: 1,
      },
    };
    renderer.createNode(node);

    const record = (renderer as unknown as { records: Map<number, { geometry: THREE.BufferGeometry; mesh: THREE.Mesh }> }).records.get(2)!;
    const pos = record.geometry.getAttribute('position') as THREE.BufferAttribute;
    const col = record.geometry.getAttribute('color') as THREE.BufferAttribute;
    const idx = record.geometry.getIndex()!;

    // Pixel (0, 0) -> centered (-100, +50), (200, 0) -> (+100, +50), (100, 100) -> (0, -50)
    expect(pos.count).toBe(3);
    expect(pos.getX(0)).toBeCloseTo(-100);
    expect(pos.getY(0)).toBeCloseTo(50);
    expect(pos.getX(1)).toBeCloseTo(100);
    expect(pos.getY(1)).toBeCloseTo(50);
    expect(pos.getX(2)).toBeCloseTo(0);
    expect(pos.getY(2)).toBeCloseTo(-50);

    expect(Array.from(idx.array)).toEqual([0, 1, 2]);

    // Alpha multiplied: base 0.5 * vertex [1, 1, 0.5] = [0.5, 0.5, 0.25]
    expect(col.getW(0)).toBeCloseTo(0.5);
    expect(col.getW(2)).toBeCloseTo(0.25);

    // Switch to normalized space and resize rect -> geometry updates automatically
    renderer.updateNode(2, {
      mesh: {
        positions: [0, 0, 1, 0, 0.5, 1],
        indices: [0, 1, 2],
        coordinateSpace: 'normalized',
        version: 2,
      },
    });
    renderer.updateNode(2, { rect: { x: 0, y: 0, width: 400, height: 200 } });

    const pos2 = record.geometry.getAttribute('position') as THREE.BufferAttribute;
    expect(pos2.getX(0)).toBeCloseTo(-200);
    expect(pos2.getY(0)).toBeCloseTo(100);
    expect(pos2.getX(1)).toBeCloseTo(200);
    expect(pos2.getY(2)).toBeCloseTo(-100);
  });
});
