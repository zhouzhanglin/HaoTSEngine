/**
 * 构建期注入的微信运行时配置。
 *
 * `tools/build-weixin.mjs` 会在 `game.js` 顶部插入一行：
 * ```js
 * globalThis.__HAOTS_WEIXIN__ = { assetBase: "assets", assetSubpackage: "assets" };
 * ```
 * 资源走 CDN 时 `assetBase` 是 CDN 地址、`assetSubpackage` 为 null。
 *
 * 放在构建产物里而不是 `game.json`：`game.json` 只认官方字段，自定义字段会被忽略，
 * 而且资源基址属于「构建决定」而不是「手工维护」。
 */
import type { WeixinLoadingOptions } from './loading';

export interface WeixinRuntimeConfig {
  /** `res://` 资产基址：代码包内相对路径（`assets`）或 CDN 地址 */
  assetBase?: string;
  /**
   * 远程资源（CDN）基址，覆盖 `assets/manifest.json` 里的 `remote.baseUrl`。
   *
   * 只影响 manifest 中标为远程（`remote.dirs`）的资源；本地资源仍走 `assetBase` 分包。
   * 留空 = 用 manifest 的 baseUrl；两者都空 = 走同源 `remote/`（真机上会 404，仅开发期用）。
   */
  remoteBase?: string;
  /** 资产所在分包名；null / 省略表示资源在主包或 CDN，不需要预下载分包 */
  assetSubpackage?: string | null;
  /** 物理分包名（默认 `physics`） */
  physicsSubpackage?: string;
  /** 物理分包入口（默认 `physics/rapier.js`） */
  physicsEntry?: string;
  /** 按需模块分包（Hao2D 运行库 / GLTFLoader），默认 `libs` */
  libsSubpackage?: string;
  /**
   * 是否按设备像素比渲染（retina）。
   *
   * - `true`：按 dpr 渲染（上限 3x），最清晰，填充率最高；
   * - `false`（默认）：**2x 标准档**（不是 1x），只付 3x 的 44%。
   *
   * 1x 需要显式 `pixelRatio: 1`（3 倍屏上会明显糊，只做极低端兜底）。
   */
  retina?: boolean;
  /**
   * 手工指定渲染分辨率倍数（1~3），优先级高于 retina。
   * 设备像素比识别不准、或想固定 2x 省点 GPU 时用。
   */
  pixelRatio?: number;
  /** 默认 antialias（引擎选项未传时生效），默认 true */
  antialias?: boolean;
  /** 默认阴影开关（引擎选项未传时生效），默认 true */
  shadows?: boolean;
  /**
   * 粗体策略。
   *
   * - `auto`（默认）：运行时用 `measureText` 探测画布是否真支持 `bold`；
   * - `native`：相信平台，原样用 `font-weight: bold`；
   * - `synthetic`：强制合成粗体（同一段再画一次、右移 6% 字号）。
   *
   * 微信 iOS 的原生 canvas 常忽略 `bold`（尤其配 `sans-serif`），此时 `auto` 会自动合成。
   */
  fontWeight?: 'auto' | 'native' | 'synthetic';
  /** 启动 loading 屏：`false` 关闭；对象 = 自定义样式（标题 / 配色 / 进度条尺寸） */
  loading?: false | WeixinLoadingOptions;
  /** true = boot 完成后不自动关 loading，由游戏调 `engine.finishLoading()` */
  holdLoading?: boolean;
  /** `holdLoading` 兜底超时（毫秒），默认 30000 */
  holdLoadingTimeoutMs?: number;
  /**
   * RenderTexture 兼容模式。
   *
   * - `false`（默认）：**自动探测** —— 启动时用一个 4×4 探针 RT 试「带深度附件」的 FBO，
   *   一旦 `gl.getError()` 报错就只在本机把 RT 降级成无深度 + RGBA8（预览模型失去深度排序），
   *   支持深度的机型（开发者工具、大部分安卓）不受影响；
   * - `true`：强制降级 —— 个别机型探测不出来时手动兜底。
   */
  renderTextureCompat?: boolean;
}

const globalRef = globalThis as { __HAOTS_WEIXIN__?: WeixinRuntimeConfig };

export function getWeixinRuntimeConfig(): WeixinRuntimeConfig {
  return globalRef.__HAOTS_WEIXIN__ ?? {};
}

export function setWeixinRuntimeConfig(config: WeixinRuntimeConfig): void {
  globalRef.__HAOTS_WEIXIN__ = { ...globalRef.__HAOTS_WEIXIN__, ...config };
}
