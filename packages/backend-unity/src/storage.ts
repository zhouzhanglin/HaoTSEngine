import type { IStorage, StorageKind } from '@haots/core';
import type { PuertsBridge } from './bridge';

/**
 * Unity 存储：经桥接调用 C# 的 `DBHelper`（IBoxDB 本地库）。
 *
 * 与 Web 的 localStorage 保持同一套语义（字符串键值、不存在返回 null），
 * 因此游戏存档代码两端完全一致；差异只在落盘位置：
 * Web 在浏览器 localStorage，Unity 在 `Application.persistentDataPath/db1.box`。
 */
export class UnityStorage implements IStorage {
  readonly kind: StorageKind = 'unity';

  constructor(
    private readonly bridge: PuertsBridge,
    private readonly prefix = 'haots',
  ) {}

  private fullKey(key: string): string {
    // 与 Web 侧 `haots:key` 对齐成 `haots/key`（IBoxDB 里用斜杠更易读）
    return this.prefix ? `${this.prefix}/${key}` : key;
  }

  getString(key: string): string | null {
    const value = this.bridge.StorageGet(this.fullKey(key));
    // C# 侧用空字符串表示"不存在"，这里还原成 null 以对齐 Web 语义
    return value === undefined || value === null || value === '' ? null : value;
  }

  setString(key: string, value: string): void {
    this.bridge.StorageSet(this.fullKey(key), value);
  }

  has(key: string): boolean {
    return this.bridge.StorageHas(this.fullKey(key));
  }

  remove(key: string): void {
    this.bridge.StorageDelete(this.fullKey(key));
  }

  clear(): void {
    this.bridge.StorageClear();
  }
}
