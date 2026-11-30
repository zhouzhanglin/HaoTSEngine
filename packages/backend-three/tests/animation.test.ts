import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { Animation, MeshRenderer, type AnimationClipEvent } from '@haots/core';
import { ThreeScene } from '../src/scene';

const MODEL = 'res://models/robot.glb';

/** ThreeScene 的模型片段缓存是私有的：测试里直接替换，避免走资源加载 */
function createScene() {
  const scene = new ThreeScene();
  const clips = new Map<string, THREE.AnimationClip[]>();
  (scene as unknown as { modelClips: Map<string, THREE.AnimationClip[]> }).modelClips = clips;
  return { scene, clips };
}

/** 零轨道的片段：只关心时长与事件，姿态由 mixer 绑到骨架上（这里没有骨架） */
function makeClip(name: string, duration: number): THREE.AnimationClip {
  return new THREE.AnimationClip(name, duration, []);
}

function tick(scene: ThreeScene, seconds: number, step = 1 / 60): void {
  const frames = Math.round(seconds / step);
  for (let i = 0; i < frames; i++) {
    scene.update({ dt: step, elapsed: i * step, frame: i });
  }
}

/** 挂一个带模型的实体并注入片段 */
function spawn(scene: ThreeScene, clips: Map<string, THREE.AnimationClip[]>, animation: Animation) {
  if (!clips.has(MODEL)) clips.set(MODEL, [makeClip('Idle', 1)]);
  const entity = scene.createEntity('npc');
  entity.addComponent(new MeshRenderer({ asset: MODEL }));

  // 模拟「模型已挂载」：applyAnimation 要求场景里存在蒙皮网格（真实 glTF 模型一定有），
  // 否则它会认为模型还没到，拒绝建 mixer。node 里资源加载必然失败，只能手工造一个。
  const object = scene.root.getObjectByName('npc');
  object?.add(new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()));

  entity.addComponent(animation);
  return entity;
}

describe('ThreeScene 动画绑定时机', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('模型还没挂上时不建 mixer；模型到位后重建并开始推进', () => {
    const { scene, clips } = createScene();
    clips.set(MODEL, [makeClip('Idle', 1)]);

    const animation = new Animation({ clip: 'Idle' });
    const entity = scene.createEntity('npc');
    entity.addComponent(new MeshRenderer({ asset: MODEL }));
    // 故意不挂 SkinnedMesh：模拟「片段已在缓存、模型却还没挂到场景」的时序，
    // 这正是切一次模块再回到动画模块时必现的情况
    entity.addComponent(animation);

    const states = (scene as unknown as { animations: Map<number, { layers: unknown[] }> }).animations;
    tick(scene, 0.1);
    expect(states.get(entity.id)).toBeUndefined();

    // 模型到位
    scene.root
      .getObjectByName('npc')
      ?.add(new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()));

    (scene as unknown as { resetAnimation(entity: unknown): void }).resetAnimation(entity);
    tick(scene, 0.1);

    expect(states.get(entity.id)).toBeDefined();
    expect(states.get(entity.id)!.layers.length).toBeGreaterThan(0);
  });
});

describe('ThreeScene 动画时间轴', () => {
  beforeEach(() => {
    // 资源加载在 node 里必然失败（没有 /assets 服务），静音即可
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('播到事件时间点时触发一次，且不会在下一帧重复触发', () => {
    const { scene, clips } = createScene();
    const events: AnimationClipEvent[] = [{ time: 0.5, name: 'step' }];
    const animation = new Animation({ clip: 'Idle', events });
    spawn(scene, clips, animation);

    const onEvent = vi.fn();
    animation.onEvent(onEvent);

    tick(scene, 0.4);
    expect(onEvent).not.toHaveBeenCalled();

    tick(scene, 0.2);
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledWith('step', 'Idle');

    tick(scene, 0.3);
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it('循环片段每圈都触发事件（回绕不丢事件）', () => {
    const { scene, clips } = createScene();
    const animation = new Animation({ clip: 'Idle', loop: true, events: [{ time: 0.5, name: 'step' }] });
    spawn(scene, clips, animation);

    const onEvent = vi.fn();
    animation.onEvent(onEvent);

    tick(scene, 2.2);
    expect(onEvent).toHaveBeenCalledTimes(2);
  });

  it('非循环片段走到末尾触发 finished，之后不再推进', () => {
    const { scene, clips } = createScene();
    clips.set(MODEL, [makeClip('Attack', 0.5)]);

    const animation = new Animation({ clip: 'Attack', loop: false });
    spawn(scene, clips, animation);

    const onFinished = vi.fn();
    animation.onFinished(onFinished);

    tick(scene, 0.6);
    expect(onFinished).toHaveBeenCalledTimes(1);
    expect(onFinished).toHaveBeenCalledWith('Attack');

    tick(scene, 0.5);
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it('交叉淡化：淡出层权重降到 0、淡入层升到 1', () => {
    const { scene, clips } = createScene();
    clips.set(MODEL, [makeClip('Idle', 1), makeClip('Attack', 1)]);

    const animation = new Animation({ clip: 'Idle' });
    const entity = spawn(scene, clips, animation);

    animation.crossFade('Attack', 0.5);
    tick(scene, 0.25);

    const layers = (scene as unknown as {
      animations: Map<number, { layers: { clip: string; weight: number; target: number }[] }>;
    }).animations.get(entity.id)!.layers;

    const outgoing = layers.find((layer) => layer.clip === 'Idle')!;
    const incoming = layers.find((layer) => layer.clip === 'Attack')!;
    expect(outgoing.weight).toBeGreaterThan(0);
    expect(outgoing.weight).toBeLessThan(1);
    expect(incoming.weight).toBeGreaterThan(0);
    expect(incoming.weight).toBeLessThan(1);
    // 过渡中两层权重和保持 1，不会塌向 bind pose
    expect(outgoing.weight + incoming.weight).toBeCloseTo(1, 3);

    tick(scene, 0.4);
    expect(layers.find((layer) => layer.clip === 'Idle')!.weight).toBe(0);
    expect(layers.find((layer) => layer.clip === 'Attack')!.weight).toBe(1);
  });

  it('淡出完成的旧层停止推进，不再继续触发事件', () => {
    const { scene, clips } = createScene();
    // Idle 每 0.2s 循环一次，事件在 0.1s；Attack 无事件
    clips.set(MODEL, [makeClip('Idle', 0.2), makeClip('Attack', 1)]);

    const animation = new Animation({ clip: 'Idle', events: [{ time: 0.1, name: 'step' }] });
    const entity = spawn(scene, clips, animation);

    const onEvent = vi.fn();
    animation.onEvent(onEvent);

    animation.crossFade('Attack', 0.2);
    tick(scene, 0.3);

    const layers = (scene as unknown as {
      animations: Map<number, { layers: { clip: string; weight: number; time: number }[] }>;
    }).animations.get(entity.id)!.layers;

    const idle = layers.find((layer) => layer.clip === 'Idle')!;
    expect(idle.weight).toBe(0);

    // 权重归零后时间冻结：再跑 1 秒（理论上够循环 5 次）事件数不变
    const frozenTime = idle.time;
    const frozenEvents = onEvent.mock.calls.length;
    tick(scene, 1);

    expect(idle.time).toBe(frozenTime);
    expect(onEvent.mock.calls.length).toBe(frozenEvents);
  });

  it('stop() 后时间不再推进', () => {
    const { scene, clips } = createScene();
    const animation = new Animation({ clip: 'Idle', events: [{ time: 0.5, name: 'step' }] });
    const entity = spawn(scene, clips, animation);

    const readTime = () =>
      (scene as unknown as { animations: Map<number, { layers: { time: number }[] }> })
        .animations.get(entity.id)!.layers[0]!.time;

    animation.stop();
    tick(scene, 0.6);
    expect(readTime()).toBe(0);

    animation.resume();
    tick(scene, 0.3);
    expect(readTime()).toBeCloseTo(0.3, 2);
  });
});
