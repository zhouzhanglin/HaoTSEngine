import { getWx } from './wx';

export interface WxCallOptions {
  timeoutMs?: number;
}

type GameHandler = (payload: unknown) => unknown | Promise<unknown>;
const handlers = new Map<string, GameHandler>();

// Explicitly supported callback-style WeChat APIs.
const methods = new Set(['login', 'getUserInfo', 'showToast', 'showModal', 'vibrateShort', 'vibrateLong', 'requestPayment']);

/** Invoke an allowlisted WeChat API. The host supplies success and fail callbacks. */
export function wxCallNative<T = unknown>(
  method: string, payload: Record<string, unknown> = {}, options: WxCallOptions = {},
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (!methods.has(method)) throw new Error('Unsupported WeChat method: ' + method);
    const timeout = options.timeoutMs ?? 0;
    if (!Number.isFinite(timeout) || timeout < 0) throw new RangeError('Invalid timeoutMs');
    const wx = getWx() as unknown as Record<string, unknown>;
    const fn = wx[method];
    if (typeof fn !== 'function') throw new Error('WeChat API unavailable: ' + method);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (callback: () => void) => {
      if (timer !== undefined) clearTimeout(timer);
      callback();
    };
    if (timeout > 0) timer = setTimeout(() => reject(new Error('WeChat call timed out: ' + method)), timeout);
    try {
      fn.call(wx, {
        ...payload,
        success: (result: T) => finish(() => resolve(result)),
        fail: (error: unknown) => finish(() => reject(error)),
      });
    } catch (error) {
      finish(() => reject(error));
    }
  });
}

export function onWxEvent(name: 'show' | 'hide', listener: (payload?: unknown) => void): () => void {
  const wx = getWx();
  if (name === 'show') {
    // Keep the same callback for removal.
    const callback = () => listener();
    wx.onShow?.(callback);
    return () => wx.offShow?.(callback);
  }
  const callback = () => listener();
  wx.onHide?.(callback);
  return () => wx.offHide?.(callback);
}

/** Register a game method for calls from the WeChat host integration. */
export function registerGameMethod(name: string, handler: GameHandler): () => void {
  if (!name || handlers.has(name)) throw new Error('Invalid or duplicate game method: ' + name);
  handlers.set(name, handler);
  return () => { if (handlers.get(name) === handler) handlers.delete(name); };
}

export async function callGame<T = unknown>(name: string, payload: unknown = null): Promise<T> {
  const handler = handlers.get(name);
  if (!handler) throw new Error('Unknown game method: ' + name);
  return await handler(payload) as T;
}

/** Install the entry point for host JavaScript running in the same game context. */
export function installWxGameBridge(): void {
  const target = globalThis as { __HAOTS_WX_BRIDGE__?: { callGame: typeof callGame } };
  target.__HAOTS_WX_BRIDGE__ = { callGame };
}
