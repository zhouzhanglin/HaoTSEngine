import { InputState, type IInput, type TextCaptureOptions } from '@haots/core';
import { getNativeHost } from './platform';

const EV_KEY_DOWN = 0;
const EV_KEY_UP = 1;
const EV_POINTER_DOWN = 2;
const EV_POINTER_MOVE = 3;
const EV_POINTER_UP = 4;
const EV_WHEEL = 5;
const EV_TEXT_INPUT = 6;
const EV_TEXT_EDITING = 7;
const EV_RESIZE = 8;
const EV_FOCUS_LOST = 9;

const REPEATABLE_EDIT_KEYS = new Set([
  'Backspace',
  'Delete',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'Enter',
  'Tab',
]);

export class NativeInput extends InputState implements IInput {
  worldHitTest: ((clientX: number, clientY: number) => { x: number; y: number } | null) | null = null;
  onResize: ((width: number, height: number) => void) | null = null;

  constructor(private readonly uiScale: () => number) {
    super();
    this.syncViewport();
  }

  private safeScale(): number {
    const s = this.uiScale();
    return Number.isFinite(s) && s > 0 ? s : 1;
  }

  syncViewport(): void {
    const m = getNativeHost().getWindowMetrics();
    const s = this.safeScale();
    this.viewport.width = m.width / s;
    this.viewport.height = m.height / s;
    this.viewport.dpi = 96 * (m.pixelRatio || 1);
  }

  poll(): void {
    this.syncViewport();
    const s = this.safeScale();
    const events = getNativeHost().drainInputEvents();
    for (const ev of events) {
      switch (ev.kind) {
        case EV_KEY_DOWN:
          if (ev.code) {
            if (ev.repeat) {
              if (REPEATABLE_EDIT_KEYS.has(ev.code)) {
                this.release(ev.code);
                this.press(ev.code);
              }
            } else {
              this.press(ev.code);
            }
          }
          break;
        case EV_KEY_UP:
          if (ev.code) this.release(ev.code);
          break;
        case EV_POINTER_DOWN: {
          const pos = this.worldHitTest?.(ev.x, ev.y) ?? { x: ev.x / s, y: ev.y / s };
          if (!ev.isTouch) {
            this.mouse.buttons |= 1 << ev.button;
            this.mouse.x = ev.x;
            this.mouse.y = ev.y;
          }
          this.pointerPress(pos.x, pos.y, ev.pointerId);
          break;
        }
        case EV_POINTER_MOVE: {
          const pos = this.worldHitTest?.(ev.x, ev.y) ?? { x: ev.x / s, y: ev.y / s };
          if (!ev.isTouch && ev.pointerId === -1) {
            this.mouse.dx += ev.x - this.mouse.x;
            this.mouse.dy += ev.y - this.mouse.y;
            this.mouse.x = ev.x;
            this.mouse.y = ev.y;
          }
          this.pointerMove(pos.x, pos.y, ev.pointerId);
          break;
        }
        case EV_POINTER_UP:
          if (!ev.isTouch) this.mouse.buttons &= ~(1 << ev.button);
          this.pointerRelease(ev.pointerId);
          break;
        case EV_WHEEL:
          this.mouse.wheel += ev.wheelY;
          break;
        case EV_TEXT_INPUT:
          if (ev.text) this.typeText(ev.text);
          break;
        case EV_TEXT_EDITING:
          this.setComposition(Boolean(ev.text), ev.text ?? '');
          break;
        case EV_RESIZE:
          this.syncViewport();
          this.onResize?.(ev.x, ev.y);
          break;
        case EV_FOCUS_LOST:
          this.setComposition(false, '');
          this.reset();
          break;
      }
    }
  }

  override beginTextCapture(_options: TextCaptureOptions = {}): void {
    getNativeHost().beginTextInput();
  }

  override endTextCapture(): void {
    this.setComposition(false, '');
    getNativeHost().endTextInput();
  }

  dispose(): void {
    this.endTextCapture();
    this.reset();
  }
}
