import { describe, expect, it, vi } from 'vitest';
import { UIToolkitRenderer } from '../src/ui-uitoolkit';
import type { PuertsBridge } from '../src/bridge';

/** 只关心 UI 样式/节点相关的假桥接 */
function createFakeBridge() {
  const styleClasses = new Map<number, string>();
  const calls = {
    classRegistrations: 0,
    batches: [] as string[],
    direct: [] as string[],
    removed: [] as number[],
    cleared: 0,
  };

  const bridge = {
    UICreateNode: vi.fn(),
    UISetClickable: vi.fn(),
    UIRemoveNode: (id: number) => calls.removed.push(id),
    UIClear: () => {
      calls.cleared++;
      styleClasses.clear();
    },
    UISetStyleClass: (styleId: number, packed: string) => {
      calls.classRegistrations++;
      styleClasses.set(styleId, packed);
    },
    UISetStyleIds: (packed: string) => {
      calls.batches.push(packed);
    },
    UISetStyles: (id: number, packed: string) => {
      calls.direct.push(`${id}:${packed}`);
    },
    UISetText: vi.fn(),
    UISetImage: vi.fn(),
    UISetVisible: vi.fn(),
  };

  return { bridge: bridge as unknown as PuertsBridge, calls, styleClasses };
}

describe('UIToolkitRenderer 样式表（style token 缓存）', () => {
  it('相同样式只登记一次，批量下发 id:styleId', () => {
    const { bridge, calls } = createFakeBridge();
    const renderer = new UIToolkitRenderer(bridge);

    renderer.setStyle(1, { fontSize: 12, color: '#fff' });
    renderer.setStyle(2, { fontSize: 12, color: '#fff' });
    renderer.flush();

    expect(calls.classRegistrations).toBe(1);
    expect(calls.batches).toHaveLength(1);
    // 一条批量里同时包含两个节点
    expect(calls.batches[0].split('\u001f')).toEqual(['1:1', '2:1']);
    expect(calls.direct).toEqual([]);
  });

  it('同一节点重复应用同一份样式：整条跳过', () => {
    const { bridge, calls } = createFakeBridge();
    const renderer = new UIToolkitRenderer(bridge);

    renderer.setStyle(1, { fontSize: 12 });
    renderer.flush();
    calls.batches.length = 0;

    renderer.setStyle(1, { fontSize: 12 });
    renderer.flush();

    expect(calls.batches).toEqual([]);
    expect(calls.classRegistrations).toBe(1);
  });

  it('样式变化时用新的 styleId，节点 id 不变', () => {
    const { bridge, calls } = createFakeBridge();
    const renderer = new UIToolkitRenderer(bridge);

    renderer.setStyle(1, { fontSize: 12 });
    renderer.flush();
    calls.batches.length = 0;

    renderer.setStyle(1, { fontSize: 16 });
    renderer.flush();

    expect(calls.classRegistrations).toBe(2);
    expect(calls.batches[0]).toBe('1:2');
  });

  it('动态样式直接下发，不占样式表', () => {
    const { bridge, calls } = createFakeBridge();
    const renderer = new UIToolkitRenderer(bridge);

    renderer.setStyle(7, { translate: [3, 4] }, 'dynamic');
    renderer.flush();

    expect(calls.classRegistrations).toBe(0);
    expect(calls.batches).toEqual([]);
    expect(calls.direct).toHaveLength(1);
    expect(calls.direct[0]).toContain('translate=3px 4px');
  });

  it('移除节点会带上 UIRemoveNode，并清掉本地样式记录', () => {
    const { bridge, calls } = createFakeBridge();
    const renderer = new UIToolkitRenderer(bridge);

    renderer.setStyle(1, { fontSize: 12 });
    renderer.flush();
    renderer.removeNode(1);

    expect(calls.removed).toEqual([1]);

    // 移除后再设同样式：因为记录已清，需要重新入队
    calls.batches.length = 0;
    renderer.setStyle(1, { fontSize: 12 });
    renderer.flush();
    expect(calls.batches).toEqual(['1:1']);
  });

  it('clear 重置本地样式表（id 从 1 重排，不会串到新树上）', () => {
    const { bridge, calls } = createFakeBridge();
    const renderer = new UIToolkitRenderer(bridge);

    renderer.setStyle(1, { fontSize: 12 });
    renderer.flush();
    renderer.clear();
    calls.batches.length = 0;

    renderer.setStyle(1, { fontSize: 12 });
    renderer.flush();

    // 重新登记（C# 侧 UIClear 也清空了样式表），styleId 重新从 1 开始
    expect(calls.classRegistrations).toBe(2);
    expect(calls.batches).toEqual(['1:1']);
    expect(calls.cleared).toBe(1);
  });
});
