import type { Unsubscribe } from './events';

/** 每帧时间信息（两端完全一致，游戏逻辑只认这里的时间） */
export interface EngineTime {
  /** 本帧时长（秒），已做上限保护 */
  dt: number;
  /** 从启动累计的秒数 */
  elapsed: number;
  /** 帧序号，从 0 开始 */
  frame: number;
}

export type UpdateCallback = (time: EngineTime) => void;

/**
 * 生命周期回调注册表。
 * 真正的调用顺序由 EngineBase.tick() 统一控制，保证双端顺序一致。
 */
export class Lifecycle {
  private readonly updateCallbacks: UpdateCallback[] = [];
  private readonly lateUpdateCallbacks: UpdateCallback[] = [];

  onUpdate(callback: UpdateCallback): Unsubscribe {
    this.updateCallbacks.push(callback);
    return () => this.remove(this.updateCallbacks, callback);
  }

  onLateUpdate(callback: UpdateCallback): Unsubscribe {
    this.lateUpdateCallbacks.push(callback);
    return () => this.remove(this.lateUpdateCallbacks, callback);
  }

  runUpdates(time: EngineTime): void {
    for (const callback of [...this.updateCallbacks]) callback(time);
  }

  runLateUpdates(time: EngineTime): void {
    for (const callback of [...this.lateUpdateCallbacks]) callback(time);
  }

  clear(): void {
    this.updateCallbacks.length = 0;
    this.lateUpdateCallbacks.length = 0;
  }

  private remove(list: UpdateCallback[], callback: UpdateCallback): void {
    const index = list.indexOf(callback);
    if (index >= 0) list.splice(index, 1);
  }
}
