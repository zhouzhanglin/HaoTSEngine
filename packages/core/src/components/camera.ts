import { Component } from '../component';
import type { Vec3Like } from '../math/types';

export interface CameraRenderTexture {
  width: number;
  height: number;
}

/**
 * 透明物体排序模式（对应 Unity Camera.transparencySortMode）。
 *
 * - `default`：跟随投影模式（透视按到相机欧氏距离，正交按相机朝向深度）；
 * - `perspective`：强制按到相机的欧氏距离排序；
 * - `orthographic`：保留透视投影的同时，强制按相机前向深度（view-space Z）排序。
 *   用 3D 透明网格拼 2D 棋盘/卡片时推荐设为 `orthographic`，避免边缘前景物体因到相机
 *   斜距更远而被后方大底板反盖。
 */
export type CameraTransparencySortMode = 'default' | 'perspective' | 'orthographic';

export interface CameraDesc {
  /** 垂直视场角（度），透视相机 */
  fov?: number;
  near?: number;
  far?: number;
  orthographic?: boolean;
  /** 正交相机的垂直尺寸 */
  orthoSize?: number;
  /** 背景色 0xRRGGBB */
  clearColor?: number;
  /** 数字越小越先渲染 */
  priority?: number;
  /**
   * 剔除掩码（bitmask，bit n = layer n）：只渲染这些层上的对象。
   *
   * 缺省时相机渲染「除 UI_MODEL_PREVIEW_LAYER 之外的所有层」——
   * 预览模型在特殊层上，天然不会漏到主画面里。
   */
  cullingMask?: number;
  /**
   * 渲染到离屏 RenderTexture（供 RawImage 以 `rt://<本实体 id>` 引用），
   * 缺省 = 直接渲到屏幕。给了它就不再占用主画面。
   */
  renderTexture?: CameraRenderTexture;
  /** 透明物体排序模式（默认 `default`） */
  transparencySortMode?: CameraTransparencySortMode;
}

/**
 * 相机组件。
 *
 * 朝向约定：相机看向自身 transform 的 -Z 方向（与 three.js / OpenGL 一致）。
 * Unity 端（+Z 为前方）由 C# 桥接层自动补偿 180° 偏航，游戏代码无需关心。
 */
export class Camera extends Component {
  private _desc: CameraDesc;
  version = 0;

  constructor(desc: CameraDesc = {}) {
    super();
    this._desc = { fov: 60, near: 0.1, far: 1000, priority: 0, ...desc };
  }

  get desc(): CameraDesc {
    return this._desc;
  }

  set desc(next: CameraDesc) {
    this._desc = { ...this._desc, ...next };
    this.version++;
  }

  /** 让相机朝向目标点 */
  lookAt(target: Vec3Like): this {
    this.entity?.transform.lookAt(target);
    return this;
  }

  markDirty(): void {
    this.version++;
  }
}
