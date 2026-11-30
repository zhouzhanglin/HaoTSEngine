import { describe, expect, it } from 'vitest';
import {
  InputState,
  Text,
  UGUIRoot,
  parseRichText,
  stripRichTags,
  type IUGUIRenderer,
  type UGUIPropertyDiff,
  type UGUIRenderNode,
} from '../src/index';

class RecordingUGUIRenderer implements IUGUIRenderer {
  readonly created: UGUIRenderNode[] = [];
  readonly updated: { id: number; changes: UGUIPropertyDiff }[] = [];

  createNode(node: UGUIRenderNode): void {
    this.created.push(node);
  }

  moveNode(): void {}

  updateNode(id: number, changes: UGUIPropertyDiff): void {
    this.updated.push({ id, changes });
  }

  removeNode(): void {}

  clear(): void {
    this.created.length = 0;
    this.updated.length = 0;
  }

  dispose(): void {}
}

function createRoot() {
  const renderer = new RecordingUGUIRenderer();
  const root = new UGUIRoot(renderer, { viewport: { width: 400, height: 300 }, input: new InputState() });
  return { renderer, root, canvas: root.createCanvas() };
}

describe('富文本解析', () => {
  it('b/i/color/size 标签解析为带样式的 run', () => {
    const runs = parseRichText('普通<b>粗<i>斜</i></b><color=#ff0000>红字</color><size=+2>大</size>', {
      fontSize: 20,
    });
    expect(runs.map((r) => r.text).join('')).toBe('普通粗斜红字大');
    expect(runs[0]).toMatchObject({ bold: false, italic: false, color: null, sizeScale: 1 });
    expect(runs[1]).toMatchObject({ bold: true, italic: false });
    expect(runs[2]).toMatchObject({ bold: true, italic: true });
    expect(runs[3]).toMatchObject({ color: { r: 255, g: 0, b: 0, a: 1 } });
    // size=+2 相对 20 → 22/20
    expect(runs[4].sizeScale).toBeCloseTo(1.1, 5);
  });

  it('颜色名 / #rgb / #rrggbbaa / 绝对 size / 嵌套退出恢复', () => {
    const runs = parseRichText('<color=red>a</color><color=#0f0>b</color><color=#0000ff80>c</color>', {
      fontSize: 10,
    });
    expect(runs[0].color).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(runs[1].color).toEqual({ r: 0, g: 255, b: 0, a: 1 });
    expect(runs[2].color).toEqual({ r: 0, g: 0, b: 255, a: 128 / 255 });

    const sized = parseRichText('a<size=40>b</size>c', { fontSize: 10 });
    expect(sized[1].sizeScale).toBeCloseTo(4, 5);
    expect(sized[2].sizeScale).toBe(1);

    const nested = parseRichText('<b><color=red>x</color>y</b>', { fontSize: 10 });
    expect(nested).toHaveLength(2);
    expect(nested[1]).toMatchObject({ text: 'y', bold: true, color: null });
  });

  it('未知标签按字面渲染；stripRichTags 只剥已知标签', () => {
    expect(stripRichTags('a<b>x</b><foo>y</foo>')).toBe('ax<foo>y</foo>');
    const runs = parseRichText('a<foo>b</foo>', { fontSize: 10 });
    expect(runs).toHaveLength(1);
    expect(runs[0].text).toBe('a<foo>b</foo>');
  });
});

describe('Text 字体字段与富文本布局', () => {
  it('preferredWidth/换行按剥标签后的纯文本测量', () => {
    const text = new Text();
    text.text = 'ab<b>cd</b>ef';
    // FallbackTextMeasurer：拉丁 0.55em —— 6 个字符，与是否带标签无关
    expect(text.preferredWidth).toBeCloseTo(6 * 0.55 * 28, 5);

    text.supportRichText = false;
    // 关闭富文本：标签计入宽度
    expect(text.preferredWidth).toBeGreaterThan(6 * 0.55 * 28);
  });

  it('fontStyle 合成测量粗细（BoldAndItalic 视为 bold+italic）', () => {
    const text = new Text();
    text.text = 'x';
    const normal = text.preferredWidth;
    text.fontStyle = 'Bold';
    expect(text.preferredWidth).toBeGreaterThanOrEqual(normal);
  });
});

describe('协议透传', () => {
  it('buildRenderNode 携带 font/fontStyle/supportRichText，diff 检测变化', () => {
    const { renderer, root, canvas } = createRoot();
    const label = root.create('label', canvas);
    const text = new Text();
    text.text = '<b>hi</b>';
    text.font = 'Microsoft YaHei';
    text.fontStyle = 'Italic';
    label.addComponent(text);
    root.update(0);

    const node = renderer.created.find((n) => n.type === 'text');
    expect(node).toMatchObject({ font: 'Microsoft YaHei', fontStyle: 'Italic', supportRichText: true });

    renderer.updated.length = 0;
    text.font = '';
    text.fontStyle = 'Normal';
    text.supportRichText = false;
    root.update(0);
    const changes = renderer.updated.find((u) => u.id === node!.id)?.changes;
    expect(changes).toMatchObject({ font: '', fontStyle: 'Normal', supportRichText: false });
  });
});
