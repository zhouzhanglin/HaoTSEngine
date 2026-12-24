import { normalizeOS, setRuntimePlatform, setHttpTransport, setGameFileStorage } from '@haots/core';
import {
  DEFAULT_FONT_FAMILY,
  setThreePlatform,
  type ThreeExternalModuleId,
  type ThreePlatform,
} from '@haots/backend-three/platform';

import type { NativeAppPaths, NativeDirEntry, NativeFileStat } from './fs';
import type {
  AbortablePromise,
  NativeDownloadOptions,
  NativeDownloadResult,
  NativeHttpRequestOptions,
  NativeHttpResponse,
} from './http';

export interface NativeHostApi {
  readonly persistentDataPath?: string;
  readonly dataPath?: string;
  readonly temporaryCachePath?: string;
  readonly streamingAssetsPath?: string;
  getPlatform?(): string;
  gc?(): void;
  createCanvas(width?: number, height?: number): HTMLCanvasElement;
  loadAstcTexture(url: string): ReturnType<NonNullable<ThreePlatform['loadAstcTexture']>>;
  readText(path: string): string | null;
  readBytes(path: string): ArrayBuffer | null;
  fileExists(path: string): boolean;
  decodeImage(pathOrBytes: string | ArrayBuffer | ArrayBufferView): HTMLImageElement | null;
  parseGltf(buffer: ArrayBuffer, baseDir?: string): { scene: unknown; animations: unknown[] };
  parseRgbe(buffer: ArrayBuffer): unknown;
  getWindowMetrics(): { width: number; height: number; pixelRatio: number; drawableWidth?: number; drawableHeight?: number };
  getSafeArea(): {
    x: number; y: number; width: number; height: number;
    top: number; right: number; bottom: number; left: number;
  };
  drainInputEvents(): Array<{
    kind: number;
    code?: string;
    text?: string;
    pointerId: number;
    button: number;
    x: number;
    y: number;
    wheelY: number;
    isTouch: boolean;
    repeat?: boolean;
  }>;
  beginTextInput(): void;
  endTextInput(): void;
  audioPlay(path: string, loop: boolean, volume: number, rate: number): number;
  audioStop(handle: number): void;
  audioStopAll(): void;
  audioSetMasterVolume(volume: number): void;
  storageGet(key: string): string | null;
  storageSet(key: string, value: string): void;
  storageHas(key: string): boolean;
  storageRemove(key: string): void;
  storageClear(prefix?: string): void;
  fsGetPaths(): NativeAppPaths;
  fsExists(path: string): boolean;
  fsIsFile(path: string): boolean;
  fsIsDirectory(path: string): boolean;
  fsStat(path: string): NativeFileStat | null;
  fsReadText(path: string): string | null;
  fsReadBytes(path: string): ArrayBuffer | null;
  fsWriteText(path: string, text: string): boolean;
  fsWriteBytes(path: string, data: ArrayBuffer | ArrayBufferView): boolean;
  fsAppendText(path: string, text: string): boolean;
  fsAppendBytes(path: string, data: ArrayBuffer | ArrayBufferView): boolean;
  fsCreateDir(path: string, recursive?: boolean): boolean;
  fsDeleteFile(path: string): boolean;
  fsDeleteDir(path: string, recursive?: boolean): boolean;
  fsRemove(path: string, recursive?: boolean): boolean;
  fsCopy(src: string, dst: string, overwrite?: boolean): boolean;
  fsMove(src: string, dst: string, overwrite?: boolean): boolean;
  fsListDir(path: string, recursive?: boolean): NativeDirEntry[] | null;
  httpRequest(options: NativeHttpRequestOptions | string): AbortablePromise<NativeHttpResponse>;
  httpDownload(url: string, saveToPath: string, options?: NativeDownloadOptions): AbortablePromise<NativeDownloadResult>;
  httpCancel(id: number): void;
  physicsInit(gx: number, gy: number, gz: number): boolean;
  physicsCreateBody(params: Record<string, unknown>): number;
  physicsDestroyBody(handle: number): void;
  physicsStep(dt: number): void;
  physicsReadPoses(): ArrayBuffer;
  physicsSetTranslation(handle: number, x: number, y: number, z: number): void;
  physicsGetTranslation(handle: number): { x: number; y: number; z: number };
  physicsSetRotation(handle: number, x: number, y: number, z: number, w: number): void;
  physicsGetRotation(handle: number): { x: number; y: number; z: number; w: number };
  physicsSetLinearVelocity(handle: number, x: number, y: number, z: number): void;
  physicsGetLinearVelocity(handle: number): { x: number; y: number; z: number };
  physicsSetAngularVelocity(handle: number, x: number, y: number, z: number): void;
  physicsApplyImpulse(handle: number, x: number, y: number, z: number): void;
  physicsRaycast(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDistance: number,
  ): {
    px: number;
    py: number;
    pz: number;
    nx: number;
    ny: number;
    nz: number;
    distance: number;
    bodyHandle: number;
  } | null;
  physicsCreateCharacter(
    radius: number,
    height: number,
    slopeLimit: number,
    stepOffset: number,
    px: number,
    py: number,
    pz: number,
  ): number;
  physicsMoveCharacter(
    handle: number,
    dx: number,
    dy: number,
    dz: number,
    dt: number,
  ): { x: number; y: number; z: number; grounded: boolean; hitWall: boolean; hitCeiling: boolean };
  physicsGetCharPos(handle: number): { x: number; y: number; z: number };
  physicsSetCharPos(handle: number, x: number, y: number, z: number): void;
  physicsSetCharEnabled(handle: number, enabled: boolean): void;
  physicsDestroyCharacter(handle: number): void;
}

export function getNativeHost(): NativeHostApi {
  const host = (globalThis as { __HAOTS_NATIVE__?: NativeHostApi }).__HAOTS_NATIVE__;
  if (!host) {
    throw new Error('[HaoTSGame] 找不到 __HAOTS_NATIVE__：请确认运行在 HaoEngineCpp 宿主中');
  }
  return host;
}

class NativeGLTFLoader {
  async parseAsync(buffer: ArrayBuffer, path = ''): Promise<{ scene: unknown; animations: unknown[] }> {
    return getNativeHost().parseGltf(buffer, path);
  }
}

let installed = false;

export function installNativePlatform(options: { assetBase?: string } = {}): void {
  if (installed) return;
  installed = true;

  const host = getNativeHost();
  setRuntimePlatform({ runtime: 'native', os: normalizeOS(host.getPlatform?.()) });
  setHttpTransport(options => host.httpRequest(options));
  const gameFilePath = (name: string) => `${host.fsGetPaths().persistentDataPath}/haots-files/${name}`;
  setGameFileStorage({
    async read(name) {
      const path = gameFilePath(name);
      const value = host.fsReadBytes(path);
      if (value === null && host.fsExists(path)) throw new Error(`Could not read ${name}`);
      return value;
    },
    async write(name, data) {
      if (!host.fsWriteBytes(gameFilePath(name), data)) throw new Error(`Could not write ${name}`);
    },
    async remove(name) {
      const path = gameFilePath(name);
      if (!host.fsDeleteFile(path) && host.fsExists(path)) throw new Error(`Could not remove ${name}`);
    },
  });
  const g = globalThis as { __HAOTS_ASSET_BASE__?: string };
  g.__HAOTS_ASSET_BASE__ = options.assetBase ?? 'assets';

  const platform: ThreePlatform = {
    createCanvas: () => host.createCanvas(1, 1),
    loadAstcTexture: (url) => {
      const texture = host.loadAstcTexture(url);
      // The native texture wrapper has no DOM image. Supply dimensions for UI
      // layout without replacing the native texture data.
      if (/\.astc(?:[?#].*)?$/i.test(url)) {
        const bytes = host.readBytes(url);
        if (bytes && bytes.byteLength >= 16) {
          const view = new Uint8Array(bytes);
          const width = view[7] | (view[8] << 8) | (view[9] << 16);
          const height = view[10] | (view[11] << 8) | (view[12] << 16);
          Object.assign(texture, { _image: { width, height } });
          texture.userData.haotsAstc = true;
        }
      }
      return texture;
    },

    loadImage: async (url: string): Promise<HTMLImageElement> => {
      const img = host.decodeImage(url);
      if (!img) throw new Error(`[HaoTSGame] 原生图片解码失败: ${url}`);
      return img;
    },

    loadArrayBuffer: async (url: string): Promise<ArrayBuffer> => {
      const buf = host.readBytes(url);
      if (!buf) throw new Error(`[HaoTSGame] 原生资源读取失败: ${url}`);
      return buf;
    },

    loadText: async (url: string): Promise<string> => {
      const text = host.readText(url);
      if (text === null) throw new Error(`[HaoTSGame] 原生文本读取失败: ${url}`);
      return text;
    },

    exists: async (url: string): Promise<boolean> => host.fileExists(url),

    devicePixelRatio: (): number => host.getWindowMetrics().pixelRatio || 1,

    fontFamily: DEFAULT_FONT_FAMILY,

    isSameOrigin: (): boolean => true,

    supportsFontWeight: true,

    loadModule: async <T>(id: ThreeExternalModuleId): Promise<T> => {
      if (id === 'gltf') {
        return { GLTFLoader: NativeGLTFLoader } as unknown as T;
      }
      if (id === 'hao2d') {
        const mod = await import('../../backend-three/vendor/hao2d-three.js');
        return mod as unknown as T;
      }
      throw new Error(`[HaoTSGame] 未知的原生外部模块: ${id}`);
    },
  };

  setThreePlatform(platform);
}
