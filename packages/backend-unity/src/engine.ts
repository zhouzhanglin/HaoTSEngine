import {
  EngineBase,
  UGUIRoot,
  UIRoot,
  type EngineParts,
  type IEngine,
  type Vec3Like,
} from '@haots/core';
import { UnityAssets } from './assets';
import { UnityAudio } from './audio';
import { asPuertsBridge, type PuertsBridge } from './bridge';
import { UnityInput } from './input';
import { createUnityPhysics } from './physics';
import { UnityScene } from './scene';
import { UnityStorage } from './storage';
import { UnityUGUIRenderer } from './ui-ugui';
import { UIToolkitRenderer } from './ui-uitoolkit';

export interface UnityEngineOptions {
  /** C# 传入的桥接对象（HaoTSBridge.Instance） */
  bridge: PuertsBridge | unknown;
  gravity?: Vec3Like;
  /** 存储命名空间，默认 `haots`（C# 侧会再加 `haots/` 前缀与 DB TAG） */
  storagePrefix?: string;
}

/** Unity 端句柄：帧循环由 C# 驱动，因此暴露 tick；ugui 为 P0 复刻 UI 的入口 */
export interface UnityEngineHandle extends IEngine {
  tick(deltaSeconds: number): void;
  readonly ugui: UGUIRoot;
}

/**
 * 创建 Unity 后端引擎。
 *
 * 主循环由 HaoTSDriver.Update() 调用 HaoTSFrame(dt) 驱动，
 * 与 Web 端的 requestAnimationFrame 一一对应，帧顺序完全一致。
 */
export function createUnityEngine(options: UnityEngineOptions): UnityEngineHandle {
  const bridge = asPuertsBridge(options.bridge);

  // 物理：Unity 端**一律**用自带 PhysX。
  //
  // 为什么不切 Rapier：PhysX 在编辑器 / Android / iOS 上是同一套实现，
  // 一次验证即可覆盖所有平台；而 Rapier 依赖 WebAssembly，Puerts V8 运行时没有，
  // 切来切去等于「同一份游戏两套物理」，验证成本翻倍。
  // 代价：与 Web 端的 Rapier 数值不同 —— 需要精确轨迹一致的游戏别依赖物理，或按 physics.kind 分支。
  const physics = createUnityPhysics({ bridge, gravity: options.gravity });
  bridge.Log('[HaoTS] 物理: Unity PhysX（全平台统一；与 Web 端 Rapier 数值不同）');

  const scene = new UnityScene(bridge, { nativePhysics: true });
  const input = new UnityInput(bridge);
  const assets = new UnityAssets(bridge);
  const audio = new UnityAudio(bridge);
  const uiRenderer = new UIToolkitRenderer(bridge);
  const ui = new UIRoot(uiRenderer);
  // UGUI 复刻（P0）：core 算布局/状态机，Unity 只做 UnityEngine.UI 渲染
  const uguiRenderer = new UnityUGUIRenderer(bridge);
  const ugui = new UGUIRoot(uguiRenderer, {
    input,
    // 视口必须与 UnityInput 的指针同口径（面板像素 / 设计稿像素）：
    // UGUIGetScreenWidth/Height 是屏幕像素，与指针（RuntimePanelUtils 换算的
    // 面板坐标）差一个面板缩放，混用会让 EventSystem 的 raycast 整体偏移。
    // C# 渲染侧需要的「画布单位 → 屏幕像素」系数由 UnityUGUIRenderer 补。
    viewport: {
      width: input.viewport.width || 1280,
      height: input.viewport.height || 720,
    },
  });
  const storage = new UnityStorage(bridge, options.storagePrefix ?? 'haots');

  const parts: EngineParts = {
    scene,
    input,
    assets,
    physics,
    audio,
    ui,
    storage,
    onFrame: () => {
      /* Unity 侧渲染由引擎自身完成，这里无需操作 */
    },
    onDispose: () => {
      audio.stopAll();
      ugui.dispose();
      uiRenderer.dispose();
    },
    // 桥接层已对位置/旋转做 X 轴镜像（把 Unity 左手系翻回右手系），
    // 画面与 three 端同向，因此逻辑层不需要再翻转输入。
    viewMirrored: false,
  };

  class UnityGameEngine extends EngineBase {
    readonly ugui: UGUIRoot;

    constructor(parts: EngineParts, uguiRoot: UGUIRoot) {
      super(parts);
      this.ugui = uguiRoot;
      // beginFrame 之后、游戏逻辑之前：事件用本帧输入，布局先于渲染。
      // 视口用 input.viewport（面板像素，与指针同口径），见 UGUIRoot 装配处注释
      this.onUpdate((time) => {
        uguiRoot.setViewport(input.viewport.width || 1280, input.viewport.height || 720, input.viewport.dpi);
        uguiRoot.update(time);
      });
    }

    /** ScreenSpaceCamera 画布的渲染相机（引擎实体 id）；与 three 端 setUGUIWorldCamera 对称 */
    setUGUICanvasCamera(entityId: number): void {
      uguiRenderer.setCanvasCamera(entityId);
    }

    override tick(deltaSeconds: number): void {
      input.beginFrame();
      super.tick(deltaSeconds);
    }
  }

  return new UnityGameEngine(parts, ugui);
}
