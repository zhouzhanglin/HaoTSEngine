/**
 * 微信小游戏模块包装器注入的 `require`。
 *
 * 刻意不引入 `@types/node`：这里只声明实际用到的最小形态（可能不存在，
 * 浏览器 / Node ESM 里就是 `undefined`，所以类型带上 `undefined`）。
 */
declare const require: ((path: string) => unknown) | undefined;
