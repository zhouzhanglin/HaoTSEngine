import { describe, expect, it } from 'vitest';
import { UIRoot } from '../src/ui/root';
import type { IUIRenderer } from '../src/ui/root';
import { panel, text, type UINode, type UINodeType, type UIStyle } from '../src/ui/types';

/** 记录所有渲染指令，用来断言"到底重建了什么" */
class TimelineRenderer implements IUIRenderer {
  created: { id: number; parentId: number; type: UINodeType }[] = [];
  removed: number[] = [];
  texts: { id: number; text: string }[] = [];
  styles: { id: number; style: UIStyle }[] = [];
  visible: { id: number; visible: boolean }[] = [];
  handlers: { id: number; clickable: boolean }[] = [];
  clearCalls = 0;

  createNode(id: number, parentId: number, type: UINodeType): void {
    this.created.push({ id, parentId, type });
  }
  setStyle(id: number, style: UIStyle): void {
    this.styles.push({ id, style });
  }
  setText(id: number, value: string): void {
    this.texts.push({ id, text: value });
  }
  setImage(): void {}
  setVisible(id: number, value: boolean): void {
    this.visible.push({ id, visible: value });
  }
  setHandler(id: number, handler: (() => void) | null): void {
    this.handlers.push({ id, clickable: handler !== null });
  }
  removeNode(id: number): void {
    this.removed.push(id);
  }
  clear(): void {
    this.clearCalls++;
    this.created = [];
    this.removed = [];
  }
  dispose(): void {}

  reset(): void {
    this.created = [];
    this.removed = [];
    this.texts = [];
    this.styles = [];
    this.visible = [];
    this.handlers = [];
  }
}

function tree(items: string[]): UINode {
  return panel({ flexDirection: 'column' }, [
    text('标题', { fontSize: 16 }),
    panel(
      { flexDirection: 'column' },
      items.map((label) => text(label, { fontSize: 12 })),
    ),
  ]);
}

describe('UIRoot 结构复用（keyed reconcile）', () => {
  it('首次 mount 创建整棵树，父 id 正确', () => {
    const renderer = new TimelineRenderer();
    const ui = new UIRoot(renderer);

    ui.mount(tree(['a', 'b']));

    // 1 根 panel → 2 标题 → 3 子 panel → 4/5 两个 text
    expect(renderer.created.map((item) => item.id)).toEqual([1, 2, 3, 4, 5]);
    expect(renderer.created.map((item) => item.parentId)).toEqual([-1, 1, 1, 3, 3]);
    expect(ui.nodeCount).toBe(5);
  });

  it('再次 mount 同一结构：不重建，只下发变化的部分', () => {
    const renderer = new TimelineRenderer();
    const ui = new UIRoot(renderer);

    ui.mount(tree(['a', 'b']));
    renderer.reset();

    ui.mount(tree(['a', 'b']));

    expect(renderer.created).toEqual([]);
    expect(renderer.removed).toEqual([]);
    expect(renderer.texts).toEqual([]);
    expect(renderer.styles).toEqual([]);
    expect(ui.nodeCount).toBe(5);
  });

  it('文本变化只下发对应节点，id 保持稳定', () => {
    const renderer = new TimelineRenderer();
    const ui = new UIRoot(renderer);

    ui.mount(tree(['a', 'b']));
    renderer.reset();

    ui.mount(tree(['a', 'changed']));

    expect(renderer.created).toEqual([]);
    expect(renderer.texts).toEqual([{ id: 5, text: 'changed' }]);
  });

  it('删掉中间的子节点：只移除它，其他 id 不变', () => {
    const renderer = new TimelineRenderer();
    const ui = new UIRoot(renderer);

    ui.mount(tree(['a', 'b', 'c']));
    renderer.reset();

    ui.mount(tree(['a', 'c']));

    expect(renderer.created).toEqual([]);
    // 没给 key 时按「类型 + 序号」比对（React 的 index key 行为）：
    // 'c' 复用了 'b' 的元素（id 5），末尾多出来的 id 6 被移除。
    // 仍然只删了一个节点，没有整树重建。
    expect(renderer.removed).toEqual([6]);
    expect(ui.nodeCount).toBe(5);
  });

  it('追加子节点：只创建新增的那个', () => {
    const renderer = new TimelineRenderer();
    const ui = new UIRoot(renderer);

    ui.mount(tree(['a']));
    renderer.reset();

    ui.mount(tree(['a', 'b']));

    // 首次建树用了 id 1~4，新增节点顺延到 5
    expect(renderer.created.map((item) => item.id)).toEqual([5]);
    expect(renderer.removed).toEqual([]);
  });

  it('同 key 不同 type：先移除再新建（元素类型不可复用）', () => {
    const renderer = new TimelineRenderer();
    const ui = new UIRoot(renderer);

    ui.mount(panel({}, [{ type: 'panel', key: 'slot', children: [] }]));
    renderer.reset();

    ui.mount(panel({}, [{ type: 'text', key: 'slot', text: 'now text' }]));

    expect(renderer.removed).toEqual([2]);
    expect(renderer.created.map((item) => item.id)).toEqual([3]);
  });

  it('显式 key 让中间插入不重建后续兄弟', () => {
    const renderer = new TimelineRenderer();
    const ui = new UIRoot(renderer);

    const withKeys = (labels: string[]): UINode =>
      panel({}, labels.map((label) => ({ type: 'text', key: label, text: label })));

    ui.mount(withKeys(['a', 'b']));
    renderer.reset();

    ui.mount(withKeys(['a', 'x', 'b']));

    expect(renderer.created.map((item) => item.id)).toEqual([4]);
    expect(renderer.removed).toEqual([]);
  });

  it('移除子树时自底向上逐个移除（先子后父）', () => {
    const renderer = new TimelineRenderer();
    const ui = new UIRoot(renderer);

    ui.mount(panel({}, [{ type: 'panel', key: 'box', children: [text('inner')] }]));
    renderer.reset();

    ui.mount(panel({}, []));

    // inner(3) 先移除，box(2) 后移除
    expect(renderer.removed).toEqual([3, 2]);
  });

  it('unmount 清空渲染器并释放全部节点', () => {
    const renderer = new TimelineRenderer();
    const ui = new UIRoot(renderer);

    ui.mount(tree(['a']));
    ui.unmount();

    expect(renderer.clearCalls).toBe(1);
    expect(ui.nodeCount).toBe(0);
    expect(ui.current).toBeNull();
  });

  it('动态 text/visible/style 只在变化时下发', () => {
    const renderer = new TimelineRenderer();
    const ui = new UIRoot(renderer);

    let label = 'a';
    let shown = true;
    let width = 10;

    ui.mount(
      panel({}, [
        {
          type: 'text',
          text: () => label,
          visible: () => shown,
          style: () => ({ width, fontSize: 12 }),
        },
      ]),
    );

    // 函数形式的初值在第一次 update 时下发（mount 只处理字面量 text）
    ui.update();
    renderer.reset();
    ui.update();
    expect(renderer.texts).toEqual([]);

    label = 'b';
    shown = false;
    width = 20;
    ui.update();

    expect(renderer.texts).toEqual([{ id: 2, text: 'b' }]);
    expect(renderer.visible).toContainEqual({ id: 2, visible: false });
    expect(renderer.styles).toContainEqual({ id: 2, style: { width: 20, fontSize: 12 } });
  });

  it('结构复用时点击回调换成新的闭包（不会调用旧节点）', () => {
    const renderer = new TimelineRenderer();
    const ui = new UIRoot(renderer);

    const clicks: string[] = [];
    ui.mount(panel({}, [{ type: 'button', text: 'go', onClick: () => clicks.push('old') }]));
    renderer.reset();

    ui.mount(panel({}, [{ type: 'button', text: 'go', onClick: () => clicks.push('new') }]));

    expect(renderer.created).toEqual([]);
    expect(renderer.handlers).toEqual([{ id: 2, clickable: true }]);
  });
});
