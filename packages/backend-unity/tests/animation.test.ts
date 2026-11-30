import { describe, expect, it, vi } from 'vitest';
import { Animation, MeshRenderer, type AnimationClipEvent } from '@haots/core';
import type { PuertsBridge } from '../src/bridge';
import { UnityScene } from '../src/scene';

const MODEL = 'res://models/robot-expressive.glb';

type AnimationCall = {
  id: number;
  asset: string;
  payload: string;
  fade: number;
  playing: boolean;
};

type DecodedLayer = {
  clip: string;
  weight: number;
  loop: boolean;
  speed: number;
  offset: number;
  removing: boolean;
  events: string;
};

function decodeLayers(payload: string): DecodedLayer[] {
  return payload.split('\u001e').map((record) => {
    const [clip, weight, loop, speed, offset, removing, events] = record.split('\u001f');
    return {
      clip: clip!,
      weight: Number(weight),
      loop: loop === '1',
      speed: Number(speed),
      offset: Number(offset),
      removing: removing === '1',
      events: events ?? '',
    };
  });
}

/**
 * 只关心动画相关的三个方法，其余桥接方法用 Proxy 统一返回 vi.fn()：
 * 场景后端会调用 SetMeshRenderMode / SetMeshColor 等一堆方法，逐个手写太脆。
 */
function createFakeBridge() {
  const calls: AnimationCall[] = [];
  const cleared: number[] = [];
  let listener: ((id: number, clip: string, name: string) => void) | null = null;

  const stubs: Record<string, unknown> = {
    SetAnimation: (id: number, asset: string, payload: string, fade: number, playing: boolean) => {
      calls.push({ id, asset, payload, fade, playing });
    },
    SetAnimationEventCallback: (callback: (id: number, clip: string, name: string) => void) => {
      listener = callback;
    },
    ClearAnimation: (id: number) => {
      cleared.push(id);
    },
  };

  const bridge = new Proxy(stubs, {
    get(target, property) {
      if (typeof property !== 'string') return undefined;
      if (!(property in target)) target[property] = vi.fn();
      return target[property];
    },
  });

  return {
    bridge: bridge as unknown as PuertsBridge,
    calls,
    cleared,
    emit: (id: number, clip: string, name: string) => listener?.(id, clip, name),
  };
}

function tick(scene: UnityScene, frames = 1): void {
  for (let i = 0; i < frames; i++) {
    scene.update({ dt: 1 / 60, elapsed: i / 60, frame: i });
  }
}

describe('UnityScene 下发动画', () => {
  it('挂上 Animation 时把层列表压成一条 payload', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const entity = scene.createEntity('npc');
    entity.addComponent(new MeshRenderer({ asset: MODEL }));
    entity.addComponent(new Animation({ clip: 'Idle', loop: true, speed: 1.5 }));

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ asset: MODEL, fade: 0, playing: true });
    expect(calls[0]!.id).toBe(entity.id);

    const layers = decodeLayers(calls[0]!.payload);
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ clip: 'Idle', weight: 1, loop: true, speed: 1.5, removing: false });
  });

  it('同一帧重复 update 不会重复下发（版本号没变）', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const entity = scene.createEntity('npc');
    entity.addComponent(new MeshRenderer({ asset: MODEL }));
    entity.addComponent(new Animation({ clip: 'Idle' }));

    tick(scene, 5);
    expect(calls).toHaveLength(1);
  });

  it('play() 之后下一帧下发新片段', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const entity = scene.createEntity('npc');
    entity.addComponent(new MeshRenderer({ asset: MODEL }));
    const animation = entity.addComponent(new Animation({ clip: 'Idle' }));

    animation.play('Running', { loop: false, speed: 1.25 });
    tick(scene);

    expect(calls).toHaveLength(2);
    const layers = decodeLayers(calls[1]!.payload);
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ clip: 'Running', loop: false, speed: 1.25, weight: 1 });
  });

  it('crossFade 会同时下发淡出层与淡入层，并带上淡化时长', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const entity = scene.createEntity('npc');
    entity.addComponent(new MeshRenderer({ asset: MODEL }));
    const animation = entity.addComponent(new Animation({ clip: 'Idle' }));

    animation.crossFade('Attack', 0.2);
    tick(scene);

    const last = calls[calls.length - 1]!;
    expect(last.fade).toBeCloseTo(0.2, 6);

    const layers = decodeLayers(last.payload);
    expect(layers).toHaveLength(2);
    expect(layers[0]).toMatchObject({ clip: 'Attack', weight: 1, removing: false });
    expect(layers[1]).toMatchObject({ clip: 'Idle', weight: 0, removing: true });
  });

  it('多层混合按相对权重下发', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const entity = scene.createEntity('npc');
    entity.addComponent(new MeshRenderer({ asset: MODEL }));
    const animation = entity.addComponent(new Animation({ clip: 'Walk' }));

    animation.setLayers([
      { clip: 'Walk', weight: 0.3 },
      { clip: 'Aim', weight: 0.7 },
    ]);
    tick(scene);

    const layers = decodeLayers(calls[calls.length - 1]!.payload);
    expect(layers.map((layer) => [layer.clip, layer.weight])).toEqual([
      ['Walk', 0.3],
      ['Aim', 0.7],
    ]);
  });

  it('片段事件编码进 payload（name@time，U+001D 分隔）', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const events: AnimationClipEvent[] = [
      { time: 1.2, name: 'hit' },
      { time: 0.25, name: 'step' },
    ];

    const entity = scene.createEntity('npc');
    entity.addComponent(new MeshRenderer({ asset: MODEL }));
    entity.addComponent(new Animation({ clip: 'Attack', events }));

    // 事件按时间排序后下发（两端触发顺序一致的前提）
    const layers = decodeLayers(calls[0]!.payload);
    expect(layers[0]!.events.split('\u001d')).toEqual(['step@0.25', 'hit@1.2']);
  });

  it('stop() 后 playing=false，resume() 后恢复', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const entity = scene.createEntity('npc');
    entity.addComponent(new MeshRenderer({ asset: MODEL }));
    const animation = entity.addComponent(new Animation({ clip: 'Idle' }));

    animation.stop();
    tick(scene);
    expect(calls[calls.length - 1]!.playing).toBe(false);

    animation.resume();
    tick(scene);
    expect(calls[calls.length - 1]!.playing).toBe(true);
  });

  it('没有 MeshRenderer（拿不到模型路径）时不下发', () => {
    const { bridge, calls } = createFakeBridge();
    const scene = new UnityScene(bridge);

    scene.createEntity('empty').addComponent(new Animation({ clip: 'Idle' }));
    tick(scene, 2);

    expect(calls).toHaveLength(0);
  });

  it('C# 回调的事件与结束通知会派发到对应组件', () => {
    const { bridge, emit } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const entity = scene.createEntity('npc');
    entity.addComponent(new MeshRenderer({ asset: MODEL }));
    const animation = entity.addComponent(new Animation({ clip: 'Attack', loop: false }));

    const onEvent = vi.fn();
    const onFinished = vi.fn();
    animation.onEvent(onEvent);
    animation.onFinished(onFinished);

    emit(entity.id, 'Attack', 'hit');
    emit(entity.id, 'Attack', '');

    expect(onEvent).toHaveBeenCalledWith('hit', 'Attack');
    expect(onFinished).toHaveBeenCalledWith('Attack');
  });

  it('移除 Animation 组件时通知 C# 停掉 graph', () => {
    const { bridge, cleared } = createFakeBridge();
    const scene = new UnityScene(bridge);

    const entity = scene.createEntity('npc');
    entity.addComponent(new MeshRenderer({ asset: MODEL }));
    const animation = entity.addComponent(new Animation({ clip: 'Idle' }));

    entity.removeComponent(animation);
    expect(cleared).toEqual([entity.id]);
  });
});
