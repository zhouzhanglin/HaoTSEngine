/**
 * UGUI 补间通道（DOTween 的 UGUI 快捷方法对齐）。
 *
 * 与 `UIStyleTween`（旧 UIRoot 的动态样式）不同，这里直接补间 UGUI 组件状态：
 * anchoredPosition / sizeDelta / localScale / CanvasGroup.alpha / Graphic.color。
 * UGUIRoot 每帧 diff 自动把变化下发到 three / Unity 后端，
 * 所以同一段动画无需任何后端代码，两端表现一致。
 *
 * ```ts
 * const handle = tweens.ugui(panel);
 * handle.moveTo(0, -40, 0.4).setEase(Ease.OutCubic);
 * handle.fade(0, 0.3);            // 自动挂 CanvasGroup
 * handle.colorTo({ a: 0.5 }, 0.2); // 需要 Image/Text/RawImage
 * ```
 */

import { CanvasGroup } from '../ugui/canvas-group';
import { Graphic } from '../ugui/graphic';
import type { RectTransform } from '../ugui/rect-transform';
import type { UGUIObject } from '../ugui/object';
import type { TweenSystem } from './system';
import type { Tween, TweenOptions } from './tween';

/** UGUI 颜色（r/g/b 0-255、a 0-1）的部分覆盖目标 */
export interface UGUIColorLike {
  r?: number;
  g?: number;
  b?: number;
  a?: number;
}

export class UGUITweenHandle {
  constructor(
    private readonly system: TweenSystem,
    private readonly object: UGUIObject,
  ) {}

  private get rectTransform(): RectTransform {
    return this.object.transform;
  }

  /** `DOAnchorPos`：锚点相对坐标（左上原点，y 向下），UI px */
  moveTo(x: number, y: number, duration: number, options: TweenOptions = {}): Tween {
    const pos = this.rectTransform.anchoredPosition;
    return this.system.to(pos, { x, y }, duration, options);
  }

  /** `DOAnchorPos(relative: true)`：相对当前位置移动 */
  moveBy(dx: number, dy: number, duration: number, options: TweenOptions = {}): Tween {
    const pos = this.rectTransform.anchoredPosition;
    return this.system.to(pos, { x: dx, y: dy }, duration, { relative: true, ...options });
  }

  /** `DOSizeDelta`：锚点重合时即自身尺寸，拉伸锚点时为增量（与 Unity 语义一致） */
  sizeTo(width: number, height: number, duration: number, options: TweenOptions = {}): Tween {
    const size = this.rectTransform.sizeDelta;
    return this.system.to(size, { x: width, y: height }, duration, options);
  }

  /**
   * `DOScale`：补间 RectTransform.localScale（围绕 pivot 缩放，与 Unity 一致）。
   * 只影响渲染/命中，不影响布局 rect —— 弹窗入场缩放、按压回弹、得分脉冲
   * 用它替代 sizeDelta 尺寸脉冲，观感与 CSS transform scale 一致。
   * UGUIRoot 每帧 diff 会捕获 localScale 变化并下发到两端。
   */
  scaleTo(x: number, y: number, duration: number, options: TweenOptions = {}): Tween {
    const scale = this.rectTransform.localScale;
    return this.system.to(scale, { x, y }, duration, options);
  }

  /** 围绕 pivot 补间顺时针角度，单位为度。 */
  rotateTo(degrees: number, duration: number, options: TweenOptions = {}): Tween {
    return this.system.to(this.rectTransform, { localRotation: degrees }, duration, options);
  }

  /** `DOFade`：补间 CanvasGroup.alpha，目标没有 CanvasGroup 时自动挂载 */
  fade(to: number, duration: number, options: TweenOptions = {}): Tween {
    let group = this.object.getComponent(CanvasGroup);
    if (!group) group = this.object.addComponent(new CanvasGroup());
    return this.system.to(group, { alpha: to }, duration, options);
  }

  /**
   * `DOColor`：补间 Graphic.color（Image/Text/RawImage）。
   * 目标只需给变化的分量（RGB 0-255、A 0-1），缺省分量保持当前值；
   * 从当前颜色出发，所以「淡入」可从 `a: 0` 起步。
   */
  colorTo(color: UGUIColorLike, duration: number, options: TweenOptions = {}): Tween {
    const graphic = this.object.getComponent(Graphic);
    if (!graphic) {
      throw new Error('tween.ugui().colorTo(): 目标对象没有 Graphic 组件（Image/Text/RawImage）');
    }
    const current = graphic.color;
    return this.system.to(
      current,
      {
        r: color.r ?? current.r,
        g: color.g ?? current.g,
        b: color.b ?? current.b,
        a: color.a ?? current.a,
      },
      duration,
      options,
    );
  }
}
