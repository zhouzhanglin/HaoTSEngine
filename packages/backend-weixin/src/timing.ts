/**
 * 帧调度小工具。
 *
 * 小游戏运行时自带 `requestAnimationFrame`，但个别宿主（自定义引擎容器 / 单测环境）
 * 没有。这里统一兜底到 16ms 的 `setTimeout`，避免整条主循环因为缺一个全局就起不来。
 */

type FrameCallback = (time?: number) => void;

const hasRaf = typeof requestAnimationFrame === 'function';

export function requestFrame(callback: FrameCallback): number {
  if (hasRaf) return requestAnimationFrame(callback);
  return setTimeout(() => callback(Date.now()), 16) as unknown as number;
}

export function cancelFrame(handle: number): void {
  if (typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(handle);
    return;
  }
  clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
}
