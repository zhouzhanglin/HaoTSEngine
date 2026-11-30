/**
 * Hao2D 运行时（three 版）的加载与视图创建。
 *
 * vendored 运行库：`vendor/hao2d-three.js`（Hao2DEditor `resources/runtimes` 同一份产物，
 * minified IIFE，版本号见文件头注释）。它**只含 hao2d 逻辑**，three 从 `globalThis.THREE`
 * 取 —— 所以先把宿主的 three 挂上去，再动态 import；IIFE 没有模块导出，
 * 加载完从 globalThis 拿 `Hao2dThreeRuntime`。
 *
 * 升级 three 大版本时，这份 vendored 文件要用同版本重新构建
 * （Hao2DEditor 里 `npm run build:runtimes`），避免两份 three 语义漂移。
 */
import { assertResPath } from '@haots/core';
import { Group, type Object3D } from 'three';
import { getThreePlatform, registerBinaryUrl } from './platform';
import { loadRemoteManifest, resolveAssetUrl } from './remote';

/** hao2d-three.js 暴露的视图接口（只声明我们用到的部分，完整语义见 Hao2DEditor 的 threejsRuntime.ts） */
export interface Hao2dViewRuntime {
  readonly group: Object3D;
  readonly defaultAnimation: string;
  readonly animations: string[];
  update(dt: number): void;
  play(name?: string, loop?: boolean): boolean;
  crossFade(name: string, duration?: number, loop?: boolean): boolean;
  stop(): void;
  pause(): void;
  resume(): void;
  seek(seconds: number): void;
  setSkin(name: string): boolean;
  setSlotAttachment(slot: string | number, attachment: string | number): boolean;
  setSlotVisible(slot: string | number, visible: boolean): boolean;
  setSlotDisplayIndex(slot: string | number, displayIndex: number, force?: boolean): boolean;
  /** 订阅动画帧事件（时间轴事件帧）；返回退订函数 */
  onEvent(handler: (event: { name: string }) => void): () => void;
  /** 订阅「非循环动画播放结束」；返回退订函数 */
  onFinished(handler: (animation: string) => void): () => void;
  destroy(): void;
}

interface Hao2dRuntimeApi {
  createView(input: {
    pages: Array<{ name: string; bytes: Uint8Array }>;
    skeText: string;
    atlasText: string;
    nested?: Array<{ armatureName: string; skeText: string }>;
    parent?: Object3D;
    ppu?: number;
  }): Promise<Hao2dViewRuntime>;
}

const globalRefs = globalThis as {
  THREE?: unknown;
  Hao2dThreeRuntime?: Hao2dRuntimeApi;
};

/** 与 Hao2DEditor 运行时序列化一致的默认 ppu（1 世界单位 = 100 原始像素） */
const RUNTIME_PPU = 100;

/** createHao2dView 的返回：视图 + 挂到实体上的包装节点（含像素 → 世界单位换算） */
export interface Hao2dHandle {
  view: Hao2dViewRuntime;
  node: Object3D;
  /** 像素 → 世界单位（= unitScale / ppu）；Unity 端 unitScale=1 时的语义与此对齐 */
  worldScale: number;
}

let runtimePromise: Promise<Hao2dRuntimeApi> | null = null;

/** 加载（幂等）：先保证 globalThis.THREE 是宿主的 three 实例，再执行 vendored IIFE */
export function loadHao2dRuntime(): Promise<Hao2dRuntimeApi> {
  if (globalRefs.Hao2dThreeRuntime) return Promise.resolve(globalRefs.Hao2dThreeRuntime);
  if (!runtimePromise) {
    runtimePromise = (async () => {
      try {
        // 运行库是 IIFE、只从 globalThis.THREE 取引擎，所以必须先挂上宿主的 three
        globalRefs.THREE = globalRefs.THREE ?? (await import('three'));

        // 平台提供按需加载钩子时（微信小游戏）从 libs 分包 require，主包里没有这 84KB
        const platform = getThreePlatform();
        const mod = (platform.loadModule
          ? await platform.loadModule<{ Hao2dThreeRuntime?: Hao2dRuntimeApi }>('hao2d')
          : // vite 把 vendored 文件作为 ES 模块打包：顶层 var 不进 globalThis，
            // 运行时在文件末尾追加的具名导出里（直接 <script> 引入时才走 globalThis 回退）
            await import('../vendor/hao2d-three.js')) as { Hao2dThreeRuntime?: Hao2dRuntimeApi };

        const runtime = mod?.Hao2dThreeRuntime ?? globalRefs.Hao2dThreeRuntime;
        if (!runtime) {
          throw new Error('[HaoTSGame] hao2d-three.js 加载后没有产生 Hao2dThreeRuntime');
        }
        globalRefs.Hao2dThreeRuntime = runtime;
        return runtime;
      } catch (error) {
        runtimePromise = null;
        throw error;
      }
    })();
  }
  return runtimePromise;
}

async function fetchText(url: string): Promise<string> {
  try {
    return await getThreePlatform().loadText(url);
  } catch (error) {
    throw new Error(`[HaoTSGame] Hao2D 数据加载失败: ${url}`, { cause: error });
  }
}

/**
 * 创建一个 Hao2D 视图并挂到实体节点上。
 *
 * 路径约定（与 Unity 端一致）：`res://hao2d/<项目名>/<骨架名>` →
 * - 骨架：`/assets/hao2d/<项目名>/<骨架名>_ske.json`
 * - 图集：`/assets/hao2d/<项目名>/<项目名>_atlas.json`（同项目所有骨架共用一份）
 * - 嵌套子骨架：骨架 json 的 `nested[].file` 指向同目录的 `*_ske.json`，一并加载
 */
export async function createHao2dView(
  path: string,
  parent: Object3D | undefined,
  unitScale: number,
): Promise<Hao2dHandle> {
  // 游戏常在 createGame 里就建视图（早于 boot），这里先确保资源清单就绪（幂等、有缓存）
  await loadRemoteManifest();
  const runtime = await loadHao2dRuntime();

  const rel = assertResPath(path); // hao2d/<项目名>/<骨架名>
  const segments = rel.split('/');
  const project = segments.length >= 3 ? segments[segments.length - 2] : '';
  if (!project) {
    throw new Error(
      `[HaoTSGame] Hao2D 路径必须是 res://hao2d/<项目名>/<骨架名>，收到: ${path}`,
    );
  }
  // 目录级远程（manifest 的 remote.dirs 命中 hao2d/…）时，这些文件在 CDN 上且带内容 hash，
  // 统一交给 resolveAssetUrl：命中 remote.json 走 CDN，否则仍走包内 assets/
  const dirRel = segments.slice(0, -1).join('/'); // hao2d/<项目名>

  const skeText = await fetchText(resolveAssetUrl(`res://${rel}_ske.json`));
  const atlasText = await fetchText(resolveAssetUrl(`res://${dirRel}/${project}_atlas.json`));

  // 嵌套子骨架：按 ske 清单从同目录补齐（共享同一份图集；缺文件时该 display 不渲染，与编辑器行为一致）
  const nested: Array<{ armatureName: string; skeText: string }> = [];
  let ppu = RUNTIME_PPU;
  try {
    const parsed = JSON.parse(skeText) as {
      ppu?: number;
      nested?: Array<{ armatureName?: string; file?: string }>;
    };
    if (typeof parsed.ppu === 'number' && parsed.ppu > 0) ppu = parsed.ppu;
    for (const item of parsed.nested ?? []) {
      if (!item?.file) continue;
      try {
        nested.push({
          armatureName: item.armatureName ?? '',
          skeText: await fetchText(resolveAssetUrl(`res://${dirRel}/${item.file}`)),
        });
      } catch {
        // 子骨架缺失不阻塞父骨架：与 Unity 导入器的表现一致
      }
    }
  } catch {
    /* ske 解析失败交给下面的 createView 报错 */
  }

  // 图集页：名字来自 atlas.json 的 pages[].image
  const atlas = JSON.parse(atlasText) as { pages?: Array<{ image?: string }> };
  const platform = getThreePlatform();
  const pages: Array<{ name: string; bytes: Uint8Array }> = [];
  for (const page of atlas.pages ?? []) {
    if (!page?.image) continue;
    const url = resolveAssetUrl(`res://${dirRel}/${page.image}`);

    // 运行库只认「PNG 字节」，内部用 `Blob` + `URL.createObjectURL` 换成图片 URL 再解码。
    // 这里同时做两件事，两条路径都能走通：
    //   1. 传**真字节**：宿主自带原生 Blob / createObjectURL / Image 时（开发者工具）走原生 blob URL；
    //   2. 把资产 URL 登记到这段字节上：宿主缺这些全局时（真机），
    //      `backend-weixin/src/web-globals.ts` 的 createObjectURL 直接返回代码包路径。
    // 只做 1 或只做 2 都会破坏另一种环境（曾因传占位字节在开发者工具里丢贴图）。
    try {
      const bytes = new Uint8Array(await platform.loadArrayBuffer(url));
      registerBinaryUrl(bytes, url);
      pages.push({ name: page.image, bytes });
    } catch {
      // 图集页缺失时由运行库按「无贴图」处理，与 Unity 导入器的表现一致
    }
  }

  // 运行库的顶点是**原始像素**口径（预览页用 group.scale=ppu + 像素取景自洽），
  // 放进游戏世界要换算成与 Unity 端一致的单位：1 世界单位 = ppu 原始像素 × (1/unitScale)。
  // 包一层 wrapper 而不是动 view.group：销毁时只 removeFromParent，运行库内部状态不受影响。
  const view = await runtime.createView({ pages, skeText, atlasText, nested });
  const worldScale = (unitScale > 0 ? unitScale : 1) / ppu;
  const node = new Group();
  node.scale.setScalar(worldScale);
  node.add(view.group);
  if (parent) parent.add(node);

  return { view, node, worldScale };
}
