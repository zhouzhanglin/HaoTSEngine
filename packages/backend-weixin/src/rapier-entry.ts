/**
 * 物理分包入口（**只被打进 `weixin/physics/rapier.js`，不在主包里**）。
 *
 * 主包之所以不带 Rapier，是因为 `@haots/physics-rapier` 静态 import 了
 * `@dimforge/rapier3d-compat`（wasm 以 base64 内嵌，约 2.6MB）。把这一份
 * 单独打进物理分包后：
 *   - 主包体积只算游戏 + three；
 *   - 不用物理的游戏永远不下载这 2.6MB。
 *
 * `tools/build-weixin.mjs` 用 esbuild 把它打成 CommonJS，
 * `backend-weixin/src/physics.ts` 在 `await engine.physics.init()` 时
 * `wx.loadSubpackage` + `require` 引入。
 */
import { createRapierPhysics, preloadRapier } from '@haots/physics-rapier';

export { createRapierPhysics, preloadRapier };
