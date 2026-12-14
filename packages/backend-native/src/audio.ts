import { assertResPath, type IAudio, type PlayOptions } from '@haots/core';
import { loadRemoteManifest, resolveAssetUrl } from '@haots/backend-three/remote';
import { getNativeHost } from './platform';

export class NativeAudio implements IAudio {
  constructor(private readonly baseUrl = 'assets') {}

  async play(path: string, options: PlayOptions = {}): Promise<number> {
    await loadRemoteManifest();
    const url = resolveAssetUrl(`res://${assertResPath(path)}`, this.baseUrl);
    return getNativeHost().audioPlay(url, options.loop ?? false, options.volume ?? 1, options.rate ?? 1);
  }

  stop(handle: number): void {
    getNativeHost().audioStop(handle);
  }

  stopAll(): void {
    getNativeHost().audioStopAll();
  }

  setMasterVolume(volume: number): void {
    getNativeHost().audioSetMasterVolume(volume);
  }
}
