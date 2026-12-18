/** Runtime host and operating system are independent (WeChat can run on iOS or Android). */
export type RuntimeKind = 'web' | 'weixin' | 'native' | 'unknown';
export type OperatingSystem = 'ios' | 'android' | 'mac' | 'windows' | 'linux' | 'unknown';
export interface RuntimePlatform {
  readonly runtime: RuntimeKind;
  readonly os: OperatingSystem;
}

let current: RuntimePlatform = Object.freeze({ runtime: 'unknown', os: 'unknown' });

/** Called by the platform backend during startup. */
export function setRuntimePlatform(platform: RuntimePlatform): void {
  current = Object.freeze({ ...platform });
}

/** Returns the cached snapshot without calling the host. */
export function getRuntimePlatform(): RuntimePlatform {
  return current;
}

export function normalizeOS(value: unknown): OperatingSystem {
  const s = String(value ?? '').toLowerCase();
  if (/android/.test(s)) return 'android';
  if (/iphone|ipad|ipod|\bios\b/.test(s)) return 'ios';
  if (/mac|darwin|os x/.test(s)) return 'mac';
  if (/win/.test(s)) return 'windows';
  if (/linux/.test(s)) return 'linux';
  return 'unknown';
}
