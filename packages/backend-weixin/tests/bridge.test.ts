import { afterEach, describe, expect, it, vi } from 'vitest';
import { callGame, installWxGameBridge, onWxEvent, registerGameMethod, wxCallNative } from '../src/bridge';

afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as Record<string, unknown>).__HAOTS_WX_BRIDGE__;
});

describe('WeChat bridge', () => {
  it('calls allowed APIs and rejects unsupported methods', async () => {
    vi.stubGlobal('wx', { login: (options: { success: (result: unknown) => void }) => options.success({ code: 'abc' }) });
    await expect(wxCallNative('login')).resolves.toEqual({ code: 'abc' });
    await expect(wxCallNative('unknown')).rejects.toThrow('Unsupported');
  });
  it('dispatches game calls and removes handlers', async () => {
    const remove = registerGameMethod('score', () => 42);
    installWxGameBridge();
    await expect(callGame('score')).resolves.toBe(42);
    remove();
    await expect(callGame('score')).rejects.toThrow('Unknown');
  });
  it('unsubscribes the same lifecycle callback', () => {
    const offShow = vi.fn();
    const onShow = vi.fn();
    vi.stubGlobal('wx', { onShow, offShow });
    const off = onWxEvent('show', () => {});
    off();
    expect(offShow).toHaveBeenCalledWith(onShow.mock.calls[0][0]);
  });
});
