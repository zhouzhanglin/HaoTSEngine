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

/** `assets.unloadUnused()` 的卸载统计结果 */
export interface AssetUnloadReport {
  /** 本次实际卸载的资产路径（引用计数 ≤ 0 且非「不卸载」） */
  unloaded: string[];
  /** 因标记为「不卸载（persistent）」而保留的资产路径 */
  keptPersistent: string[];
  /** 因仍有引用（refCount > 0）而保留的资产路径 */
  keptInUse: string[];
}

export interface IAssetManager {
  loadModel(path: string): Promise<ModelHandle>;
  loadTexture(path: string): Promise<TextureHandle>;
  loadAudio(path: string): Promise<AudioHandle>;
  /** 加载文本资产（如 `.ugui.json` / `.json` / `.txt`） */
  loadText?(path: string): Promise<string>;
  /** 加载并解析 JSON 资产（优先用于 UGUI 界面配置与数据表） */
  loadJson?<T = unknown>(path: string): Promise<T>;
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

  /** 查询某资产是否标记为「不卸载（persistent）」 */
  isPersistent?(path: string): boolean;
  /** 运行时动态标记或取消「不卸载（persistent）」 */
  setPersistent?(path: string, persistent: boolean): void;
  /** 查询资产当前的引用计数（未缓存返回 0） */
  getRefCount?(path: string): number;
  /** 手动将指定资产的引用计数减 1（不立即释放 GPU 资源，等待 unloadUnused 统一清理） */
  release?(path: string): void;
  /**
   * 手动卸载所有无引用（refCount <= 0）且非「不卸载（persistent）」的已缓存资产。
   * 推荐在切场景（旧 scope.dispose() 之后）或内存紧张时由游戏手动调用。
   */
  unloadUnused?(): Promise<AssetUnloadReport>;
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
