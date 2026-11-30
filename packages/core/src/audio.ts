export interface PlayOptions {
  loop?: boolean;
  volume?: number;
  /** 播放速率（默认 1） */
  rate?: number;
}

export interface IAudio {
  /** 播放 res:// 音频，返回可控制的句柄（资源未加载完成时返回 null 也不应抛错） */
  play(path: string, options?: PlayOptions): Promise<number>;
  stop(handle: number): void;
  stopAll(): void;
  setMasterVolume(volume: number): void;
}

/** 无音频后端的降级实现 */
export class NullAudio implements IAudio {
  async play(): Promise<number> {
    return -1;
  }
  stop(): void {
    /* noop */
  }
  stopAll(): void {
    /* noop */
  }
  setMasterVolume(): void {
    /* noop */
  }
}
