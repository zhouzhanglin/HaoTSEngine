import type { GLTFLoader as GLTFLoaderClass } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { getThreePlatform, loadTextureFromUrl } from './platform';
import type { Loader, Texture } from 'three';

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

/** Resolve glTF sidecar paths using the same rules as Three.js LoaderUtils. */
function resolveGltfUri(uri: string, base: string): string {
  if (/^(https?:)?\/\//i.test(uri) || /^(data:|blob:)/i.test(uri)) return uri;
  if (/^https?:\/\//i.test(base) && uri.startsWith('/')) {
    return base.replace(/(^https?:\/\/[^/]+).*/i, '$1') + uri;
  }
  return base + uri;
}

/** Route external glTF buffers and images through the active resource loader. */
export function configureAstcGltfLoader(loader: InstanceType<typeof GLTFLoaderClass>): void {
  // The native loader implements ASTC directly and has no register method.
  if (typeof loader.register !== 'function') return;
  loader.register((parser) => {
    const originalLoadBuffer = parser.loadBuffer.bind(parser);
    parser.loadBuffer = (index: number) => {
      const uri = parser.json.buffers?.[index]?.uri;
      if (typeof uri !== 'string' || /^(data:|blob:)/i.test(uri)) return originalLoadBuffer(index);
      return getThreePlatform().loadArrayBuffer(resolveGltfUri(uri, parser.options.path));
    };
    return {
      name: 'HAOTS_resources',
      loadTexture(index: number) {
        const sourceIndex = parser.json.textures?.[index]?.source;
        const image = parser.json.images?.[sourceIndex];
        if (typeof image?.uri !== 'string' || /^(data:|blob:)/i.test(image.uri)) return null;
        const adapter = {
          load(url: string, onLoad: (texture: Texture) => void, _progress: unknown, onError: (error: unknown) => void) {
            void loadTextureFromUrl(url).then(onLoad, onError);
          },
        };
        return parser.loadTextureImage(index, sourceIndex, adapter as unknown as Loader);
      },
    };
  });
}
