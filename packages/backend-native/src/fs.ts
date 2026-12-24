import { getNativeHost } from './platform';

export interface NativeAppPaths {
  /** 可读写持久化数据目录（类似 Unity Application.persistentDataPath） */
  persistentDataPath: string;
  /** 应用/游戏包数据目录（类似 Unity Application.dataPath） */
  dataPath: string;
  /** 可读写临时缓存目录（类似 Unity Application.temporaryCachePath） */
  temporaryCachePath: string;
  /** 只读资源目录（dataPath + "/assets"，类似 Unity Application.streamingAssetsPath） */
  streamingAssetsPath: string;
}

export interface NativeFileStat {
  exists: boolean;
  isFile: boolean;
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
}

export interface NativeDirEntry {
  name: string;
  path: string;
  isFile: boolean;
  isDirectory: boolean;
  size: number;
}

/**
 * 原生文件系统与 Unity 风格常用路径封装（对应 HaoEngineCpp FileSystem）。
 */
export const NativeFileSystem = {
  get persistentDataPath(): string {
    return getNativeHost().fsGetPaths().persistentDataPath;
  },
  get dataPath(): string {
    return getNativeHost().fsGetPaths().dataPath;
  },
  get temporaryCachePath(): string {
    return getNativeHost().fsGetPaths().temporaryCachePath;
  },
  get streamingAssetsPath(): string {
    return getNativeHost().fsGetPaths().streamingAssetsPath;
  },

  getPaths(): NativeAppPaths {
    return getNativeHost().fsGetPaths();
  },

  exists(path: string): boolean {
    return getNativeHost().fsExists(path);
  },
  isFile(path: string): boolean {
    return getNativeHost().fsIsFile(path);
  },
  isDirectory(path: string): boolean {
    return getNativeHost().fsIsDirectory(path);
  },
  stat(path: string): NativeFileStat | null {
    return getNativeHost().fsStat(path);
  },

  readText(path: string): string | null {
    return getNativeHost().fsReadText(path);
  },
  readBytes(path: string): ArrayBuffer | null {
    return getNativeHost().fsReadBytes(path);
  },
  writeText(path: string, text: string): boolean {
    return getNativeHost().fsWriteText(path, text);
  },
  writeBytes(path: string, data: ArrayBuffer | ArrayBufferView): boolean {
    return getNativeHost().fsWriteBytes(path, data);
  },
  appendText(path: string, text: string): boolean {
    return getNativeHost().fsAppendText(path, text);
  },
  appendBytes(path: string, data: ArrayBuffer | ArrayBufferView): boolean {
    return getNativeHost().fsAppendBytes(path, data);
  },

  createDir(path: string, recursive = true): boolean {
    return getNativeHost().fsCreateDir(path, recursive);
  },
  deleteFile(path: string): boolean {
    return getNativeHost().fsDeleteFile(path);
  },
  deleteDir(path: string, recursive = false): boolean {
    return getNativeHost().fsDeleteDir(path, recursive);
  },
  remove(path: string, recursive = false): boolean {
    return getNativeHost().fsRemove(path, recursive);
  },
  copy(src: string, dst: string, overwrite = true): boolean {
    return getNativeHost().fsCopy(src, dst, overwrite);
  },
  move(src: string, dst: string, overwrite = true): boolean {
    return getNativeHost().fsMove(src, dst, overwrite);
  },
  listDir(path: string, recursive = false): NativeDirEntry[] | null {
    return getNativeHost().fsListDir(path, recursive);
  },
};
