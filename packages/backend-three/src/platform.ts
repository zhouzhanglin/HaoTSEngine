import * as THREE from 'three';
import { trackRenderAsset } from './asset-readiness';
import { astcUrlForImage } from './remote';
import { decodeAstcRgba } from './astc-decode';
import { decodeOffsetResource, decodeResourceText, isOffsetResource, offsetResourcesEnabled } from './resource-offset';

/**
 * 平台接缝（platform seam）。
 *
 * `backend-three` 里所有「与宿主环境有关」的动作都收敛到这里：
 * 创建离屏画布、加载图片 / 二进制 / 文本、设备像素比、默认字体族、同源判断。
 *
 * 默认实现是浏览器（`document` / `Image` / `fetch` / `window`，与改造前行为一致）；
 * 微信小游戏在入口用 {@link setThreePlatform} 整体替换，渲染代码一行都不用改。
 *
 * 为什么必须收敛：three 自带的 `ImageLoader` / `FileLoader` / `TextureLoader`
 * 依赖 `document.createElementNS` / `HTMLImageElement` / `fetch` / `XMLHttpRequest`，
 * 小游戏运行时一个都没有。改成「平台加载 → `THREE.Texture(image)`」之后，
 * 同一份渲染代码在浏览器与微信小游戏上都能跑。
 */

/** 两端共用的 UI 字体族（对齐 Unity 的 Resources/haots/fonts/NotoSansSC-*） */
export const DEFAULT_FONT_FAMILY =
  "'HaoTS Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif";

/**
 * 没有项目字体时使用的字体族。
 *
 * 微信小游戏不加载 OTF（两个 NotoSansSC 合计约 16MB，超过主包上限），
 * 直接把字体族留空 / 交给系统：`sans-serif` 在微信里就是系统中文字体。
 */
export const SYSTEM_FONT_FAMILY = 'sans-serif';

export interface ThreePlatform {
  /**
   * 创建 2D 画布（文本光栅化、UI 动态图集、九宫格预渲染用）。
   *
   * 浏览器就是 `document.createElement('canvas')`；小游戏第一次调用必须返回上屏画布
   * （`wx.createCanvas()` 只有第一次是上屏画布，之后都是离屏），后续返回离屏画布。
   */
  createCanvas(): HTMLCanvasElement;
  /** 加载图片（url 是资产基址拼好的完整路径） */
  loadImage(url: string): Promise<HTMLImageElement>;
  /** Optional native loader for ASTC and native-ASTC KTX2 textures. */
  loadAstcTexture?(url: string): THREE.Texture;
  loadArrayBuffer(url: string): Promise<ArrayBuffer>;
  loadText(url: string): Promise<string>;
  /** Optional host cache warmup without retaining decoded resource data. */
  preloadResource?(url: string): Promise<void>;
  /** 资源是否存在（不传则退化为「试着读一次」） */
  exists?(url: string): Promise<boolean>;
  /** 设备像素比（**不做上限钳制**，调用方各自决定 1.25 / 2 / 3） */
  devicePixelRatio(): number;
  /** UI 文本默认字体族（空字符串 = 由调用方回落到系统字体） */
  fontFamily: string;
  /** 图片是否与当前页面同源（跨域图片不能画进 canvas 图集，会污染导致上传失败） */
  isSameOrigin(source: string): boolean;
  /**
   * 画布 2D 是否真的支持 `font-weight`（`bold`）。
   *
   * 微信小游戏 iOS 的原生 canvas 常直接忽略 weight（尤其配 `sans-serif` 通用族时），
   * 表现为「加粗和常规一模一样」。不填则运行时用 `measureText` 探测，
   * 探测不到差异时由 UGUI 自己做**合成粗体**（同一段再画一次、右移几个像素）。
   */
  supportsFontWeight?: boolean;
  /**
   * 可选：按需加载「重」模块。
   *
   * `hao2d` = 2D 骨骼运行库（84KB）、`gltf` = GLTFLoader（43KB）。浏览器不提供这个钩子，
   * 直接用构建期的动态 import（打进同一个产物）；微信小游戏把它实现成
   * 「下载 libs 分包 + `require`」，这两块就完全不在主包里，用到才加载。
   */
  loadModule?<T = unknown>(id: ThreeExternalModuleId): Promise<T>;
}

/** 可以按需加载的外部模块 */
export type ThreeExternalModuleId = 'hao2d' | 'gltf';

/**
 * 「这段字节对应的资产 URL」注册表（Hao2D 图集页用）。
 *
 * 用 WeakMap 而不是往 TypedArray 上挂属性：调用方（vendored 运行库）
 * 把同一个对象引用交给 `new Blob([bytes])`，这里能查到；
 * 而字节被回收后条目会自动释放，不会泄漏。
 */
const binaryUrls = new WeakMap<object, string>();

export function registerBinaryUrl(bytes: unknown, url: string): void {
  if (bytes && typeof bytes === 'object') binaryUrls.set(bytes as object, url);
}

export function getBinaryUrl(bytes: unknown): string | null {
  if (!bytes || typeof bytes !== 'object') return null;
  return binaryUrls.get(bytes as object) ?? null;
}

function imageMime(url: string): string {
  const extension = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(url)?.[1].toLowerCase();
  return ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon' } as Record<string, string>)[extension ?? ''] ?? 'image/png';
}

async function browserImageUrl(url: string): Promise<{ url: string; revoke: boolean }> {
  if (!offsetResourcesEnabled() || /^(data:|blob:)/i.test(url)) return { url, revoke: false };
  // Ordinary cross-origin images can still be displayed without CORS.
  let response: Response;
  try { response = await fetch(url); } catch { return { url, revoke: false }; }
  if (!response.ok) return { url, revoke: false };
  const bytes = await response.arrayBuffer();
  if (!isOffsetResource(bytes)) return { url, revoke: false };
  return { url: URL.createObjectURL(new Blob([decodeOffsetResource(bytes)], { type: imageMime(url) })), revoke: true };
}

const domPlatform: ThreePlatform = {
  createCanvas: (): HTMLCanvasElement => document.createElement('canvas'),

  loadImage: async (url: string): Promise<HTMLImageElement> => {
    const source = await browserImageUrl(url);
    return new Promise((resolve, reject) => {
      const image = new Image();
      const cleanup = () => { if (source.revoke) URL.revokeObjectURL(source.url); };
      image.onload = () => { cleanup(); resolve(image); };
      image.onerror = () => { cleanup(); reject(new Error(`[HaoTSGame] 图片加载失败: ${url}`)); };
      image.src = source.url;
    });
  },

  loadArrayBuffer: async (url: string): Promise<ArrayBuffer> => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`[HaoTSGame] 资源加载失败 ${response.status}: ${url}`);
    return decodeOffsetResource(await response.arrayBuffer());
  },

  loadText: async (url: string): Promise<string> => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`[HaoTSGame] 资源加载失败 ${response.status}: ${url}`);
    return decodeResourceText(await response.arrayBuffer());
  },

  exists: async (url: string): Promise<boolean> => {
    try {
      const response = await fetch(url, { method: 'HEAD' });
      return response.ok;
    } catch {
      return false;
    }
  },

  devicePixelRatio: (): number => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1),

  fontFamily: DEFAULT_FONT_FAMILY,

  isSameOrigin: (source: string): boolean => {
    if (typeof window === 'undefined') return false;
    try {
      return new URL(source, window.location.href).origin === window.location.origin;
    } catch {
      return false;
    }
  },
};

let activePlatform: ThreePlatform = domPlatform;

/** 当前平台实现 */
export function getThreePlatform(): ThreePlatform {
  return activePlatform;
}

/**
 * 替换平台实现。
 *
 * 微信小游戏必须在**任何渲染代码执行之前**调用（入口第一行副作用模块），
 * 因为 `createThreeEngine` / `CanvasTextMeasurer` 都会在构造期读平台。
 * 传 `null` 恢复浏览器默认实现（测试用）。
 */
export function setThreePlatform(platform: ThreePlatform | null): void {
  activePlatform = platform ?? domPlatform;
}

/** 当前平台默认字体族；空字符串 / undefined 时回落到系统字体 */
export function platformFontFamily(): string {
  const family = activePlatform.fontFamily;
  return family && family.trim() ? family : SYSTEM_FONT_FAMILY;
}

export interface TextureFromUrlOptions {
  /** 归一化到该色彩空间（传 undefined 保持 three 默认 NoColorSpace） */
  colorSpace?: THREE.ColorSpace;
}

function isAstcUrl(url: string): boolean {
  return /\.(astc|ktx2)(?:[?#].*)?$/i.test(url);
}

let astcSupported = false;

/** Set after querying the active graphics context. */
export function setAstcTextureSupport(supported: boolean): void {
  astcSupported = supported;
}

function parseAstc(buffer: ArrayBuffer): { bytes: Uint8Array<ArrayBuffer>; width: number; height: number } {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 16 || bytes[0] !== 0x13 || bytes[1] !== 0xab || bytes[2] !== 0xa1 || bytes[3] !== 0x5c ||
      bytes[4] !== 6 || bytes[5] !== 6 || bytes[6] !== 1 ||
      bytes[13] !== 1 || bytes[14] !== 0 || bytes[15] !== 0) throw new Error('Invalid ASTC texture');
  const width = bytes[7] | (bytes[8] << 8) | (bytes[9] << 16);
  const height = bytes[10] | (bytes[11] << 8) | (bytes[12] << 16);
  const size = Math.ceil(width / 6) * Math.ceil(height / 6) * 16;
  if (!width || !height || width * height > 268435456 || bytes.length !== 16 + size) {
    throw new Error('Invalid ASTC size');
  }
  return { bytes: bytes.subarray(16), width, height };
}

async function loadAstcImage(url: string, options: TextureFromUrlOptions): Promise<THREE.Texture> {
  const platform = getThreePlatform();
  if (platform.loadAstcTexture) {
    const texture = platform.loadAstcTexture(url);
    if (options.colorSpace !== undefined) texture.colorSpace = options.colorSpace;
    return texture;
  }
  const { bytes, width, height } = parseAstc(await platform.loadArrayBuffer(url));
  let texture: THREE.Texture;
  if (astcSupported) {
    texture = new THREE.CompressedTexture(
      [{ data: bytes, width, height }], width, height, THREE.RGBA_ASTC_6x6_Format,
    );
  } else {
    const rgba = await decodeAstcRgba(bytes, width, height, options.colorSpace === THREE.SRGBColorSpace);
    const dataTexture = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat);
    dataTexture.minFilter = THREE.LinearFilter;
    dataTexture.magFilter = THREE.LinearFilter;
    texture = dataTexture;
  }
  texture.userData.haotsAstc = true;
  if (options.colorSpace !== undefined) texture.colorSpace = options.colorSpace;
  texture.needsUpdate = true;
  return texture;
}

async function loadImageTexture(url: string, options: TextureFromUrlOptions): Promise<THREE.Texture> {
  if (/\.ktx2(?:[?#].*)?$/i.test(url) && getThreePlatform().loadAstcTexture) {
    const texture = getThreePlatform().loadAstcTexture!(url);
    if (options.colorSpace !== undefined) texture.colorSpace = options.colorSpace;
    return texture;
  }
  const variant = astcUrlForImage(url);
  if (variant) {
    try {
      return await loadAstcImage(variant, options);
    } catch (error) {
      // Older exports may contain only PNG. Explicit ASTC paths must report errors.
      if (isAstcUrl(url)) throw error;
    }
  }
  const image = await getThreePlatform().loadImage(url);
  const texture = new THREE.Texture(image);
  if (options.colorSpace !== undefined) texture.colorSpace = options.colorSpace;
  texture.needsUpdate = true;
  return texture;
}

const domImageUrls = new Map<string, Promise<string>>();

/** Produce a browser image URL for DOM UI, which cannot display ASTC directly. */
export function loadDomImageUrl(url: string): Promise<string> {
  const variant = astcUrlForImage(url);
  if (!variant) {
    if (activePlatform !== domPlatform || !offsetResourcesEnabled()) return Promise.resolve(url);
    let pending = domImageUrls.get(url);
    if (!pending) {
      // DOM elements can reuse the object URL for their lifetime.
      pending = browserImageUrl(url).then(source => source.url).catch(error => {
        domImageUrls.delete(url);
        throw error;
      });
      domImageUrls.set(url, pending);
    }
    return pending;
  }
  let pending = domImageUrls.get(variant);
  if (!pending) {
    pending = (async () => {
      const { bytes, width, height } = parseAstc(await getThreePlatform().loadArrayBuffer(variant));
      const rgba = await decodeAstcRgba(bytes, width, height, true);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas 2D is unavailable');
      const image = context.createImageData(width, height);
      const stride = width * 4;
      for (let y = 0; y < height; y++) {
        image.data.set(rgba.subarray((height - 1 - y) * stride, (height - y) * stride), y * stride);
      }
      context.putImageData(image, 0, 0);
      return canvas.toDataURL('image/png');
    })().catch(async (error) => {
      domImageUrls.delete(variant);
      if (isAstcUrl(url)) throw error;
      if (activePlatform === domPlatform) return (await browserImageUrl(url)).url;
      return url;
    });
    domImageUrls.set(variant, pending);
  }
  return pending;
}

/**
 * 同步返回纹理、图片异步填充。
 *
 * 对齐 `TextureLoader.load()` 的语义：调用方立刻拿到 `THREE.Texture` 并挂到材质上，
 * 图片到达后 `needsUpdate = true` 触发一次上传。**替换 TextureLoader 的原因**：
 * three 的 `ImageLoader` 依赖 `document.createElementNS('http://www.w3.org/1999/xhtml', 'img')`，
 * 小游戏里没有 `document`。
 */
export function createTextureFromUrl(url: string, options: TextureFromUrlOptions = {}): THREE.Texture {
  const platform = getThreePlatform();
  const variant = astcUrlForImage(url) ?? (isAstcUrl(url) ? url : null);
  if (platform.loadAstcTexture && variant) {
    try {
      const texture = platform.loadAstcTexture(variant);
      if (options.colorSpace !== undefined) texture.colorSpace = options.colorSpace;
      return texture;
    } catch {
      // The asynchronous loader handles errors and older PNG exports.
    }
  }
  const texture = new THREE.Texture();
  if (options.colorSpace !== undefined) texture.colorSpace = options.colorSpace;
  const load = loadImageTexture(url, options).then((loaded) => {
    if ((loaded as THREE.DataTexture).isDataTexture) {
      Object.assign(texture, {
        isDataTexture: true, image: loaded.image, format: loaded.format, type: loaded.type,
        flipY: false, generateMipmaps: false, minFilter: loaded.minFilter, magFilter: loaded.magFilter,
      });
      texture.userData.haotsAstc = true;
    } else if ((loaded as THREE.CompressedTexture).isCompressedTexture) {
      const compressed = loaded as THREE.CompressedTexture;
      Object.assign(texture, {
        isCompressedTexture: true, image: compressed.image, mipmaps: compressed.mipmaps,
        format: compressed.format, type: compressed.type, flipY: false, generateMipmaps: false,
      });
      texture.userData.haotsAstc = true;
    } else {
      texture.image = loaded.image;
    }
    texture.needsUpdate = true;
  }).catch((error) => console.warn(`[HaoTSGame] 贴图加载失败: ${url}`, error));
  trackRenderAsset(load);
  return texture;
}

/** 等图片就绪再返回纹理（`TextureLoader.loadAsync()` 的替代） */
export async function loadTextureFromUrl(url: string, options: TextureFromUrlOptions = {}): Promise<THREE.Texture> {
  const load = loadImageTexture(url, options);
  // 调用方仍然拿到原始 Promise（失败要抛）；这里只登记一个不会 rejection 的副本用于就绪等待
  trackRenderAsset(load.catch(() => undefined));
  return load;
}
