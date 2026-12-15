import { describe, expect, it, vi } from 'vitest';
import { ThreeAssets } from '../src/assets';
import { setRemoteManifest } from '../src/remote';
import { getThreePlatform, setThreePlatform } from '../src/platform';

describe('ThreeAssets 引用计数、不卸载（persistent）与 unloadUnused', () => {
  it('按引用计数复用贴图并在 unloadUnused 时跳过 persistent 与仍在使用的资源', async () => {
    const disposedUrls: string[] = [];
    setRemoteManifest({
      version: 1,
      baseUrl: '',
      entries: {},
      persistent: ['res://ui/common.png', 'res://atlas/common-ui.png'],
    });
    const prevPlatform = getThreePlatform();
    setThreePlatform({
      ...prevPlatform,
      loadImage: async (url: string) => ({ width: 16, height: 16, src: url } as unknown as HTMLImageElement),
      loadArrayBuffer: async () => new ArrayBuffer(0),
      loadText: async () => '',
      createCanvas: () => ({ width: 1, height: 1, getContext: () => null } as unknown as HTMLCanvasElement),
      devicePixelRatio: () => 1,
    });

    try {
      const assets = new ThreeAssets('/assets');
      const h1 = await assets.loadTexture('res://level1/bg.png');
      const h2 = await assets.loadTexture('res://level1/bg.png');
      const hKeep = await assets.loadTexture('res://ui/common.png');
      const hInUse = await assets.loadTexture('res://level1/hero.png');

      // 同一路径共享同一纹理实例且 refCount 为 2
      expect(h1.native).toBe(h2.native);
      expect(assets.getRefCount('res://level1/bg.png')).toBe(2);
      expect(assets.isPersistent('res://ui/common.png')).toBe(true);
      expect(assets.isPersistent('res://atlas/common-ui.png')).toBe(true);
      expect(assets.isPersistent('res://level1/bg.png')).toBe(false);

      const bgTex = h1.native as { dispose: () => void };
      const origDispose = bgTex.dispose.bind(bgTex);
      bgTex.dispose = vi.fn(() => {
        disposedUrls.push('res://level1/bg.png');
        origDispose();
      });

      // 幂等 dispose：h1 多次调用只减 1 次
      h1.dispose();
      h1.dispose();
      expect(assets.getRefCount('res://level1/bg.png')).toBe(1);

      // h2 释放后 refCount=0，但不立即销毁，直到手动 unloadUnused
      h2.dispose();
      hKeep.dispose();
      expect(assets.getRefCount('res://level1/bg.png')).toBe(0);
      expect(assets.getRefCount('res://ui/common.png')).toBe(0);
      expect(disposedUrls).toEqual([]);

      const report = await assets.unloadUnused();
      expect(report.unloaded).toEqual(['res://level1/bg.png']);
      expect(report.keptPersistent).toEqual(['res://ui/common.png']);
      expect(report.keptInUse).toEqual(['res://level1/hero.png']);
      expect(disposedUrls).toEqual(['res://level1/bg.png']);

      // 动态 setPersistent 覆盖生效
      assets.setPersistent('res://level1/hero.png', true);
      hInUse.dispose();
      const report2 = await assets.unloadUnused();
      expect(report2.unloaded).toEqual([]);
      expect(report2.keptPersistent).toContain('res://level1/hero.png');
    } finally {
      setRemoteManifest(null);
      setThreePlatform(prevPlatform);
    }
  });
});
