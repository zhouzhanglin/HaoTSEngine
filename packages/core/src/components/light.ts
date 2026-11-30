import { Component } from '../component';

export type LightType = 'ambient' | 'directional' | 'point' | 'spot';

/**
 * 平行光阴影覆盖距离（米）—— 与 Unity URP 管线的 Shadow Distance 同口径。
 *
 * three 端没有级联，这里把主相机前方 [近裁剪面, SHADOW_DISTANCE] 的整段视锥
 * 装进一张阴影图（等价 URP 的外层级联：范围内一律投影，范围外一律不投影）；
 * Unity 端由 `HaoTSUrpSetup` 把管线资产的 m_ShadowDistance 校准成同一个值。
 *
 * 两端必须是同一个数字，否则「远处建筑该不该投影」的结论会不一致 —— 表现就是
 * 同一块地面一端有影子一端没有，看起来像光从不同方向照过来。
 */
export const SHADOW_DISTANCE = 50;

/**
 * 平行光阴影贴图分辨率。
 *
 * 覆盖范围从 ±12m 扩到相机可见范围后，纹素变大；2048 让近处纹素密度与旧的
 * 固定小盒子相当（低端机可整体下调，两端观感会一起变）。
 */
export const SHADOW_MAP_SIZE = 2048;

export interface LightDesc {
  type?: LightType;
  color?: number;
  intensity?: number;
  /**
   * point/spot 的有效距离（米）。
   *
   * 两端的衰减曲线已经逐项核对过，是恒等的，这里只需关心数值本身，不需要做任何换算：
   *   three（decay = 2，见 ShaderChunk/lights_pars_begin.glsl.js）
   *     att = 1 / max(d², 0.01) * (1 - saturate((d / range)⁴))²
   *   URP（RealtimeLights.hlsl DistanceAttenuation，x = 1 / range²）
   *     att = 1 / d² * (1 - saturate((d² / range²)²))²
   * 展开后是同一个式子（(d²/r²)² = (d/r)⁴）；Unity 端 `Light.range` 直接取本值。
   *
   * 仅两处极端情形有出入，实际光照都用不到：d < 0.1m 时 three 的 0.01 下限把衰减
   * 截在 100 倍（URP 不截断）；range = 0 时 three 不做窗口化（URP 用 0.0001 兜底）。
   */
  range?: number;
  castShadow?: boolean;
  /**
   * 光照层级（0..31，默认 0）：只照亮这些层上的对象（Unity 的 Light.cullingMask）。
   * 与 MeshDesc.layer 配套：给预览层的模型配一盏预览层的光，主画面不受影响。
   */
  layer?: number;
}

export class Light extends Component {
  private _desc: LightDesc;
  version = 0;

  constructor(desc: LightDesc = {}) {
    super();
    this._desc = {
      type: 'directional',
      color: 0xffffff,
      intensity: 1,
      range: 50,
      castShadow: false,
      ...desc,
    };
  }

  get desc(): LightDesc {
    return this._desc;
  }

  set desc(next: LightDesc) {
    this._desc = { ...this._desc, ...next };
    this.version++;
  }

  setIntensity(intensity: number): void {
    this._desc.intensity = intensity;
    this.version++;
  }

  setColor(color: number): void {
    this._desc.color = color;
    this.version++;
  }
}
