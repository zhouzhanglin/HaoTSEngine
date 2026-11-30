import { describe, expect, it } from 'vitest';
import { NullPhysicsWorld, integrateCharacterVertical } from '../src/index';

describe('角色控制器：两端共用的垂直积分', () => {
  it('落地且没有向上速度：垂直速度清零，并给一个向下的贴地探测位移', () => {
    const result = integrateCharacterVertical(-1, 9.81, 1 / 60, true);

    expect(result.vy).toBe(0);
    expect(result.dy).toBeLessThan(0);
  });

  it('跳跃（向上速度）不被贴地逻辑吃掉', () => {
    const result = integrateCharacterVertical(5, 9.81, 1 / 60, true);

    expect(result.vy).toBeGreaterThan(4.8);
    expect(result.vy).toBeLessThan(5);
    expect(result.dy).toBeGreaterThan(0);
  });

  it('空中按重力积分', () => {
    const result = integrateCharacterVertical(0, 10, 0.5, false);

    expect(result.vy).toBeCloseTo(-5, 6);
    expect(result.dy).toBeCloseTo(-2.5, 6);
  });

  it('dt <= 0 时不产生位移（暂停帧不瞬移）', () => {
    const result = integrateCharacterVertical(2, 10, 0, false);

    expect(result.vy).toBe(2);
    expect(result.dy).toBe(0);
  });

  it('重力为 0 时保持匀速', () => {
    const result = integrateCharacterVertical(3, 0, 0.1, false);

    expect(result.vy).toBeCloseTo(3, 6);
    expect(result.dy).toBeCloseTo(0.3, 6);
  });

  it('未启用物理的后端直接抛错（不静默返回空控制器）', () => {
    expect(() => new NullPhysicsWorld().createCharacter()).toThrow();
  });
});
