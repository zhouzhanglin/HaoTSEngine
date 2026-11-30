/**
 * `libs/hao2d.js` 的入口（微信 `libs` 分包，按需 require）。
 *
 * vendored 运行库是自包含 IIFE，只从 `globalThis.THREE` 取引擎实例，
 * 所以这里不 import three，产物里也就不会出现第二份 three。
 */
export { Hao2dThreeRuntime } from '../../packages/backend-three/vendor/hao2d-three.js';
