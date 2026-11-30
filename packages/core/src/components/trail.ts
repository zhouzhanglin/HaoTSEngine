import { Mat4 } from '../math/mat4';
import { Vec3 } from '../math/vec3';
import type { Vec3Like } from '../math/types';
import type { EngineTime } from '../lifecycle';
import { MeshRenderer, type BlendingMode, type CustomGeometry, type MeshDesc } from './mesh';

/** 拖尾描述（`MeshRenderer` 的子集 + 拖尾自身参数） */
export interface TrailDesc {
  /** 头部宽度（米，世界单位）；尾部按 `taper` 收窄，默认 0.2 */
  width?: number;
  /** 段数：顶点数固定为 `(segments+1)×2`，默认 32。改它等于换网格，只能构造时给 */
  segments?: number;
  /**
   * 采样最小间距（米），小于它的移动不产生新点，默认 0.02。
   *
   * 角色停住时不做这个过滤，尾巴会一直往一个点收，看起来像根针在抖。
   */
  minDistance?: number;
  /** 从头到尾线性收窄到 0，默认 true（关掉时尾部是硬切断面） */
  taper?: boolean;
  /**
   * 每个采样点的存活秒数（从点的年龄算，不依赖帧率），0 = 只受 `segments` 限制，默认 0。
   *
   * 需要 `onUpdate` 被驱动（组件挂在实体上就自动有）：用的是组件自己累加的时间，
   * 所以暂停（dt = 0）时尾巴也不会被吃掉。
   */
  lifetime?: number;
  /**
   * 相邻采样点距离超过它（米）时，把这一段**断开**而不是拉一条长带，默认 0 = 不断开。
   *
   * 传送 / 重生 / 帧率暴跌时最常见：不加这个会看到一条横穿全场的尾巴。
   */
  breakDistance?: number;
  color?: number;
  opacity?: number;
  /** `res://` 贴图；建议做「沿 V 方向的 alpha 渐变」，配合 `taper` 出渐隐 */
  texture?: string;
  /** 混合模式，默认 `additive`（尾迹 / 刀光）；要遮挡后面的东西用 `alpha` */
  blending?: BlendingMode;
  /**
   * 宽度方向 = 切线 × up。
   *
   * 默认 `(0, 0, 1)`：飘带面朝 +Z，适配框架「相机在 +Z 看向 -Z」的约定。
   * 相机在别的方位时要传相机 forward（或它的反向），否则飘带 edge-on 看不见。
   */
  up?: Vec3Like;
}

/** 一个采样点：`broken` = 与**下一个**（更旧的）相邻点之间断开 */
interface TrailSample {
  readonly pos: Vec3;
  /** 采样时刻（组件自己的时钟，秒） */
  time: number;
  broken: boolean;
}

const EPS = 1e-8;
const GEOMETRY_KEY = 'trail';

/**
 * 拖尾（飘带）。
 *
 * 与 `THREE.Trail` / Unity `TrailRenderer` 的对应关系：两端都用「固定段数的三角形带」实现，
 * 由 TS 每帧算好顶点推给后端 —— three 端就地 `needsUpdate`，Unity 端只调一次
 * `UpdateMeshGeometry`（复用同一份 Mesh，不新建）。
 *
 * 用法（拖尾实体本身**不要**跟着发射点移动，顶点写的是世界坐标）：
 *
 * ```ts
 * const trail = scene.createEntity('JetTrail').addComponent(
 *   new TrailRenderer({ width: 0.18, segments: 32, texture: 'res://textures/trail.png' }),
 * );
 * engine.onUpdate(() => trail.push(jet.transform.getWorldPosition()));
 * ```
 *
 * 三条约束（决定实现方式，改之前先看）：
 *
 * 1. **顶点数固定**：Unity 端顶点数一变就退回全量重建（每帧新建 Mesh + base64 上传），所以这里是
 *    「定长缓冲 + 整体平移」，不是 push/pop 数组；
 * 2. **颜色/UV 建好后不变**：Unity 的动态几何每帧只更新 positions / normals，
 *    所以渐隐靠贴图 alpha（UV 固定）与几何收窄，不靠逐顶点颜色；
 * 3. 需要 `scene.capabilities.dynamicGeometry`（Web 与 Unity 都支持；不支持的第三方后端会退回
 *    不更新，调用方应自行降级）。
 */
export class TrailRenderer extends MeshRenderer {
  /** 段数（顶点数 = (segments+1)×2） */
  readonly segments: number;

  private readonly positions: Float32Array;
  private readonly normals: Float32Array;
  private readonly custom: CustomGeometry;
  /** 已采样的世界坐标点：`[0]` 是最新的头部 */
  private readonly samples: TrailSample[] = [];
  private readonly invMatrix = new Mat4();
  private readonly upVec = new Vec3(0, 0, 1);
  private readonly tangent = new Vec3();
  private readonly side = new Vec3();
  private readonly prevSide = new Vec3();
  private readonly vertA = new Vec3();
  private readonly vertB = new Vec3();

  private width: number;
  private minDistanceSq: number;
  private taper: boolean;
  private hasPrevSide = false;
  /** 组件自己的时钟（秒）：`onUpdate` 累加 dt，用暂停时 dt = 0 的特性让 lifetime 也停住 */
  private clock = 0;
  private lifetime: number;
  private breakDistanceSq: number;

  constructor(desc: TrailDesc = {}) {
    const segments = Math.max(1, Math.floor(desc.segments ?? 32));
    const count = segments + 1;

    const positions = new Float32Array(count * 2 * 3);
    const normals = new Float32Array(count * 2 * 3);
    const uvs = new Float32Array(count * 2 * 2);
    const indices = new Uint32Array(segments * 6);

    for (let i = 0; i < count; i++) {
      // u：横向 0 / 1；v：沿长度 0（头）→ 1（尾），贴图的 alpha 渐变按它采样
      const v = i / segments;
      uvs[i * 4 + 0] = 0;
      uvs[i * 4 + 1] = v;
      uvs[i * 4 + 2] = 1;
      uvs[i * 4 + 3] = v;
      // unlit 用不到法线，给个朝向 up 的值，留给以后改成受光飘带
      normals[i * 6 + 2] = 1;
      normals[i * 6 + 5] = 1;
    }

    for (let s = 0; s < segments; s++) {
      const v = s * 2;
      // (a0, a1, b0) / (b0, a1, b1)：a = p + side，b = p - side
      // 这个绕序让法线恒等于 up（与切线方向无关），否则反向飞时飘带会变成背面被剔除
      indices.set([v, v + 2, v + 1, v + 1, v + 2, v + 3], s * 6);
    }

    const custom: CustomGeometry = { positions, normals, uvs, indices, dynamic: true };
    const mesh: MeshDesc = {
      customGeometry: custom,
      geometryKey: GEOMETRY_KEY,
      color: desc.color ?? 0xffffff,
      opacity: desc.opacity ?? 1,
      texture: desc.texture,
      blending: desc.blending ?? 'additive',
      unlit: true,
      castShadow: false,
      receiveShadow: false,
    };

    super(mesh);

    this.segments = segments;
    this.positions = positions;
    this.normals = normals;
    this.custom = custom;
    this.width = desc.width ?? 0.2;
    this.taper = desc.taper ?? true;
    const minDistance = Math.max(0, desc.minDistance ?? 0.02);
    this.minDistanceSq = minDistance * minDistance;
    this.lifetime = Math.max(0, desc.lifetime ?? 0);
    const breakDistance = Math.max(0, desc.breakDistance ?? 0);
    this.breakDistanceSq = breakDistance * breakDistance;

    if (desc.up) {
      this.upVec.copy(desc.up);
      if (this.upVec.lengthSq() < EPS) this.upVec.set(0, 0, 1);
      else this.upVec.normalize();
      this.fillNormals();
    }
  }

  /** 已缓存的点数（头部算 1 个），上限 `segments + 1` */
  get pointCount(): number {
    return this.samples.length;
  }

  /** 组件时钟（秒）：`lifetime` 用它判断点的年龄 */
  get time(): number {
    return this.clock;
  }

  /** 推进时钟并淘汰过期的尾巴（组件挂在实体上时由实体每帧自动调用） */
  override onUpdate(time: EngineTime): void {
    this.clock += time.dt;
    this.pruneExpired();
  }

  /** 拖尾宽度（头部） */
  get trailWidth(): number {
    return this.width;
  }

  /**
   * 每帧喂一个**世界坐标**采样点（机头 / 刀尖 / 子弹位置）。
   *
   * 与上一个点的距离小于 `minDistance` 时直接忽略，返回 false；真正写入时返回 true。
   */
  push(point: Vec3Like): boolean {
    const head = this.samples[0];
    let broken = false;
    if (head !== undefined) {
      const dx = point.x - head.pos.x;
      const dy = point.y - head.pos.y;
      const dz = point.z - head.pos.z;
      const distanceSq = dx * dx + dy * dy + dz * dz;
      if (distanceSq < this.minDistanceSq) return false;
      // 跨度过大（传送 / 卡帧）时断开，避免拉一条横穿场景的长带
      broken = this.breakDistanceSq > 0 && distanceSq > this.breakDistanceSq;
    }

    this.samples.unshift({ pos: new Vec3(point.x, point.y, point.z), time: this.clock, broken });
    if (this.samples.length > this.segments + 1) this.samples.length = this.segments + 1;

    this.rebuild();
    this.markGeometryDirty();
    return true;
  }

  /** 清空（重生 / 传送 / 切场景时用），顶点会被压成 0 长度，画面上立即消失 */
  clear(): void {
    if (this.samples.length === 0) return;
    this.samples.length = 0;
    this.positions.fill(0);
    this.hasPrevSide = false;
    this.markGeometryDirty();
  }

  /** 设每个采样点的存活秒数（0 = 只受段数限制） */
  setLifetime(seconds: number): void {
    this.lifetime = Math.max(0, seconds);
    this.pruneExpired();
  }

  /** 设断开距离（米，0 = 不自动断开） */
  setBreakDistance(distance: number): void {
    const value = Math.max(0, distance);
    this.breakDistanceSq = value * value;
  }

  /** 改头部宽度（立即重算顶点；材质参数不变） */
  setWidth(width: number): void {
    if (this.width === width) return;
    this.width = width;
    this.rebuild();
    this.markGeometryDirty();
  }

  /** 开关收窄（关掉是硬切断面） */
  setTaper(taper: boolean): void {
    if (this.taper === taper) return;
    this.taper = taper;
    this.rebuild();
    this.markGeometryDirty();
  }

  /** 采样间距（米） */
  setMinDistance(distance: number): void {
    const value = Math.max(0, distance);
    this.minDistanceSq = value * value;
  }

  /** 改飘带朝向：宽度方向 = 切线 × up（相机不在 +Z 时必须改，否则看不见） */
  setUp(up: Vec3Like): void {
    this.upVec.copy(up);
    if (this.upVec.lengthSq() < EPS) this.upVec.set(0, 0, 1);
    else this.upVec.normalize();
    this.fillNormals();
    this.rebuild();
    this.markGeometryDirty();
  }

  override setColor(color: number): void {
    if (this.desc.color === color) return;
    this.desc = { color };
  }

  setOpacity(opacity: number): void {
    if (this.desc.opacity === opacity) return;
    this.desc = { opacity };
  }

  setTexture(path: string): void {
    if (this.desc.texture === path) return;
    this.desc = { texture: path };
  }

  // ---- 内部 ----

  private fillNormals(): void {
    const up = this.upVec;
    for (let i = 0; i < this.normals.length; i += 3) {
      this.normals[i] = up.x;
      this.normals[i + 1] = up.y;
      this.normals[i + 2] = up.z;
    }
  }

  /** 淘汰超过 lifetime 的尾部点（只从尾巴上砍，头部永远保留） */
  private pruneExpired(): void {
    if (this.lifetime <= 0) return;
    const samples = this.samples;
    let removed = false;
    while (samples.length > 1 && this.clock - samples[samples.length - 1].time > this.lifetime) {
      samples.pop();
      removed = true;
    }
    if (!removed) return;
    this.rebuild();
    this.markGeometryDirty();
  }

  /** 按 samples 重算整条飘带（世界点 → 实体本地坐标） */
  private rebuild(): void {
    const segments = this.segments;
    const positions = this.positions;
    const samples = this.samples;
    const last = samples.length - 1;

    // 顶点是实体本地坐标：实体（或它的父级）会动，所以每帧把世界点投回本地一次
    const transform = this.entity?.transform ?? null;
    if (transform) transform.getWorldMatrix(this.invMatrix).invert();

    for (let i = 0; i <= segments; i++) {
      const idx = Math.min(i, last);
      const nextIdx = Math.min(i + 1, last);
      const p = samples[idx].pos;
      const q = samples[nextIdx].pos;

      this.tangent.subVectors(q, p);
      if (this.tangent.lengthSq() < EPS) {
        // 单点 / 尚未推进：给一个默认方向，别让 side 变 NaN
        this.tangent.set(1, 0, 0);
      }

      this.side.crossVectors(this.tangent, this.upVec);
      if (this.side.lengthSq() < EPS) {
        // 切线 ∥ up（正面推近相机这类情况）：沿用上一段的 side
        if (this.hasPrevSide) this.side.copy(this.prevSide);
        else this.side.set(1, 0, 0);
      } else {
        this.side.normalize();
        this.prevSide.copy(this.side);
        this.hasPrevSide = true;
      }

      // 点不够 / 断开了：这一段的两端都压成 0 宽（顶点重合），不会拉出一条长带
      // samples[j].broken 表示 j ↔ j+1（更旧）之间断开，所以往前看 j = i-1、往后看 j = i
      const gapBefore = i > 0 && i <= last && samples[i - 1].broken;
      const gapAfter = i < last && samples[i].broken;
      const collapsed = i >= last || gapBefore || gapAfter;
      const halfWidth = collapsed ? 0 : ((this.taper ? 1 - i / segments : 1) * this.width) / 2;
      const sx = this.side.x * halfWidth;
      const sy = this.side.y * halfWidth;
      const sz = this.side.z * halfWidth;

      this.vertA.set(p.x + sx, p.y + sy, p.z + sz);
      this.vertB.set(p.x - sx, p.y - sy, p.z - sz);
      if (transform) {
        this.vertA.applyMat4(this.invMatrix);
        this.vertB.applyMat4(this.invMatrix);
      }

      const o = i * 6;
      positions[o] = this.vertA.x;
      positions[o + 1] = this.vertA.y;
      positions[o + 2] = this.vertA.z;
      positions[o + 3] = this.vertB.x;
      positions[o + 4] = this.vertB.y;
      positions[o + 5] = this.vertB.z;
    }
  }
}
