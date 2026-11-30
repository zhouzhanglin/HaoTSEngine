/**
 * `libs/gltf.js` 的入口（微信 `libs` 分包，按需 require）。
 *
 * 构建时把 `three` 别名成 `three-global` 垫片（从 `globalThis.THREE` 取同名导出），
 * 于是产物里只有 GLTFLoader + BufferGeometryUtils（约 43KB），不会出现第二份 three。
 */
export { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
