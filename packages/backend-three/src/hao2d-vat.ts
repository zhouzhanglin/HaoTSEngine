import { assertResPath, getRuntimePlatform } from '@haots/core';
import { DataTexture, RGBAFormat, SRGBColorSpace, type Object3D, type Texture } from 'three';
import { trackRenderAsset } from './asset-readiness';
import { loadHao2dRuntime } from './hao2d';
import { getThreePlatform, loadTextureFromUrl } from './platform';
import { loadRemoteManifest, resolveAssetUrl } from './remote';

export interface Hao2dVatOptions {
  parent?: Object3D;
  count?: number;
  maxInstances?: number;
  defaultClip?: string;
  loop?: boolean;
  unitScale?: number;
}

export interface Hao2dVatView {
  readonly group: Object3D;
  readonly count: number;
  readonly maxInstances: number;
  readonly clips: readonly string[];
  setCount(count: number): void;
  /** x、y 单位为烘焙像素，rotation 单位为弧度。 */
  setTransform(index: number, x: number, y: number, rotation?: number, scaleX?: number, scaleY?: number, z?: number): void;
  play(index: number, clip?: string, loop?: boolean, startTime?: number): boolean;
  setTime(index: number, seconds: number): void;
  setSpeed(index: number, speed: number): void;
  setPaused(index: number, paused: boolean): void;
  setVisible(index: number, visible: boolean): void;
  setTint(index: number, r: number, g: number, b: number, a?: number): void;
  update(dt: number): void;
  destroy(): void;
}

export type Hao2dVatFactory = (input: Omit<Hao2dVatOptions, 'unitScale'> & {
  vatJson: string;
  positionTexture: Texture;
  colorTexture?: Texture;
  textures: Texture[];
  ppu: number;
}) => Promise<Hao2dVatView>;

interface VatMetadata {
  format: string;
  version: number;
  ppu: number;
  vertexCount: number;
  totalFrames: number;
  positionTexture: string;
  colorTexture: string | null;
  textures: string[];
}

/** Hao2D 实例化动画入口。使用完整的 res://hao2d/…/*.vat.json 路径。 */
export function createHao2dVatView(path: string, options: Hao2dVatOptions = {}): Promise<Hao2dVatView> {
  const loading = loadVatView(path, options);
  trackRenderAsset(loading.catch(() => undefined));
  return loading;
}

async function loadVatView(path: string, options: Hao2dVatOptions): Promise<Hao2dVatView> {
  const relative = assertResPath(path);
  if (!/^hao2d\/.+\/.+\.vat\.json$/i.test(relative)) {
    throw new Error(`[HaoTSGame] Hao2D VAT 需要 res://hao2d/<项目>/<骨架>.vat.json，收到 ${path}`);
  }

  await loadRemoteManifest();
  const platform = getThreePlatform();
  const vatJson = await platform.loadText(resolveAssetUrl(path));
  const metadata = JSON.parse(vatJson) as VatMetadata;
  const { vertexCount: width, totalFrames: height } = metadata;
  if (metadata.format !== 'hao2d-vat' || metadata.version !== 1 ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width <= 0 || height <= 0 || width * height > 268435456 ||
      !Array.isArray(metadata.textures)) {
    throw new Error(`[HaoTSGame] 无效的 Hao2D VAT 元数据 ${path}`);
  }

  const create = getRuntimePlatform().runtime === 'native'
    ? (await import('./hao2d-vat-native')).createNativeHao2dVatView
    : (await loadHao2dRuntime()).createVatInstanced;
  if (!create) throw new Error('[HaoTSGame] Hao2D 运行库缺少 createVatInstanced，请重新导出游戏');
  const { decodeVatPng } = await import('./hao2d-vat-png');
  const directory = path.slice(0, path.lastIndexOf('/') + 1);
  const assetUrl = (file: string) => {
    if (typeof file !== 'string' || !file || /[\\:?#%]/.test(file) ||
        file.split('/').some(part => !part || part === '..' || part === '.')) {
      throw new Error(`[HaoTSGame] 无效的 Hao2D VAT 贴图路径 ${file}`);
    }
    return resolveAssetUrl(directory + file);
  };
  const owned: Texture[] = [];
  const loadDataTexture = async (file: string) => {
    const bytes = await platform.loadArrayBuffer(assetUrl(file));
    const texture = new DataTexture(decodeVatPng(bytes, width, height), width, height, RGBAFormat);
    owned.push(texture);
    return texture;
  };

  try {
    const positionTexture = await loadDataTexture(metadata.positionTexture);
    const colorTexture = metadata.colorTexture ? await loadDataTexture(metadata.colorTexture) : undefined;
    const textures = [];
    for (const page of metadata.textures) {
      const texture = await loadTextureFromUrl(assetUrl(page), { colorSpace: SRGBColorSpace });
      texture.flipY = false;
      owned.push(texture);
      textures.push(texture);
    }

    const { unitScale = 1, ...instanceOptions } = options;
    const view = await create({
      ...instanceOptions, vatJson, positionTexture, colorTexture, textures,
      ppu: (Number.isFinite(unitScale) && unitScale > 0 ? unitScale : 1) /
        (Number.isFinite(metadata.ppu) && metadata.ppu > 0 ? metadata.ppu : 100),
    });
    const destroy = view.destroy.bind(view);
    view.destroy = () => {
      try {
        destroy();
      } finally {
        for (const texture of owned.splice(0)) texture.dispose();
      }
    };
    return view;
  } catch (error) {
    for (const texture of owned) texture.dispose();
    throw error;
  }
}
