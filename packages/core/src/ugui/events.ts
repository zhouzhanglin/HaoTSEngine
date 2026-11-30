import type { UGUIVector2 } from './types';

/**
 * 数值变更事件容器（Unity 的 Slider.SliderEvent / Scrollbar.ScrollEvent）。
 * 与 ButtonClickedEvent 一样采用 AddListener/RemoveListener 风格。
 */
export class FloatEvent {
  private readonly handlers: ((value: number) => void)[] = [];

  addListener(handler: (value: number) => void): void {
    this.handlers.push(handler);
  }

  removeListener(handler: (value: number) => void): void {
    const index = this.handlers.indexOf(handler);
    if (index >= 0) this.handlers.splice(index, 1);
  }

  removeAllListeners(): void {
    this.handlers.length = 0;
  }

  invoke(value: number): void {
    for (const handler of [...this.handlers]) handler(value);
  }

  get listenerCount(): number {
    return this.handlers.length;
  }
}

/** 字符串变更事件容器（Unity 的 InputField.onValueChanged / onEndEdit） */
export class StringEvent {
  private readonly handlers: ((value: string) => void)[] = [];

  addListener(handler: (value: string) => void): void {
    this.handlers.push(handler);
  }

  removeListener(handler: (value: string) => void): void {
    const index = this.handlers.indexOf(handler);
    if (index >= 0) this.handlers.splice(index, 1);
  }

  removeAllListeners(): void {
    this.handlers.length = 0;
  }

  invoke(value: string): void {
    for (const handler of [...this.handlers]) handler(value);
  }

  get listenerCount(): number {
    return this.handlers.length;
  }
}

/** 整数变更事件容器（Unity 的 Dropdown.DropdownEvent，参数为选中索引） */
export class IntEvent {
  private readonly handlers: ((value: number) => void)[] = [];

  addListener(handler: (value: number) => void): void {
    this.handlers.push(handler);
  }

  removeListener(handler: (value: number) => void): void {
    const index = this.handlers.indexOf(handler);
    if (index >= 0) this.handlers.splice(index, 1);
  }

  removeAllListeners(): void {
    this.handlers.length = 0;
  }

  invoke(value: number): void {
    for (const handler of [...this.handlers]) handler(value);
  }

  get listenerCount(): number {
    return this.handlers.length;
  }
}

/** 二维数值变更事件容器（Unity 的 ScrollRect.ScrollRectEvent） */
export class Vector2Event {
  private readonly handlers: ((value: UGUIVector2) => void)[] = [];

  addListener(handler: (value: UGUIVector2) => void): void {
    this.handlers.push(handler);
  }

  removeListener(handler: (value: UGUIVector2) => void): void {
    const index = this.handlers.indexOf(handler);
    if (index >= 0) this.handlers.splice(index, 1);
  }

  removeAllListeners(): void {
    this.handlers.length = 0;
  }

  invoke(value: UGUIVector2): void {
    const snapshot = { x: value.x, y: value.y };
    for (const handler of [...this.handlers]) handler(snapshot);
  }

  get listenerCount(): number {
    return this.handlers.length;
  }
}
