import { setAstcTextureSupport } from '@haots/backend-three';
import * as THREE from 'three';
import {
  DESIGN_RESOLUTION,
  EngineBase,
  NullUIRenderer,
  UGUIRoot,
  UIRoot,
  type EngineParts,
  type IEngine,
  type UGUIRootOptions,
  type Vec3Like,
} from '@haots/core';
import { waitForRenderAssets } from '@haots/backend-three/asset-readiness';
import { ThreeScene } from '@haots/backend-three/scene';
import { ThreeAssets } from '@haots/backend-three/assets';
import { CanvasTextMeasurer, ThreeUGUIRenderer } from '@haots/backend-three/ugui';
import { SpriteAtlasIndex } from '@haots/backend-three/sprite-atlas';
import { getThreePlatform } from '@haots/backend-three/platform';
import { loadRemoteManifest } from '@haots/backend-three/remote';
import { WeixinAudio } from './audio';
import { getWeixinRuntimeConfig } from './config';
import { WeixinInput } from './input';
import { WeixinLoadingScreen, type WeixinLoadingOptions } from './loading';
import { WeixinStorage } from './storage';
import { createWeixinPhysics, type WeixinPhysicsOptions, type WeixinRapierModule } from './physics';
import { clearAssetCache, ensureAssetSubpackage, getScreenCanvas, installWeixinPlatform, onAssetProgress } from './platform';
import { cancelFrame, requestFrame } from './timing';
import { getWx, hasWx } from './wx';

/** 微信小游戏物理模式：默认 `lazy`（第一次用到物理才下载物理分包） */
export type WeixinPhysicsMode = 'lazy' | 'eager' | 'off';

export interface WeixinEngineOptions {
  /** 复用画布；默认用 `wx.createCanvas()` 的上屏画布 */
  canvas?: HTMLCanvasElement;
  antialias?: boolean;
  shadows?: boolean;
  /**
   * 是否按**设备像素比**渲染（retina）。
   *
   * - `true`：按 dpr 渲染（上限 3x），1:1 物理像素，最清晰；
   * - `false`（默认）：**2x 标准档**，只付 3x 的 44% 填充率，3x 屏上略软但可接受。
   *
   * 想要真正 1x（极低端兜底）请显式传 `pixelRatio: 1`。
   */
  retina?: boolean;
  /** 手工指定渲染分辨率倍数（优先于 retina），一般不用传 */
  pixelRatio?: number;
  gravity?: Vec3Like;
  physics?: WeixinPhysicsMode;
  /** 物理分包配置（分包名 / 入口文件 / 自定义加载器） */
  physicsPackage?: WeixinPhysicsOptions;
  /** 存储命名空间，默认 `haots` */
  storagePrefix?: string;
  /** 资产基址（默认代码包内 `assets/`；走 CDN 时传 CDN 地址） */
  assetBaseUrl?: string;
  /** 关掉「声明式 UI 不可用」的一次性提示 */
  silentUINotice?: boolean;
  /** 跳过「启动时预下载资产分包」（测试 / 资源在主包时用） */
  skipAssetSubpackage?: boolean;
  /** 启动 loading 屏：`false` 关闭，对象自定义样式（默认从 `weixin/config.json` 读） */
  loading?: false | WeixinLoadingOptions;
  /** true = boot 完成后不自动关 loading，由游戏调 `engine.finishLoading()` */
  holdLoading?: boolean;
  /** `holdLoading` 兜底超时（毫秒），默认 30000；首场景资源多时可调大 */
  holdLoadingTimeoutMs?: number;
}

/** 微信小游戏引擎句柄：与 Web / Unity 端同构，额外暴露 `ugui` 与 loading 控制 */
export interface WeixinEngineHandle extends IEngine {
  readonly ugui: UGUIRoot;
  /** ScreenSpaceCamera 画布的相机（与 Unity 端同名的空实现，便于一份代码两端调用） */
  setUGUICanvasCamera(entityId: number): void;
  /** 手动推进 loading 进度（0~1）；游戏自己加载资源时用，配合 `holdLoading: true` */
  setLoadingProgress(value: number): void;
  /** 结束 loading（`holdLoading: true` 时由游戏调用）；未显示时是 no-op */
  finishLoading(): void;
}

/**
 * 渲染分辨率倍数（retina 开关）。
 *
 * **默认 1（不支持 retina）**：1 逻辑像素 = 1 物理像素，手机上省一半以上的填充率；
 * `retina: true` 时按设备像素比渲染，上限 2x（4K 屏不跟着翻倍，避免显存与带宽爆掉）。
 * 显式 `pixelRatio` 优先级最高。
 */
export function resolveWeixinPixelRatio(
  options: { retina?: boolean; pixelRatio?: number } = {},
  devicePixelRatio = 1,
): number {
  if (options.pixelRatio !== undefined && options.pixelRatio > 0) return options.pixelRatio;

  // retina: true —— 按设备 dpr 渲染，上限 3（iPhone 普遍 3x，卡 2x 会被放大 1.5 倍发糊）
  if (options.retina) return Math.min(Math.max(devicePixelRatio || 1, 1), 3);

  // retina: false —— 「标准档」2x，不是 1x。
  // 1x 在 3 倍屏上等于把 375×667 的画面拉伸到 1125×2001（像素少 9 倍），糊到没法看；
  // 2x 只付 3x 的 44% 填充率，观感可接受。真要 1x（极低端兜底）用 `"pixelRatio": 1`。
  return 2;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/** 缓存的窗口尺寸：`wx.getWindowInfo()` 是原生桥调用（单次几十微秒），不能每帧/每节点调 */
let cachedWindowSize: { width: number; height: number; pixelRatio: number } | null = null;
let windowResizeHooked = false;

function readWindowSize(): { width: number; height: number; pixelRatio: number } {
  const wx = getWx();
  const info = wx.getWindowInfo?.() ?? wx.getSystemInfoSync?.() ?? {};
  return {
    width: info.windowWidth ?? 375,
    height: info.windowHeight ?? 667,
    pixelRatio: info.pixelRatio ?? 1,
  };
}

/**
 * 屏幕逻辑尺寸（CSS 像素），带缓存。
 *
 * 注意：UI 的 `screenScale()` 回调在**每个节点**的 rect 更新里都会调用一次，
 * 若每次都走 `wx.getWindowInfo()`（原生桥，几十微秒），1200 节点的页面一帧就是十几毫秒。
 * 这里只在首次读取，之后靠 `wx.onWindowResize` 失效。
 */
export function weixinWindowSize(): { width: number; height: number; pixelRatio: number } {
  if (!cachedWindowSize) {
    cachedWindowSize = readWindowSize();
    if (!windowResizeHooked) {
      windowResizeHooked = true;
      try {
        getWx().onWindowResize?.(() => {
          cachedWindowSize = null;
        });
      } catch {
        // 某些环境没有 onWindowResize：保持首次读到的值即可
      }
    }
  }
  return cachedWindowSize;
}

/**
 * three 会给画布注册 `webglcontextlost` / `webglcontextrestored`。
 * 小游戏的 canvas 对未知事件不一定支持 `addEventListener`，这里补空实现兜底。
 */
function ensureCanvasEventApi(canvas: HTMLCanvasElement): void {
  const target = canvas as unknown as Record<string, unknown>;
  for (const name of ['addEventListener', 'removeEventListener'] as const) {
    const original = target[name];
    const safe = (...args: unknown[]): void => {
      if (typeof original !== 'function') return;
      try {
        (original as (...a: unknown[]) => void).apply(target, args);
      } catch {
        // 小游戏 canvas 对不支持的事件可能直接抛错；three 只是注册监听，吞掉即可
      }
    };
    try {
      target[name] = safe;
    } catch {
      // 只读属性：保留宿主实现
    }
  }
}

const WEBGL2_HINT =
  '[HaoTSGame] 当前环境拿不到 WebGL2（three r163+ 只支持 WebGL2）。\n' +
  '请把微信升到 8.0.45+、系统升到 iOS 15.5+，并在 game.json 里开启 "iOSHighPerformance+": true。';

/**
 * WebGL2 能力探测。
 *
 * **不能拿上屏画布去探测**：同一个 canvas 第二次 `getContext` 会复用第一次的上下文，
 * 属性（antialias / stencil / premultipliedAlpha…）会被忽略，three 之后的请求就白写了。
 * 这里用离屏画布探测；探测不到不等于不支持（老基础库没有离屏 webgl2），此时返回 null 交给 three 自己报错。
 */
function probeWebGL2(): boolean | null {
  const wx = getWx();
  if (typeof wx.createOffscreenCanvas !== 'function') return null;
  try {
    const probe = wx.createOffscreenCanvas({ type: 'webgl2', width: 1, height: 1 });
    return Boolean(probe?.getContext?.('webgl2'));
  } catch {
    return null;
  }
}

/**
 * 入口显式传参会覆盖 `weixin/config.json`（取值是 options ?? config）。
 * 两者不一致时提示一句，避免再出现「改了 config.json 没反应」的排查成本。
 */
function warnConfigOverridden(
  key: 'antialias' | 'shadows',
  fromOptions: boolean | undefined,
  fromConfig: boolean | undefined,
): void {
  if (fromOptions === undefined || fromConfig === undefined || fromOptions === fromConfig) return;
  console.warn(
    `[HaoTSGame] 入口传入 ${key}=${fromOptions}，覆盖了 weixin/config.json 的 ${key}=${fromConfig}；` +
      `想让 config.json 生效就不要在 createWeixinEngine() 里传 ${key}`,
  );
}

/**
 * 创建微信小游戏引擎。
 *
 * 与 `createThreeEngine` 的差别只有「平台壳」：
 * - 画布是上屏 canvas，尺寸跟 `wx.getWindowInfo` 走，`wx.onWindowResize` 重排；
 * - 主循环用全局 `requestAnimationFrame`，`wx.onHide` 暂停 / `wx.onShow` 恢复；
 * - 声明式 UI（`engine.ui`）用 `NullUIRenderer`，不创建 DOM；
 * - 物理默认懒加载（见 `physics.ts`）。
 */
export function createWeixinEngine(options: WeixinEngineOptions = {}): WeixinEngineHandle {
  if (!hasWx()) {
    throw new Error('[HaoTSGame] createWeixinEngine() 只能在微信小游戏里调用（找不到 wx）');
  }
  // 幂等：入口忘了调用 installWeixinPlatform 也能跑起来
  installWeixinPlatform({ assetBase: options.assetBaseUrl });

  const platform = getThreePlatform();
  const canvas = options.canvas ?? getScreenCanvas();
  ensureCanvasEventApi(canvas);

  if (probeWebGL2() === false) throw new Error(WEBGL2_HINT);

  const initial = weixinWindowSize();
  const runtimeConfig = getWeixinRuntimeConfig();
  // retina 默认 false（见 weixin/config.json）：渲染分辨率 = 逻辑分辨率，省 GPU 填充率
  const retina = options.retina ?? runtimeConfig.retina ?? false;
  // 设备像素比：宿主上报值有时偏低（工具 / 老基础库），画布自带的物理尺寸更可信，取较大者
  const canvasRatio = canvas.width > 0 ? canvas.width / Math.max(1, initial.width) : 1;
  const devicePixelRatio = Math.max(initial.pixelRatio || 1, canvasRatio);
  const basePixelRatio = resolveWeixinPixelRatio(
    { retina, pixelRatio: options.pixelRatio ?? runtimeConfig.pixelRatio },
    devicePixelRatio,
  );
  const antialias = options.antialias ?? runtimeConfig.antialias ?? true;
  warnConfigOverridden('antialias', options.antialias, runtimeConfig.antialias);

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias });
    setAstcTextureSupport(renderer.extensions.has('WEBGL_compressed_texture_astc'));
  } catch (error) {
    // three 在拿不到 WebGL2 时抛的是内部错误，换成能直接照做的提示
    console.error(WEBGL2_HINT, error);
    throw new Error(WEBGL2_HINT, { cause: error });
  }
  renderer.setPixelRatio(basePixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // 与 Web / Unity 对齐：Khronos PBR Neutral 色调映射
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  warnConfigOverridden('shadows', options.shadows, runtimeConfig.shadows);
  if (options.shadows ?? runtimeConfig.shadows ?? true) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }

  /** UI 缩放系数（1080×1920 + Expand，与 Web 的 DomUIRenderer / Unity 的 PanelSettings 完全同口径） */
  const uiScale = (): number => {
    const { width, height } = weixinWindowSize();
    return Math.min(width / DESIGN_RESOLUTION.width, height / DESIGN_RESOLUTION.height);
  };

  const screenSize = (): { width: number; height: number } => {
    const { width, height } = weixinWindowSize();
    return { width, height };
  };

  // 启动 loading：引擎一建好就显示（此时 GL 已就绪），boot() 里推进进度
  const loadingSetting = options.loading ?? runtimeConfig.loading;
  const loadingOptions = loadingSetting === false ? null : loadingSetting ?? {};
  const loading = loadingOptions ? new WeixinLoadingScreen(renderer, screenSize, loadingOptions) : null;
  const holdLoading = options.holdLoading ?? runtimeConfig.holdLoading ?? false;
  // 启动 loading 分三段：代码/分包 0~55%，引擎 boot 55~60%，首场景资源 60~100%。
  // 最后一段留给 bootGame() 的 firstSceneTags；这里最多只推进到 60%。
  const stopAssetProgress = loading
    ? onAssetProgress((progress) => loading.setProgress(progress * 0.55))
    : () => undefined;

  const input = new WeixinInput({ uiScale, screenSize, devicePixelRatio: () => platform.devicePixelRatio() });
  const scene = new ThreeScene(renderer);
  const assets = new ThreeAssets(options.assetBaseUrl ?? assetBase());
  const audio = new WeixinAudio(options.assetBaseUrl ?? assetBase());
  const storage = new WeixinStorage(options.storagePrefix ?? 'haots');

  const uguiRenderer = new ThreeUGUIRenderer(renderer, {
    loadTexture: async (path) => {
      // rt://<相机实体 id>：RawImage 引用相机的离屏渲染目标（3D → RenderTexture → UI）。
      // 必须和 Web 端保持一致：少了这个分支，rt:// 会被当成普通资源路径下载，
      // 失败后 UI 渲染件保留纯色占位（白色方块）。
      if (path.startsWith('rt://')) {
        const cameraId = Number(path.slice(5));
        const target = scene.getRenderTexture(cameraId);
        if (!target) throw new Error(`[HaoTSGame] rt://${cameraId} 对不上任何带 renderTexture 的相机`);
        return target.texture;
      }
      return (await assets.loadTexture(path)).native as THREE.Texture;
    },
    screenScale: uiScale,
    spriteAtlas: new SpriteAtlasIndex(),
  });

  const uguiOptions: UGUIRootOptions = {
    input,
    textMeasurer: new CanvasTextMeasurer(),
    viewport: { width: input.viewport.width || 1280, height: input.viewport.height || 720 },
  };
  uguiRenderer.setDefaultWorldCamera(() => scene.activeCamera);
  uguiRenderer.setWorldScene(() => scene.root);
  const ugui = new UGUIRoot(uguiRenderer, uguiOptions);

  // 声明式 UI 在微信端没有 DOM：空渲染器 + 一次性提示（不抛错，不影响游戏逻辑）
  if (!options.silentUINotice) {
    console.info('[HaoTSGame] 微信小游戏端只支持 engine.ugui；engine.ui（声明式 UI）在本端不渲染。');
  }
  const ui = new UIRoot(new NullUIRenderer());

  const physicsMode = options.physics ?? 'lazy';
  const physics = createWeixinPhysics(
    physicsMode,
    {
      subpackage: runtimeConfig.physicsSubpackage ?? 'physics',
      entry: runtimeConfig.physicsEntry ?? 'physics/rapier.js',
      ...options.physicsPackage,
    },
    options.gravity,
  );

  /**
   * 渲染缓冲自检。
   *
   * three 的 `setSize` 会写 `canvas.width/height`；小游戏主画布的尺寸有时由平台固定，
   * 写不进去就会出现「缓冲比屏幕小 → 被放大 → 整体发糊」。这里只在第一次发现不一致时提示，
   * 并给出可操作的配置项（`config.json` 的 `pixelRatio`）。
   */
  let bufferWarned = false;
  const verifyDrawingBuffer = (width: number, height: number): void => {
    if (bufferWarned) return;
    const gl = renderer.getContext();
    const expectWidth = Math.round(width * basePixelRatio);
    const expectHeight = Math.round(height * basePixelRatio);
    if (gl.drawingBufferWidth === expectWidth && gl.drawingBufferHeight === expectHeight) return;
    bufferWarned = true;
    console.warn(
      `[HaoTSGame] 渲染缓冲与请求不一致：请求 ${expectWidth}×${expectHeight}` +
        `（逻辑 ${width}×${height} @${basePixelRatio}x），实际 ${gl.drawingBufferWidth}×${gl.drawingBufferHeight}。` +
        '画面会被放大/发糊；可在 weixin/config.json 里用 "pixelRatio" 固定一个平台接受的值。',
    );
  };

  const resize = (): void => {
    const { width, height } = screenSize();
    renderer.setPixelRatio(basePixelRatio);
    renderer.setSize(width, height, false);
    verifyDrawingBuffer(width, height);
    scene.setAspect(width / Math.max(height, 1));
  };
  resize();

  const onWindowResize = (): void => resize();
  getWx().onWindowResize?.(onWindowResize);

  let rafId = 0;
  let last = 0;
  let running = false;
  let paused = false;

  const frame = (): void => {
    if (!running || paused) return;
    rafId = requestFrame(frame);
    const now = nowMs();
    const dt = (now - last) / 1000;
    last = now;
    engine.tick(dt);
  };

  const onHide = (): void => {
    if (!running) return;
    paused = true;
    cancelFrame(rafId);
  };

  const onShow = (): void => {
    if (!running || !paused) return;
    paused = false;
    // 回到前台：跳过切后台那段「超长 dt」（EngineBase 只钳到 0.1s，物理会抽搐）
    last = nowMs();
    rafId = requestFrame(frame);
  };

  getWx().onHide?.(onHide);
  getWx().onShow?.(onShow);

  const parts: EngineParts = {
    scene,
    input,
    assets,
    physics,
    audio,
    ui,
    storage,
    deferPhysics: physicsMode === 'lazy',
    onFrame: () => {
      // 相机 → RenderTexture 的离屏 pass 先行（RawImage 引用的 rt:// 纹理在这里更新）
      scene.renderRenderTextureCameras();

      renderer.setClearColor(scene.background, 1);
      renderer.render(scene.root, scene.activeCamera);
      if (ugui.objectCount > 0) {
        uguiRenderer.renderWorldDepth();
        uguiRenderer.render();
      }

      // loading 是「盖在游戏之上」的叠加层：先渲游戏，再叠 loading（淡出期间也压在最上面）
      if (loading?.active) loading.renderOverlay();
    },
    onDispose: () => {
      running = false;
      cancelFrame(rafId);
      stopAssetProgress();
      audio.stopAll();
      clearAssetCache();
      loading?.done();
      getWx().offWindowResize?.(onWindowResize);
      getWx().offHide?.(onHide);
      getWx().offShow?.(onShow);
      input.dispose();
      ugui.dispose();
      scene.disposeEnvironment();
      renderer.dispose();
      scene.root.clear();
    },
  };

  class WeixinEngine extends EngineBase {
    readonly ugui: UGUIRoot;

    constructor() {
      super(parts);
      this.ugui = ugui;
      // 布局 / 事件在游戏逻辑前驱动（与 Web 端一致）
      this.onUpdate((time) => {
        ugui.setViewport(input.viewport.width || 1280, input.viewport.height || 720, input.viewport.dpi);
        ugui.update(time);
      });
    }

    /** Web 端为 no-op，Unity 端注入相机；这里保留同名方法让游戏代码不用分端 */
    setUGUICanvasCamera(_entityId: number): void {
      /* 微信端 UGUI 走内置透视相机，无需注入 */
    }

    /** 手动推进 loading 进度（游戏自己加载资源时配合 `holdLoading: true`） */
    setLoadingProgress(value: number): void {
      loading?.setProgress(value);
    }

    /** 结束 loading（`holdLoading: true` 时由游戏调用）：先满足最短显示时长，再淡出 */
    finishLoading(): void {
      loading?.dismiss();
    }

    override async waitForFirstFrame(): Promise<void> {
      await waitForRenderAssets();
      await this.waitForRenderedFrames(3);
    }

    override async boot(): Promise<void> {
      // boot() 可能被重复调用：已经在跑就直接返回，否则会多起一条 loading 帧循环
      if (running) return;
      // 先让 loading 屏自己跑起来：接下来 await 分包下载，画面不能黑着
      loading?.start();
      // 资源在分包里：主包只带 game.js，首屏资源要先把分包拉下来（幂等，install 时已开始下载）
      try {
        if (!options.skipAssetSubpackage) await ensureAssetSubpackage();
        // 远程资源清单在 assets 分包里（所以放在分包之后读）；CDN 基址已在
        // installWeixinPlatform() 里按 config.json 的 remoteBase 应用过
        await loadRemoteManifest();
        loading?.setProgress(0.58);
        await super.boot();
        loading?.setProgress(0.6);
      } catch (error) {
        // 别让加载失败卡在 loading 屏上，把错误抛给调用方
        loading?.done();
        throw error;
      }

      if (running) return;
      running = true;
      last = nowMs();
      loading?.stopPump();
      rafId = requestFrame(frame);
      // 主循环接手后 loading 变成叠加层：等最短显示时长，再淡出（holdLoading 时由游戏调用 finishLoading）
      if (!holdLoading) {
        loading?.dismiss();
      } else {
        // 兜底：游戏忘了 finishLoading 时别让 loading 永久盖住画面
        const holdTimeout = options.holdLoadingTimeoutMs ?? runtimeConfig.holdLoadingTimeoutMs ?? 30000;
        setTimeout(() => {
          if (loading?.active) {
            console.warn(
              `[HaoTSGame] holdLoading 超过 ${holdTimeout}ms 仍未调用 engine.finishLoading()，自动结束 loading`,
            );
            loading.dismiss();
          }
        }, Math.max(1, holdTimeout));
      }
      const gl = renderer.getContext();
      console.info(
        `[HaoTSGame] 微信小游戏启动：${initial.width}×${initial.height} @${basePixelRatio}x` +
          `（retina ${retina ? 'on' : 'off'}，设备 dpr ${devicePixelRatio.toFixed(2)}，` +
          `缓冲 ${gl.drawingBufferWidth}×${gl.drawingBufferHeight}），` +
          `物理 ${physicsMode}（${physics.kind ?? 'none'}）`,
      );
    }
  }

  const engine = new WeixinEngine();
  return engine;
}

function assetBase(): string {
  return (globalThis as { __HAOTS_ASSET_BASE__?: string }).__HAOTS_ASSET_BASE__ ?? 'assets';
}

export type { WeixinRapierModule };
