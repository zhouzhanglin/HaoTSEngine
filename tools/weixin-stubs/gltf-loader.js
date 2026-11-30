/**
 * 微信构建专用占位（esbuild onResolve 把 `three/examples/jsm/loaders/GLTFLoader.js` 指到这里）。
 *
 * 真正的 GLTFLoader（43KB）被单独打成 `libs/gltf.js`，由
 * `packages/backend-weixin/src/platform.ts` 的 `loadModule('gltf')` 按需 require。
 * 正常路径不会 new 到它 —— 走的是 `backend-three/src/gltf.ts` 的 `loadGltfLoader()`。
 */
export class GLTFLoader {
  constructor() {
    throw new Error('[HaoTSGame] GLTFLoader 未按需加载：请通过 loadGltfLoader() 使用');
  }
}
