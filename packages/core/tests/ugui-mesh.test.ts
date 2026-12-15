import { describe, expect, it } from 'vitest';
import {
  GraphicRaycaster,
  MeshGraphic,
  UGUIRoot,
  type IUGUIRenderer,
  type UGUIPropertyDiff,
  type UGUIRenderNode,
} from '../src/ugui';

class SpyRenderer implements IUGUIRenderer {
  created: UGUIRenderNode[] = [];
  updated: Array<{ id: number; changes: UGUIPropertyDiff }> = [];
  createNode(node: UGUIRenderNode): void {
    this.created.push({ ...node, mesh: node.mesh ? { ...node.mesh } : node.mesh });
  }
  moveNode(): void {}
  updateNode(id: number, changes: UGUIPropertyDiff): void {
    this.updated.push({ id, changes });
  }
  removeNode(): void {}
  clear(): void {}
  dispose(): void {}
}

describe('UGUI MeshGraphic', () => {
  it('syncs mesh data and diffs on version bump', () => {
    const renderer = new SpyRenderer();
    const root = new UGUIRoot(renderer, { viewport: { width: 800, height: 600 } });
    const canvas = root.createCanvas('Canvas');

    const obj = root.create('Tri', canvas);
    Object.assign(obj.transform.anchorMin, { x: 0, y: 0 });
    Object.assign(obj.transform.anchorMax, { x: 0, y: 0 });
    Object.assign(obj.transform.pivot, { x: 0, y: 0 });
    Object.assign(obj.transform.sizeDelta, { x: 200, y: 100 });

    const mesh = obj.addComponent(new MeshGraphic());
    mesh.setMesh({
      positions: [100, 0, 200, 100, 0, 100],
      indices: [0, 1, 2],
      uvs: [0.5, 1, 1, 0, 0, 0],
      colors: [1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1],
    });

    root.update(0.016);
    const created = renderer.created.find((n) => n.id === obj.id);
    expect(created?.type).toBe('mesh');
    expect(created?.mesh?.positions).toEqual([100, 0, 200, 100, 0, 100]);
    expect(created?.mesh?.indices).toEqual([0, 1, 2]);
    expect(created?.mesh?.coordinateSpace).toBe('pixel');

    // No change -> no mesh diff
    renderer.updated.length = 0;
    root.update(0.016);
    expect(renderer.updated.some((u) => u.id === obj.id && u.changes.mesh !== undefined)).toBe(false);

    // Update polygon -> mesh diff emitted
    mesh.setRegularPolygon(5, { radii: [1, 0.8, 0.6, 0.9, 0.7] });
    root.update(0.016);
    const meshUpdate = renderer.updated.find((u) => u.id === obj.id && u.changes.mesh !== undefined);
    expect(meshUpdate?.changes.mesh?.coordinateSpace).toBe('normalized');
    expect(meshUpdate?.changes.mesh?.positions.length).toBe((5 + 1) * 2);
    expect(meshUpdate?.changes.mesh?.indices.length).toBe(5 * 3);
  });

  it('triangulates concave polygons accurately and raycasts exact triangles', () => {
    const renderer = new SpyRenderer();
    const root = new UGUIRoot(renderer, { viewport: { width: 800, height: 600 } });
    const canvas = root.createCanvas('Canvas');
    const raycaster = canvas.getComponent(GraphicRaycaster)!;

    // L-shaped concave polygon inside 200x200 rect at (100, 100)
    const obj = root.create('LShape', canvas);
    Object.assign(obj.transform.anchorMin, { x: 0, y: 0 });
    Object.assign(obj.transform.anchorMax, { x: 0, y: 0 });
    Object.assign(obj.transform.pivot, { x: 0, y: 0 });
    Object.assign(obj.transform.anchoredPosition, { x: 100, y: 100 });
    Object.assign(obj.transform.sizeDelta, { x: 200, y: 200 });

    const mesh = obj.addComponent(new MeshGraphic());
    mesh.setPolygon([
      { x: 0, y: 0 },
      { x: 80, y: 0 },
      { x: 80, y: 120 },
      { x: 200, y: 120 },
      { x: 200, y: 200 },
      { x: 0, y: 200 },
    ]);
    root.update(0.016);

    // Inside left vertical bar (local 40, 40 -> world 140, 140)
    expect(raycaster.raycast({ x: 140, y: 140 }).map((h) => h.element)).toEqual([obj]);
    // Inside bottom horizontal bar (local 160, 160 -> world 260, 260)
    expect(raycaster.raycast({ x: 260, y: 260 }).map((h) => h.element)).toEqual([obj]);
    // Inside concave notch (local 150, 50 -> world 250, 150): inside rect, OUTSIDE polygon!
    expect(raycaster.raycast({ x: 250, y: 150 })).toHaveLength(0);

    // Turning off raycastMesh falls back to bounding rect
    mesh.raycastMesh = false;
    expect(raycaster.raycast({ x: 250, y: 150 }).map((h) => h.element)).toEqual([obj]);
  });

  it('supports normalized coordinateSpace and localScale in raycasting', () => {
    const renderer = new SpyRenderer();
    const root = new UGUIRoot(renderer, { viewport: { width: 800, height: 600 } });
    const canvas = root.createCanvas('Canvas');
    const raycaster = canvas.getComponent(GraphicRaycaster)!;

    // Diamond in normalized space: (0.5, 0), (1, 0.5), (0.5, 1), (0, 0.5)
    const obj = root.create('Diamond', canvas);
    Object.assign(obj.transform.anchorMin, { x: 0, y: 0 });
    Object.assign(obj.transform.anchorMax, { x: 0, y: 0 });
    Object.assign(obj.transform.pivot, { x: 0.5, y: 0.5 });
    Object.assign(obj.transform.anchoredPosition, { x: 100, y: 100 });
    Object.assign(obj.transform.sizeDelta, { x: 100, y: 100 }); // worldRect: [50..150, 50..150]

    const mesh = obj.addComponent(new MeshGraphic());
    mesh.setPolygon(
      [
        { x: 0.5, y: 0 },
        { x: 1, y: 0.5 },
        { x: 0.5, y: 1 },
        { x: 0, y: 0.5 },
      ],
      { coordinateSpace: 'normalized' },
    );
    root.update(0.016);

    // Center (100, 100) hits; top-left corner (55, 55) misses diamond
    expect(raycaster.raycast({ x: 100, y: 100 }).map((h) => h.element)).toEqual([obj]);
    expect(raycaster.raycast({ x: 55, y: 55 })).toHaveLength(0);
  });
});
