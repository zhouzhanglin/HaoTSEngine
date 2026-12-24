import { setAstcTextureSupport } from './platform';
import { browserHttp } from './http';
import { browserFiles } from './files';
import * as THREE from 'three';
import {
  DESIGN_RESOLUTION,
  getRuntimePlatform,
  normalizeOS,
  setRuntimePlatform,
  setHttpTransport,
  setGameFileStorage,
  EngineBase,
  NullPhysicsWorld,
  UGUIRoot,
  UIRoot,
  type EngineParts,
  type IEngine,
  type Vec3Like,
} from '@haots/core';
import { createRapierPhysics } from '@haots/physics-rapier';
import { ThreeAssets } from './assets';
import { ThreeAudio } from './audio';
import { ThreeInput } from './input';
import { ThreeScene } from './scene';
import { BrowserStorage } from './storage';
import { CanvasTextMeasurer, ThreeUGUIRenderer } from './ugui';
import { SpriteAtlasIndex } from './sprite-atlas';
import { DomUIRenderer } from './ui-dom';
import { waitForRenderAssets } from './asset-readiness';
import { getThreePlatform } from './platform';
import { loadRemoteManifest } from './remote';

/**
 * 物理模式。
 *
 * - `eager`（浏览器默认）：`boot()` 立刻加载 Rapier WASM，与历史行为一致；
 * - `lazy`：`boot()` 不加载，游戏需要时 `await engine.physics.init()`（微信小游戏默认）；
 * - `off`：不挂物理实现（`NullPhysicsWorld`，`createBody` 抛错）。
 */
export type ThreePhysicsMode = 'eager' | 'lazy' | 'off';

/** Three 引擎句柄：在 IEngine 之上暴露 UGUIRoot（P0 复刻 UI 的入口） */
export interface ThreeEngineHandle extends IEngine {
  readonly ugui: UGUIRoot;
}

export interface ThreeEngineOptions {
  /** 挂载容器，默认 document.body */
  container?: HTMLElement;
  /** 复用已有 canvas，不传则自动创建 */
  canvas?: HTMLCanvasElement;
  width?: number;
  height?: number;
  antialias?: boolean;
  shadows?: boolean;
  pixelRatio?: number;
  gravity?: Vec3Like;
  assetBaseUrl?: string;
  /** UI 挂载容器，默认与 3D 容器相同 */
  uiContainer?: HTMLElement;
  /**
   * UI 设计稿宽度（CSS 像素）。
   *
   * 与 `uiReferenceHeight` 同时给出时按 **Expand** 缩放：系数取 `min(容器宽 / 设计稿宽,
   * 容器高 / 设计稿高)`，画布 = 容器尺寸 / 系数；与 Unity 的 PanelSettings
   * （ScaleWithScreenSize + `PanelScreenMatchMode.Expand`）逐像素对齐。
   *
   * 都不给时使用标准设计分辨率 `DESIGN_RESOLUTION`（1080×1920，Expand）。
   * 只给宽度时退回「按宽度缩放」：历史 demo 的构图按这条算，改动它会整体错位。
   */
  uiReferenceWidth?: number;
  /** UI 设计稿高度（CSS 像素），与宽度成对出现才启用 Expand 缩放 */
  uiReferenceHeight?: number;
  /**
   * 移动端拖动 / 滚动期间自动降分辨率（默认关闭）。
   *
   * 开启后用清晰度换滚动帧率：`pixelRatio` 临时降到 1.25，停手 0.5s 恢复。
   * 注意 UI 文本是纹理，降分辨率会让它在滚动时被下采样显示（发糊、出锯齿），
   * 界面以文字为主时建议保持关闭。
   */
  dynamicResolution?: boolean;
  /** 调试模式：把 renderer/scene 挂到 globalThis.__HAOTS_THREE__ 便于排查渲染问题 */
  debug?: boolean;
  /** 存储命名空间（localStorage 前缀），默认 `haots` */
  storagePrefix?: string;
  /** 物理模式，默认 `eager`（保持浏览器端历史行为） */
  physics?: ThreePhysicsMode;
}

/**
 * 解析 UI 设计分辨率。
 *
 * - 两个都没给 → 标准设计分辨率（1080×1920 + Expand），新游戏不用再写一行配置；
 * - 两个都给 → 按 Expand 缩放；
 * - 只给了宽度 → 参考高度留空，退回「按宽度缩放」（历史 demo 的 390 宽设计稿走这条）。
 */
function resolveUiReference(options: ThreeEngineOptions): {
  width?: number;
  height?: number;
} {
  if (options.uiReferenceWidth === undefined && options.uiReferenceHeight === undefined) {
    return { width: DESIGN_RESOLUTION.width, height: DESIGN_RESOLUTION.height };
  }
  return { width: options.uiReferenceWidth, height: options.uiReferenceHeight };
}

/**
 * 创建 Three.js 后端引擎。
 *
 * 注意：`boot()` 会先加载 Rapier WASM，然后启动 requestAnimationFrame 主循环。
 * 游戏代码只通过 IEngine 使用它，永远不需要知道 three 的存在。
 */
export function createThreeEngine(options: ThreeEngineOptions = {}): ThreeEngineHandle {
  // WeChat installs its own runtime before creating the shared Three engine.
  if (getRuntimePlatform().runtime === 'unknown') {
    const nav = (globalThis as { navigator?: { userAgent?: string } }).navigator;
    setRuntimePlatform({ runtime: 'web', os: normalizeOS(nav?.userAgent) });
  }
  if (getRuntimePlatform().runtime === 'web') {
    setHttpTransport(browserHttp);
    setGameFileStorage(browserFiles);
  }
  const container = options.container ?? document.body;
  const canvas = options.canvas ?? getThreePlatform().createCanvas();

  if (!canvas.parentElement) {
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.outline = 'none';
    container.appendChild(canvas);
  }

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: options.antialias ?? true });
  setAstcTextureSupport(renderer.extensions.has('WEBGL_compressed_texture_astc'));
  const basePixelRatio = options.pixelRatio ?? Math.min(getThreePlatform().devicePixelRatio() || 1, 2);
  renderer.setPixelRatio(basePixelRatio);
  /**
   * 移动端拖动 / 滚动期间降分辨率（像素填充率是 UI 全屏堆叠时的 GPU 大头）。
   * 默认关闭：UI 文本是纹理，降分辨率会让滚动时的文字被下采样（发糊 + 锯齿）。
   */
  const coarsePointer =
    (typeof window.matchMedia === 'function' &&
      (window.matchMedia('(pointer: coarse)').matches ||
        window.matchMedia('(any-pointer: coarse)').matches)) ||
    (typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0);
  const dynamicResolution = (options.dynamicResolution ?? false) && coarsePointer;
  const dragPixelRatio = Math.min(basePixelRatio, 1.25);
  let restoreHighResAt = 0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // 与 Unity 端保持一致：两边都用 Khronos PBR Neutral
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  if (options.shadows ?? true) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }

  // 把 renderer 交给场景：IBL 的 PMREMGenerator 需要真实 GL 上下文
  const scene = new ThreeScene(renderer);
  // 设计分辨率：显式给了就照用，都没给就用标准（1080×1920 + Expand）
  const uiReference = resolveUiReference(options);
  const uiRenderer = new DomUIRenderer(
    options.uiContainer ?? container,
    uiReference.width,
    uiReference.height,
  );
  // 输入要拿 UI 缩放系数把 CSS 像素换算成设计稿像素，所以 uiRenderer 必须先建好
  const input = new ThreeInput(canvas, () => uiRenderer.uiScale);
  const physicsMode = options.physics ?? 'eager';
  const physics =
    physicsMode === 'off' ? new NullPhysicsWorld() : createRapierPhysics({ gravity: options.gravity });
  // 资产基址写进全局：sprite-atlas / ui-dom / remote 解析都读它，保证一处配置处处一致。
  // 优先级：显式 options > 页面预置的全局（部署到子路径 / CDN 时由构建注入）> 默认 /assets
  const assetBaseUrl =
    options.assetBaseUrl ??
    (globalThis as { __HAOTS_ASSET_BASE__?: string }).__HAOTS_ASSET_BASE__ ??
    '/assets';
  (globalThis as { __HAOTS_ASSET_BASE__?: string }).__HAOTS_ASSET_BASE__ = assetBaseUrl;
  const assets = new ThreeAssets(assetBaseUrl);
  const audio = new ThreeAudio(assetBaseUrl);
  const ui = new UIRoot(uiRenderer);
  // UGUI 复刻（P0）：core 算布局/状态机，这里只做第二个渲染 pass
  const uguiRenderer = new ThreeUGUIRenderer(renderer, {
    loadTexture: async (path) => {
      // rt://<相机实体 id>：RawImage 引用相机的离屏渲染目标（3D → RenderTexture → UI）
      if (path.startsWith('rt://')) {
        const cameraId = Number(path.slice(5));
        const target = scene.getRenderTexture(cameraId);
        if (!target) throw new Error(`[HaoTSGame] rt://${cameraId} 对不上任何带 renderTexture 的相机`);
        return target.texture;
      }
      return (await assets.loadTexture(path)).native as THREE.Texture;
    },
    releaseTexture: (path) => {
      if (!path.startsWith('rt://')) assets.release(path);
    },
    screenScale: () => uiRenderer.uiScale,
    // 图集 / 九宫格元数据：与 Unity 端 Resources/haots/atlas 同源（atlas.json + slices.json）
    spriteAtlas: new SpriteAtlasIndex(),
  });
  assets.registerUnloadHook(() => uguiRenderer.unloadUnusedTextures((p) => assets.isPersistent(p)));
  assets.registerUnloadHook(() => scene.unloadUnusedTextures((p) => assets.isPersistent(p)));
  const ugui = new UGUIRoot(uguiRenderer, {
    input,
    textMeasurer: new CanvasTextMeasurer(),
    viewport: {
      width: input.viewport.width || 1280,
      height: input.viewport.height || 720,
    },
  });
  // WorldSpace 指针命中：只有存在 WorldSpace 根画布时才走射线命中。
  // 没有 WorldSpace 画布时必须返回 null 让输入层回落常规屏幕映射 ——
  // 否则 Overlay / ScreenSpaceCamera 画布的指针会被丢到视口外，
  // uGUI 按钮永远点不到（air-strike 主菜单点击失效的根因）。
  // WorldSpace 画布存在但射线未命中面板时，显式把指针放到视口外
  // （不误触 Overlay UI，也不作为摇杆原点）。
  input.worldHitTest = (clientX: number, clientY: number) => {
    if (!uguiRenderer.hasWorldSpaceCanvas) return null;
    return uguiRenderer.hitTestWorld(clientX, clientY) ?? { x: -100000, y: -100000 };
  };
  const storage = new BrowserStorage(options.storagePrefix ?? 'haots');

  /**
   * 三段式渲染：3D → 线性 HDR RT → 色调映射成 8bit sRGB 合成缓冲 → UGUI 线性叠加 → 呈现。
   *
   * 为什么要绕这一圈：three 默认「shader 里编码成 sRGB → 直接写画布默认帧缓冲」，
   * alpha 混合发生在**编码后**的值上（gamma 空间）；而 Unity 工程是 Linear 色彩空间，
   * UGUI 的半透明遮罩是**线性空间混合**。同一个 `{a: 0.68}` 黑色遮罩，gamma 混合会把
   * 暗部压得更狠（背景 80 → 31 vs 49），两端观感明显不同。
   *
   * 三步各自的原因：
   * 1) 3D 渲进 HalfFloat 线性 RT：渲染到 RT 时 three 会关掉 tone mapping 并保持线性输出
   *    （见 WebGLPrograms.getParameters），高光要靠 HalfFloat 保留；
   * 2) 全屏 pass 把 HDR 结果做色调映射写进 8bit **sRGB 内部格式**的合成缓冲。这一步必须在
   *    UGUI 之前：Unity 的 Overlay Canvas 不参与后处理，UI 颜色是原值；若 UI 一起进色调
   *    映射，纯白 255 会被 Neutral 压到 240（1.0 → 0.88）。色调映射只能在
   *    `renderTarget === null` 时由 three 自动注入，所以这里自带一份 Neutral 实现；
   * 3) UGUI 画进合成缓冲：缓冲是 sRGB 内部格式，硬件会把目标解码成线性再混合、写回时
   *    再编码，等于 Unity Linear 下的 UGUI 混合，遮罩暗度才对得上；
   * 4) 合成缓冲原样拷到画布（sRGB 纹理 → sRGB 画布，数值不变，**不能再映射一次**）。
   *
   * 代价：两张全分辨率 RT + 两次全屏绘制。
   */
  const sceneTarget = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
    // 画布开 antialias 时用 MSAA 的 RT 顶替（否则拷贝会让抗锯齿失效）
    samples: renderer.getContextAttributes()?.antialias ? 4 : 0,
  });
  sceneTarget.texture.generateMipmaps = false;

  /** 合成缓冲：8bit + sRGB 内部格式 —— UGUI 的 alpha 混合由硬件在线性空间完成 */
  const compositeTarget = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.UnsignedByteType,
    colorSpace: THREE.SRGBColorSpace,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
  });
  compositeTarget.texture.generateMipmaps = false;

  const blitCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // 场景 → 合成缓冲：色调映射在这里做（渲染到 RT 时 three 不会自动注入 tonemapping）
  const tonemapMaterial = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: sceneTarget.texture },
      toneMappingExposure: { value: renderer.toneMappingExposure },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      #include <tonemapping_pars_fragment>
      uniform sampler2D tDiffuse;
      varying vec2 vUv;
      void main() {
        vec3 color = texture2D(tDiffuse, vUv).rgb;
      #ifdef HAOTS_NO_TONEMAP
        gl_FragColor = vec4(color, 1.0);
      #else
        gl_FragColor = vec4(NeutralToneMapping(color), 1.0);
      #endif
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
  const tonemapScene = new THREE.Scene();
  const tonemapQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), tonemapMaterial);
  tonemapQuad.frustumCulled = false;
  tonemapScene.add(tonemapQuad);

  // 合成缓冲 → 画布：sRGB 纹理取样（硬件解码）→ 输出 sRGB（硬件编码），数值不变
  const presentScene = new THREE.Scene();
  const presentQuad = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicMaterial({
      map: compositeTarget.texture,
      depthTest: false,
      depthWrite: false,
      // 合成缓冲已是最终像素，再映射一次会把 UI 压暗
      toneMapped: false,
    }),
  );
  presentQuad.frustumCulled = false;
  presentScene.add(presentQuad);

  /** 曝光/开关跟着 renderer 走（游戏可能改 toneMappingExposure 或整个关掉 tone mapping） */
  let tonemapDisabled = false;
  const syncTonemapMaterial = (): void => {
    tonemapMaterial.uniforms.toneMappingExposure.value = renderer.toneMappingExposure;
    const disabled = renderer.toneMapping === THREE.NoToneMapping;
    if (disabled === tonemapDisabled) return;
    tonemapDisabled = disabled;
    const defines = (tonemapMaterial.defines ?? {}) as Record<string, string>;
    if (disabled) defines.HAOTS_NO_TONEMAP = '';
    else delete defines.HAOTS_NO_TONEMAP;
    tonemapMaterial.defines = defines;
    tonemapMaterial.needsUpdate = true;
  };

  const bufferSize = new THREE.Vector2();

  /** 让 RT 尺寸跟随画布后备缓冲（resize 与 dynamicResolution 换 pixelRatio 都要走这里） */
  const syncFrameTargetSize = (): void => {
    renderer.getDrawingBufferSize(bufferSize);
    const width = Math.max(1, Math.floor(bufferSize.x));
    const height = Math.max(1, Math.floor(bufferSize.y));
    if (sceneTarget.width !== width || sceneTarget.height !== height) {
      sceneTarget.setSize(width, height);
    }
    if (compositeTarget.width !== width || compositeTarget.height !== height) {
      compositeTarget.setSize(width, height);
    }
  };

  const resize = (): void => {
    const width = options.width ?? (container.clientWidth || window.innerWidth);
    const height = options.height ?? (container.clientHeight || window.innerHeight);
    renderer.setSize(width, height, false);
    syncFrameTargetSize();
    scene.setAspect(width / Math.max(height, 1));
  };
  resize();

  let rafId = 0;
  let last = 0;
  let running = false;

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);
  window.addEventListener('resize', resize);

  let nextPreviewMetricsAt = 0;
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
      // 移动端拖动 / 滚动期间降分辨率，停手 0.5s 后恢复（默认关闭，见 dynamicResolution）
      if (dynamicResolution) {
        const now = performance.now();
        if (input.pointer.down) restoreHighResAt = now + 500;
        const target = now < restoreHighResAt ? dragPixelRatio : basePixelRatio;
        if (Math.abs(renderer.getPixelRatio() - target) > 0.01) renderer.setPixelRatio(target);
      }

      // 相机 → RenderTexture 的离屏 pass 先行（RawImage 引用的 rt:// 纹理在这里更新）
      scene.renderRenderTextureCameras();

      // 主画面：3D → 线性 HDR RT（此时不能做色彩编码，否则下面的 UI 混合又回到 gamma 空间）
      syncFrameTargetSize();
      syncTonemapMaterial();
      renderer.setRenderTarget(sceneTarget);
      renderer.setClearColor(scene.background, 1);
      renderer.render(scene.root, scene.activeCamera);

      // 色调映射 → 8bit sRGB 合成缓冲（必须在 UGUI 之前，UI 不参与后处理）
      renderer.setRenderTarget(compositeTarget);
      renderer.render(tonemapScene, blitCamera);

      // UGUI 叠在已映射的画面上：sRGB 目标保证 alpha 混合在线性空间完成，与 Unity 一致
      if (ugui.objectCount > 0) uguiRenderer.render();

      // 原样呈现到画布
      renderer.setRenderTarget(null);
      renderer.render(presentScene, blitCamera);
      const report = (globalThis as { __HAOTS_PREVIEW_METRICS__?: (metrics: { textureCount: number; geometryCount: number }) => void }).__HAOTS_PREVIEW_METRICS__;
      if (report) {
        const now = performance.now();
        if (now >= nextPreviewMetricsAt) {
          nextPreviewMetricsAt = now + 1000;
          report({ textureCount: renderer.info.memory.textures, geometryCount: renderer.info.memory.geometries });
        }
      }
    },
    onDispose: () => {
      running = false;
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      window.removeEventListener('resize', resize);
      input.dispose();
      ugui.dispose();
      uiRenderer.dispose();
      scene.dispose();
      tonemapQuad.geometry.dispose();
      tonemapMaterial.dispose();
      presentQuad.geometry.dispose();
      (presentQuad.material as THREE.Material).dispose();
      sceneTarget.dispose();
      compositeTarget.dispose();
      renderer.dispose();
    },
  };

  if (options.debug) {
    (globalThis as any).__HAOTS_THREE__ = {
      renderer,
      scene,
      get camera() {
        return scene.activeCamera;
      },
    };
  }

  class ThreeEngine extends EngineBase {
    readonly ugui: UGUIRoot;

    constructor(parts: EngineParts, uguiRoot: UGUIRoot) {
      super(parts);
      this.ugui = uguiRoot;
      // 布局/事件在游戏逻辑前驱动，渲染顺序：主场景 → UGUI Overlay pass
      this.onUpdate((time) => {
        uguiRoot.setViewport(input.viewport.width || 1280, input.viewport.height || 720, input.viewport.dpi);
        uguiRoot.update(time);
      });
    }

    /** WorldSpace 画布的渲染/命中相机（游戏主相机）；与 Unity 端 setUGUICanvasCamera 对称 */
    setUGUIWorldCamera(camera: THREE.Camera | null): void {
      uguiRenderer.setWorldCamera(camera);
    }

    /**
     * ScreenSpaceCamera 画布的渲染相机（实体 id）。
     *
     * Web 端 UGUI 始终由 ThreeUGUIRenderer 自带的透视相机渲染（fov 按画布高度与
     * planeDistance 反推，与 Unity 的 ScreenSpaceCamera 同口径），所以这里不消费实体
     * 相机——保留方法只为与 Unity 端的 `engine.setUGUICanvasCamera(id)` 调用同构。
     */
    setUGUICanvasCamera(_entityId: number): void {
      /* Web 端内置 UI 相机，无需注入 */
    }

    override async waitForFirstFrame(): Promise<void> {
      await waitForRenderAssets();
      // 手机 WebView 上 rAF 不等于 WebGL 已合成；等引擎自己的 onFrame 真正跑过 3 帧
      await this.waitForRenderedFrames(3);
    }

    override async boot(): Promise<void> {
      // 远程清单（assets/remote.json）要在游戏加载任何资源之前就位：
      // 它只决定 URL 映射，本地小文件，读不到时静默降级为「全部走本地包」
      await loadRemoteManifest();
      await super.boot();
      if (running) return;
      running = true;
      last = performance.now();

      const loop = (): void => {
        if (!running) return;
        rafId = requestAnimationFrame(loop);
        const now = performance.now();
        const dt = (now - last) / 1000;
        last = now;
        this.tick(dt);
      };
      rafId = requestAnimationFrame(loop);
    }
  }

  return new ThreeEngine(parts, ugui);
}
