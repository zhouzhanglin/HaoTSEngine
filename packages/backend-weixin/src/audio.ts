import { assertResPath, type IAudio, type PlayOptions } from '@haots/core';
import { loadRemoteManifest, resolveAssetUrl } from '@haots/backend-three/remote';
import { getWx, type WxInnerAudioLike } from './wx';
import { loadWeixinResourceFile } from './platform';

function assetBase(): string {
  return (globalThis as { __HAOTS_ASSET_BASE__?: string }).__HAOTS_ASSET_BASE__ ?? 'assets';
}

/**
 * 微信小游戏音频：`InnerAudioContext`（替代浏览器的 `HTMLAudioElement`）。
 *
 * 每次 `play` 建一个上下文（Web 端也是每次 new Audio），`ended` 后销毁释放；
 * 小游戏的音频上下文数量有上限（约 10 个），所以循环音效请复用 handle 或降低并发。
 */
export class WeixinAudio implements IAudio {
  private readonly clips = new Map<number, WxInnerAudioLike>();
  private nextHandle = 1;
  private masterVolume = 1;
  private generation = 0;
  private readonly volumes = new Map<number, number>();
  private readonly loops = new Set<number>();

  constructor(private readonly baseUrl = assetBase()) {}

  private url(path: string): string {
    // 与 Web 端同一套解析：命中远程清单 → CDN 地址（带 hash），否则包内 assets/
    return resolveAssetUrl(`res://${assertResPath(path)}`, this.baseUrl);
  }

  async play(path: string, options: PlayOptions = {}): Promise<number> {
    // 游戏可能在 boot 之前就播音频：先确保清单就绪（幂等、有缓存）
    const generation = this.generation;
    await loadRemoteManifest();
    if (generation !== this.generation) return -1;
    let source: string;
    try {
      source = await loadWeixinResourceFile(this.url(path));
    } catch (error) {
      console.warn(`[HaoTSGame] 音频资源加载失败: ${path}`, error);
      return -1;
    }
    if (generation !== this.generation) return -1;
    if (this.clips.size >= 8) {
      const victim = [...this.clips.keys()].find(handle => !this.loops.has(handle));
      if (victim === undefined) return -1;
      this.stop(victim);
    }
    const wx = getWx();
    const context = wx.createInnerAudioContext();
    context.src = source;
    context.loop = options.loop ?? false;
    context.volume = (options.volume ?? 1) * this.masterVolume;
    if (options.rate !== undefined && typeof context.playbackRate === 'number') context.playbackRate = options.rate;

    const handle = this.nextHandle++;
    this.clips.set(handle, context);
    this.volumes.set(handle, Math.max(0, Math.min(1, options.volume ?? 1)));
    if (context.loop) this.loops.add(handle);

    context.onEnded(() => {
      if (context.loop) return;
      this.stop(handle);
    });
    context.onError?.((error) => {
      console.warn(`[HaoTSGame] 音频播放失败 ${path}: ${error?.errMsg ?? error}`);
      this.stop(handle);
    });

    try {
      context.play();
    } catch (error) {
      this.stop(handle);
      console.warn(`[HaoTSGame] 音频播放异常 ${path}`, error);
      return -1;
    }
    return handle;
  }

  stop(handle: number): void {
    const context = this.clips.get(handle);
    if (!context) return;
    this.clips.delete(handle);
    this.volumes.delete(handle);
    this.loops.delete(handle);
    context.stop();
    context.destroy();
  }

  stopAll(): void {
    this.generation++;
    for (const handle of [...this.clips.keys()]) this.stop(handle);
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, volume));
    for (const [handle, context] of this.clips) context.volume = (this.volumes.get(handle) ?? 1) * this.masterVolume;
  }
}
