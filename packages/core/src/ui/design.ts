/**
 * 设计分辨率标准（Web / Unity 两端共用）。
 *
 * 新游戏一律按 **1080×1920** 的竖屏设计稿排版，屏幕匹配模式用 **Expand**：
 * 缩放系数取 `min(屏宽 / 1080, 屏高 / 1920)` —— 短边撑满，长边多出来的空间补到画布上
 * （UGUI 的 `CanvasScaler.ScreenMatchMode.Expand`）。设计稿因此永远完整可见，
 * 也不会因为设备纵横比不同而改变「一屏能放多少行」。
 *
 * 两端对应关系：
 * - Web（Three.js 后端）：`createThreeEngine()` 不传参考分辨率时默认用它，
 *   `DomUIRenderer` 按上面的 min 系数缩放根节点；
 * - Unity（UI Toolkit）：
 *   `PanelSettings.scaleMode = ScaleWithScreenSize` + `referenceResolution = 1080×1920` +
 *   `screenMatchMode = PanelScreenMatchMode.Expand`（Unity 2022.3+ 就有同名枚举，序列化值 2），
 *   见 `HaoTSBridge.DesignWidth / DesignHeight / DesignScreenMatchMode`。
 *
 * **别把 UI Toolkit 的 `Shrink` 当成 Expand**：Shrink 是裁切（系数取 max，面板不大于参考分辨率），
 * 正好相反；两端的 Expand 都是系数取 min、画布 = 屏幕 / 系数。
 *
 * 注意：这是**设计稿尺寸**，不是屏幕尺寸。换设计稿时 UI 代码里所有 px 数值（字号 / 间距 /
 * 圆角 / 定宽）都要按 1080 宽重排，只改这个常量会让 UI 整体缩放错位。
 */
export const DESIGN_RESOLUTION = {
  width: 1080,
  height: 1920,
  /** 屏幕匹配模式：短边撑满（两端的 PanelSettings/CanvasScaler 同名 Expand） */
  screenMatch: 'expand',
} as const;
