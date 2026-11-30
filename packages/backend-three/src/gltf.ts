import type { GLTFLoader as GLTFLoaderClass } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { getThreePlatform } from './platform';

/**
 * 按需拿 `GLTFLoader`。
 *
 * 为什么单独收口：GLTFLoader + BufferGeometryUtils 大约 43KB，只有真正加载模型
 * （`MeshDesc.asset` / `assets.loadModel`）时才需要。平台提供 `loadModule('gltf')` 时
 * （微信小游戏）由 libs 分包下发；浏览器直接走构建期的动态 import。
 *
 * 微信端的 `libs/gltf.js` 是 `external: three` 构建的，靠全局 `THREE` 共享引擎实例
 * （`installWeixinPlatform()` 负责挂上），否则会出现两份 three、`instanceof` 判定失效。
 */
let cached: typeof GLTFLoaderClass | null = null;

export async function loadGltfLoader(): Promise<typeof GLTFLoaderClass> {
  if (cached) return cached;

  const platform = getThreePlatform();
  const module = platform.loadModule
    ? await platform.loadModule<{ GLTFLoader?: typeof GLTFLoaderClass }>('gltf')
    : await import('three/examples/jsm/loaders/GLTFLoader.js');

  const loader = module?.GLTFLoader;
  if (!loader) {
    throw new Error('[HaoTSGame] 没有拿到 GLTFLoader（微信端检查 libs 分包与 libs/gltf.js）');
  }
  cached = loader;
  return loader;
}
