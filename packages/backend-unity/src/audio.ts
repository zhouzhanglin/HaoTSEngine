import { assertResPath, type IAudio, type PlayOptions } from '@haots/core';
import type { PuertsBridge } from './bridge';

/** 经 C# AudioSource 播放 */
export class UnityAudio implements IAudio {
  constructor(private readonly bridge: PuertsBridge) {}

  async play(path: string, options: PlayOptions = {}): Promise<number> {
    return this.bridge.PlayAudio(assertResPath(path), options.loop ?? false, options.volume ?? 1);
  }

  stop(handle: number): void {
    this.bridge.StopAudio(handle);
  }

  stopAll(): void {
    this.bridge.StopAllAudio();
  }

  setMasterVolume(volume: number): void {
    this.bridge.SetMasterVolume(volume);
  }
}
