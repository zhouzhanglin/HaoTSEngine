import { describe, expect, it } from 'vitest';
import { getRuntimePlatform, normalizeOS, setRuntimePlatform } from '../src/runtime-platform';

describe('runtime platform', () => {
  it('normalizes operating systems', () => {
    expect(['ios', 'android', 'MacIntel', 'Win32', 'Linux', 'devtools'].map(normalizeOS))
      .toEqual(['ios', 'android', 'mac', 'windows', 'linux', 'unknown']);
  });
  it('returns the same immutable cached snapshot', () => {
    setRuntimePlatform({ runtime: 'weixin', os: 'ios' });
    expect(getRuntimePlatform()).toBe(getRuntimePlatform());
    expect(Object.isFrozen(getRuntimePlatform())).toBe(true);
    expect(getRuntimePlatform()).toEqual({ runtime: 'weixin', os: 'ios' });
  });
});
