import type { Vec3Like } from '../math/types';
import { MeshRenderer, type BlendingMode, type MeshDesc } from './mesh';

export interface SpriteDesc {
  /** 尺寸（宽 × 高，单位米） */
  size?: Vec3Like;
  color?: number;
  texture?: string;
  opacity?: number;
  /** 加色混合：光晕、光柱、光环 */
  additive?: boolean;
  unlit?: boolean;
  billboard?: boolean;
}

/**
 * 公告牌精灵：一片朝向相机的 quad。
 *
 * 原版 three 里对应 `THREE.Sprite`（升级光晕、掉落光柱、光环）；
 * Unity 端没有 Sprite 的等价物，用 quad + HaoTS/Unlit（透明/加色）+ 每帧朝相机实现。
 */
export class Sprite extends MeshRenderer {
  constructor(desc: SpriteDesc = {}) {
    const blending: BlendingMode = desc.additive ? 'additive' : 'alpha';
    const mesh: MeshDesc = {
      primitive: 'quad',
      size: desc.size ?? { x: 1, y: 1, z: 1 },
      color: desc.color ?? 0xffffff,
      opacity: desc.opacity ?? 1,
      texture: desc.texture,
      blending,
      billboard: desc.billboard ?? true,
      unlit: desc.unlit ?? true,
      castShadow: false,
      receiveShadow: false,
    };
    super(mesh);
  }

  setTexture(path: string): void {
    if (this.desc.texture === path) return;
    this.desc = { texture: path };
  }

  setOpacity(value: number): void {
    if (this.desc.opacity === value) return;
    this.desc = { opacity: value };
  }
}
