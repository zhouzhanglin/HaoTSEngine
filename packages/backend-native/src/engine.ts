import * as THREE from 'three';
import {
  DESIGN_RESOLUTION,
  EngineBase,
  NullPhysicsWorld,
  NullUIRenderer,
  UGUIRoot,
  UIRoot,
  type EngineParts,
  type IEngine,
  type Vec3Like,
} from '@haots/core';
import { waitForRenderAssets } from '@haots/backend-three/asset-readiness';
import { ThreeAssets } from '@haots/backend-three/assets';
import { loadRemoteManifest } from '@haots/backend-three/remote';
import { ThreeScene } from '@haots/backend-three/scene';
import { SpriteAtlasIndex } from '@haots/backend-three/sprite-atlas';
import { CanvasTextMeasurer, ThreeUGUIRenderer } from '@haots/backend-three/ugui';
import { NativeAudio } from './audio';
import { NativeInput } from './input';
import { NativePhysicsWorld } from './physics';
import { getNativeHost, installNativePlatform } from './platform';
import { NativeStorage } from './storage';

export interface NativeEngineOptions {
  antialias?: boolean;
  shadows?: boolean;
  pixelRatio?: number;
  gravity?: Vec3Like;
  physics?: 'eager' | 'lazy' | 'off';
  storagePrefix?: string;
  assetBaseUrl?: string;
}

export interface NativeEngineHandle extends IEngine {
  readonly ugui: UGUIRoot;
  setUGUICanvasCamera(entityId: number): void;
  setUGUIWorldCamera(camera: THREE.Camera | null): void;
}

export function createNativeEngine(options: NativeEngineOptions = {}): NativeEngineHandle {
  const assetBase = options.assetBaseUrl ?? 'assets';
  installNativePlatform({ assetBase });

  const host = getNativeHost();
  const initial = host.getWindowMetrics();
  const canvas = host.createCanvas(initial.width, initial.height);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: options.antialias ?? true });
  // 默认 framebuffer 必须使用实际 drawable 像素比。
  const pixelRatio = Math.max(initial.pixelRatio || 1, 1);
  renderer.setPixelRatio(pixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  if (options.shadows ?? true) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }

  const uiScale = (): number => {
    const m = host.getWindowMetrics();
    return Math.min(m.width / DESIGN_RESOLUTION.width, m.height / DESIGN_RESOLUTION.height);
  };

  const scene = new ThreeScene(renderer);
  const input = new NativeInput(uiScale);
  const assets = new ThreeAssets(assetBase);
  const audio = new NativeAudio(assetBase);
  const storage = new NativeStorage(options.storagePrefix ?? 'haots');
  const ui = new UIRoot(new NullUIRenderer());
  const physicsMode = options.physics ?? 'eager';
  const physics = physicsMode === 'off' ? new NullPhysicsWorld() : new NativePhysicsWorld(options.gravity);

  const uguiRenderer = new ThreeUGUIRenderer(renderer, {
    loadTexture: async (path) => {
      if (path.startsWith('rt://')) {
        const cameraId = Number(path.slice(5));
        const target = scene.getRenderTexture(cameraId);
        if (!target) throw new Error(`[HaoTSGame] rt://${cameraId} 找不到相机渲染目标`);
        return target.texture;
      }
      return (await assets.loadTexture(path)).native as THREE.Texture;
    },
    releaseTexture: (path) => {
      if (!path.startsWith('rt://')) assets.release(path);
    },
    screenScale: uiScale,
    spriteAtlas: new SpriteAtlasIndex(),
  });
  assets.registerUnloadHook(() => uguiRenderer.unloadUnusedTextures((p) => assets.isPersistent(p)));
  assets.registerUnloadHook(() => scene.unloadUnusedTextures((p) => assets.isPersistent(p)));

  const ugui = new UGUIRoot(uguiRenderer, {
    input,
    textMeasurer: new CanvasTextMeasurer(),
    viewport: { width: input.viewport.width || 1080, height: input.viewport.height || 1920 },
  });

  input.worldHitTest = (clientX: number, clientY: number) => {
    if (!uguiRenderer.hasWorldSpaceCanvas) return null;
    return uguiRenderer.hitTestWorld(clientX, clientY) ?? { x: -100000, y: -100000 };
  };

  // Three-stage linear HDR -> NeutralToneMapping -> sRGB composite -> UGUI -> present (matches backend-three)
  const sceneTarget = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
    samples: 0,
  });
  sceneTarget.texture.generateMipmaps = false;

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
  const tonemapMaterial = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: sceneTarget.texture },
      toneMappingExposure: { value: renderer.toneMappingExposure },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
    `,
    fragmentShader: `
      #include <tonemapping_pars_fragment>
      uniform sampler2D tDiffuse;
      varying vec2 vUv;
      void main() {
        vec3 color = texture2D(tDiffuse, vUv).rgb;
        gl_FragColor = vec4(NeutralToneMapping(color), 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
  const tonemapScene = new THREE.Scene();
  const tonemapQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), tonemapMaterial);
  tonemapQuad.frustumCulled = false;
  tonemapScene.add(tonemapQuad);

  const presentScene = new THREE.Scene();
  const presentQuad = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicMaterial({
      map: compositeTarget.texture,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  presentQuad.frustumCulled = false;
  presentScene.add(presentQuad);

  const bufferSize = new THREE.Vector2();
  const syncTargetSizes = (): void => {
    renderer.getDrawingBufferSize(bufferSize);
    const drawableRatio = Math.max(renderer.getPixelRatio(), 1);
    const renderRatio = Math.min(drawableRatio, Math.max(options.pixelRatio ?? Math.min(drawableRatio, 2), 0.1));
    const scale = renderRatio / drawableRatio;
    const w = Math.max(1, Math.floor(bufferSize.x * scale));
    const h = Math.max(1, Math.floor(bufferSize.y * scale));
    if (sceneTarget.width !== w || sceneTarget.height !== h) sceneTarget.setSize(w, h);
    if (compositeTarget.width !== w || compositeTarget.height !== h) compositeTarget.setSize(w, h);
  };

  let lastWinW = 0;
  let lastWinH = 0;
  let lastWinDpr = 0;
  let lastDrawableW = 0;
  let lastDrawableH = 0;
  const resize = (): void => {
    const m = host.getWindowMetrics();
    lastWinW = m.width;
    lastWinH = m.height;
    lastWinDpr = m.pixelRatio || 1;
    lastDrawableW = m.drawableWidth ?? 0;
    lastDrawableH = m.drawableHeight ?? 0;
    renderer.setPixelRatio(Math.max(lastWinDpr, 1));
    renderer.setSize(m.width, m.height, false);
    syncTargetSizes();
    scene.setAspect(m.width / Math.max(m.height, 1));
  };
  const syncWindowResizeIfNeeded = (): void => {
    const m = host.getWindowMetrics();
    const dpr = m.pixelRatio || 1;
    if (m.width !== lastWinW || m.height !== lastWinH || Math.abs(dpr - lastWinDpr) > 0.01 ||
        (m.drawableWidth ?? 0) !== lastDrawableW || (m.drawableHeight ?? 0) !== lastDrawableH) {
      resize();
    }
  };
  resize();
  input.onResize = () => resize();

  let rafId = 0;
  let last = 0;
  let running = false;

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
      scene.renderRenderTextureCameras();
      syncTargetSizes();
      tonemapMaterial.uniforms.toneMappingExposure.value = renderer.toneMappingExposure;

      renderer.setRenderTarget(sceneTarget);
      renderer.setClearColor(scene.background, 1);
      renderer.render(scene.root, scene.activeCamera);

      renderer.setRenderTarget(compositeTarget);
      renderer.render(tonemapScene, blitCamera);

      if (ugui.objectCount > 0) uguiRenderer.render();

      renderer.setRenderTarget(null);
      renderer.render(presentScene, blitCamera);
    },
    onDispose: () => {
      running = false;
      cancelAnimationFrame(rafId);
      input.dispose();
      ugui.dispose();
      scene.dispose();
      sceneTarget.dispose();
      compositeTarget.dispose();
      renderer.dispose();
    },
  };

  class NativeEngine extends EngineBase {
    readonly ugui: UGUIRoot;

    constructor() {
      super(parts);
      this.ugui = ugui;
      this.onUpdate((time) => {
        input.poll();
        syncWindowResizeIfNeeded();
        ugui.setViewport(input.viewport.width || 1080, input.viewport.height || 1920, input.viewport.dpi);
        ugui.update(time);
      });
    }

    setUGUIWorldCamera(camera: THREE.Camera | null): void {
      uguiRenderer.setWorldCamera(camera);
    }

    setUGUICanvasCamera(_entityId: number): void {
      /* 内置 UI 透视相机，无需注入 */
    }

    override async waitForFirstFrame(): Promise<void> {
      await waitForRenderAssets();
      await this.waitForRenderedFrames(2);
    }

    override async boot(): Promise<void> {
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

  return new NativeEngine();
}
