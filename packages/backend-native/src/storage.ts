import type { IStorage, StorageKind } from '@haots/core';
import { getNativeHost } from './platform';

export class NativeStorage implements IStorage {
  readonly kind: StorageKind = 'unity';

  constructor(private readonly prefix = 'haots') {}

  private k(key: string): string {
    return `${this.prefix}:${key}`;
  }

  getString(key: string): string | null {
    return getNativeHost().storageGet(this.k(key));
  }

  setString(key: string, value: string): void {
    getNativeHost().storageSet(this.k(key), value);
  }

  has(key: string): boolean {
    return getNativeHost().storageHas(this.k(key));
  }

  remove(key: string): void {
    getNativeHost().storageRemove(this.k(key));
  }

  clear(): void {
    getNativeHost().storageClear(`${this.prefix}:`);
  }
}
