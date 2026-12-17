/** 主进程 / preload / 渲染进程共用的数据契约。 */

export type ExportType = 'web' | 'weixin' | 'unity' | 'native' | 'ios' | 'android';
export type UnityVariant = 'unity2022' | 'unity6';
export type DigestMode = 'fast' | 'sha1';
export type LogStream = 'stdout' | 'stderr' | 'system';

export interface ExportRecord {
  id: string;
  type: ExportType;
  /** 用户自定义工程名，同时作为导出目录名 */
  name: string;
  /** 相对项目根的路径，例：exports/web/web-v1 */
  relPath: string;
  unityVariant?: UnityVariant;
  createdAt: string;
  lastAssetSyncAt?: string;
  assetDigest?: string;
  meta?: {
    base?: string;
    cdn?: string;
    appid?: string;
    bytes?: string;
    bundleId?: string;
    deploymentTarget?: string;
    packageId?: string;
    minSdk?: number;
    targetSdk?: number;
    apkPath?: string;
    compressPng?: boolean;
  };
}

export interface ProjectRecord {
  schemaVersion: 1;
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  updatedAt: string;
  frameworkVersion: string;
  assets: { digest: string; digestAt: string; mode: DigestMode };
  exports: ExportRecord[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  slug: string;
  dir: string;
  createdAt: string;
  updatedAt: string;
  assetCount: number;
  atlasPages: number;
  exportCount: number;
  lastExportAt?: string;
  digest: string;
  unityVariants: UnityVariant[];
}

export interface FrameworkInfo {
  version: string;
  builtAt: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  root: string;
  templates: Array<{ variant: UnityVariant; exists: boolean; version?: string }>;
  puerts: { core: boolean; v8: boolean; sizeMb: number };
  nodeModules: boolean;
  projectTemplate: boolean;
  nativeRunner: { exists: boolean; path?: string };
}

export interface AppSettings {
  projectsRoot: string;
  defaultExportRoot: string;
  /** 自定义 HaoEngineCpp hao_runner 路径；留空自动探测内置或同级目录 */
  nativeRunnerPath: string;
  /** 自定义 HaoEngineCpp 源码目录（导出 iOS / Android 工程用）；留空自动向上探测 */
  cppEngineDir: string;
  /** Android NDK 路径；留空自动探测 ANDROID_NDK_HOME 或 SDK/ndk */
  androidNdkPath: string;
  /** JDK 路径（推荐 JDK 17）；留空自动探测 JDK 17 / Android Studio JBR */
  androidJdkPath: string;
  /** Android SDK 路径（可选）；留空自动探测 ANDROID_HOME 或 ~/Library/Android/sdk */
  androidSdkPath: string;
  digestMode: DigestMode;
  concurrency: number;
  logLimit: number;
  autoSyncAssets: boolean;
  /** 预览页上次选的设备预设 id */
  previewDevice: string;
  /** 预览页上次的横竖屏方向 */
  previewLandscape: boolean;
  /** 导出页上次选的 tab */
  exportTab: ExportType;
}

export interface TaskLogChunk {
  taskId: string;
  stream: LogStream;
  lines: string[];
  at: number;
}

export interface TaskResult {
  taskId: string;
  ok: boolean;
  code: number | null;
  signal: string | null;
  startedAt: number;
  endedAt: number;
  summary?: string;
}

export interface CreateProjectReq {
  name: string;
  slug?: string;
  rootDir?: string;
  unityVariant?: UnityVariant;
}

export interface CreateExportReq {
  type: ExportType;
  name: string;
  unityVariant?: UnityVariant;
  /** 导出根目录；默认 <project>/exports */
  outRoot?: string;
  base?: string;
  cdn?: string;
  appid?: string;
  /** Unity 导出时是否写入 JS 包 */
  withBundle?: boolean;
  /** iOS 导出配置 */
  bundleId?: string;
  deploymentTarget?: string;
  /** Android 导出配置 */
  packageId?: string;
  minSdk?: number;
  targetSdk?: number;
  buildApk?: boolean;
  /** 是否对导出产物中的 PNG 图片执行无损压缩（不修改项目源 assets/） */
  compressPng?: boolean;
}

export interface SyncAssetsReq {
  exportIds?: string[];
  mode?: DigestMode;
}

export interface ExportRunResult {
  task: TaskResult;
  record?: ExportRecord;
}

export interface PreviewMemoryStats {
  /** Web 游戏 iframe 内的 JS 堆已用内存（字节） */
  jsHeapUsedBytes?: number;
  /** Web 游戏 iframe 内的 JS 堆总分配内存（字节） */
  jsHeapTotalBytes?: number;
  /** 预览渲染进程物理工作集内存（字节） */
  rendererWorkingSetBytes?: number;
  /** GPU 进程物理工作集内存（字节，反映 WebGL 纹理/显存变化） */
  gpuWorkingSetBytes?: number;
  /** Vite 开发服务器子进程 RSS（字节） */
  serverRssBytes?: number;
}

export interface PreviewInfo {
  url: string;
  port: number;
  projectId: string;
  pid?: number;
  /** 最近的 dev server 输出（最多 400 行） */
  logs?: string[];
  /** 实时内存统计 */
  memory?: PreviewMemoryStats;
}

export interface NativeRunInfo {
  projectId: string;
  exportId?: string;
  bundleDir: string;
  runnerPath: string;
  pid?: number;
  logs?: string[];
  /** hao_runner 进程真实物理内存 RSS（字节） */
  memoryRssBytes?: number;
}

export interface AssetEditorInfo {
  url: string;
  port: number;
  projectId: string;
}

/** preload 暴露给渲染层的最小 API（window.haots） */
export interface HaotsApi {
  framework: {
    info(): Promise<FrameworkInfo>;
    reveal(): Promise<void>;
  };
  settings: {
    get(): Promise<AppSettings>;
    update(patch: Partial<AppSettings>): Promise<AppSettings>;
  };
  projects: {
    list(): Promise<ProjectSummary[]>;
    get(id: string): Promise<ProjectRecord>;
    create(req: CreateProjectReq): Promise<ProjectRecord>;
    /** 打开任意位置的已有项目目录（缺 project.json 时自动生成） */
    open(dir: string): Promise<ProjectRecord>;
    remove(id: string): Promise<void>;
    reveal(id: string): Promise<void>;
    openFolder(id: string, sub?: string): Promise<void>;
  };
  assets: {
    openEditor(projectId: string): Promise<AssetEditorInfo>;
    closeEditor(): Promise<void>;
    runPipeline(projectId: string, unityProjectIds?: string[]): Promise<TaskResult>;
    digest(projectId: string): Promise<string>;
  };
  exports: {
    create(projectId: string, req: CreateExportReq): Promise<ExportRunResult>;
    sync(projectId: string, req?: SyncAssetsReq): Promise<ExportRunResult[]>;
    remove(projectId: string, exportId: string): Promise<void>;
    reveal(projectId: string, exportId: string): Promise<void>;
    runNative(projectId: string, exportId: string): Promise<NativeRunInfo>;
    openIosXcode(projectId: string, exportId: string): Promise<void>;
    openAndroidStudio(projectId: string, exportId: string): Promise<void>;
    buildAndroidApk(projectId: string, exportId: string): Promise<{ task: TaskResult; apkPath?: string }>;
  };
  preview: {
    start(projectId: string): Promise<PreviewInfo>;
    syncAssets(projectId: string): Promise<void>;
    stop(): Promise<void>;
    state(): Promise<PreviewInfo | null>;
    startNative(projectId: string, options?: { width?: number; height?: number }): Promise<NativeRunInfo>;
    stopNative(): Promise<void>;
    nativeState(): Promise<NativeRunInfo | null>;
  };
  workspace: {
    export(projectId: string, targetDir: string): Promise<TaskResult>;
  };
  tasks: {
    cancel(taskId: string): Promise<void>;
    running(): Promise<Array<{ id: string; label: string; startedAt: number }>>;
    onLog(cb: (chunk: TaskLogChunk) => void): () => void;
    onDone(cb: (result: TaskResult) => void): () => void;
  };
  dialog: {
    pickDirectory(options?: { title?: string; defaultPath?: string }): Promise<string | null>;
    pickFile(options?: { title?: string; filters?: Array<{ name: string; extensions: string[] }> }): Promise<string | null>;
  };
  shell: {
    openExternal(url: string): Promise<void>;
    showItemInFolder(target: string): Promise<void>;
  };
}
