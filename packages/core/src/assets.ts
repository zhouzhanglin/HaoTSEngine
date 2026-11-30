/**
 * 虚拟资产路径。
 *
 * 游戏代码只认识 `res://` 开头的路径，两端各自解析：
 * - Web：`res://models/cube.gltf` → `/assets/models/cube.gltf`
 * - Unity：`res://models/cube` → `Resources/haots/models/cube`（Prefab）
 *
 * 由 tools/asset-pipeline 保证两端资产同名同源。
 */
export const RES_PREFIX = 'res://';

export interface AssetHandle<TNative = unknown> {
  readonly path: string;
  readonly native: TNative;
  dispose(): void;
}

export type ModelHandle = AssetHandle;
export type TextureHandle = AssetHandle;
export type AudioHandle = AssetHandle;

/** 一次按 tag 预热的进度快照（失败项也计入完成数，避免 loading 卡住） */
export interface AssetPreloadProgress {
  total: number;
  loaded: number;
  failed: number;
}

export interface AssetPreloadOptions {
  onProgress?: (progress: AssetPreloadProgress) => void;
}

export interface IAssetManager {
  loadModel(path: string): Promise<ModelHandle>;
  loadTexture(path: string): Promise<TextureHandle>;
  loadAudio(path: string): Promise<AudioHandle>;
  /** 资产是否可用（用于降级处理） */
  exists(path: string): Promise<boolean>;

  /**
   * 按 tag 预热远程资源（可选能力，Unity 后端暂不实现）。
   *
   * tag 来自 `npm run edit:assets` 的目录配置；预加载只是把文件提前拉进缓存，
   * 之后正常 `loadTexture/loadModel` 不会重复下载。未知 tag 视为空集合，不抛错。
   */
  preloadByTag?(tag: string, options?: AssetPreloadOptions): Promise<void>;
  /** 多 tag 预热（并集去重） */
  preloadByTags?(tags: readonly string[], options?: AssetPreloadOptions): Promise<void>;
}

export function isValidResPath(path: string): boolean {
  return path.startsWith(RES_PREFIX) && path.length > RES_PREFIX.length;
}

export function assertResPath(path: string): string {
  if (!isValidResPath(path)) {
    throw new Error(
      `[HaoTSGame] 资产路径必须以 "${RES_PREFIX}" 开头，收到: "${path}"。` +
        `请使用虚拟路径以保证双端可移植。`,
    );
  }
  return path.slice(RES_PREFIX.length);
}

/** 去掉扩展名：Unity 侧资源索引不带扩展名 */
export function stripExtension(path: string): string {
  const slash = path.lastIndexOf('/');
  const dot = path.lastIndexOf('.');
  return dot > slash ? path.slice(0, dot) : path;
}
