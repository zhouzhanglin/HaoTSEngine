import { describe, expect, it, vi } from 'vitest';
import {
  Animation,
  advanceClipTime,
  approachWeight,
  eventsCrossed,
  type AnimationClipEvent,
} from '../src/index';

/** 一段 2 秒的片段，事件在 0.5s 与 1.5s */
const EVENTS: AnimationClipEvent[] = [
  { time: 1.5, name: 'hit' },
  { time: 0.5, name: 'step' },
];

describe('时间轴纯函数（与 C# 侧逐行对应）', () => {
  it('advanceClipTime：循环取模，非循环钳到末尾', () => {
    expect(advanceClipTime(1.9, 0.2, 2, true)).toBeCloseTo(0.1, 6);
    expect(advanceClipTime(1.9, 0.2, 2, false)).toBeCloseTo(2, 6);
    expect(advanceClipTime(0, 0, 2, true)).toBe(0);
  });

  it('advanceClipTime：时长为 0 或非法时返回 0（不产生 NaN 污染骨架）', () => {
    expect(advanceClipTime(0.5, 0.1, 0, true)).toBe(0);
    expect(advanceClipTime(0.5, Number.NaN, 2, true)).toBeCloseTo(0.5, 6);
  });

  it('eventsCrossed：左开右闭，边界事件只触发一次', () => {
    const hit = eventsCrossed(EVENTS, 0.4, 0.5, 2, false);
    expect(hit.map((event) => event.name)).toEqual(['step']);
    // 同一事件在下一帧不会被重复触发
    expect(eventsCrossed(EVENTS, 0.5, 0.6, 2, false)).toEqual([]);
  });

  it('eventsCrossed：循环回绕时拆成两段，圈首圈尾都算到', () => {
    const hit = eventsCrossed(EVENTS, 1.9, 0.6, 2, true);
    expect(hit.map((event) => event.name)).toEqual(['step']);
  });

  it('approachWeight：按 dt/fade 线性逼近，fade=0 立即到位，暂停帧不动', () => {
    expect(approachWeight(0, 1, 0.5, 0.05)).toBeCloseTo(0.1, 6);
    expect(approachWeight(0.9, 1, 0.5, 0.05)).toBe(1);
    expect(approachWeight(0, 1, 0, 0.05)).toBe(1);
    expect(approachWeight(0.3, 1, 0.5, 0)).toBe(0.3);
  });
});

describe('Animation 组件', () => {
  it('默认循环、全局速度 1、立即播放', () => {
    const animation = new Animation({ clip: 'Idle' });
    expect(animation.desc).toMatchObject({ clip: 'Idle', loop: true, speed: 1, playing: true });
    expect(animation.layers).toHaveLength(1);
    expect(animation.layers[0]).toMatchObject({ clip: 'Idle', weight: 1, speed: 1, removing: false });
  });

  it('play() 同片段只恢复播放，不重置进度也不涨版本', () => {
    const animation = new Animation({ clip: 'Walk', speed: 2 });
    animation.stop();
    const version = animation.version;

    animation.play('Walk');
    expect(animation.isPlaying).toBe(true);
    // stop() 已推进过一次版本，play() 只恢复播放再推进一次
    expect(animation.version).toBe(version + 1);
    expect(animation.desc).toMatchObject({ clip: 'Walk', speed: 2 });
  });

  it('play() 换片段但不淡化时直接替换层', () => {
    const animation = new Animation({ clip: 'Idle' });
    animation.play('Running', { loop: false, speed: 1.5 });

    expect(animation.layers).toHaveLength(1);
    expect(animation.primaryLayer()).toMatchObject({ clip: 'Running', loop: false, speed: 1.5 });
  });

  it('有 fade 时保留旧层为 removing，新层权重目标为 1（过渡期权重和保持 1）', () => {
    const animation = new Animation({ clip: 'Idle' });
    animation.crossFade('Attack', 0.25);

    expect(animation.layers).toHaveLength(2);
    expect(animation.layers[0]).toMatchObject({ clip: 'Attack', weight: 1, removing: false });
    expect(animation.layers[1]).toMatchObject({ clip: 'Idle', weight: 0, removing: true });
    expect(animation.fade).toBe(0.25);
    expect(animation.primaryLayer()?.clip).toBe('Attack');
  });

  it('连续 crossFade 不会堆积旧层，附加层保留', () => {
    const animation = new Animation({ clip: 'Idle', layers: [{ clip: 'Aim', weight: 0.5 }] });
    animation.crossFade('Attack', 0.2);
    animation.crossFade('Hit', 0.2);

    const clips = animation.layers.map((layer) => layer.clip);
    expect(clips).toContain('Aim');
    expect(clips).toContain('Hit');
    // 上一轮的淡出层（Idle）在第二次 crossFade 时被丢弃，只剩本轮的一个 removing
    expect(animation.layers.filter((layer) => layer.removing)).toHaveLength(1);
  });

  it('setLayers 去重、setWeight 只改目标、setSpeed 是全局倍率', () => {
    const animation = new Animation({ clip: 'Idle' });
    animation.setLayers([
      { clip: 'Idle', weight: 0.5 },
      { clip: 'Wave', weight: 0.5 },
      { clip: 'Idle', weight: 0.2 },
    ]);

    expect(animation.layers.map((layer) => layer.clip)).toEqual(['Idle', 'Wave']);

    animation.setWeight('Wave', 0.8);
    expect(animation.layers[1]?.weight).toBe(0.8);

    animation.setSpeed(1.5);
    expect(animation.speed).toBe(1.5);
  });

  it('setLayers 传空数组直接报错（后端拿不到层会静默不播）', () => {
    const animation = new Animation({ clip: 'Idle' });
    expect(() => animation.setLayers([])).toThrow();
  });

  it('事件订阅与派发（后端 emit，游戏侧 on）', () => {
    const animation = new Animation({ clip: 'Attack', loop: false });
    const onEvent = vi.fn();
    const onFinished = vi.fn();

    animation.onEvent(onEvent);
    animation.onFinished(onFinished);

    animation.emitEvent('hit', 'Attack');
    animation.emitFinished('Attack');

    expect(onEvent).toHaveBeenCalledWith('hit', 'Attack');
    expect(onFinished).toHaveBeenCalledWith('Attack');
  });

  it('事件按时间排序（两端触发顺序一致的前提）', () => {
    const animation = new Animation({ clip: 'Attack', events: EVENTS });
    expect((animation.desc.events ?? []).map((event) => event.name)).toEqual(['step', 'hit']);
  });
});
