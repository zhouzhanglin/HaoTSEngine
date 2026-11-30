import { describe, expect, it } from 'vitest';
import {
  Button,
  Dropdown,
  Image,
  InputState,
  RawImage,
  Text,
  UGUIObject,
  UGUIRoot,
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

function createRoot(viewport = { width: 400, height: 300 }) {
  const renderer = new RecordingUGUIRenderer();
  const input = new InputState();
  const root = new UGUIRoot(renderer, { viewport, input });
  return { renderer, input, root, canvas: root.createCanvas() };
}

function place(object: UGUIObject, x: number, y: number, width: number, height: number): void {
  const t = object.transform;
  t.anchorMin.x = 0;
  t.anchorMin.y = 0;
  t.anchorMax.x = 0;
  t.anchorMax.y = 0;
  t.pivot.x = 0;
  t.pivot.y = 0;
  t.anchoredPosition.x = x;
  t.anchoredPosition.y = y;
  t.sizeDelta.x = width;
  t.sizeDelta.y = height;
}

function frame(root: UGUIRoot, input: InputState, action: () => void): void {
  action();
  root.update(0);
  input.endFrame();
}

function tap(root: UGUIRoot, input: InputState, code: string): void {
  frame(root, input, () => input.press(code));
  frame(root, input, () => input.release(code));
}

function click(root: UGUIRoot, input: InputState, x: number, y: number): void {
  frame(root, input, () => input.pointerPress(x, y, 0));
  frame(root, input, () => input.pointerRelease(0));
}

function createDropdown(root: UGUIRoot, canvas: UGUIObject, x = 0, y = 0) {
  const object = root.create('dropdown', canvas);
  place(object, x, y, 100, 40);
  object.addComponent(new Image());

  const labelObject = root.create('label', object);
  place(labelObject, 0, 0, 100, 40);
  const label = labelObject.addComponent(new Text());

  const dropdown = object.addComponent(new Dropdown());
  dropdown.options = ['A', 'B', 'C'];
  return { object, label, dropdown };
}

describe('Dropdown', () => {
  it('Submit 打开弹层：选项建在 Canvas 下、位于主体下方，label 同步当前值', () => {
    const { root, input, canvas } = createRoot();
    const { label, dropdown } = createDropdown(root, canvas);
    root.update(0);

    root.eventSystem.setSelected(dropdown);
    root.update(0);
    input.endFrame();
    tap(root, input, 'Enter');

    expect(dropdown.isOpen).toBe(true);
    expect(label.text).toBe('A');

    // 弹层挂在 canvas 下，rect = (0, 40, 100, 120)
    const canvasChildren = canvas.children.filter((child) => child.name === 'dropdown-popup');
    expect(canvasChildren).toHaveLength(1);
    expect(canvasChildren[0].transform.worldRect).toEqual({ x: 0, y: 40, width: 100, height: 120 });
    expect(canvasChildren[0].children).toHaveLength(3);
  });

  it('点击选项确认：value/onValueChanged 更新，弹层销毁', () => {
    const { root, input, canvas } = createRoot();
    const { label, dropdown } = createDropdown(root, canvas);
    root.update(0);

    root.eventSystem.setSelected(dropdown);
    root.update(0);
    input.endFrame();
    tap(root, input, 'Enter');

    let changed = -1;
    dropdown.onValueChanged.addListener((value) => {
      changed = value;
    });

    // 选项 1 位于 (0, 80, 100, 40)，中心 (50, 100)
    click(root, input, 50, 100);

    expect(dropdown.isOpen).toBe(false);
    expect(dropdown.value).toBe(1);
    expect(changed).toBe(1);
    expect(label.text).toBe('B');
    expect(canvas.children.filter((child) => child.name === 'dropdown-popup')).toHaveLength(0);
  });

  it('键盘选择：Up/Down 移动高亮，Enter 确认，Escape 关闭且焦点保留', () => {
    const { root, input, canvas } = createRoot();
    const { dropdown } = createDropdown(root, canvas);
    root.update(0);

    root.eventSystem.setSelected(dropdown);
    root.update(0);
    input.endFrame();
    tap(root, input, 'Enter');
    expect(dropdown.isOpen).toBe(true);

    tap(root, input, 'ArrowDown');
    // 高亮项颜色变成高亮色（第 1 项）
    const popup = canvas.children.find((child) => child.name === 'dropdown-popup')!;
    const item1 = popup.children[1].getComponent(Image)!;
    expect(item1.color).toEqual(dropdown.itemHighlightColor);

    tap(root, input, 'Escape');
    expect(dropdown.isOpen).toBe(false);
    expect(root.eventSystem.selected).toBe(dropdown);

    // 重开后高亮回到当前值，再向下选择并确认
    tap(root, input, 'Enter');
    tap(root, input, 'ArrowDown');
    tap(root, input, 'Enter');
    expect(dropdown.value).toBe(1);
    expect(dropdown.isOpen).toBe(false);
    expect(root.eventSystem.selected).toBe(dropdown);
  });

  it('弹层外抬起关闭（value 不变）；点主体切换开/关', () => {
    const { root, input, canvas } = createRoot();
    const { dropdown } = createDropdown(root, canvas);
    root.update(0);

    // 点主体打开
    click(root, input, 50, 20);
    expect(dropdown.isOpen).toBe(true);

    // 点空白处：抬起后关闭
    click(root, input, 350, 250);
    expect(dropdown.isOpen).toBe(false);
    expect(dropdown.value).toBe(0);

    // 再次点主体打开，再点主体关闭
    click(root, input, 50, 20);
    expect(dropdown.isOpen).toBe(true);
    click(root, input, 50, 20);
    expect(dropdown.isOpen).toBe(false);
  });

  it('视口下方放不下时弹层翻转到上方', () => {
    const { root, input, canvas } = createRoot();
    const { dropdown } = createDropdown(root, canvas, 0, 280);
    dropdown.optionHeight = 20;
    place(dropdown.element!, 0, 280, 100, 20);
    root.update(0);

    root.eventSystem.setSelected(dropdown);
    root.update(0);
    input.endFrame();
    tap(root, input, 'Enter');

    const popup = canvas.children.find((child) => child.name === 'dropdown-popup')!;
    expect(popup.transform.worldRect.y).toBe(220); // 280 - 60
  });

  it('setValueWithoutNotify 不触发事件；越界收敛', () => {
    const { root, canvas } = createRoot();
    const { label, dropdown } = createDropdown(root, canvas);
    root.update(0);

    let changed = 0;
    dropdown.onValueChanged.addListener(() => {
      changed += 1;
    });

    dropdown.setValueWithoutNotify(9);
    expect(dropdown.value).toBe(2);
    expect(label.text).toBe('C');
    expect(changed).toBe(0);

    dropdown.setValue(2); // 相同值不触发
    expect(changed).toBe(0);
    dropdown.setValue(0);
    expect(changed).toBe(1);
  });
});

describe('RawImage', () => {
  it('首帧以 rawImage 类型下发 texture/uvRect', () => {
    const { renderer, root, canvas } = createRoot();
    const object = root.create('raw', canvas);
    place(object, 10, 20, 200, 100);
    const raw = object.addComponent(new RawImage());
    raw.texture = 'res://tex/logo.png';
    raw.uvRect = { x: 0.5, y: 0, width: 0.5, height: 1 };
    root.update(0);

    const node = renderer.created.find((entry) => entry.id === object.id);
    expect(node?.type).toBe('rawImage');
    expect(node?.texture).toBe('res://tex/logo.png');
    expect(node?.uvRect).toEqual({ x: 0.5, y: 0, width: 0.5, height: 1 });
  });

  it('texture / uvRect 变化走 diff 下发', () => {
    const { renderer, root, canvas } = createRoot();
    const object = root.create('raw', canvas);
    place(object, 0, 0, 100, 100);
    const raw = object.addComponent(new RawImage());
    raw.texture = 'res://a.png';
    root.update(0);

    raw.uvRect = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
    root.update(0);
    expect(renderer.updated.at(-1)?.changes.uvRect).toEqual({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 });

    raw.texture = 'res://b.png';
    root.update(0);
    expect(renderer.updated.at(-1)?.changes.texture).toBe('res://b.png');

    // 无变化不重复下发
    renderer.updated.length = 0;
    root.update(0);
    expect(renderer.updated).toHaveLength(0);
  });

  it('带 Button 的选项不受 Dropdown 影响（控件共存回归）', () => {
    const { root, input, canvas } = createRoot();
    const { dropdown } = createDropdown(root, canvas);
    const other = root.create('other', canvas);
    place(other, 200, 0, 100, 40);
    other.addComponent(new Image());
    const button = other.addComponent(new Button());
    root.update(0);

    root.eventSystem.setSelected(dropdown);
    root.update(0);
    input.endFrame();
    tap(root, input, 'Enter');
    expect(dropdown.isOpen).toBe(true);

    // 点击右侧按钮：不选选项，弹层在外侧抬起后关闭，按钮点击正常触发
    let clicks = 0;
    button.onClick.addListener(() => {
      clicks += 1;
    });
    click(root, input, 250, 20);
    expect(clicks).toBe(1);
    expect(dropdown.isOpen).toBe(false);
    expect(dropdown.value).toBe(0);
  });
});
