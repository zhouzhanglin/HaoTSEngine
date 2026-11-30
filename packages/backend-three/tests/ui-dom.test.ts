import { afterEach, describe, expect, it, vi } from 'vitest';
import { DomUIRenderer } from '../src/ui-dom';

/**
 * node 环境没有 DOM：手工搭一个能记录 createElement 调用的假 document。
 * 只需要覆盖 DomUIRenderer 构造/清空路径会碰到的 API；真正的 mount 行为
 * 由浏览器与 Unity 端验证，这里重点断言「DOM 根是否被创建」。
 */
function installFakeDocument(): { created: Array<Record<string, any>> } {
  const created: Array<Record<string, any>> = [];
  const fakeDocument = {
    createElement: vi.fn((tag: string) => {
      const el: Record<string, any> = {
        tag,
        style: {},
        attributes: new Map<string, string>(),
        children: [] as unknown[],
        textContent: '',
        setAttribute(key: string, value: string) {
          this.attributes.set(key, value);
        },
        appendChild(child: unknown) {
          this.children.push(child);
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        replaceChildren() {
          this.children.length = 0;
        },
        remove() {},
      };
      created.push(el);
      return el;
    }),
    head: { appendChild: vi.fn() },
  };
  vi.stubGlobal('document', fakeDocument);
  // loadSlices/loadAtlases 有 fetch 守护（typeof fetch === 'undefined' 时跳过），避免发真实请求
  vi.stubGlobal('fetch', undefined);
  return { created };
}

/** 未 mount 时任何 renderer 方法都不该碰到 DOM 根 */
function createdUiRoots(created: Array<Record<string, any>>): Array<Record<string, any>> {
  return created.filter((el) => el.attributes.get('data-haots-ui') === '1');
}

describe('DomUIRenderer（声明式 DOM 根惰性创建）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('构造后未 mount UI：不创建 data-haots-ui 根，不触碰容器', () => {
    const { created } = installFakeDocument();
    const container = { appendChild: vi.fn(), removeChild: vi.fn() };

    const renderer = new DomUIRenderer(container as unknown as HTMLElement, 1280, 720);
    // UIRoot 未 mount 时也会调用的清空路径必须安全跳过（不抛错、不建根）
    renderer.clear();
    renderer.dispose();
    // resize 回调引用的 applyUiScale 同样要在 root 为空时安全
    (renderer as unknown as { applyUiScale: () => void }).applyUiScale();

    expect(createdUiRoots(created)).toHaveLength(0);
    expect(container.appendChild).not.toHaveBeenCalled();
    expect(container.removeChild).not.toHaveBeenCalled();
  });

  it('mount 后根节点才出现：挂在容器上、命中标记保留', () => {
    const { created } = installFakeDocument();
    const container = { appendChild: vi.fn() };
    const renderer = new DomUIRenderer(container as unknown as HTMLElement);

    expect(createdUiRoots(created)).toHaveLength(0);
    renderer.createNode(1, -1, 'panel', {
      element: { name: 'panel' },
    } as never);

    const roots = createdUiRoots(created);
    expect(roots).toHaveLength(1);
    expect(container.appendChild).toHaveBeenCalledWith(roots[0]);

    // 二次 mount（复用）不应再建第二个根
    renderer.createNode(2, 1, 'panel', { element: { name: 'child' } } as never);
    expect(createdUiRoots(created)).toHaveLength(1);
  });
});

describe('loadHaoTSFonts（字体就绪回调）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules(); // fontsLoaded 是模块级状态，每个用例要全新实例
  });

  it('document.fonts 可用：等 load 完成后回调一次且幂等', async () => {
    const loads = vi.fn(() => Promise.resolve([]));
    vi.stubGlobal('document', { fonts: { load: loads } });
    const { loadHaoTSFonts } = await import('../src/ui-dom');

    const onReady = vi.fn();
    loadHaoTSFonts(onReady);
    expect(loads).toHaveBeenCalledTimes(2); // 400 / 700 两档
    expect(loads).toHaveBeenCalledWith("400 16px 'HaoTS Sans'");
    expect(loads).toHaveBeenCalledWith("700 16px 'HaoTS Sans'");

    await Promise.resolve();
    await Promise.resolve();
    expect(onReady).toHaveBeenCalledTimes(1);

    loadHaoTSFonts(onReady);
    expect(onReady).toHaveBeenCalledTimes(1); // 幂等
  });

  it('load 失败也回调（不阻塞光栅）', async () => {
    vi.stubGlobal('document', { fonts: { load: () => Promise.reject(new Error('offline')) } });
    const { loadHaoTSFonts } = await import('../src/ui-dom');
    const failed = vi.fn();
    loadHaoTSFonts(failed);
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
  });

  it('无 document.fonts 环境立即回调', async () => {
    vi.stubGlobal('document', { head: {} });
    const { loadHaoTSFonts } = await import('../src/ui-dom');
    const immediate = vi.fn();
    loadHaoTSFonts(immediate);
    expect(immediate).toHaveBeenCalledTimes(1);
  });
});
