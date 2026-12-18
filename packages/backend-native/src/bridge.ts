export interface NativeCallOptions {
  /** Maximum wait in milliseconds. Omit or use 0 to wait indefinitely. */
  timeoutMs?: number;
}

interface NativeBridge {
  jsCallNative<T>(method: string, payload?: unknown, options?: NativeCallOptions): Promise<T>;
  onNativeEvent<T>(name: string, listener: (payload: T) => void): () => void;
}

function getBridge(): NativeBridge {
  const bridge = (globalThis as { __HAOTS_BRIDGE__?: NativeBridge }).__HAOTS_BRIDGE__;
  if (!bridge) throw new Error('[HaoTSGame] Native bridge is unavailable in this runtime');
  return bridge;
}

/** Call a registered platform handler. Payload and result must be JSON-serializable. */
export function jsCallNative<T = unknown>(
  method: string,
  payload: unknown = null,
  options?: NativeCallOptions,
): Promise<T> {
  return getBridge().jsCallNative<T>(method, payload, options);
}

/** Subscribe to a native event. The returned function removes the listener. */
export function onNativeEvent<T = unknown>(name: string, listener: (payload: T) => void): () => void {
  return getBridge().onNativeEvent(name, listener);
}
