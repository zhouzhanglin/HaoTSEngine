/** 取消订阅函数 */
export type Unsubscribe = () => void;

/** 类型安全事件总线 */
export class Emitter<Events extends Record<string, unknown>> {
  private readonly handlers = new Map<keyof Events, Set<(event: any) => void>>();

  on<K extends keyof Events>(type: K, handler: (event: Events[K]) => void): Unsubscribe {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler);
    return () => this.off(type, handler);
  }

  once<K extends keyof Events>(type: K, handler: (event: Events[K]) => void): Unsubscribe {
    const wrapped = (event: Events[K]) => {
      this.off(type, wrapped);
      handler(event);
    };
    return this.on(type, wrapped);
  }

  off<K extends keyof Events>(type: K, handler: (event: Events[K]) => void): void {
    this.handlers.get(type)?.delete(handler as (event: any) => void);
  }

  emit<K extends keyof Events>(type: K, event: Events[K]): void {
    const set = this.handlers.get(type);
    if (!set) return;
    // 复制一份，允许回调内部取消订阅
    for (const handler of [...set]) handler(event);
  }

  clear(type?: keyof Events): void {
    if (type === undefined) this.handlers.clear();
    else this.handlers.delete(type);
  }
}
