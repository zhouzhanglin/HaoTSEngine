/**
 * 微信构建专用占位（esbuild onResolve 把 `vendor/hao2d-three.js` 指到这里）。
 *
 * 真正的运行库（84KB）被单独打成 `libs/hao2d.js`，放进 `libs` 分包，
 * 由 `packages/backend-weixin/src/platform.ts` 的 `loadModule('hao2d')` 按需 require。
 * 主包里保留这个空壳，只是为了让 `hao2d.ts` 里的动态 import 有东西可解析。
 */
export const Hao2dThreeRuntime = undefined;
