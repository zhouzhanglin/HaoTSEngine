import { describe, expect, it } from 'vitest';
import { MemoryStorage, readJson, writeJson } from '../src/storage';

describe('IStorage / MemoryStorage', () => {
  it('基本读写与存在性', () => {
    const storage = new MemoryStorage();
    expect(storage.kind).toBe('memory');
    expect(storage.getString('a')).toBeNull();
    expect(storage.has('a')).toBe(false);

    storage.setString('a', '1');
    expect(storage.getString('a')).toBe('1');
    expect(storage.has('a')).toBe(true);

    storage.setString('a', '2');
    expect(storage.getString('a')).toBe('2');

    storage.remove('a');
    expect(storage.getString('a')).toBeNull();
    expect(storage.size).toBe(0);
  });

  it('clear 清空全部键', () => {
    const storage = new MemoryStorage();
    storage.setString('a', '1');
    storage.setString('b', '2');
    storage.clear();
    expect(storage.size).toBe(0);
  });

  it('readJson 在缺失 / 损坏数据时返回 fallback', () => {
    const storage = new MemoryStorage();
    expect(readJson(storage, 'save', { level: 1 })).toEqual({ level: 1 });

    storage.setString('save', '{not json');
    expect(readJson(storage, 'save', { level: 1 })).toEqual({ level: 1 });

    storage.setString('save', 'null');
    expect(readJson(storage, 'save', { level: 2 })).toEqual({ level: 2 });
  });

  it('writeJson / readJson 往返', () => {
    const storage = new MemoryStorage();
    writeJson(storage, 'save', { level: 3, ores: [{ material: 'iron', purity: 88, count: 2 }] });
    expect(readJson(storage, 'save', null)).toEqual({
      level: 3,
      ores: [{ material: 'iron', purity: 88, count: 2 }],
    });
  });
});
