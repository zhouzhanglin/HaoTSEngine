import { Component } from '../component';

/**
 * 线段拓扑。
 *
 * - `segments`：每**两个**顶点一段（0-1、2-3……），轨迹/包围盒/连线最常用；
 * - `strip`：首尾相连的一条折线（0-1-2-3……），曲线、路径用。
 *
 * 两端都按约 1 像素宽绘制：WebGL 的 `lineWidth > 1` 在多数平台被驱动忽略；
 * Unity 端 `strip` 用 `MeshTopology.LineStrip`，`segments` 因为实测 Metal 后端不渲染
 * `MeshTopology.Lines`，会退化成 0.01 世界单位的细带。要更粗的线请用细长面片（MeshRenderer）。
 */
export type LineTopology = 'segments' | 'strip';

/** 线段集合描述 */
export interface LineDesc {
  /** 顶点：每点 3 个 float（xyz），长度必须是 3 的倍数 */
  positions: Float32Array;
  /** 顶点色：每点 3 个 float（线性 RGB）。给了就忽略 `color` */
  colors?: Float32Array;
  /** 拓扑，默认 `segments` */
  topology?: LineTopology;
  /** 无顶点色时的颜色 0xRRGGBB，默认白 */
  color?: number;
  /** 不透明度，默认 1（< 1 时开启透明混合） */
  opacity?: number;
}

/** 补齐默认值后的描述（`colors` 仍可选） */
export type ResolvedLineDesc = LineDesc & {
  topology: LineTopology;
  color: number;
  opacity: number;
};

/**
 * 线段组件（three 的 `Line` / `LineSegments`，Unity 的 `MeshTopology.Lines`）。
 *
 * 与 `MeshRenderer` 的区别：没有三角面、不参与光照，`unlit` 语义天然成立。
 * 数据可视化里「折线图、轨迹、连线、高亮框」用它；需要宽度/发光时仍建议用面片。
 *
 * 更新策略：顶点数组**就地改写**后调 `markDirty()` 只重传顶点（轨迹追加不会重建几何）。
 */
export class LineSet extends Component {
  /** 顶点/颜色/材质参数版本号：后端发现变化才重传 */
  version = 0;

  private _desc: ResolvedLineDesc;

  constructor(desc: LineDesc) {
    super();
    this._desc = {
      topology: 'segments',
      color: 0xffffff,
      opacity: 1,
      ...desc,
    };
  }

  get desc(): ResolvedLineDesc {
    return this._desc;
  }

  /** 局部更新：只传要改的字段（`{ topology: 'strip' }` 这种） */
  set desc(next: Partial<LineDesc>) {
    this._desc = { ...this._desc, ...next };
    this.version++;
  }

  /** 直接改数组内容后调用（顶点数不变时后端只做 `needsUpdate`） */
  markDirty(): void {
    this.version++;
  }
}
