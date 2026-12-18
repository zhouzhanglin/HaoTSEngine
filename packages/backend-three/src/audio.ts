import { assertResPath, type IAudio, type PlayOptions } from '@haots/core';
import { loadRemoteManifest, resolveAssetUrl } from './remote';

interface Voice {
  source: AudioBufferSourceNode;
  gain: GainNode;
  volume: number;
  loop: boolean;
}

/** 复用解码后的音频，限制同时播放的声部。 */
export class ThreeAudio implements IAudio {
  private context?: AudioContext;
  private master?: GainNode;
  private readonly buffers = new Map<string, Promise<AudioBuffer>>();
  private readonly voices = new Map<number, Voice>();
  private nextHandle = 1;
  private masterVolume = 1;
  private generation = 0;
  private readonly maxVoices = 24;

  constructor(private readonly baseUrl = '/assets') {}

  private getContext(): AudioContext {
    if (!this.context) {
      this.context = new AudioContext();
      this.master = this.context.createGain();
      this.master.gain.value = this.masterVolume;
      this.master.connect(this.context.destination);
    }
    return this.context;
  }

  async play(path: string, options: PlayOptions = {}): Promise<number> {
    const handle = this.nextHandle++;
    const generation = this.generation;
    try {
      const context = this.getContext();
      // 在用户交互期间尽早恢复上下文。
      if (context.state === 'suspended') void context.resume().catch(() => {});
      await loadRemoteManifest();
      const url = resolveAssetUrl(`res://${assertResPath(path)}`, this.baseUrl);
      let pending = this.buffers.get(url);
      if (!pending) {
        pending = fetch(url).then(response => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.arrayBuffer();
        }).then(bytes => context.decodeAudioData(bytes));
        this.buffers.set(url, pending);
        const current = pending;
        void pending.catch(() => { if (this.buffers.get(url) === current) this.buffers.delete(url); });
      }
      const buffer = await pending;
      if (generation !== this.generation) return -1;
      if (this.voices.size >= this.maxVoices) {
        const oldest = [...this.voices].find(([, voice]) => !voice.loop);
        if (!oldest) return -1;
        this.stop(oldest[0]);
      }
      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = buffer;
      source.loop = options.loop ?? false;
      source.playbackRate.value = Math.max(0.01, options.rate ?? 1);
      const volume = Math.max(0, Math.min(1, options.volume ?? 1));
      gain.gain.value = volume;
      source.connect(gain);
      gain.connect(this.master!);
      this.voices.set(handle, { source, gain, volume, loop: source.loop });
      source.onended = () => this.release(handle);
      source.start();
      return handle;
    } catch (error) {
      this.stop(handle);
      console.warn(`[HaoTSGame] 音频播放失败: ${path}`, error);
      return -1;
    }
  }

  private release(handle: number): void {
    const voice = this.voices.get(handle);
    if (!voice) return;
    this.voices.delete(handle);
    voice.source.onended = null;
    voice.source.disconnect();
    voice.gain.disconnect();
  }

  stop(handle: number): void {
    const voice = this.voices.get(handle);
    if (!voice) return;
    try { voice.source.stop(); } catch { /* 已结束 */ }
    this.release(handle);
  }

  stopAll(): void {
    this.generation++;
    for (const handle of this.voices.keys()) this.stop(handle);
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, volume));
    if (this.master) this.master.gain.value = this.masterVolume;
  }
}
