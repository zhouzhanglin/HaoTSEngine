import { Component } from '../component';
import type { EngineTime } from '../lifecycle';
import type { Vec3Like } from '../math/types';
import type { BlendingMode, CustomGeometry } from './mesh';

/**
 * 粒子系统描述。
 *
 * 所有时间单位为秒、尺寸/距离单位为世界单位；颜色为 0xRRGGBB（与 MeshRenderer 一致）。
 * `rate = 0` 时只靠 `emit()` 手动发射；非零时组件在 `onUpdate` 里按 dt 自动发射。
 */
export interface ParticleDesc {
  /** 池容量（同时存活上限），默认 256。构造后固定，改它请新建组件 */
  capacity?: number;
  /** 每秒发射数，默认 0（纯手动） */
  rate?: number;
  /** 寿命，默认 1；实际寿命在 ±lifetimeVariance 内抖动 */
  lifetime?: number;
  lifetimeVariance?: number;
  /** 初速度，默认 0；实际速度在 ±speedVariance 内抖动 */
  speed?: number;
  speedVariance?: number;
  /**
   * 发射锥的半角（弧度），默认 Math.PI（全向）。
   * 0 = 沿 `direction` 笔直射出；Math.PI/2 = 半球。
   */
  spread?: number;
  /** 发射主轴，默认 (0, 1, 0) */
  direction?: Vec3Like;
  /** 恒定加速度（重力），默认 (0, 0, 0) */
  gravity?: Vec3Like;
  /** 每秒速度衰减系数，默认 0（不衰减） */
  drag?: number;
  /** 出生尺寸，默认 0.2；实际尺寸为 size ± sizeVariance */
  size?: number;
  sizeVariance?: number;
  /** 死亡尺寸，默认 0（收缩消失） */
  endSize?: number;
  /** 出生颜色，默认 0xffffff；给了 `colors` 时逐粒子从池里随机取 */
  color?: number;
  /** 死亡颜色，默认与出生色相同 */
  endColor?: number;
  /**
   * 出生颜色池：让一簇粒子有颜色层次（例如爆炸同时有黄/橙/红/青）。
   * 与 `color` 同时给时以本项为准；每个粒子固定取一种，不会逐帧换色。
   */
  colors?: number[];
  /** 死亡颜色池：与 `colors` 等长时按同一个粒子索引配对，否则按顺序循环取 */
  endColors?: number[];
  /** 不透明度，默认 1。它会被预乘进顶点色（见类注释） */
  opacity?: number;
  /** 混合模式，默认 additive；alpha 混合在 Unity 端按预乘色近似 */
  blending?: BlendingMode;
  /** `res://` 贴图；缺省时两端都画不透明方块，粒子形状请靠贴图控制 */
  texture?: string;
  /** 随机种子，默认 1；同一种子 + 同样 dt 序列会得到同样的粒子 */
  seed?: number;
}

interface Particle {
  active: boolean;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number;
  maxLife: number;
  size: number;
  endSize: number;
  r: number; g: number; b: number;
  endR: number; endG: number; endB: number;
}

/** 每粒子在 `buffer` 里占 8 个 float：x, y, z, r, g, b, alpha, size */
export const PARTICLE_STRIDE = 8;
const TAU = Math.PI * 2;

function hexToRgb(color: number): [number, number, number] {
  const value = color >>> 0;
  return [((value >> 16) & 0xff) / 255, ((value >> 8) & 0xff) / 255, (value & 0xff) / 255];
}

/** 可复现的 PRNG（mulberry32）：测试与双端回放都不依赖 Math.random */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 粒子系统（框架级组件）。
 *
 * 模拟只跑在 TS 这一层：core 每帧算好所有粒子的位置/颜色/尺寸，两个后端只负责画。
 * three 端读 {@link buffer} 走 `THREE.Points`；Unity 端读 {@link geometry} 走现有的
 * 动态几何通道（本地 XY 平面 quad + 顶点色），不需要各自再实现一遍发射规则。
 *
 * 颜色按 alpha 预乘后写入顶点色（r*a, g*a, b*a），因为 Unity 的动态几何顶点色只有 RGB：
 * additive 混合下与 three 端逐像素乘 alpha 等价；`blending: 'alpha'` 时 Unity 端只能近似。
 *
 * 用法：
 * ```ts
 * const fx = scene.createEntity('Sparks').addComponent(
 *   new ParticleSystem({ rate: 60, lifetime: 0.6, speed: 4, size: 0.25,
 *                        color: 0xffaa33, endColor: 0xff3300, texture: 'res://fx/spark.png' }),
 * );
 * engine.onUpdate(() => { if (fire) fx.emit(12, x, y, z); });
 * ```
 *
 * 实体本身不要跟着粒子跑：`buffer` 与 `geometry` 都是实体本地坐标，实体动则整簇跟着动。
 */
export class ParticleSystem extends Component {
  readonly capacity: number;
  readonly desc: Required<Omit<ParticleDesc, 'texture' | 'colors' | 'endColors'>> & {
    texture?: string;
    colors?: number[];
    endColors?: number[];
  };
  /** three 后端直接读它（stride = {@link PARTICLE_STRIDE}），每帧原地覆写 */
  readonly buffer: Float32Array;
  /** Unity 后端直接读它（动态 customGeometry，4 顶点/粒子） */
  readonly geometry: CustomGeometry;
  /** 结构/材质变化版本（texture 等）；逐帧粒子变化看 geometryVersion */
  version = 0;
  /** 每帧递增：两端据此决定是否重传粒子缓冲 */
  geometryVersion = 0;

  private readonly particles: Particle[];
  private readonly random: () => number;
  private readonly baseColors: Array<[number, number, number]>;
  private readonly endColorsRgb: Array<[number, number, number]>;
  private readonly target = { x: 0, y: 0, z: 0 };
  private accumulator = 0;
  private clock = 0;

  constructor(desc: ParticleDesc = {}) {
    super();
    const capacity = Math.max(1, Math.floor(desc.capacity ?? 256));
    const color = desc.color ?? 0xffffff;
    const endColor = desc.endColor ?? color;
    const [r, g, b] = hexToRgb(color);
    const [endR, endG, endB] = hexToRgb(endColor);
    const direction = desc.direction ?? { x: 0, y: 1, z: 0 };
    const gravity = desc.gravity ?? { x: 0, y: 0, z: 0 };

    this.capacity = capacity;
    this.desc = {
      capacity,
      rate: Math.max(0, desc.rate ?? 0),
      lifetime: Math.max(0.01, desc.lifetime ?? 1),
      lifetimeVariance: Math.max(0, desc.lifetimeVariance ?? 0),
      speed: Math.max(0, desc.speed ?? 0),
      speedVariance: Math.max(0, desc.speedVariance ?? 0),
      spread: Math.max(0, Math.min(Math.PI, desc.spread ?? Math.PI)),
      direction: { x: direction.x, y: direction.y, z: direction.z },
      gravity: { x: gravity.x, y: gravity.y, z: gravity.z },
      drag: Math.max(0, desc.drag ?? 0),
      size: Math.max(0, desc.size ?? 0.2),
      sizeVariance: Math.max(0, desc.sizeVariance ?? 0),
      endSize: Math.max(0, desc.endSize ?? 0),
      color,
      endColor,
      colors: desc.colors && desc.colors.length > 0 ? [...desc.colors] : undefined,
      endColors: desc.endColors && desc.endColors.length > 0 ? [...desc.endColors] : undefined,
      opacity: Math.max(0, Math.min(1, desc.opacity ?? 1)),
      // 粒子没有不透明模式：opaque 在这里归一成 additive，避免两端材质分支不一致
      blending: desc.blending === 'alpha' ? 'alpha' : 'additive',
      texture: desc.texture,
      seed: desc.seed ?? 1,
    };
    this.random = mulberry32(this.desc.seed);
    this.baseColors = (this.desc.colors ?? [color]).map(hexToRgb);
    this.endColorsRgb = (this.desc.endColors ?? [endColor]).map(hexToRgb);
    this.buffer = new Float32Array(capacity * PARTICLE_STRIDE);
    this.particles = Array.from({ length: capacity }, () => ({
      active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
      life: 0, maxLife: 1, size: 0, endSize: 0,
      r, g, b, endR, endG, endB,
    }));

    // 几何拓扑只建一次：UV/索引固定，逐帧只改 positions/colors（+ three 端的 size attribute）。
    const vertexCount = capacity * 4;
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const colors = new Float32Array(vertexCount * 3);
    const indices = new Uint32Array(capacity * 6);
    for (let i = 0; i < capacity; i++) {
      const v = i * 4;
      uvs.set([0, 0, 1, 0, 1, 1, 0, 1], v * 2);
      for (let k = 0; k < 4; k++) normals[(v + k) * 3 + 2] = 1;
      const t = i * 6;
      indices.set([v, v + 1, v + 2, v, v + 2, v + 3], t);
    }
    this.geometry = { positions, normals, uvs, indices, colors, dynamic: true };
  }

  /** 当前存活粒子数 */
  get count(): number {
    let count = 0;
    for (const particle of this.particles) if (particle.active) count++;
    return count;
  }

  /** 组件时钟（秒），暂停时 dt = 0 不会前进 */
  get time(): number {
    return this.clock;
  }

  /**
   * 手动发射 `count` 个粒子（本地坐标）。池满时静默丢弃多出来的部分。
   * `x/y/z` 缺省为实体原点，可用它做枪口、击中点的爆发。
   */
  emit(count: number, x = 0, y = 0, z = 0): void {
    this.target.x = x;
    this.target.y = y;
    this.target.z = z;
    const total = Math.max(0, Math.floor(count));
    for (let i = 0; i < total; i++) this.spawnOne();
    this.writeBuffers();
  }

  /** 立即熄灭全部粒子（重开场景 / 传送时用） */
  clear(): void {
    for (const particle of this.particles) particle.active = false;
    this.accumulator = 0;
    this.writeBuffers();
  }

  setRate(rate: number): void {
    this.desc.rate = Math.max(0, rate);
  }

  setGravity(x: number, y: number, z: number): void {
    this.desc.gravity = { x, y, z };
  }

  setDirection(x: number, y: number, z: number, spread = this.desc.spread): void {
    this.desc.direction = { x, y, z };
    this.desc.spread = Math.max(0, Math.min(Math.PI, spread));
  }

  setTexture(path?: string): void {
    if (this.desc.texture === path) return;
    this.desc.texture = path;
    this.version++;
  }

  /** 组件挂在实体上时由 Entity 每帧调用；暂停（dt = 0）时只重发同一份缓冲 */
  override onUpdate(time: EngineTime): void {
    const dt = Math.max(0, time.dt);
    this.clock += dt;

    if (this.desc.rate > 0 && dt > 0) {
      this.accumulator += this.desc.rate * dt;
      const spawn = Math.floor(this.accumulator);
      this.accumulator -= spawn;
      this.target.x = 0;
      this.target.y = 0;
      this.target.z = 0;
      for (let i = 0; i < spawn; i++) this.spawnOne();
    }

    const { gravity, drag } = this.desc;
    const decay = Math.exp(-drag * dt);
    for (const particle of this.particles) {
      if (!particle.active) continue;
      particle.life -= dt;
      if (particle.life <= 0) {
        particle.active = false;
        continue;
      }
      particle.vx = (particle.vx + gravity.x * dt) * decay;
      particle.vy = (particle.vy + gravity.y * dt) * decay;
      particle.vz = (particle.vz + gravity.z * dt) * decay;
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.z += particle.vz * dt;
    }
    this.writeBuffers();
  }

  // ---- 内部 ----

  private spawnOne(): void {
    const particle = this.particles.find((item) => !item.active);
    if (!particle) return;

    const { lifetime, lifetimeVariance, speed, speedVariance, spread, size, sizeVariance } = this.desc;
    particle.life = Math.max(0.01, lifetime + (this.random() * 2 - 1) * lifetimeVariance);
    particle.maxLife = particle.life;
    particle.size = Math.max(0.01, size + (this.random() * 2 - 1) * sizeVariance);
    particle.endSize = this.desc.endSize;

    // 同一簇里随机取色，死亡色按索引配对，避免整团爆炸只有一个颜色
    const colorIndex = Math.floor(this.random() * this.baseColors.length) % this.baseColors.length;
    const [r, g, b] = this.baseColors[colorIndex];
    const endIndex = colorIndex % this.endColorsRgb.length;
    const [endR, endG, endB] = this.endColorsRgb[endIndex];
    particle.r = r;
    particle.g = g;
    particle.b = b;
    particle.endR = endR;
    particle.endG = endG;
    particle.endB = endB;

    // 锥内均匀方向：先在「+Y 为轴」的局部坐标里取点，再旋到 direction。
    const cosMax = Math.cos(spread);
    const cosTheta = 1 - this.random() * (1 - cosMax);
    const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
    const phi = this.random() * TAU;
    const localX = sinTheta * Math.cos(phi);
    const localY = cosTheta;
    const localZ = sinTheta * Math.sin(phi);
    const [dx, dy, dz] = this.basis();
    const velocity = speed + (this.random() * 2 - 1) * speedVariance;
    particle.vx = (dx.x * localX + dx.y * localY + dx.z * localZ) * velocity;
    particle.vy = (dy.x * localX + dy.y * localY + dy.z * localZ) * velocity;
    particle.vz = (dz.x * localX + dz.y * localY + dz.z * localZ) * velocity;

    particle.x = this.target.x;
    particle.y = this.target.y;
    particle.z = this.target.z;
    particle.active = true;
  }

  /** 返回以 direction 为 Y 轴的正交基（X、Y、Z） */
  private basis(): [{ x: number; y: number; z: number }, { x: number; y: number; z: number }, { x: number; y: number; z: number }] {
    const { direction } = this.desc;
    const length = Math.hypot(direction.x, direction.y, direction.z) || 1;
    const y = { x: direction.x / length, y: direction.y / length, z: direction.z / length };
    // X = y × up；y 接近 ±Z 时改用 up = +X，避免叉乘退化成零向量
    const up = Math.abs(y.z) < 0.99 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    let x = { x: y.y * up.z - y.z * up.y, y: y.z * up.x - y.x * up.z, z: y.x * up.y - y.y * up.x };
    const xLength = Math.hypot(x.x, x.y, x.z) || 1;
    x = { x: x.x / xLength, y: x.y / xLength, z: x.z / xLength };
    const z = { x: y.y * x.z - y.z * x.y, y: y.z * x.x - y.x * x.z, z: y.x * x.y - y.y * x.x };
    return [x, y, z];
  }

  /** 写 three 的逐粒子 buffer 与 Unity 的逐顶点几何；两者颜色都已按 alpha 预乘 */
  private writeBuffers(): void {
    const buffer = this.buffer;
    const positions = this.geometry.positions;
    const colors = this.geometry.colors!;
    const { opacity } = this.desc;

    for (let i = 0; i < this.capacity; i++) {
      const particle = this.particles[i];
      const b = i * PARTICLE_STRIDE;
      const v = i * 4;
      if (!particle.active) {
        buffer.fill(0, b, b + PARTICLE_STRIDE);
        positions.fill(0, v * 3, v * 3 + 12);
        colors.fill(0, v * 3, v * 3 + 12);
        continue;
      }

      const t = Math.min(1, Math.max(0, 1 - particle.life / particle.maxLife));
      const size = particle.size + (particle.endSize - particle.size) * t;
      const alpha = opacity * (1 - t);
      const r = (particle.r + (particle.endR - particle.r) * t) * alpha;
      const g = (particle.g + (particle.endG - particle.g) * t) * alpha;
      const blue = (particle.b + (particle.endB - particle.b) * t) * alpha;

      buffer[b] = particle.x;
      buffer[b + 1] = particle.y;
      buffer[b + 2] = particle.z;
      buffer[b + 3] = r;
      buffer[b + 4] = g;
      buffer[b + 5] = blue;
      buffer[b + 6] = alpha;
      buffer[b + 7] = size;

      // quad 画在本地 XY 平面（框架相机固定朝 -Z）。不要给这整块几何开 billboard：
      // 顶点是按各粒子绝对位置生成的，整块旋转会绕实体原点二次变换，粒子就错位了。
      const half = size / 2;
      const corners = [
        [particle.x - half, particle.y - half],
        [particle.x + half, particle.y - half],
        [particle.x + half, particle.y + half],
        [particle.x - half, particle.y + half],
      ];
      for (let k = 0; k < 4; k++) {
        const p = (v + k) * 3;
        positions[p] = corners[k][0];
        positions[p + 1] = corners[k][1];
        positions[p + 2] = particle.z;
        colors[p] = r;
        colors[p + 1] = g;
        colors[p + 2] = blue;
      }
    }
    this.geometryVersion++;
  }
}
