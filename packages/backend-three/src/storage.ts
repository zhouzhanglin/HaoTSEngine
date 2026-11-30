import { MemoryStorage, type IStorage, type StorageKind } from '@haots/core';

/**
 * 浏览器存储：localStorage + 命名空间前缀。
 *
 * localStorage 在「无痕模式 / 被策略禁用 / 配额满」时会抛异常，
 * 这类环境下自动退化为内存存储（本次会话内仍然可用），游戏不应因此崩溃。
 */
export class BrowserStorage implements IStorage {
  readonly kind: StorageKind = 'browser';

  private readonly fallback = new MemoryStorage();

  constructor(private readonly prefix = 'haots') {}

  private backend(): Storage | null {
    try {
      return globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  }

  private fullKey(key: string): string {
    return `${this.prefix}:${key}`;
  }

  getString(key: string): string | null {
    const backend = this.backend();
    if (!backend) return this.fallback.getString(key);
    try {
      return backend.getItem(this.fullKey(key));
    } catch {
      return this.fallback.getString(key);
    }
  }

  setString(key: string, value: string): void {
    const backend = this.backend();
    if (!backend) {
      this.fallback.setString(key, value);
      return;
    }
    try {
      backend.setItem(this.fullKey(key), value);
    } catch (error) {
      this.fallback.setString(key, value);
      console.warn('[HaoTSGame] localStorage 写入失败，本次会话改用内存存储', error);
    }
  }

  has(key: string): boolean {
    return this.getString(key) !== null;
  }

  remove(key: string): void {
    const backend = this.backend();
    if (!backend) {
      this.fallback.remove(key);
      return;
    }
    try {
      backend.removeItem(this.fullKey(key));
    } catch {
      /* 忽略：删除失败不影响游戏 */
    }
    this.fallback.remove(key);
  }

  /** 只清本框架命名空间，不碰同域下的其它应用数据 */
  clear(): void {
    const backend = this.backend();
    if (backend) {
      try {
        const keys: string[] = [];
        for (let i = 0; i < backend.length; i++) {
          const key = backend.key(i);
          if (key && key.startsWith(`${this.prefix}:`)) keys.push(key);
        }
        for (const key of keys) backend.removeItem(key);
      } catch (error) {
        console.warn('[HaoTSGame] localStorage 清理失败', error);
      }
    }
    this.fallback.clear();
  }
}
