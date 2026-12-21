import * as THREE from 'three';
import {
  assertResPath,
  type AssetPreloadOptions,
  type AssetUnloadReport,
  type IAssetManager,
} from '@haots/core';
import { configureAstcGltfLoader, loadGltfLoader } from './gltf';
import { getThreePlatform, loadTextureFromUrl } from './platform';
import {
  isManifestPersistentAsset,
  loadRemoteManifest,
  preloadRemoteTag,
  preloadRemoteTags,
  resolveAssetUrl,
} from './remote';

interface CachedAssetEntry {
  key: string;
  path: string;
  kind: 'model' | 'texture' | 'audio';
  native: unknown;
  refCount: number;
  disposeNative: () => void;
}

/**
 * Web / 微信 / Native 共用资产管理器（res:// → 静态目录 / 远程 CDN）。
 *
 * 内置资产缓存、引用计数（refCount）与「不卸载（persistent）」保护：
 * - 重复加载同一路径复用底层 GPU 资源并递增 refCount；
 * - handle.dispose() 幂等递减 refCount（不立即销毁，避免短时间复载抖动）；
 * - 切场景或内存紧张时手动调用 `unloadUnused()`，释放所有 `refCount <= 0`
 *   且未标记为「不卸载」的资产。
 */
export class ThreeAssets implements IAssetManager {
  private readonly cache = new Map<string, CachedAssetEntry>();
  private readonly inflight = new Map<string, Promise<CachedAssetEntry>>();
  private readonly persistentOverrides = new Map<string, boolean>();
  private readonly extraUnloadHooks = new Set<() => { unloaded: string[]; keptPersistent: string[]; keptInUse: string[] }>();

  constructor(private readonly baseUrl = '/assets') {}

  private normalizeRes(path: string): string {
    return `res://${assertResPath(path)}`;
  }

  private url(path: string): string {
    return resolveAssetUrl(this.normalizeRes(path), this.baseUrl);
  }

  /** 注册附加卸载钩子（例如 UGUI 静态图集页清理） */
  registerUnloadHook(
    hook: () => { unloaded: string[]; keptPersistent: string[]; keptInUse: string[] },
  ): () => void {
    this.extraUnloadHooks.add(hook);
    return () => this.extraUnloadHooks.delete(hook);
  }

  /** 按 tag 预热远程资源（tag 由 edit:assets 的目录配置产生） */
  async preloadByTag(tag: string, options?: AssetPreloadOptions): Promise<void> {
    await preloadRemoteTag(tag, options);
  }

  /** 多 tag 预热（并集去重） */
  async preloadByTags(tags: readonly string[], options?: AssetPreloadOptions): Promise<void> {
    await preloadRemoteTags(tags, options);
  }

  isPersistent(path: string): boolean {
    const res = this.normalizeRes(path);
    const override = this.persistentOverrides.get(res);
    if (override !== undefined) return override;
    return isManifestPersistentAsset(res);
  }

  setPersistent(path: string, persistent: boolean): void {
    this.persistentOverrides.set(this.normalizeRes(path), Boolean(persistent));
  }

  getRefCount(path: string): number {
    const res = this.normalizeRes(path);
    let total = 0;
    for (const entry of this.cache.values()) {
      if (entry.path === res) total += entry.refCount;
    }
    return total;
  }

  release(path: string): void {
    const res = this.normalizeRes(path);
    for (const entry of this.cache.values()) {
      if (entry.path === res && entry.refCount > 0) {
        entry.refCount -= 1;
        return;
      }
    }
  }

  async unloadUnused(): Promise<AssetUnloadReport> {
    await loadRemoteManifest();
    const unloaded: string[] = [];
    const keptPersistent: string[] = [];
    const keptInUse: string[] = [];

    // 先执行外部卸载钩子（例如 UGUI 释放未使用的独立贴图引用计数与静态图集页、
    // ThreeScene 释放未被引用的 3D 贴图），确保紧随其后的 cache 扫描能一次卸干净。
    for (const hook of this.extraUnloadHooks) {
      const sub = hook();
      unloaded.push(...sub.unloaded);
      keptPersistent.push(...sub.keptPersistent);
      keptInUse.push(...sub.keptInUse);
    }

    for (const [key, entry] of [...this.cache.entries()]) {
      if (this.isPersistent(entry.path)) {
        keptPersistent.push(entry.path);
        continue;
      }
      if (entry.refCount > 0) {
        keptInUse.push(entry.path);
        continue;
      }
      try {
        entry.disposeNative();
      } catch (err) {
        console.warn(`[HaoTSGame] 卸载资产失败: ${entry.path}`, err);
      }
      this.cache.delete(key);
      unloaded.push(entry.path);
    }

    // 微信小游戏环境：释放显存后温和提示引擎回收 JS 内存
    const wxGlobal = (globalThis as { wx?: { triggerGC?: () => void } }).wx;
    if (unloaded.length > 0 && typeof wxGlobal?.triggerGC === 'function') {
      try {
        wxGlobal.triggerGC();
      } catch {
        // ignore
      }
    }

    // Native (QuickJS) 环境：主动触发 GC 以回收已 dispose 的 C++ / GPU 包装对象
    const nativeHost = (globalThis as { __HAOTS_NATIVE__?: { gc?: () => void } }).__HAOTS_NATIVE__;
    if (typeof nativeHost?.gc === 'function') {
      try {
        nativeHost.gc();
      } catch {
        // ignore
      }
    }

    return { unloaded, keptPersistent, keptInUse };
  }

  private wrapHandle(entry: CachedAssetEntry, instanceNative?: unknown): {
    path: string;
    native: unknown;
    dispose: () => void;
  } {
    entry.refCount += 1;
    let released = false;
    return {
      path: entry.path,
      native: instanceNative ?? entry.native,
      dispose: () => {
        if (released) return;
        released = true;
        if (entry.refCount > 0) entry.refCount -= 1;
      },
    };
  }

  private async getOrLoad(
    kind: CachedAssetEntry['kind'],
    path: string,
    loader: (res: string) => Promise<{ native: unknown; disposeNative: () => void }>,
  ): Promise<CachedAssetEntry> {
    const res = this.normalizeRes(path);
    const key = `${kind}:${res}`;
    const existing = this.cache.get(key);
    if (existing) return existing;

    const pending = this.inflight.get(key);
    if (pending) return pending;

    const promise = (async () => {
      await loadRemoteManifest();
      const loaded = await loader(res);
      const entry: CachedAssetEntry = {
        key,
        path: res,
        kind,
        native: loaded.native,
        refCount: 0,
        disposeNative: loaded.disposeNative,
      };
      this.cache.set(key, entry);
      return entry;
    })();

    this.inflight.set(key, promise);
    try {
      return await promise;
    } finally {
      this.inflight.delete(key);
    }
  }

  /** 模型目录（glTF 外部贴图 / bin 的相对基址） */
  private baseOf(path: string): string {
    return this.url(path).replace(/[^/]*$/, '');
  }

  async loadModel(path: string): Promise<{ path: string; native: unknown; dispose: () => void }> {
    const entry = await this.getOrLoad('model', path, async (res) => {
      const GLTFLoader = await loadGltfLoader();
      const buffer = await getThreePlatform().loadArrayBuffer(this.url(res));
      const loader = new GLTFLoader();
      configureAstcGltfLoader(loader);
      const gltf = await loader.parseAsync(buffer, this.baseOf(res));
      return {
        native: gltf.scene,
        disposeNative: () => {
          gltf.scene.traverse((child: any) => {
            child.geometry?.dispose?.();
            const material = child.material;
            if (Array.isArray(material)) material.forEach((m: any) => m.dispose?.());
            else material?.dispose?.();
          });
        },
      };
    });
    // 多个实体复用同一模型时 clone 节点树（共享底层 Geometry/Material 显存），避免父节点冲突
    const proto = entry.native as THREE.Object3D;
    const instance = entry.refCount === 0 && !proto.parent ? proto : proto.clone(true);
    return this.wrapHandle(entry, instance);
  }

  async loadTexture(path: string): Promise<{ path: string; native: unknown; dispose: () => void }> {
    const entry = await this.getOrLoad('texture', path, async (res) => {
      const texture = await loadTextureFromUrl(this.url(res), { colorSpace: THREE.SRGBColorSpace });
      return {
        native: texture,
        disposeNative: () => texture.dispose(),
      };
    });
    return this.wrapHandle(entry);
  }

  async loadAudio(path: string): Promise<{ path: string; native: unknown; dispose: () => void }> {
    const entry = await this.getOrLoad('audio', path, async (res) => ({
      native: this.url(res),
      disposeNative: () => undefined,
    }));
    return this.wrapHandle(entry);
  }

  async loadText(path: string): Promise<string> {
    await loadRemoteManifest();
    const res = this.normalizeRes(path);
    return getThreePlatform().loadText(this.url(res));
  }

  async loadJson<T = unknown>(path: string): Promise<T> {
    const text = await this.loadText(path);
    return JSON.parse(text) as T;
  }

  async exists(path: string): Promise<boolean> {
    await loadRemoteManifest();
    const url = this.url(path);
    const platform = getThreePlatform();
    if (platform.exists) return platform.exists(url);
    try {
      await platform.loadArrayBuffer(url);
      return true;
    } catch {
      return false;
    }
  }
}
