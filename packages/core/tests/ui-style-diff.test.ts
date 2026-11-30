import { describe, expect, it } from 'vitest';
import { UIRoot, type IUIRenderer, type UIStyle } from '../src/index';

/** 记录每次 setStyle 的样式快照，用来验证「什么时候会重推」 */
class RecordingRenderer implements IUIRenderer {
  readonly styles: UIStyle[] = [];

  createNode(): void {}
  setStyle(_id: number, style: UIStyle): void {
    this.styles.push({ ...style });
  }
  setText(): void {}
  setImage(): void {}
  setVisible(): void {}
  setHandler(): void {}
  removeNode(): void {}
  clear(): void {}
  dispose(): void {}

  get last(): UIStyle | undefined {
    return this.styles[this.styles.length - 1];
  }
}

describe('UI 动态样式的变化判定', () => {
  it('translate 元组按值比较：值没变就不重推', () => {
    const renderer = new RecordingRenderer();
    const root = new UIRoot(renderer);

    let x = 5;
    // 每帧都是新数组，按引用比较会误判成「变了」
    root.mount({ type: 'panel', style: () => ({ translate: [x, 0] as [number, number] }) });

    const before = renderer.styles.length;
    root.update();
    expect(renderer.styles.length).toBe(before);

    x = 7;
    root.update();
    expect(renderer.styles.length).toBe(before + 1);
    expect(renderer.last?.translate).toEqual([7, 0]);
  });

  it('样式里删掉 translate 时会重新下发（后端据此清掉旧变换）', () => {
    const renderer = new RecordingRenderer();
    const root = new UIRoot(renderer);

    let moving = true;
    root.mount({
      type: 'panel',
      style: () => (moving ? { translate: [10, 0] as [number, number] } : { opacity: 1 }),
    });

    const before = renderer.styles.length;
    moving = false;
    root.update();

    expect(renderer.styles.length).toBe(before + 1);
    expect(renderer.last?.translate).toBeUndefined();
  });

  it('scale 数组同理：值没变不重推', () => {
    const renderer = new RecordingRenderer();
    const root = new UIRoot(renderer);

    let scale = 1.2;
    root.mount({ type: 'panel', style: () => ({ scale: [scale, scale] as [number, number] }) });

    const before = renderer.styles.length;
    root.update();
    expect(renderer.styles.length).toBe(before);

    scale = 0.8;
    root.update();
    expect(renderer.styles.length).toBe(before + 1);
  });
});
