import { assertResPath, type IAudio, type PlayOptions } from '@haots/core';
import { loadRemoteManifest, resolveAssetUrl } from './remote';

/** Web 音频实现（HTMLAudioElement，简单可靠） */
export class ThreeAudio implements IAudio {
  private readonly clips = new Map<number, HTMLAudioElement>();
  private nextHandle = 1;
  private masterVolume = 1;

  constructor(private readonly baseUrl = '/assets') {}

  async play(path: string, options: PlayOptions = {}): Promise<number> {
    // 清单决定「res:// → 实际 URL」；游戏可能在模块顶层就播音频，这里先确保清单就绪（幂等）
    await loadRemoteManifest();
    const audio = new Audio(resolveAssetUrl(`res://${assertResPath(path)}`, this.baseUrl));
    audio.loop = options.loop ?? false;
    audio.volume = (options.volume ?? 1) * this.masterVolume;
    if (options.rate !== undefined) audio.playbackRate = options.rate;

    const handle = this.nextHandle++;
    this.clips.set(handle, audio);
    audio.addEventListener('ended', () => {
      if (!audio.loop) this.clips.delete(handle);
    });

    try {
      await audio.play();
    } catch {
      // 浏览器自动播放策略：首次交互前会被拒绝，不影响游戏逻辑
    }
    return handle;
  }

  stop(handle: number): void {
    const audio = this.clips.get(handle);
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
    this.clips.delete(handle);
  }

  stopAll(): void {
    for (const handle of [...this.clips.keys()]) this.stop(handle);
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, volume));
    for (const audio of this.clips.values()) audio.volume = this.masterVolume;
  }
}
