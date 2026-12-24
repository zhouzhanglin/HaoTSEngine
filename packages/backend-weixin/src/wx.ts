/**
 * 微信小游戏运行时（`wx`）的最小类型与访问工具。
 *
 * 刻意不引入 `minigame-api-typings` 的全局声明：根 tsconfig 带 DOM lib，
 * 两套全局命名空间混在一起容易出现重复声明。这里只声明实际用到的成员，
 * 开发者写游戏代码时仍可在 IDE 里装官方 typings 获得完整提示。
 */

export interface WxTouchPoint {
  identifier: number;
  clientX: number;
  clientY: number;
}

export interface WxTouchEvent {
  touches?: WxTouchPoint[];
  changedTouches?: WxTouchPoint[];
}

export interface WxCanvasLike {
  width: number;
  height: number;
  getContext(type: string, options?: Record<string, unknown>): any;
}

export interface WxImageLike {
  width: number;
  height: number;
  src: string;
  onload: (() => void) | null;
  onerror: ((error?: unknown) => void) | null;
}

export interface WxInnerAudioLike {
  src: string;
  loop: boolean;
  volume: number;
  playbackRate?: number;
  autoplay?: boolean;
  play(): void;
  stop(): void;
  pause(): void;
  destroy(): void;
  onEnded(callback: () => void): void;
  onError?(callback: (error: { errMsg?: string }) => void): void;
}

export interface WxFileSystemManagerLike {
  readFile(options: {
    filePath: string;
    encoding?: string;
    success?: (result: { data: any }) => void;
    fail?: (error: { errMsg?: string }) => void;
  }): void;
  access?(options: { path: string; success?: () => void; fail?: (error?: unknown) => void }): void;
  writeFile?(options: {
    filePath: string;
    data: ArrayBuffer;
    success?: () => void;
    fail?: (error: { errMsg?: string }) => void;
  }): void;
  readdirSync?(directory: string): string[];
  /** Hao2D 图集页走「字节 → 临时文件 → createImage」时用（同步，createObjectURL 必须同步返回） */
  writeFileSync?(filePath: string, data: string | ArrayBuffer, encoding?: string): void;
  unlinkSync?(filePath: string): void;
  /** 同步读包内小文件（启动时读 config.json，改配置不用重新构建） */
  readFileSync?(filePath: string, encoding?: string): string | ArrayBuffer;
}

export interface WxWindowInfo {
  windowWidth?: number;
  windowHeight?: number;
  pixelRatio?: number;
  screenWidth?: number;
  screenHeight?: number;
}

export interface WxApi {
  createCanvas(): WxCanvasLike;
  createOffscreenCanvas?(options: { type: '2d' | 'webgl' | 'webgl2'; width?: number; height?: number }): WxCanvasLike;
  createImage(): WxImageLike;
  createInnerAudioContext(): WxInnerAudioLike;
  getFileSystemManager?(): WxFileSystemManagerLike;
  downloadFile?(options: {
    url: string;
    success?: (result: { statusCode: number; tempFilePath: string }) => void;
    fail?: (error: { errMsg?: string }) => void;
  }): void;
  request?(options: {
    url: string;
    method?: string;
    dataType?: string;
    responseType?: 'text' | 'arraybuffer';
    header?: Record<string, string>;
    data?: string | ArrayBuffer;
    timeout?: number;
    success?: (result: { statusCode: number; data: any; header?: Record<string, string> }) => void;
    fail?: (error: { errMsg?: string }) => void;
  }): { abort(): void };
  getWindowInfo?(): WxWindowInfo;
  getSystemInfoSync?(): WxWindowInfo & { sdkVersion?: string; platform?: string };
  getStorageSync(key: string): any;
  setStorageSync(key: string, value: any): void;
  removeStorageSync(key: string): void;
  getStorageInfoSync?(): { keys: string[] };
  onTouchStart?(callback: (event: WxTouchEvent) => void): void;
  onTouchMove?(callback: (event: WxTouchEvent) => void): void;
  onTouchEnd?(callback: (event: WxTouchEvent) => void): void;
  onTouchCancel?(callback: (event: WxTouchEvent) => void): void;
  offTouchStart?(callback: (event: WxTouchEvent) => void): void;
  offTouchMove?(callback: (event: WxTouchEvent) => void): void;
  offTouchEnd?(callback: (event: WxTouchEvent) => void): void;
  offTouchCancel?(callback: (event: WxTouchEvent) => void): void;
  onWindowResize?(callback: (result: { size?: { windowWidth: number; windowHeight: number } }) => void): void;
  offWindowResize?(callback: (result: { size?: { windowWidth: number; windowHeight: number } }) => void): void;
  onHide?(callback: () => void): void;
  offHide?(callback: () => void): void;
  onShow?(callback: () => void): void;
  offShow?(callback: () => void): void;
  showKeyboard?(options: {
    defaultValue?: string;
    maxLength?: number;
    multiple?: boolean;
    confirmHold?: boolean;
    confirmType?: 'done' | 'next' | 'search' | 'go' | 'send';
    success?: () => void;
    fail?: (error: { errMsg?: string }) => void;
  }): void;
  hideKeyboard?(): void;
  onKeyboardInput?(callback: (result: { value: string }) => void): void;
  offKeyboardInput?(callback: (result: { value: string }) => void): void;
  onKeyboardConfirm?(callback: (result: { value: string }) => void): void;
  offKeyboardConfirm?(callback: (result: { value: string }) => void): void;
  onKeyboardComplete?(callback: (result: { value: string }) => void): void;
  offKeyboardComplete?(callback: (result: { value: string }) => void): void;
  loadSubpackage?(options: {
    name: string;
    success?: () => void;
    fail?: (error: { errMsg?: string }) => void;
  }): { onProgressUpdate?: (callback: (result: { progress: number }) => void) => void } | undefined;
  WXWebAssembly?: unknown;
  env?: { USER_DATA_PATH?: string };
}

const globalRef = globalThis as {
  wx?: WxApi;
  GameGlobal?: { wx?: WxApi };
  require?: (path: string) => unknown;
};

/** 微信运行时；不在小游戏里时抛错（错误信息直接可操作） */
export function getWx(): WxApi {
  const wx = globalRef.wx ?? globalRef.GameGlobal?.wx;
  if (!wx) {
    throw new Error('[HaoTSGame] 找不到 wx 运行时：微信小游戏入口必须先调用 installWeixinPlatform()');
  }
  return wx;
}

export function hasWx(): boolean {
  return Boolean(globalRef.wx ?? globalRef.GameGlobal?.wx);
}

/**
 * 模块作用域里的 `require`。
 *
 * 小游戏的 `require` 是**模块包装器传进来的局部变量**，通常不在 `globalThis` 上；
 * 这里直接用裸标识符引用，打包进 IIFE 后依然指向宿主 wrapper 的 `require`
 * （`build-weixin.mjs` 还会在 `game.js` 顶部把它挂到全局，双保险）。
 * 在 Node ESM / 浏览器里 `require` 不存在，`typeof` 判断是安全的。
 */
declare const require: ((path: string) => unknown) | undefined;
const moduleRequire: ((path: string) => unknown) | undefined =
  typeof require === 'function' ? require : undefined;

/** 运行时 `require`（分包里的 JS 只能这样加载）；取不到时给可操作的错误 */
export function runtimeRequire(path: string): any {
  const candidates: Array<((p: string) => unknown) | undefined> = [
    moduleRequire,
    globalRef.require,
    (globalRef.GameGlobal as { require?: (p: string) => unknown } | undefined)?.require,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'function') return candidate(path);
  }
  throw new Error(
    `[HaoTSGame] 运行时没有 require，无法加载 ${path}。` +
      '微信小游戏需要在 game.js 模块作用域内 require 分包文件。',
  );
}

/** 资产地址是否指向网络（CDN）；其余按代码包内相对路径处理 */
export function isRemoteUrl(url: string): boolean {
  return /^(https?:)?\/\//i.test(url);
}

/** `assets/foo.png` → `assets/foo.png`（去掉开头的 `/` 与 `./`） */
export function toPackagePath(url: string): string {
  return url.replace(/^\.?\//, '');
}
