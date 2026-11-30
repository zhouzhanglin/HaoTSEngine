/**
 * Web 启动 loading 的入口侧控制。
 *
 * loading DOM 必须写在 `index.html` 里（bundle 还没下载时就要可见），
 * 这里只拿到它暴露在 globalThis 上的控制句柄；页面没放启动壳时全部是 no-op。
 */
export interface WebStartupLoader {
  /** 总体进度 0~1 */
  setProgress(value: number): void;
  /** 首场景就绪，淡出并移除启动壳 */
  finish(): void;
  /** 启动失败：显示错误并停止自动淡出 */
  fail(message: string): void;
  /** 就绪后继续保持全屏不透明的毫秒数（手机 WebView 合成兜底） */
  setHoldMs?(ms: number): void;
  /** 保持结束后渐隐的毫秒数 */
  setFadeMs?(ms: number): void;
}

const NOOP_LOADER: WebStartupLoader = {
  setProgress: () => undefined,
  finish: () => undefined,
  fail: () => undefined,
  setHoldMs: () => undefined,
  setFadeMs: () => undefined,
};

export function getWebStartupLoader(): WebStartupLoader {
  const loader = (globalThis as { __HAOTS_STARTUP__?: WebStartupLoader }).__HAOTS_STARTUP__;
  return loader ?? NOOP_LOADER;
}
