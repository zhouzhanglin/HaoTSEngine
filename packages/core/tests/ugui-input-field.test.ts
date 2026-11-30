import { describe, expect, it } from 'vitest';
import {
  Button,
  Image,
  InputField,
  InputState,
  KeyCode,
  Selectable,
  Text,
  UGUIComponent,
  UGUIObject,
  UGUIRoot,
  type IUGUIRenderer,
  type UGUIPropertyDiff,
  type UGUIRenderNode,
} from '../src/index';

class NullRenderer implements IUGUIRenderer {
  createNode(_node: UGUIRenderNode): void {}
  moveNode(): void {}
  updateNode(_id: number, _changes: UGUIPropertyDiff): void {}
  removeNode(): void {}
  clear(): void {}
  dispose(): void {}
}

function createRoot() {
  const input = new InputState();
  const root = new UGUIRoot(new NullRenderer(), { viewport: { width: 400, height: 300 }, input });
  return { input, root, canvas: root.createCanvas() };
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

function createInputField(root: UGUIRoot, canvas: UGUIObject) {
  const object = root.create('field', canvas);
  place(object, 0, 0, 200, 40);
  object.addComponent(new Image());

  const textObject = root.create('text', object);
  place(textObject, 0, 0, 200, 40);
  const text = textObject.addComponent(new Text());

  const field = object.addComponent(new InputField());
  return { object, textObject, text, field };
}

function focus(root: UGUIRoot, input: InputState, field: Selectable): void {
  root.eventSystem.setSelected(field);
  root.update(0);
  input.endFrame();
}

describe('InputField', () => {
  it('点击获得焦点后键入字符，光标以 | 显示在末尾', () => {
    const { input, root, canvas } = createRoot();
    const { text, field } = createInputField(root, canvas);
    root.update(0);

    let changed = '';
    field.onValueChanged.addListener((value) => {
      changed = value;
    });

    frame(root, input, () => input.pointerPress(20, 20, 0));
    frame(root, input, () => input.pointerRelease(0));
    expect(field.isFocused).toBe(true);

    frame(root, input, () => input.typeText('ab'));
    expect(field.text).toBe('ab');
    expect(changed).toBe('ab');
    expect(text.text).toBe('ab|');

    frame(root, input, () => input.typeText('c'));
    expect(field.text).toBe('abc');
    expect(text.text).toBe('abc|');
  });

  it('左右方向键移动光标后插入字符，Backspace/Delete 删除', () => {
    const { input, root, canvas } = createRoot();
    const { text, field } = createInputField(root, canvas);
    root.update(0);
    focus(root, input, field);

    frame(root, input, () => input.typeText('abc'));
    frame(root, input, () => input.press('ArrowLeft'));
    frame(root, input, () => {
      input.release('ArrowLeft');
      input.typeText('X');
    });
    expect(field.text).toBe('abXc');
    expect(text.text).toBe('abX|c');
    expect(field.isFocused).toBe(true);

    frame(root, input, () => input.press('Backspace'));
    frame(root, input, () => input.release('Backspace'));
    expect(field.text).toBe('abc');
    expect(field.caretPosition).toBe(2);

    frame(root, input, () => input.press('Delete'));
    frame(root, input, () => input.release('Delete'));
    // 光标在 b 与 c 之间，Delete 删除右侧的 c
    expect(field.text).toBe('ab');
  });

  it('contentType 过滤 + characterLimit 截断', () => {
    const { input, root, canvas } = createRoot();
    const { field } = createInputField(root, canvas);
    root.update(0);
    focus(root, input, field);

    field.contentType = 'IntegerNumber';
    frame(root, input, () => input.typeText('a1b-2'));
    expect(field.text).toBe('1-2');

    field.characterLimit = 2;
    field.setTextWithoutNotify('');
    frame(root, input, () => input.typeText('12345'));
    expect(field.text).toBe('12');
  });

  it('Password 用 * 遮挡；失焦后 onEndEdit 收到最终文本', () => {
    const { input, root, canvas } = createRoot();
    const { text, field } = createInputField(root, canvas);
    root.update(0);
    focus(root, input, field);

    field.contentType = 'Password';
    frame(root, input, () => input.typeText('ab'));
    expect(field.text).toBe('ab');
    expect(text.text).toBe('**|');

    let ended = '';
    field.onEndEdit.addListener((value) => {
      ended = value;
    });

    frame(root, input, () => input.press('Escape'));
    frame(root, input, () => input.release('Escape'));
    expect(root.eventSystem.selected).toBeNull();
    expect(field.isFocused).toBe(false);
    expect(text.text).toBe('**');
    expect(ended).toBe('ab');
  });

  it('回车：单行触发 onEndEdit，多行插入换行', () => {
    const { input, root, canvas } = createRoot();
    const { field } = createInputField(root, canvas);
    root.update(0);
    focus(root, input, field);

    let ended = 0;
    field.onEndEdit.addListener(() => {
      ended += 1;
    });

    frame(root, input, () => input.press('Enter'));
    frame(root, input, () => input.release('Enter'));
    expect(ended).toBe(1);

    field.lineType = 'MultiLine';
    frame(root, input, () => input.press('Enter'));
    frame(root, input, () => input.release('Enter'));
    expect(field.text).toBe('\n');
    expect(ended).toBe(1);
  });

  it('readOnly 忽略输入；placeholder 随内容显示/隐藏', () => {
    const { input, root, canvas } = createRoot();
    const { field } = createInputField(root, canvas);
    const placeholderObject = root.create('placeholder', field.element!);
    place(placeholderObject, 0, 0, 200, 40);
    const placeholder = placeholderObject.addComponent(new Image());
    field.placeholder = placeholder;
    field.setTextWithoutNotify('');
    root.update(0);

    expect(placeholderObject.activeInHierarchy).toBe(true);

    root.eventSystem.setSelected(field);
    root.update(0);
    frame(root, input, () => input.typeText('a'));
    expect(placeholderObject.activeInHierarchy).toBe(false);

    field.readOnly = true;
    frame(root, input, () => input.typeText('b'));
    expect(field.text).toBe('a');
  });
});

describe('InputField IME 组合输入', () => {
  it('组合中：预览串插在光标处显示，不上屏、编辑键被忽略', () => {
    const { input, root, canvas } = createRoot();
    const { text, field } = createInputField(root, canvas);
    focus(root, input, field);

    // compositionstart/update → 预览显示在光标标记后，但不进 field.text
    frame(root, input, () => input.setComposition(true, 'ni'));
    expect(text.text).toContain('|ni');
    expect(field.text).toBe('');

    // 组合中的退格/方向键不当作编辑键
    frame(root, input, () => input.setComposition(true, 'nihao'));
    frame(root, input, () => input.press(KeyCode.Backspace));
    expect(field.text).toBe('');
    expect(text.text).toContain('nihao');
  });

  it('compositionend：组合串经 text 通道上屏到光标处，预览消失', () => {
    const { input, root, canvas } = createRoot();
    const { text, field } = createInputField(root, canvas);
    focus(root, input, field);

    frame(root, input, () => {
      input.setComposition(true, '你好');
      input.setComposition(false, '');
      input.typeText('你好');
    });
    expect(field.text).toBe('你好');
    expect(text.text).toBe('你好|');
    expect(input.composition.active).toBe(false);
  });

  it('失焦后 begin/endTextCapture 成对调用，组合状态清空', () => {
    const { input, root, canvas } = createRoot();
    const { field } = createInputField(root, canvas);
    const calls: string[] = [];
    const realBegin = input.beginTextCapture.bind(input);
    const realEnd = input.endTextCapture.bind(input);
    input.beginTextCapture = () => {
      calls.push('begin');
      realBegin();
    };
    input.endTextCapture = () => {
      calls.push('end');
      realEnd();
    };

    focus(root, input, field);
    input.setComposition(true, 'a');
    root.eventSystem.setSelected(null);
    root.update(0);
    expect(calls).toEqual(['begin', 'end']);
    expect(input.composition.active).toBe(false);
  });
});

class DragProbe extends UGUIComponent {
  initialized = 0;
  began = 0;
  ended = 0;

  onInitializePotentialDrag(): void {
    this.initialized += 1;
  }

  onBeginDrag(): void {
    this.began += 1;
  }

  onDrag(): void {}

  onEndDrag(): void {
    this.ended += 1;
  }
}

class DropProbe extends UGUIComponent {
  dropped = 0;

  onDrop(): void {
    this.dropped += 1;
  }
}

class ClickProbe extends UGUIComponent {
  clicks = 0;

  onPointerClick(): void {
    this.clicks += 1;
  }
}

class CancelProbe extends Selectable {
  cancelled = 0;

  override onCancel(): void {
    this.cancelled += 1;
  }
}

describe('EventSystem 扩展', () => {
  it('按下可拖元素先派发 onInitializePotentialDrag；跨元素释放派发 onDrop', () => {
    const { input, root, canvas } = createRoot();
    const dragObject = root.create('drag', canvas);
    place(dragObject, 0, 0, 60, 60);
    dragObject.addComponent(new Image());
    const drag = dragObject.addComponent(new DragProbe());

    const dropObject = root.create('drop', canvas);
    place(dropObject, 200, 0, 60, 60);
    dropObject.addComponent(new Image());
    const drop = dropObject.addComponent(new DropProbe());
    root.update(0);

    frame(root, input, () => input.pointerPress(30, 30, 0));
    expect(drag.initialized).toBe(1);

    frame(root, input, () => input.pointerMove(230, 30, 0));
    expect(drag.began).toBe(1);

    frame(root, input, () => input.pointerRelease(0));
    expect(drop.dropped).toBe(1);
    expect(drag.ended).toBe(1);
  });

  it('同一元素上的多个处理组件都会收到事件（ExecuteAll）', () => {
    const { input, root, canvas } = createRoot();
    const object = root.create('button', canvas);
    place(object, 0, 0, 100, 40);
    object.addComponent(new Image());
    const first = object.addComponent(new ClickProbe());
    const second = object.addComponent(new ClickProbe());
    root.update(0);

    frame(root, input, () => input.pointerPress(20, 20, 0));
    frame(root, input, () => input.pointerRelease(0));
    expect(first.clicks).toBe(1);
    expect(second.clicks).toBe(1);
  });

  it('Escape 派发 onCancel', () => {
    const { input, root, canvas } = createRoot();
    const object = root.create('selectable', canvas);
    place(object, 0, 0, 100, 40);
    object.addComponent(new Image());
    const probe = object.addComponent(new CancelProbe());
    root.update(0);

    focus(root, input, probe);
    frame(root, input, () => input.press('Escape'));
    frame(root, input, () => input.release('Escape'));
    expect(probe.cancelled).toBe(1);
  });

  it('onUpdateSelected 返回 true 时本帧跳过导航', () => {
    class ConsumingSelectable extends Selectable {
      override onUpdateSelected(): boolean {
        return true;
      }
    }

    const { input, root, canvas } = createRoot();
    const first = root.create('first', canvas);
    place(first, 0, 0, 100, 40);
    first.addComponent(new Image());
    const consuming = first.addComponent(new ConsumingSelectable());

    const second = root.create('second', canvas);
    place(second, 200, 0, 100, 40);
    second.addComponent(new Image());
    const button = second.addComponent(new Button());
    root.update(0);

    root.eventSystem.setSelected(consuming);
    root.update(0);
    frame(root, input, () => input.press('ArrowRight'));
    frame(root, input, () => input.release('ArrowRight'));
    expect(root.eventSystem.selected).toBe(consuming);
    expect(button.selected).toBe(false);
  });
});
