/**
 * 「渲染进 UI 的 3D 模型」专用层级（bit 30）。
 *
 * 约定：设到这一层的 MeshRenderer / Light 只被显式要求该层的相机看到——
 * - 相机缺省剔除掩码 = 除本层外的全部层（主画面不会漏进预览模型）；
 * - 预览相机把 `cullingMask` 设为 `UI_MODEL_PREVIEW_MASK` 只看这一层；
 * - 相机同时给 `renderTexture`，输出由 RawImage 以 `rt://<相机实体 id>` 引用。
 *
 * 选 bit 30：Unity 用户层 6..31 可自由命名（本仓库两端都把它命名为
 * HaoTSUIModelPreview），three 端 `Object3D.layers` 同样是 0..31，两端取值一致。
 */
export const UI_MODEL_PREVIEW_LAYER = 30;

/** UI_MODEL_PREVIEW_LAYER 对应的剔除位 */
export const UI_MODEL_PREVIEW_MASK = 1 << UI_MODEL_PREVIEW_LAYER;

/**
 * 相机缺省剔除掩码：所有层，但排除模型预览层。
 * 传给 `CameraDesc.cullingMask` 之外，也可用作「我全都要但别看预览层」的基准值。
 */
export const DEFAULT_CULLING_MASK = ~UI_MODEL_PREVIEW_MASK & 0xffffffff;
