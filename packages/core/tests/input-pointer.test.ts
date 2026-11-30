import { describe, expect, it } from 'vitest';
import { InputState } from '../src/input';

describe('pointer 释放', () => {
  it('单指抬起当帧仍能读到滑动位移（微信滑动依赖）', () => {
    const input = new InputState();
    input.pointerPress(100, 300, 0);
    input.pointerMove(220, 310, 0);
    input.pointerRelease(0);

    expect(input.pointer.released).toBe(true);
    expect(input.pointer.down).toBe(false);
    expect(input.pointer.x - input.pointer.downX).toBe(120);
    expect(input.pointer.y - input.pointer.downY).toBe(10);

    input.endFrame();
    expect(input.pointer.released).toBe(false);
  });

  it('多指时抬起一指立即切到仍按下的手指', () => {
    const input = new InputState();
    input.pointerPress(10, 10, 0);
    input.pointerPress(50, 50, 1);
    input.pointerRelease(0);

    expect(input.pointer.down).toBe(true);
    expect(input.pointer.downX).toBe(50);
  });
});
