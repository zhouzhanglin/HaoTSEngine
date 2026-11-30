import { assertResPath, type IAssetManager } from '@haots/core';
import type { PuertsBridge } from './bridge';

/** 经 C# 侧 Resources/Addressables 加载的资产管理器 */
export class UnityAssets implements IAssetManager {
  constructor(private readonly bridge: PuertsBridge) {}

  private load(path: string): Promise<number> {
    return new Promise<number>((resolve) => {
      this.bridge.LoadAsset(assertResPath(path), (success: boolean, handle: number) => {
        resolve(success ? handle : -1);
      });
    });
  }

  async loadModel(path: string): Promise<{ path: string; native: unknown; dispose: () => void }> {
    const handle = await this.load(path);
    return { path, native: handle, dispose: () => undefined };
  }

  async loadTexture(path: string): Promise<{ path: string; native: unknown; dispose: () => void }> {
    const handle = await this.load(path);
    return { path, native: handle, dispose: () => undefined };
  }

  async loadAudio(path: string): Promise<{ path: string; native: unknown; dispose: () => void }> {
    const handle = await this.load(path);
    return { path, native: handle, dispose: () => undefined };
  }

  async exists(path: string): Promise<boolean> {
    return (await this.load(path)) >= 0;
  }
}
