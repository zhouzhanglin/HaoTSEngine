import { UGUIComponent } from './component';
import type { RGBA } from '../tween/interpolate';
import type { UGUIEffectParams, UGUIVector2 } from './types';

/** 提供「叠加绘制」效果的组件（Shadow / Outline），UGUIRoot 收集后下发渲染层 */
export interface IEffectProvider {
  /** 以主图形当前颜色为基准，产出若干份偏移绘制参数 */
  getEffects(baseColor: RGBA): UGUIEffectParams[];
}

function isEffectProvider(component: UGUIComponent): component is UGUIComponent & IEffectProvider {
  return typeof (component as unknown as IEffectProvider).getEffects === 'function';
}

export { isEffectProvider };

/**
 * Shadow：把主图形按 effectDistance 偏移复制一份绘制在底层。
 *
 * 注意坐标系是 y 向下：effectDistance { x: 1, y: 1 } 表示往右下偏移。
 */
export class Shadow extends UGUIComponent implements IEffectProvider {
  effectColor: RGBA = { r: 0, g: 0, b: 0, a: 0.5 };
  effectDistance: UGUIVector2 = { x: 1, y: 1 };
  /** 主图形 alpha 为 0 时影子也消失 */
  useGraphicAlpha = true;

  getEffects(baseColor: RGBA): UGUIEffectParams[] {
    const alpha = this.useGraphicAlpha ? this.effectColor.a * baseColor.a : this.effectColor.a;
    return [
      {
        x: this.effectDistance.x,
        y: this.effectDistance.y,
        color: { r: this.effectColor.r, g: this.effectColor.g, b: this.effectColor.b, a: alpha },
      },
    ];
  }
}

/** Outline：四方向描边（Shadow 的四份叠加） */
export class Outline extends Shadow {
  override getEffects(baseColor: RGBA): UGUIEffectParams[] {
    const alpha = this.useGraphicAlpha ? this.effectColor.a * baseColor.a : this.effectColor.a;
    const color = { r: this.effectColor.r, g: this.effectColor.g, b: this.effectColor.b, a: alpha };
    const { x, y } = this.effectDistance;
    return [
      { x, y, color },
      { x: -x, y, color },
      { x, y: -y, color },
      { x: -x, y: -y, color },
    ];
  }
}
