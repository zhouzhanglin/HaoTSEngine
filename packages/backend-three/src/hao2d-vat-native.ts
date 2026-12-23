import { Group, type Texture } from 'three';
import type { Hao2dVatFactory, Hao2dVatView } from './hao2d-vat';

interface NativeVatApi {
  createVatView(json: string, capacity: number, group: Group, positions: Texture, colors: Texture | null, pages: Texture[]): object;
  vatCommand(batch: object, command: string, ...args: unknown[]): unknown;
}

/** The C++ batch owns the instance attributes and meshes attached to this group. */
export const createNativeHao2dVatView: Hao2dVatFactory = async (options) => {
  const native = (globalThis as { __HAO2D_CPP__?: NativeVatApi }).__HAO2D_CPP__;
  if (typeof native?.createVatView !== 'function') {
    throw new Error('[HaoTSGame] 当前 HaoEngineCpp 运行器缺少 Hao2D VAT 渲染桥接，请更新运行器或重新导出');
  }

  const group = new Group();
  group.scale.set(options.ppu, options.ppu, 1);
  const clips = (JSON.parse(options.vatJson) as { clips: Array<{ name: string }> }).clips.map(clip => clip.name);
  const requestedCapacity = options.maxInstances ?? 256;
  if (!Number.isSafeInteger(requestedCapacity) || requestedCapacity < 1 || requestedCapacity > 0x7fffffff) {
    throw new RangeError('[HaoTSGame] Hao2D VAT maxInstances 必须是有效的正整数');
  }
  const capacity = requestedCapacity;
  const defaultClip = clips.includes(options.defaultClip ?? '') ? options.defaultClip : clips[0];
  const selected = Array<string | undefined>(capacity).fill(defaultClip);
  const paused = new Uint8Array(capacity);
  let count = capacity;
  let batch: object | undefined = native.createVatView(
    options.vatJson, capacity, group, options.positionTexture, options.colorTexture ?? null, options.textures,
  );

  const command = (name: string, ...args: unknown[]) => {
    if (batch) return native.vatCommand(batch, name, ...args);
  };
  const valid = (index: number) => !!batch && Number.isInteger(index) && index >= 0 && index < capacity;
  const view: Hao2dVatView = {
    group, clips,
    get count() { return count; },
    maxInstances: capacity,
    setCount(next) {
      if (!batch || !Number.isFinite(next)) return;
      const target = Math.max(0, Math.min(capacity, Math.floor(next)));
      for (let i = Math.min(count, target); i < Math.max(count, target); i++) {
        command('paused', i, i >= target || !!paused[i]);
      }
      count = target;
      command('count', count);
    },
    setTransform(index, x, y, rotation = 0, scaleX = 1, scaleY = scaleX, z = 0) {
      if (valid(index)) command('transform', index, x, y, rotation, scaleX, scaleY, z);
    },
    play(index, clip = selected[index], loop = true, startTime = 0) {
      if (!valid(index) || clip === undefined || !command('play', index, clip, loop, startTime)) return false;
      selected[index] = clip;
      paused[index] = 0;
      if (index >= count) command('paused', index, true);
      command('refresh');
      return true;
    },
    setTime(index, seconds) {
      if (!valid(index)) return;
      command('seek', index, seconds);
      command('refresh');
    },
    setSpeed(index, speed) {
      if (valid(index)) command('speed', index, speed);
    },
    setPaused(index, value) {
      if (!valid(index)) return;
      paused[index] = Number(value);
      command('paused', index, value || index >= count);
    },
    setVisible(index, visible) {
      if (!valid(index)) return;
      command('alpha', index, Number(visible));
      command('refresh');
    },
    setTint(index, r, g, b, a = 1) {
      if (valid(index)) command('tint', index, r, g, b, a);
    },
    update(dt) { if (count > 0) command('advance', dt); },
    destroy() {
      if (!batch) return;
      group.removeFromParent();
      command('dispose');
      batch = undefined;
      count = 0;
    },
  };

  try {
    if (defaultClip !== undefined && (defaultClip !== clips[0] || options.loop === false)) {
      for (let i = 0; i < capacity; i++) command('play', i, defaultClip, options.loop ?? true, 0);
    }
    view.setCount(options.count ?? 1);
    command('refresh');
    options.parent?.add(group);
    return view;
  } catch (error) {
    view.destroy();
    throw error;
  }
};
