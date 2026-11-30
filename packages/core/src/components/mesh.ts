import { Component } from '../component';
import type { Vec3Like } from '../math/types';

export type PrimitiveType = 'box' | 'sphere' | 'plane' | 'quad' | 'cylinder' | 'capsule' | 'cone';

/** 混合模式：不透明 / 常规透明 / 加色（光晕、光柱） */
export type BlendingMode = 'opaque' | 'alpha' | 'additive';

/**
 * 网格渲染描述。
 * 初期只支持内置几何体 + 标准 PBR 材质，
 * 复杂着色器请放到各端自己的材质扩展点里（见 README 的材质策略）。
 */
export interface MeshDesc {
  primitive?: PrimitiveType;
  /** res:// 模型路径，与 primitive 二选一 */
  asset?: string;
  /** 内置几何体尺寸：box/plane 为全尺寸，sphere 为直径 */
  size?: Vec3Like;
  /** 十六进制颜色 0xRRGGBB */
  color?: number;
  metalness?: number;
  roughness?: number;
  opacity?: number;
  /** res:// 贴图路径（与 color 相乘） */
  texture?: string;
  /**
   * 贴图平铺次数（默认 1×1）。地面这类大平面按世界尺度铺噪点贴图时用，
   * 两端都是「重复采样」，不依赖模型 UV。
   *
   * 对 albedo / 法线 / ORM / 自发光**都生效**（同一套 UV）。
   */
  textureRepeat?: { x: number; y: number };
  /** 法线贴图（切线空间，与 albedo 共用 UV）；网格不需要法线切线，shader 用导数构造 TBN */
  normalMap?: string;
  /** 法线强度，默认 1 */
  normalScale?: number;
  /**
   * ORM 打包贴图（glTF 约定）：R = AO，G = 粗糙度，B = 金属度。
   *
   * 为什么打包而不是三个独立槽位：真实资产几乎都是 ORM 打包，一次采样拿三个通道；
   * three 的 `aoMap` / `roughnessMap` / `metalnessMap` 本来就是按 R/G/B 分别取值，
   * 同一张图喂三个槽位即可，不需要额外约定。
   */
  ormMap?: string;
  /** 自发光颜色 0xRRGGBB（与 emissiveMap 相乘），默认 0（不发光） */
  emissive?: number;
  /** 自发光贴图 */
  emissiveMap?: string;
  /** 混合模式，默认 opaque；alpha/additive 会自动关闭深度写入 */
  blending?: BlendingMode;
  /** 公告牌：始终朝向相机（配合 quad 使用） */
  billboard?: boolean;
  /** 无光照材质（自发光、光晕）：three 用 MeshBasicMaterial，Unity 用 HaoTS/Unlit */
  unlit?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  /**
   * 自定义几何（顶点 / 法线 / UV / 索引，均为世界无关的本地坐标）。
   * 用于把成百上千个静态装饰合并成一个网格；后端不支持时由游戏侧退回逐个 Mesh
   * （见 `IScene.capabilities`）。
   */
  customGeometry?: CustomGeometry;
  /** 自定义几何的重建签名：数组内容变化时改它，后端据此重建 BufferGeometry */
  geometryKey?: string;
  /**
   * 实例化：同一份几何按 N 个矩阵各画一遍（岩石、草、护栏、弹壳这类重复物）。
   *
   * 一次性把全部实例画完，draw call 固定在个位数；适合「形状一致、数量大」的装饰物。
   * 不支持 `asset`（模型 Prefab 走 InstancedMesh 需要材质与网格都兼容，暂不做）。
   */
  instances?: MeshInstances;
  /**
   * 渲染层级（0..31，默认 0）。相机按 `CameraDesc.cullingMask` 决定是否渲染该层。
   *
   * 典型用法：`layer: UI_MODEL_PREVIEW_LAYER` 把模型收进「只被 UI 预览相机
   * 看到」的特殊层，避免漏进主画面。
   */
  layer?: number;
}

/** 实例矩阵集合：列主序 4x4（与 `Mat4` / three `Matrix4.fromArray` 一致） */
export interface MeshInstances {
  /** 长度必须是 16 的整数倍；实例数 = length / 16 */
  matrices: Float32Array;
}

/** 合并后的几何数据（Float32Array / Uint32Array，索引为三角形列表） */
export interface CustomGeometry {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  /** 顶点色（线性空间，每顶点 RGB）。给了就开 vertexColors，和材质 color 相乘 */
  colors?: Float32Array;
  /**
   * 动态几何：数组内容每帧会被就地改写（布料、飘带）。
   * 后端遇到它只更新顶点属性，不重建 BufferGeometry / Mesh。
   */
  dynamic?: boolean;
}

export class MeshRenderer extends Component {
  private _desc: MeshDesc;
  private _visible = true;

  /** 结构/材质版本号：后端发现变化才重建网格或材质 */
  version = 0;
  /**
   * 动态几何版本号：**只重传顶点/法线**，不重推材质外观。
   *
   * 拖尾、布料这类每帧改写 `customGeometry.positions` 的组件用它 —— 材质参数没变时不必每帧
   * 走一遍 `SetMeshColor` / `SetMeshTexture` 等十几次跨语言调用（Unity 端每帧只剩 1 次）。
   */
  geometryVersion = 0;
  /** 可见性版本号 */
  visibleVersion = 0;

  constructor(desc: MeshDesc = {}) {
    super();
    this._desc = {
      primitive: 'box',
      metalness: 0,
      roughness: 0.6,
      opacity: 1,
      castShadow: true,
      receiveShadow: true,
      ...desc,
    };
  }

  get desc(): MeshDesc {
    return this._desc;
  }

  set desc(next: MeshDesc) {
    this._desc = { ...this._desc, ...next };
    this.version++;
  }

  get visible(): boolean {
    return this._visible;
  }

  set visible(value: boolean) {
    if (value === this._visible) return;
    this._visible = value;
    this.visibleVersion++;
  }

  setColor(color: number): void {
    if (this._desc.color === color) return;
    this._desc.color = color;
    this.version++;
  }

  /** 直接修改 desc 字段后调用，通知后端刷新 */
  markDirty(): void {
    this.version++;
  }

  /**
   * 就地改完 `customGeometry` 的顶点后调用：只重传顶点/法线，不动材质。
   *
   * 与 `markDirty()` 的区别：后者会把材质外观（颜色 / 贴图 / 混合模式……）整套重推一遍，
   * 每帧调用在 Unity 端是十几次跨语言调用；动态几何请用这个。
   */
  markGeometryDirty(): void {
    this.geometryVersion++;
  }
}
