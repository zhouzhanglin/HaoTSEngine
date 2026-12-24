import { normalizeOS, setRuntimePlatform, setHttpTransport, setGameFileStorage } from '@haots/core';
import { weixinHttp } from './http';
import { weixinFiles } from './files';
import { installWxGameBridge } from './bridge';
import * as THREE from 'three';
import {
  SYSTEM_FONT_FAMILY,
  setThreePlatform,
  type ThreeExternalModuleId,
  type ThreePlatform,
} from '@haots/backend-three/platform';
import { setRemoteBaseOverride } from '@haots/backend-three/remote';
import { decodeOffsetResource, decodeResourceText, isOffsetResource, offsetResourcesEnabled } from '@haots/backend-three/resource-offset';
import { getWeixinRuntimeConfig, setWeixinRuntimeConfig } from './config';
import { loadSubpackage } from './wasm';
import { installWebGlobals } from './web-globals';
import { getWx, hasWx, isRemoteUrl, runtimeRequire, toPackagePath } from './wx';

/** 缓存的设备像素比（原生桥调用结果） */
let cachedDevicePixelRatio: number | null = null;

/**
 * 微信小游戏平台实现。
 *
 * 与浏览器平台（`backend-three/src/platform.ts`）一一对应，只是把
 * `document` / `Image` / `fetch` 换成 `wx` 的同名能力：
 *
 * | 动作 | 浏览器 | 微信小游戏 |
 * | --- | --- | --- |
 * | 离屏画布 | `document.createElement('canvas')` | 首次 `wx.createCanvas()`（上屏）→ 之后 `wx.createOffscreenCanvas({type:'2d'})` |
 * | 图片 | `new Image()` | `wx.createImage()` |
 * | 二进制 / 文本 | `fetch` | `wx.getFileSystemManager().readFile` / `wx.downloadFile` |
 * | 像素比 | `window.devicePixelRatio` | `wx.getWindowInfo().pixelRatio` |
 * | 字体 | 项目 OTF（HaoTS Sans） | **系统字体**（不打包 16MB 字体） |
 */

/** 平台默认资产基址：代码包内的 `assets/`（构建脚本会镜像到这里或改成 CDN 地址） */
export const WEIXIN_ASSET_BASE = 'assets';

interface WeixinPlatformOptions {
  /** 资产基址，默认 `assets`（代码包内相对路径）或 CDN 绝对地址 */
  assetBase?: string;
}

let screenCanvas: HTMLCanvasElement | null = null;

/**
 * 资产分包就绪 Promise。
 *
 * 为什么必须由平台兜住：游戏在 `createGame()` 里就会建实体、挂 `Hao2dAnimation`，
 * 那时 `engine.boot()` 还没跑（分包也没开始下载）。如果读文件不先等分包，
 * Hao2D 的 `*_ske.json` / 图集页会读不到 —— 表现正是「骨架能画出来、贴图全丢」。
 * 这里所有 IO 都先 await 它，调用顺序就不再重要。
 */
let assetSubpackageReady: Promise<void> | null = null;
let assetSubpackageProgress = 0;
const assetProgressListeners = new Set<(progress: number) => void>();

function reportAssetProgress(progress: number): void {
  const next = Math.max(assetSubpackageProgress, Math.max(0, Math.min(1, progress)));
  if (next === assetSubpackageProgress && progress !== 1) return;
  assetSubpackageProgress = next;
  for (const listener of assetProgressListeners) {
    try {
      listener(next);
    } catch {
      // 进度回调异常不能影响下载
    }
  }
}

/**
 * 订阅资产分包下载进度（0~1）。注册即回调当前进度，返回退订函数。
 *
 * loading 屏用它推进进度条；一定要在引擎 dispose 时退订，避免重复启动后回调堆积。
 */
export function onAssetProgress(listener: (progress: number) => void): () => void {
  assetProgressListeners.add(listener);
  if (assetSubpackageProgress > 0) listener(assetSubpackageProgress);
  return () => assetProgressListeners.delete(listener);
}

/**
 * 启动（或复用）资产分包下载；`installWeixinPlatform()` 会立刻触发一次。
 *
 * @param onProgress 下载进度 0~1（一次性订阅）；需要退订请用 {@link onAssetProgress}
 */
export function ensureAssetSubpackage(onProgress?: (progress: number) => void): Promise<void> {
  if (onProgress) {
    assetProgressListeners.add(onProgress);
    if (assetSubpackageProgress > 0) onProgress(assetSubpackageProgress);
  }

  if (!assetSubpackageReady) {
    const name = getWeixinRuntimeConfig().assetSubpackage;
    if (!name) {
      // 资源在主包 / CDN：没有可下载的东西，直接算完成
      reportAssetProgress(1);
      assetSubpackageReady = Promise.resolve();
    } else {
      assetSubpackageReady = loadSubpackage(name, reportAssetProgress)
        .then(() => reportAssetProgress(1))
        .catch((error) => {
          // 不 reject：后面真正读文件时会给出更具体的错误，这里只是提前告警
          console.warn(`[HaoTSGame] 资产分包 ${name} 预下载失败`, error);
        });
    }
  }
  return assetSubpackageReady;
}

/**
 * 上屏画布（**只创建一次**）。
 *
 * 小游戏的第一次 `wx.createCanvas()` 返回唯一上屏画布，再次调用得到的是离屏画布。
 * three 的 `WebGLRenderer` 必须拿到它，所以这里缓存并且只暴露给引擎构造。
 */
export function getScreenCanvas(): HTMLCanvasElement {
  if (!screenCanvas) {
    screenCanvas = getWx().createCanvas() as unknown as HTMLCanvasElement;
  }
  return screenCanvas;
}

/** 创建离屏 2D 画布（文本光栅化 / UI 图集 / 九宫格预渲染） */
function createOffscreen2dCanvas(): HTMLCanvasElement {
  const wx = getWx();
  if (typeof wx.createOffscreenCanvas === 'function') {
    return wx.createOffscreenCanvas({ type: '2d', width: 1, height: 1 }) as unknown as HTMLCanvasElement;
  }
  // 老基础库没有 createOffscreenCanvas：只能退回 wx.createCanvas()（此时已是离屏画布）
  return wx.createCanvas() as unknown as HTMLCanvasElement;
}

/**
 * 本地路径归一化。
 *
 * 包内相对路径（`assets/foo.json`）要去掉开头的 `./` 或 `/`；
 * 但 `downloadFile` 给的临时路径可能是 `wxfile://tmp_xxx` 甚至是绝对路径 `/var/...`，
 * 这些**绝对不能**被当成包内路径改写，否则 CDN 模式下读文件会失败。
 */
function resolveLocalPath(filePath: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(filePath) || filePath.startsWith('/')) return filePath;
  return toPackagePath(filePath);
}

async function readLocalFile(filePath: string, encoding?: string): Promise<any> {
  await ensureAssetSubpackage();
  const wx = getWx();
  const fs = wx.getFileSystemManager?.();
  if (!fs) throw new Error('[HaoTSGame] 当前运行时没有 getFileSystemManager');
  return new Promise((resolve, reject) => {
    fs.readFile({
      filePath: resolveLocalPath(filePath),
      ...(encoding ? { encoding } : {}),
      success: (result) => resolve(result.data),
      fail: (error) => reject(new Error(`[HaoTSGame] 读取包内文件失败 ${filePath}: ${error?.errMsg ?? error}`)),
    });
  });
}

/**
 * 进程内缓存 + 并发去重。
 *
 * CDN 模式下每次贴图都发一次请求会很浪费（同一张图常被多个实体用），
 * 这里按 URL 记 Promise：并发调用共用一次下载，失败不缓存（允许重试）。
 * 只在本次会话内有效，不做持久化（避免版本缓存不一致）。
 */
const promiseCache = new Map<string, Promise<unknown>>();

function memo<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = promiseCache.get(key);
  if (hit) return hit as Promise<T>;
  const pending: Promise<T> = load().catch((error) => {
    if (promiseCache.get(key) === pending) promiseCache.delete(key);
    throw error;
  });
  promiseCache.set(key, pending);
  return pending;
}

// Share concurrent loads without retaining decoded data after completion.
function memoInFlight<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = promiseCache.get(key);
  if (hit) return hit as Promise<T>;
  const pending: Promise<T> = load().finally(() => {
    if (promiseCache.get(key) === pending) promiseCache.delete(key);
  });
  promiseCache.set(key, pending);
  return pending;
}

/** 清掉进程内缓存（同一 URL 的资源更新后想立刻生效时用） */
const resourceTempFiles = new Set<string>();
let resourceTempSequence = 0;
let resourceCacheGeneration = 0;
let resourceTempDirectoryChecked = false;

export function clearAssetCache(): void {
  resourceCacheGeneration++;
  promiseCache.clear();
  const fs = getWx().getFileSystemManager?.();
  for (const file of resourceTempFiles) {
    try { fs?.unlinkSync?.(file); } catch { /* Already removed by the host. */ }
  }
  resourceTempFiles.clear();
}

function downloadToFile(url: string): Promise<string> {
  const wx = getWx();
  const downloadFile = wx.downloadFile;
  if (typeof downloadFile !== 'function') {
    return Promise.reject(new Error(`[HaoTSGame] 当前运行时没有 downloadFile，无法加载远程资源 ${url}`));
  }
  return new Promise((resolve, reject) => {
    downloadFile({
      url,
      success: (result) => {
        if (result.statusCode !== 200) {
          reject(new Error(`[HaoTSGame] 资源下载失败 ${result.statusCode}: ${url}`));
          return;
        }
        resolve(result.tempFilePath);
      },
      fail: (error) => reject(new Error(`[HaoTSGame] 资源下载失败 ${url}: ${error?.errMsg ?? error}`)),
    });
  });
}

// Keep the host's downloaded path, so large decoded buffers can be collected.
function resourcePath(url: string): Promise<string> {
  return isRemoteUrl(url) ? memo(`download:${url}`, () => downloadToFile(url)) : Promise.resolve(url);
}

async function readResourceFile(url: string): Promise<{ file: string; bytes: ArrayBuffer }> {
  const remote = isRemoteUrl(url);
  const file = await resourcePath(url);
  try {
    return { file, bytes: await readLocalFile(file) as ArrayBuffer };
  } catch (error) {
    if (remote) promiseCache.delete(`download:${url}`);
    throw error;
  }
}

async function readResourceBytes(url: string): Promise<ArrayBuffer> {
  return (await readResourceFile(url)).bytes;
}

/**
 * Resolve encrypted resources to a WeChat-readable path only for APIs that
 * require src (Image and InnerAudioContext). ASTC and binary/text consumers
 * use loadArrayBuffer/loadText and remain in memory.
 */
export function loadWeixinResourceFile(url: string): Promise<string> {
  if (!offsetResourcesEnabled() || /^(data:|blob:)/i.test(url)) return Promise.resolve(url);
  const generation = resourceCacheGeneration;
  return memo(`resource-file:${url}`, async () => {
    const { file, bytes } = await readResourceFile(url);
    if (!isOffsetResource(bytes)) return file;
    const fs = getWx().getFileSystemManager?.();
    const directory = getWx().env?.USER_DATA_PATH;
    if ((!fs?.writeFile && !fs?.writeFileSync) || !directory) throw new Error('[HaoTSGame] 无法写入解码资源临时文件');
    if (!resourceTempDirectoryChecked) {
      resourceTempDirectoryChecked = true;
      // Remove files left by a previous process after an abrupt shutdown.
      try {
        for (const name of fs.readdirSync?.(directory) ?? []) {
          if (/^haots-resource-\d+-\d+\.[a-z0-9]+$/i.test(name)) {
            try { fs.unlinkSync?.(`${directory}/${name}`); } catch { /* Already removed. */ }
          }
        }
      } catch { /* Directory listing may be unavailable on older hosts. */ }
    }
    const extension = /\.([a-z0-9]{1,12})(?:[?#].*)?$/i.exec(url)?.[1] ?? 'bin';
    const target = `${directory}/haots-resource-${Date.now()}-${resourceTempSequence++}.${extension}`;
    const decoded = decodeOffsetResource(bytes);
    if (fs.writeFile) {
      await new Promise<void>((resolve, reject) => {
        fs.writeFile!({ filePath: target, data: decoded, success: resolve,
          fail: error => reject(new Error(`[HaoTSGame] 写入资源失败 ${url}: ${error?.errMsg ?? error}`)) });
      });
    } else {
      fs.writeFileSync!(target, decoded);
    }
    if (generation !== resourceCacheGeneration) {
      try { fs.unlinkSync?.(target); } catch { /* Already removed. */ }
      throw new Error('[HaoTSGame] 资源缓存已清理');
    }
    resourceTempFiles.add(target);
    return target;
  });
}

function createWeixinPlatform(): ThreePlatform {
  return {
    createCanvas: createOffscreen2dCanvas,

    loadImage: (url: string): Promise<HTMLImageElement> =>
      memoInFlight(`image:${url}`, async () => {
        // 包内图片同样要等资产分包下载完（Hao2D 视图可能在 boot() 之前就创建）
        if (!isRemoteUrl(url)) await ensureAssetSubpackage();
        const source = await loadWeixinResourceFile(url);
        return new Promise<HTMLImageElement>((resolve, reject) => {
          const image = getWx().createImage();
          image.onload = () => resolve(image as unknown as HTMLImageElement);
          image.onerror = () =>
            reject(new Error(`[HaoTSGame] 图片加载失败: ${url}（CDN 模式检查资源域名与路径）`));
          image.src = source;
        });
      }),

    loadArrayBuffer: async (url: string): Promise<ArrayBuffer> => {
      return decodeOffsetResource(await readResourceBytes(url));
    },

    // In encrypted exports, prefetch the file only. Decode when the resource is used.
    ...(offsetResourcesEnabled() ? {
      preloadResource: async (url: string): Promise<void> => {
        if (isRemoteUrl(url)) await resourcePath(url);
        else await readLocalFile(url);
      },
    } : {}),

    loadText: (url: string): Promise<string> => {
      if (offsetResourcesEnabled()) {
        return memoInFlight(`text:${url}`, async () => decodeResourceText(await readResourceBytes(url)));
      }
      if (!isRemoteUrl(url)) return readLocalFile(url, 'utf8') as Promise<string>;
      return memo(`text:${url}`, async () => {
        // 远程 JSON / 文本走 wx.request（需配置 request 合法域名；downloadFile 多一次 IO）
        const request = getWx().request;
        if (typeof request !== 'function') {
          return (await readLocalFile(await downloadToFile(url), 'utf8')) as string;
        }
        return new Promise<string>((resolve, reject) => {
          request({
            url,
            method: 'GET',
            success: (result) => {
              if (result.statusCode !== 200) {
                reject(new Error(`[HaoTSGame] 资源请求失败 ${result.statusCode}: ${url}`));
                return;
              }
              resolve(typeof result.data === 'string' ? result.data : JSON.stringify(result.data));
            },
            fail: (error) => reject(new Error(`[HaoTSGame] 资源请求失败 ${url}: ${error?.errMsg ?? error}`)),
          });
        });
      });
    },

    exists: async (url: string): Promise<boolean> => {
      if (isRemoteUrl(url)) return true;
      const fs = getWx().getFileSystemManager?.();
      const access = fs?.access;
      if (access) {
        return new Promise((resolve) => {
          access({ path: toPackagePath(url), success: () => resolve(true), fail: () => resolve(false) });
        });
      }
      try {
        await readLocalFile(url);
        return true;
      } catch {
        return false;
      }
    },

    // 缓存：`wx.getWindowInfo()` 是原生桥调用，输入系统每帧都会读 dpr，不能每次走桥
    devicePixelRatio: (): number => {
      if (cachedDevicePixelRatio !== null) return cachedDevicePixelRatio;
      const wx = getWx();
      const info = wx.getWindowInfo?.() ?? wx.getSystemInfoSync?.();
      const dpr = info?.pixelRatio ?? 1;
      cachedDevicePixelRatio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
      return cachedDevicePixelRatio;
    },

    // 微信端不加载项目字体（两个 NotoSansSC 合计约 16MB，超主包上限），用系统字体
    fontFamily: SYSTEM_FONT_FAMILY,

    // 小游戏里包内图片与 CDN 图片都不会污染 canvas（没有跨域概念），一律允许进图集
    isSameOrigin: (): boolean => true,

    // 粗体策略：auto 交给 UGUI 探测；native / synthetic 直接指定，便于个别机型兜底
    supportsFontWeight:
      getWeixinRuntimeConfig().fontWeight === 'native'
        ? true
        : getWeixinRuntimeConfig().fontWeight === 'synthetic'
          ? false
          : undefined,

    // Hao2D 运行库（84KB）与 GLTFLoader（43KB）放在 libs 分包，用到才下载 + require。
    // 这两个库都从全局 THREE 取引擎实例（install 时挂上），因此不会出现第二份 three。
    loadModule: async <T>(id: ThreeExternalModuleId): Promise<T> => {
      const name = getWeixinRuntimeConfig().libsSubpackage ?? 'libs';
      await loadSubpackage(name);
      const entry = id === 'hao2d' ? 'libs/hao2d.js' : 'libs/gltf.js';
      const module = runtimeRequire(entry);
      if (!module) throw new Error(`[HaoTSGame] libs 分包缺少 ${entry}（重新跑 npm run build:weixin）`);
      return module as T;
    },
  };
}

/**
 * 安装微信平台实现。
 *
 * **必须在其它一切之前调用**（游戏入口 `src/weixin/main.ts` 的第一行）：
 * 引擎构造期就会读平台（创建上屏画布、像素比、字体族）。
 *
 * @param options.assetBase 资产基址；默认代码包内的 `assets/`。
 *   资源超限改走 CDN 时，构建脚本会把这里写成 CDN 地址。
 */
/**
 * 运行时可调项：改了立刻生效（启动时同步读 `config.json`）。
 *
 * 结构性项（assetBase / 各分包名）**不在这里** —— 它们必须和构建产物一致，
 * 改了会造成「声明了分包但没下载」「资源地址指向 CDN 但包里还有分包」这类问题。
 */
const RUNTIME_TUNABLE_KEYS = [
  'retina',
  'pixelRatio',
  'antialias',
  'shadows',
  'fontWeight',
  'loading',
  'holdLoading',
  'holdLoadingTimeoutMs',
  'renderTextureCompat',
  'remoteBase',
] as const;

/**
 * 读包内 `config.json`（同步、极小）。
 *
 * 为什么要运行时再读一次：`retina` 之类的调参项是在**构建**时注入 `game.js` 顶部的，
 * 用户改了 `weixin/config.json` 却忘了重新构建，就会误以为「改了没效果」。
 * 运行时读一次即可让这些项**改完重新编译就生效**（不需要 build:weixin）。
 */
function readRuntimeConfigFile(): Partial<Record<string, unknown>> {
  const fs = getWx().getFileSystemManager?.();
  const readFileSync = fs?.readFileSync;
  if (typeof readFileSync !== 'function') return {};
  // 代码包内文件用相对路径；个别基础库对 "./" 前缀更稳定，两种都试
  let text = '';
  for (const filePath of ['config.json', './config.json']) {
    try {
      const value = readFileSync(filePath, 'utf8');
      if (typeof value === 'string' && value.length > 0) {
        text = value;
        break;
      }
    } catch {
      // 换下一个路径
    }
  }
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const picked: Record<string, unknown> = {};
    for (const key of RUNTIME_TUNABLE_KEYS) {
      if (parsed[key] !== undefined) picked[key] = parsed[key];
    }
    return picked;
  } catch (error) {
    console.warn(`[HaoTSGame] config.json 解析失败，继续用构建注入的配置：${(error as Error).message}`);
    return {};
  }
}

let platformDetected = false;

export function installWeixinPlatform(options: WeixinPlatformOptions = {}): void {
  if (!hasWx()) {
    throw new Error('[HaoTSGame] installWeixinPlatform() 只能在微信小游戏里调用（找不到 wx）');
  }
  if (!platformDetected) {
    const info = getWx().getSystemInfoSync?.();
    setRuntimePlatform({ runtime: 'weixin', os: normalizeOS(info?.platform) });
    setHttpTransport(weixinHttp);
    setGameFileStorage(weixinFiles);
    installWxGameBridge();
    platformDetected = true;
  }
  // 先把 config.json 里的可调项合进来（覆盖构建注入值），再决定资产基址等结构项
  setWeixinRuntimeConfig(readRuntimeConfigFile());

  const globalRef = globalThis as { __HAOTS_ASSET_BASE__?: string; THREE?: unknown };
  // 远程资源 CDN 基址：**只**来自 config.json 的 remoteBase（构建不往 game.js 里写死），
  // 在这里应用是因为游戏可能在 boot() 之前就播音频 / 建 Hao2D 视图
  setRemoteBaseOverride(getWeixinRuntimeConfig().remoteBase);

  const configured = options.assetBase ?? getWeixinRuntimeConfig().assetBase;
  if (configured) globalRef.__HAOTS_ASSET_BASE__ = configured;
  else if (!globalRef.__HAOTS_ASSET_BASE__) globalRef.__HAOTS_ASSET_BASE__ = WEIXIN_ASSET_BASE;

  // Hao2D 运行库等第三方代码会直接读全局 Image / Blob / URL，先补齐
  installWebGlobals();

  // libs 分包里的按需模块从全局取 three（避免 second copy + instanceof 失效）
  globalRef.THREE = globalRef.THREE ?? THREE;

  const config = getWeixinRuntimeConfig();
  console.info(
    `[HaoTSGame] 运行配置：retina=${config.retina ? 'on' : 'off'}` +
      `${config.pixelRatio ? `，pixelRatio=${config.pixelRatio}` : ''}` +
      `，antialias=${config.antialias === undefined ? '默认(on)' : config.antialias ? 'on' : 'off'}` +
      `，shadows=${config.shadows === undefined ? '默认(on)' : config.shadows ? 'on' : 'off'}` +
      `，fontWeight=${config.fontWeight ?? 'auto'}` +
      `，assets=${config.assetBase ?? WEIXIN_ASSET_BASE}` +
      `，loading=${config.loading === false ? 'off' : 'on'}` +
      `，holdLoading=${config.holdLoading ? 'on' : 'off'}`,
  );

  // 预热上屏画布：保证第一次 wx.createCanvas() 一定是我们拿到的这一张
  getScreenCanvas();
  setThreePlatform(createWeixinPlatform());

  // 立刻开始下载资产分包：游戏可能在 boot() 之前就读包内文件（建实体 → 挂 Hao2D）
  void ensureAssetSubpackage();
}
