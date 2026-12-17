import { assertResPath, type AssetUnloadReport, type IAssetManager } from '@haots/core';
import type { PuertsBridge } from './bridge';

interface UnityCachedEntry {
  path: string;
  handle: number;
  refCount: number;
}

/** 经 C# 侧 Resources/Addressables 加载的资产管理器（带引用计数、不卸载标记与手动卸载） */
export class UnityAssets implements IAssetManager {
  private readonly cache = new Map<string, UnityCachedEntry>();
  private readonly persistentOverrides = new Map<string, boolean>();
  private manifestPersistent: Set<string> | null = null;

  constructor(private readonly bridge: PuertsBridge) {}

  private normalizeRes(path: string): string {
    return `res://${assertResPath(path)}`;
  }

  private ensureManifestPersistent(): Set<string> {
    if (this.manifestPersistent) return this.manifestPersistent;
    const set = new Set<string>();
    const injected = (globalThis as { __HAOTS_PERSISTENT_ASSETS__?: unknown }).__HAOTS_PERSISTENT_ASSETS__;
    if (Array.isArray(injected)) {
      for (const item of injected) {
        if (typeof item === 'string' && item.length > 0) {
          set.add(item.startsWith('res://') ? item : `res://${item.replace(/^\/+/, '')}`);
        }
      }
    }
    this.manifestPersistent = set;
    return set;
  }

  isPersistent(path: string): boolean {
    const res = this.normalizeRes(path);
    const override = this.persistentOverrides.get(res);
    if (override !== undefined) return override;
    return this.ensureManifestPersistent().has(res);
  }

  setPersistent(path: string, persistent: boolean): void {
    this.persistentOverrides.set(this.normalizeRes(path), Boolean(persistent));
  }

  getRefCount(path: string): number {
    return this.cache.get(this.normalizeRes(path))?.refCount ?? 0;
  }

  release(path: string): void {
    const entry = this.cache.get(this.normalizeRes(path));
    if (entry && entry.refCount > 0) entry.refCount -= 1;
  }

  async unloadUnused(): Promise<AssetUnloadReport> {
    const unloaded: string[] = [];
    const keptPersistent: string[] = [];
    const keptInUse: string[] = [];

    const bridgeAny = this.bridge as PuertsBridge & {
      UnloadAsset?: (handle: number) => void;
      UnloadUnusedAssets?: () => void;
    };

    for (const [res, entry] of [...this.cache.entries()]) {
      if (this.isPersistent(res)) {
        keptPersistent.push(res);
        continue;
      }
      if (entry.refCount > 0) {
        keptInUse.push(res);
        continue;
      }
      if (typeof bridgeAny.UnloadAsset === 'function' && entry.handle >= 0) {
        bridgeAny.UnloadAsset(entry.handle);
      }
      this.cache.delete(res);
      unloaded.push(res);
    }

    if (unloaded.length > 0 && typeof bridgeAny.UnloadUnusedAssets === 'function') {
      bridgeAny.UnloadUnusedAssets();
    }

    return { unloaded, keptPersistent, keptInUse };
  }

  private load(path: string): Promise<number> {
    return new Promise<number>((resolve) => {
      this.bridge.LoadAsset(assertResPath(path), (success: boolean, handle: number) => {
        resolve(success ? handle : -1);
      });
    });
  }

  private async loadTracked(path: string): Promise<{ path: string; native: unknown; dispose: () => void }> {
    const res = this.normalizeRes(path);
    let entry = this.cache.get(res);
    if (!entry) {
      const handle = await this.load(res);
      entry = { path: res, handle, refCount: 0 };
      if (handle >= 0) this.cache.set(res, entry);
    }
    entry.refCount += 1;
    let released = false;
    const target = entry;
    return {
      path: res,
      native: target.handle,
      dispose: () => {
        if (released) return;
        released = true;
        if (target.refCount > 0) target.refCount -= 1;
      },
    };
  }

  async loadModel(path: string): Promise<{ path: string; native: unknown; dispose: () => void }> {
    return this.loadTracked(path);
  }

  async loadTexture(path: string): Promise<{ path: string; native: unknown; dispose: () => void }> {
    return this.loadTracked(path);
  }

  async loadAudio(path: string): Promise<{ path: string; native: unknown; dispose: () => void }> {
    return this.loadTracked(path);
  }

  async loadText(path: string): Promise<string> {
    const bridgeAny = this.bridge as PuertsBridge & {
      LoadText?: (virtualPath: string) => string | null;
    };
    if (typeof bridgeAny.LoadText !== 'function') {
      throw new Error(`[HaoTSGame] Unity 桥接缺少 LoadText，无法读取文本资产: ${path}`);
    }
    const text = bridgeAny.LoadText(assertResPath(path));
    if (text === null || text === undefined) {
      throw new Error(`[HaoTSGame] Unity Resources 中找不到文本资产: ${path}`);
    }
    return text;
  }

  async loadJson<T = unknown>(path: string): Promise<T> {
    const text = await this.loadText(path);
    return JSON.parse(text) as T;
  }

  async exists(path: string): Promise<boolean> {
    return (await this.load(path)) >= 0;
  }
}
