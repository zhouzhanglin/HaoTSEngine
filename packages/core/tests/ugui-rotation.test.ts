import { describe, expect, it } from 'vitest';
import { GraphicRaycaster, Image, RectMask2D, TweenSystem, UGUIRoot, type UGUIRenderNode, type UGUIPropertyDiff } from '../src/index';

function setup() {
  const created: UGUIRenderNode[] = [];
  const updated: Array<{ id: number; changes: UGUIPropertyDiff }> = [];
  const renderer = {
    createNode: (n: UGUIRenderNode) => created.push(n),
    updateNode: (id: number, changes: UGUIPropertyDiff) => updated.push({ id, changes }),
    moveNode() {}, removeNode() {}, clear() {}, dispose() {},
  };
  const root = new UGUIRoot(renderer, { viewport: { width: 400, height: 300 } });
  const canvas = root.createCanvas();
  const parent = root.create('parent', canvas);
  const child = root.create('child', parent);
  child.addComponent(new Image());
  return { root, canvas, parent, child, created, updated };
}

describe('UGUI rotation', () => {
  it('uses clockwise degrees around the pivot for rendering and hit testing', () => {
    const { root, canvas, child, created, updated } = setup();
    const t = child.transform;
    t.sizeDelta.x = 100;
    t.sizeDelta.y = 20;
    t.localRotation = 90;
    root.update(0);
    expect(created.find(n => n.id === child.id)?.rotation).toBe(90);
    const center = t.localToWorldPoint(50, 10);
    const inside = t.localToWorldPoint(90, 10);
    expect(inside.x).toBeCloseTo(center.x);
    expect(inside.y).toBeCloseTo(center.y + 40);
    expect(t.contains(inside.x, inside.y)).toBe(true);
    expect(t.contains(center.x + 40, center.y)).toBe(false);
    expect(canvas.getComponent(GraphicRaycaster)!.raycast(inside).some(h => h.element === child)).toBe(true);
    t.localRotation = 0;
    root.update(0);
    expect(updated.some(u => u.id === child.id && u.changes.rotation === 0)).toBe(true);
  });

  it('round trips nested rotations, nonuniform and mirrored scales with off-center pivots', () => {
    const { root, parent, child } = setup();
    parent.transform.localRotation = 35;
    parent.transform.localScale.x = -2;
    parent.transform.localScale.y = 0.6;
    parent.transform.pivot.x = 0.1;
    child.transform.localRotation = -61;
    child.transform.localScale.x = 0.7;
    child.transform.localScale.y = 1.8;
    child.transform.pivot.y = 0.2;
    parent.addComponent(new RectMask2D());
    root.update(0);
    const t = child.transform;
    const p = t.localToWorldPoint(13, 29);
    const local = t.worldToLocalPoint(p.x, p.y)!;
    expect(local.x).toBeCloseTo(13);
    expect(local.y).toBeCloseTo(29);
    child.transform.localScale.x = 0;
    expect(t.worldToLocalPoint(p.x, p.y)).toBeNull();
  });

  it('tweens rotation without changing layout', () => {
    const { root, child } = setup();
    root.update(0);
    const before = { ...child.transform.worldRect };
    const tweens = new TweenSystem();
    tweens.ugui(child).rotateTo(180, 1, { ease: 'Linear' });
    tweens.update(0.5);
    root.update(0);
    expect(child.transform.localRotation).toBeCloseTo(90);
    expect(child.transform.worldRect).toEqual(before);
  });
});
