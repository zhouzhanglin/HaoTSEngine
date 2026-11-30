import * as THREE from 'three';
import { assertResPath, type AssetPreloadOptions, type IAssetManager } from '@haots/core';
import { loadGltfLoader } from './gltf';
import { getThreePlatform, loadTextureFromUrl } from './platform';
import { loadRemoteManifest, preloadRemoteTag, preloadRemoteTags, resolveAssetUrl } from './remote';

/**
 * Web 资产加载：res:// → 静态目录。
 * 资源目录由 tools/asset-pipeline 从 assets/ 同步过来，保证与 Unity 端同源。
 *
 * 所有 IO 都走 {@link getThreePlatform}：浏览器是 fetch / Image，
 * 微信小游戏是 wx 文件系统 / wx.createImage，同一个类两端都能用。
 */
export class ThreeAssets implements IAssetManager {
  constructor(private readonly baseUrl = '/assets') {}

  private url(path: string): string {
    // 命中远程清单（manifest 的 remote.dirs）→ CDN 地址；否则本地静态目录，行为不变
    return resolveAssetUrl(`res://${assertResPath(path)}`, this.baseUrl);
  }

  /** 按 tag 预热远程资源（tag 由 edit:assets 的目录配置产生） */
  async preloadByTag(tag: string, options?: AssetPreloadOptions): Promise<void> {
    await preloadRemoteTag(tag, options);
  }

  /** 多 tag 预热（并集去重） */
  async preloadByTags(tags: readonly string[], options?: AssetPreloadOptions): Promise<void> {
    await preloadRemoteTags(tags, options);
  }

  /** 模型目录（glTF 外部贴图 / bin 的相对基址） */
  private baseOf(path: string): string {
    return this.url(path).replace(/[^/]*$/, '');
  }

  async loadModel(path: string): Promise<{ path: string; native: unknown; dispose: () => void }> {
    // 清单决定「res:// → 实际 URL」（带 hash / CDN）；首次用到时再拉一次即可（幂等、有缓存）
    await loadRemoteManifest();
    const GLTFLoader = await loadGltfLoader();
    // 不用 loader.loadAsync(url)：它走 FileLoader → fetch / XMLHttpRequest，
    // 小游戏里两者都没有。这里由平台读二进制，再交给 parseAsync。
    const buffer = await getThreePlatform().loadArrayBuffer(this.url(path));
    const gltf = await new GLTFLoader().parseAsync(buffer, this.baseOf(path));
    return {
      path,
      native: gltf.scene,
      dispose: () => {
        gltf.scene.traverse((child: any) => {
          child.geometry?.dispose?.();
          const material = child.material;
          if (Array.isArray(material)) material.forEach((m: any) => m.dispose?.());
          else material?.dispose?.();
        });
      },
    };
  }

  async loadTexture(path: string): Promise<{ path: string; native: unknown; dispose: () => void }> {
    await loadRemoteManifest();
    const texture = await loadTextureFromUrl(this.url(path), { colorSpace: THREE.SRGBColorSpace });
    return { path, native: texture, dispose: () => texture.dispose() };
  }

  async loadAudio(path: string): Promise<{ path: string; native: unknown; dispose: () => void }> {
    await loadRemoteManifest();
    return { path, native: this.url(path), dispose: () => undefined };
  }

  async exists(path: string): Promise<boolean> {
    await loadRemoteManifest();
    const url = this.url(path);
    const platform = getThreePlatform();
    if (platform.exists) return platform.exists(url);
    try {
      await platform.loadArrayBuffer(url);
      return true;
    } catch {
      return false;
    }
  }
}
