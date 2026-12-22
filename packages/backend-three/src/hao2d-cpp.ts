import * as THREE from 'three';
import type { Hao2dViewRuntime } from './hao2d';

interface Draw {
  id: string;
  image: string;
  blend: number;
  color: number[];
  vertices: ArrayBuffer;
  indices: ArrayBuffer;
}
interface Frame {
  draws: Draw[];
  events: Array<{ name: string }>;
}
interface CppApi {
  create(skeleton: string, atlas: string, nested: string): object;
  command(player: object, command: string, ...args: unknown[]): unknown;
}
export function getHao2dCpp(): CppApi | undefined {
  return (globalThis as unknown as { __HAO2D_CPP__?: CppApi }).__HAO2D_CPP__;
}

export function createCppView(
  api: CppApi,
  skeText: string,
  atlasText: string,
  nested: Array<{ armatureName: string; skeText: string }>,
  pages: Array<{ name: string; texture: THREE.Texture }>,
): Hao2dViewRuntime {
  const skeleton = JSON.parse(skeText) as {
    animations: Array<{ name: string; duration: number }>;
    slots: Array<{ name: string }>;
  };
  const player = api.create(skeText, atlasText, JSON.stringify(Object.fromEntries(
    nested.map(item => [item.armatureName, item.skeText]),
  )));
  const command = (name: string, ...args: unknown[]) => api.command(player, name, ...args);
  const group = new THREE.Group();
  const textures = new Map(pages.map(page => [page.name, page.texture]));
  const meshes = new Map<string, THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>>();
  const events = new Set<(event: { name: string }) => void>();
  const finished = new Set<(name: string) => void>();
  const animations = skeleton.animations.map(animation => animation.name);
  const defaultAnimation = animations[0] ?? '';
  let current = '', looping = true, playing = false, destroyed = false;
  const slotName = (slot: string | number) => typeof slot === 'number' ? skeleton.slots[slot]?.name ?? '' : slot;
  function render() {
    const frame = command('frame') as Frame;
    const live = new Set<string>();
    frame.draws.forEach((draw, order) => {
      const texture = textures.get(draw.image);
      if (!texture) return;
      live.add(draw.id);
      let mesh = meshes.get(draw.id);
      if (!mesh) {
        const material = new THREE.MeshBasicMaterial({
          map: texture, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
        });
        mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
        mesh.frustumCulled = false;
        meshes.set(draw.id, mesh);
        group.add(mesh);
      }
      const geometry = mesh.geometry;
      const vertices = new Float32Array(draw.vertices);
      const count = vertices.length / 4;
      let position = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
      let uv = geometry.getAttribute('uv') as THREE.BufferAttribute | undefined;
      if (!position || position.count !== count || !uv) {
        position = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
        uv = new THREE.BufferAttribute(new Float32Array(count * 2), 2);
        geometry.setAttribute('position', position);
        geometry.setAttribute('uv', uv);
      }
      const flipV = !texture.flipY;
      for (let i = 0; i < count; i++) {
        position.setXYZ(i, vertices[i * 4], vertices[i * 4 + 1], 0);
        const v = vertices[i * 4 + 3];
        uv.setXY(i, vertices[i * 4 + 2], flipV ? 1 - v : v);
      }
      position.needsUpdate = uv.needsUpdate = true;
      const indices = count > 65535 ? new Uint32Array(draw.indices) : new Uint16Array(new Uint32Array(draw.indices));
      const oldIndex = geometry.getIndex();
      if (oldIndex && oldIndex.array.constructor === indices.constructor && oldIndex.count === indices.length) {
        oldIndex.array.set(indices);
        oldIndex.needsUpdate = true;
      } else {
        geometry.setIndex(new THREE.BufferAttribute(indices, 1));
      }
      const material = mesh.material;
      material.map = texture;
      material.color.setRGB(draw.color[0], draw.color[1], draw.color[2]);
      material.opacity = draw.color[3];
      material.blending = draw.blend === 1 ? THREE.AdditiveBlending :
        draw.blend === 2 ? THREE.MultiplyBlending : draw.blend === 3 ? THREE.CustomBlending : THREE.NormalBlending;
      material.blendEquation = THREE.AddEquation;
      material.blendSrc = draw.blend === 3 ? THREE.OneFactor : THREE.SrcAlphaFactor;
      material.blendDst = draw.blend === 3 ? THREE.OneMinusSrcColorFactor : THREE.OneMinusSrcAlphaFactor;
      mesh.renderOrder = order;
    });
    for (const [id, mesh] of meshes) if (!live.has(id)) {
      group.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
      meshes.delete(id);
    }
    for (const event of frame.events) for (const listener of events) listener(event);
  }
  function valid(name: string) { return !destroyed && animations.includes(name); }
  const view: Hao2dViewRuntime = {
    group, animations, defaultAnimation,
    update(dt) {
      if (!playing || destroyed) return;
      const previous = command('time') as number;
      command('advance', dt);
      render();
      const duration = command('duration') as number;
      if (!looping && previous < duration && (command('time') as number) >= duration) {
        playing = false;
        for (const listener of finished) listener(current);
      }
    },
    play(name = defaultAnimation, loop = true) {
      if (!valid(name)) return false;
      command('play', name, loop);
      current = name; looping = loop; playing = true; render(); return true;
    },
    crossFade(name, duration = 0.2, loop = true) {
      if (!valid(name)) return false;
      command('fade', name, duration, loop);
      current = name; looping = loop; playing = true; render(); return true;
    },
    stop() { if (!destroyed) { command('stop'); playing = false; current = ''; render(); } },
    pause() { playing = false; },
    resume() { if (current && !destroyed) playing = true; },
    seek(seconds) { if (!destroyed) { command('seek', seconds); render(); } },
    setSkin(name) { if (destroyed) return false; const ok = !!command('skin', name); if (ok) render(); return ok; },
    setSlotAttachment(slot, attachment) {
      if (destroyed) return false;
      const ok = typeof attachment === 'number' ? command('index', slotName(slot), attachment) :
        command('attachment', slotName(slot), attachment);
      if (ok) render(); return !!ok;
    },
    setSlotVisible(slot, visible) {
      if (destroyed) return false;
      const ok = !!command('visible', slotName(slot), visible); if (ok) render(); return ok;
    },
    setSlotDisplayIndex(slot, index) {
      if (destroyed) return false;
      const ok = !!command('index', slotName(slot), index); if (ok) render(); return ok;
    },
    onEvent(handler) { events.add(handler); return () => { events.delete(handler); }; },
    onFinished(handler) { finished.add(handler); return () => { finished.delete(handler); }; },
    destroy() {
      if (destroyed) return;
      destroyed = true; playing = false;
      for (const mesh of meshes.values()) {
        group.remove(mesh); mesh.geometry.dispose(); mesh.material.dispose();
      }
      meshes.clear(); events.clear(); finished.clear(); group.removeFromParent();
    },
  };
  render();
  return view;
}
