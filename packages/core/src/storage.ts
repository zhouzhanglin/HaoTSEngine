/**
 * 键值存储抽象。
 *
 * 语义在各端完全一致：字符串 key → 字符串 value，不存在返回 null。
 * - Web：localStorage（`packages/backend-three/src/storage.ts`）
 * - Unity：IBoxDB（`Assets/HaoTS/Scripts/HaoTSStorage.cs` → `DBHelper`）
 * - 微信小游戏：`wx.getStorageSync`（`packages/backend-weixin/src/storage.ts`）
 *
 * 游戏存档、设置、成就等需要落盘的少量数据都走这里，
 * 这样同一份游戏代码在浏览器、Unity 与微信小游戏里都能"关掉再打开还在"。
 */
export type StorageKind = 'memory' | 'browser' | 'unity' | 'weixin';

export interface IStorage {
  /** 后端标识，便于日志与自检对比两端 */
  readonly kind: StorageKind;

  /** 读取；不存在（或后端不可用）返回 null */
  getString(key: string): string | null;
  /** 写入（覆盖） */
  setString(key: string, value: string): void;
  has(key: string): boolean;
  remove(key: string): void;
  /** 清空本框架命名空间下的全部键 */
  clear(): void;
}

/**
 * 内存实现：用于测试、以及后端不可用时的降级。
 * 语义与真实存储一致，只是不落盘。
 */
export class MemoryStorage implements IStorage {
  readonly kind: StorageKind = 'memory';
  private readonly data = new Map<string, string>();

  getString(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setString(key: string, value: string): void {
    this.data.set(key, String(value));
  }

  has(key: string): boolean {
    return this.data.has(key);
  }

  remove(key: string): void {
    this.data.delete(key);
  }

  clear(): void {
    this.data.clear();
  }

  /** 已写入的键数量（测试辅助） */
  get size(): number {
    return this.data.size;
  }
}

/** 读取 JSON：解析失败或不存在时返回 fallback，绝不抛错（存档损坏不应让游戏起不来） */
export function readJson<T>(storage: IStorage, key: string, fallback: T): T {
  const raw = storage.getString(key);
  if (raw === null || raw === '') return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}

/** 写入 JSON：值无法序列化时直接抛错（这是代码 bug，不应静默） */
export function writeJson(storage: IStorage, key: string, value: unknown): void {
  const raw = JSON.stringify(value);
  if (raw === undefined) {
    throw new Error(`[HaoTSGame] 存储值无法序列化为 JSON：${key}`);
  }
  storage.setString(key, raw);
}
