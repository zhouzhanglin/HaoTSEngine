import { MemoryStorage, type IStorage, type StorageKind } from '@haots/core';
import { getWx } from './wx';

/**
 * 微信小游戏存储：`wx.getStorageSync` 系列（同步 API，与 `localStorage` 语义最接近）。
 *
 * 所有调用都包了 try/catch：存储被系统清理、写入超限（单个 key 1MB / 总量 10MB）
 * 时退化为内存实现，游戏不会因为存档问题起不来。
 */
export class WeixinStorage implements IStorage {
  readonly kind: StorageKind = 'weixin';

  private readonly fallback = new MemoryStorage();

  constructor(private readonly prefix = 'haots') {}

  private fullKey(key: string): string {
    return `${this.prefix}:${key}`;
  }

  getString(key: string): string | null {
    try {
      const value = getWx().getStorageSync(this.fullKey(key));
      // 小游戏不存在时返回空字符串；框架只写 JSON 字符串，空串一律当「没有」
      return typeof value === 'string' && value.length > 0 ? value : null;
    } catch (error) {
      console.warn('[HaoTSGame] 读取存档失败，本次会话改用内存存储', error);
      return this.fallback.getString(key);
    }
  }

  setString(key: string, value: string): void {
    try {
      getWx().setStorageSync(this.fullKey(key), value);
    } catch (error) {
      console.warn('[HaoTSGame] 写入存档失败，本次会话改用内存存储', error);
      this.fallback.setString(key, value);
    }
  }

  has(key: string): boolean {
    return this.getString(key) !== null;
  }

  remove(key: string): void {
    try {
      getWx().removeStorageSync(this.fullKey(key));
    } catch {
      /* 删除失败不影响游戏 */
    }
    this.fallback.remove(key);
  }

  /** 只清本框架命名空间，不碰同一小游戏里的其它数据 */
  clear(): void {
    try {
      const wx = getWx();
      const keys = wx.getStorageInfoSync?.().keys ?? [];
      const prefix = `${this.prefix}:`;
      for (const key of keys) {
        if (key.startsWith(prefix)) wx.removeStorageSync(key);
      }
    } catch (error) {
      console.warn('[HaoTSGame] 清理存档失败', error);
    }
    this.fallback.clear();
  }
}
