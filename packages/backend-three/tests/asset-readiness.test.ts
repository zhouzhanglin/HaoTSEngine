import { describe, expect, it } from 'vitest';
import {
  pendingRenderAssetCount,
  trackRenderAsset,
  waitForRenderAssets,
} from '../src/asset-readiness';

describe('渲染资源就绪追踪', () => {
  it('等待期间新加入的资源也会一起等到', async () => {
    let resolveFirst: () => void = () => undefined;
    let resolveLate: () => void = () => undefined;
    trackRenderAsset(new Promise<void>((resolve) => (resolveFirst = resolve)));

    let done = false;
    const waiting = waitForRenderAssets(0).then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(done).toBe(false);

    trackRenderAsset(new Promise<void>((resolve) => (resolveLate = resolve)));
    resolveFirst();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(done).toBe(false);

    resolveLate();
    await waiting;
    expect(done).toBe(true);
    expect(pendingRenderAssetCount()).toBe(0);
  });

  it('加载失败也算完成，不会把 loading 永久卡住', async () => {
    trackRenderAsset(Promise.reject(new Error('404')));
    await expect(waitForRenderAssets(0)).resolves.toBeUndefined();
    expect(pendingRenderAssetCount()).toBe(0);
  });
});
