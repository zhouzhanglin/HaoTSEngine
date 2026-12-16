import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { MeshRenderer } from '@haots/core';
import { ThreeAssets } from '../src/assets';
import { ThreeScene } from '../src/scene';
import { ThreeUGUIRenderer } from '../src/ugui';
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

  it('UGUI 独立贴图在节点销毁后随单次 unloadUnused 释放引用计数并销毁贴图，dispose 也会归还全部引用', async () => {
    setRemoteManifest({
      version: 1,
      baseUrl: '',
      entries: {},
      persistent: ['res://ui/common.png'],
    });
    const prevPlatform = getThreePlatform();
    setThreePlatform({
      ...prevPlatform,
      loadImage: async (url: string) => ({ width: 32, height: 32, src: url } as unknown as HTMLImageElement),
      loadArrayBuffer: async () => new ArrayBuffer(0),
      loadText: async () => '',
      createCanvas: () => ({ width: 1, height: 1, getContext: () => null } as unknown as HTMLCanvasElement),
      devicePixelRatio: () => 1,
    });

    try {
      const assets = new ThreeAssets('/assets');
      const fakeGl = {
        domElement: { clientWidth: 640, clientHeight: 360 },
        render: () => {},
        clearDepth: () => {},
        autoClear: true,
        localClippingEnabled: false,
        getPixelRatio: () => 1,
      } as unknown as THREE.WebGLRenderer;

      const uguiRenderer = new ThreeUGUIRenderer(fakeGl, {
        loadTexture: async (p) => (await assets.loadTexture(p)).native as THREE.Texture,
        releaseTexture: (p) => assets.release(p),
      });
      assets.registerUnloadHook(() => uguiRenderer.unloadUnusedTextures((p) => assets.isPersistent(p)));

      uguiRenderer.createNode({
        id: 1,
        parentId: -1,
        type: 'canvas',
        rect: { x: 0, y: 0, width: 640, height: 360 },
        active: true,
        renderOrder: 0,
        canvas: { renderMode: 'Overlay', scaleFactor: 1, sortOrder: 0 },
      });
      uguiRenderer.createNode({
        id: 2,
        parentId: 1,
        type: 'image',
        rect: { x: 0, y: 0, width: 100, height: 100 },
        active: true,
        renderOrder: 1,
        sprite: 'res://level1/banner.png',
      });
      uguiRenderer.createNode({
        id: 3,
        parentId: 1,
        type: 'image',
        rect: { x: 0, y: 0, width: 64, height: 64 },
        active: true,
        renderOrder: 2,
        sprite: 'res://ui/common.png',
      });

      // 等待异步 loadSpriteTexture 完成
      await new Promise((r) => setTimeout(r, 10));
      expect(assets.getRefCount('res://level1/banner.png')).toBe(1);
      expect(assets.getRefCount('res://ui/common.png')).toBe(1);

      // 节点仍存活：unloadUnused 不应卸载 banner
      const r1 = await assets.unloadUnused();
      expect(r1.unloaded).toEqual([]);
      expect(r1.keptInUse).toContain('res://level1/banner.png');
      expect(r1.keptPersistent).toContain('res://ui/common.png');

      // 移除 banner 节点：单次 unloadUnused 即应归还引用计数并彻底卸载
      uguiRenderer.removeNode(2);
      const r2 = await assets.unloadUnused();
      expect(r2.unloaded).toEqual(['res://level1/banner.png']);
      expect(assets.getRefCount('res://level1/banner.png')).toBe(0);
      expect(r2.keptPersistent).toContain('res://ui/common.png');

      // 渲染器销毁：归还所有剩余借用引用
      uguiRenderer.dispose();
      expect(assets.getRefCount('res://ui/common.png')).toBe(0);
    } finally {
      setRemoteManifest(null);
      setThreePlatform(prevPlatform);
    }
  });

  it('ThreeScene 贴图缓存实例隔离，unloadUnused 可卸载未用贴图及平铺克隆，dispose 彻底清理', async () => {
    setRemoteManifest({
      version: 1,
      baseUrl: '',
      entries: {},
      persistent: ['res://common/keep.png'],
    });
    const prevPlatform = getThreePlatform();
    setThreePlatform({
      ...prevPlatform,
      loadImage: async (url: string) => ({ width: 32, height: 32, src: url } as unknown as HTMLImageElement),
      loadArrayBuffer: async () => new ArrayBuffer(0),
      loadText: async () => '',
      createCanvas: () => ({ width: 1, height: 1, getContext: () => null } as unknown as HTMLCanvasElement),
      devicePixelRatio: () => 1,
    });

    try {
      const assets = new ThreeAssets('/assets');
      const sceneA = new ThreeScene();
      const sceneB = new ThreeScene();
      assets.registerUnloadHook(() => sceneA.unloadUnusedTextures((p) => assets.isPersistent(p)));

      const ground = sceneA.createEntity('ground');
      ground.addComponent(
        new MeshRenderer({
          primitive: 'plane',
          texture: 'res://level1/ground.png',
          textureRepeat: { x: 4, y: 4 },
        }),
      );
      const keep = sceneA.createEntity('keep');
      keep.addComponent(
        new MeshRenderer({
          primitive: 'box',
          texture: 'res://common/keep.png',
        }),
      );

      // 另一场景实例的缓存完全隔离（不是模块级全局共享）
      const other = sceneB.createEntity('other');
      other.addComponent(new MeshRenderer({ primitive: 'plane', texture: 'res://level1/ground.png' }));
      const cacheA = (sceneA as unknown as { textureCache: Map<string, THREE.Texture>; repeatTextureCache: Map<string, THREE.Texture> });
      const cacheB = (sceneB as unknown as { textureCache: Map<string, THREE.Texture> });
      expect(cacheA.textureCache.get('res://level1/ground.png')).not.toBe(
        cacheB.textureCache.get('res://level1/ground.png'),
      );
      expect(cacheA.repeatTextureCache.size).toBe(1);

      const groundBaseTex = cacheA.textureCache.get('res://level1/ground.png')!;
      const groundRepeatTex = [...cacheA.repeatTextureCache.values()][0]!;
      const baseDispose = vi.spyOn(groundBaseTex, 'dispose');
      const repeatDispose = vi.spyOn(groundRepeatTex, 'dispose');

      // 存活期间不卸载
      const r1 = await assets.unloadUnused();
      expect(r1.unloaded).toEqual([]);
      expect(r1.keptInUse).toContain('res://level1/ground.png');
      expect(r1.keptPersistent).toContain('res://common/keep.png');

      // 销毁 ground 实体后，unloadUnused 同时释放平铺克隆和原贴图
      sceneA.destroyEntity(ground);
      const r2 = await assets.unloadUnused();
      expect(r2.unloaded).toContain('res://level1/ground.png');
      expect(baseDispose).toHaveBeenCalledTimes(1);
      expect(repeatDispose).toHaveBeenCalledTimes(1);
      expect(cacheA.textureCache.has('res://level1/ground.png')).toBe(false);
      expect(cacheA.repeatTextureCache.size).toBe(0);
      expect(cacheA.textureCache.has('res://common/keep.png')).toBe(true);

      // 场景彻底 dispose：连 persistent 贴图一并释放
      const keepTex = cacheA.textureCache.get('res://common/keep.png')!;
      const keepDispose = vi.spyOn(keepTex, 'dispose');
      sceneA.dispose();
      sceneB.dispose();
      expect(keepDispose).toHaveBeenCalledTimes(1);
      expect(cacheA.textureCache.size).toBe(0);
      expect(cacheB.textureCache.size).toBe(0);
    } finally {
      setRemoteManifest(null);
      setThreePlatform(prevPlatform);
    }
  });
});
