/**
 * 微信小游戏后端。
 *
 * 复用 `@haots/backend-three` 的渲染件（ThreeScene / ThreeUGUIRenderer / 图集 / Hao2D），
 * 只把平台壳换成 `wx`：画布、触摸输入、软键盘、音频、存储、按需加载的 Rapier。
 *
 * 游戏入口（`games/<name>/src/weixin/main.ts`）：
 * ```ts
 * import { installWeixinPlatform } from '@haots/backend-weixin/platform'; // 必须第一行
 * import { createWeixinEngine } from '@haots/backend-weixin';
 * import { createGame } from '../game';
 *
 * installWeixinPlatform();
 * const engine = createWeixinEngine();
 * createGame(engine);
 * void engine.boot();
 * ```
 */
export { createWeixinEngine, resolveWeixinPixelRatio, weixinWindowSize } from './engine';
export type { WeixinEngineHandle, WeixinEngineOptions, WeixinPhysicsMode } from './engine';
export {
  clearAssetCache,
  ensureAssetSubpackage,
  installWeixinPlatform,
  getScreenCanvas,
  onAssetProgress,
  WEIXIN_ASSET_BASE,
} from './platform';
export { WeixinInput } from './input';
export type { WeixinInputOptions } from './input';
export { WeixinAudio } from './audio';
export { WeixinStorage } from './storage';
export { WeixinLoadingScreen } from './loading';
export type { WeixinLoadingOptions } from './loading';
export { createWeixinPhysics, DeferredRapierPhysics } from './physics';
export type { WeixinPhysicsOptions, WeixinRapierModule } from './physics';
export { installWXWebAssemblyShim, loadSubpackage, resetSubpackageCache } from './wasm';
export { installWebGlobals } from './web-globals';
export { getWeixinRuntimeConfig, setWeixinRuntimeConfig } from './config';
export type { WeixinRuntimeConfig } from './config';
export { getWx, hasWx, runtimeRequire } from './wx';

export { wxCallNative, onWxEvent, registerGameMethod, callGame, installWxGameBridge, type WxCallOptions } from './bridge';
