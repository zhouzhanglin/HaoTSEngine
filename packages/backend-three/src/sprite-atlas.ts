/**
 * 图集元数据索引：读取资产管线（`npm run assets`）产出的 `atlas.json` / `slices.json`，
 * 得到「res:// 路径 → 子图区域 + 九宫格四边」的查询表。
 *
 * 两个文件与 Unity 端 `Resources/haots/atlas`、Sprite 导入设置是同一份来源，
 * 保证 Web 与 Unity 切的是同一块图、九宫格四边也一致。
 */
import { getThreePlatform } from './platform';
import { assetMetaUrl, loadRemoteManifest, resolveAssetUrl } from './remote';

/** 九宫格四边（原图像素，与 Unity Sprite.border 同义） */
export interface SpriteSlice {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 图集里的一张碎图 */
export interface AtlasSpriteRect {
  /** 图集大图的相对路径（相对资产基址，直接用 URL 加载） */
  image: string;
  /** 子图在大图中的区域（像素，原点左上，与 atlas.json 一致） */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 资产管线标注的九宫格四边；null = 不切九宫 */
  slice: SpriteSlice | null;
}

interface RawSlice extends SpriteSlice {
  path: string;
}

interface RawAtlasSprite {
  path: string;
  x: number;
  y: number;
  width: number;
  height: number;
  sliced?: boolean;
  slice?: SpriteSlice | null;
}

interface RawAtlasTable {
  atlases?: Array<{ name: string; image: string; sprites?: RawAtlasSprite[] }>;
}

interface RawSliceTable {
  slices?: RawSlice[];
}

/** 图集大图的完整 URL：图集页可能被目录级远程配置推到 CDN，统一走解析器 */
export function atlasImageUrl(image: string): string {
  return resolveAssetUrl(`res://${image.replace(/^\/+/, '')}`);
}

function normalizeSlice(slice: SpriteSlice | null | undefined): SpriteSlice | null {
  if (!slice) return null;
  return {
    left: Number(slice.left) || 0,
    top: Number(slice.top) || 0,
    right: Number(slice.right) || 0,
    bottom: Number(slice.bottom) || 0,
  };
}

/** 渲染器只依赖这个查询能力（测试可传轻量实现） */
export interface SpriteAtlasLike {
  load(): Promise<void>;
  /** 命中说明这张图已打进图集，运行时不再有独立文件 */
  sprite(path: string): AtlasSpriteRect | null;
  /** 独立图片的九宫格四边（atlas.json 里没有它时用） */
  slice(path: string): SpriteSlice | null;
}

export class SpriteAtlasIndex implements SpriteAtlasLike {
  private readonly sprites = new Map<string, AtlasSpriteRect>();
  private readonly slices = new Map<string, SpriteSlice>();
  private loading: Promise<void> | null = null;

  /** 懒加载（只发一次请求）；失败时清空状态，下次调用可重试 */
  load(): Promise<void> {
    if (!this.loading) this.loading = this.fetchTables();
    return this.loading;
  }

  /** 命中说明这张图已打进图集，运行时不再有独立文件 */
  sprite(path: string): AtlasSpriteRect | null {
    return this.sprites.get(path) ?? null;
  }

  /** 独立图片的九宫格四边（atlas.json 里没有它时用） */
  slice(path: string): SpriteSlice | null {
    return this.slices.get(path) ?? null;
  }

  private async fetchTables(): Promise<void> {
    try {
      // 图集页可能带 hash（Web 构建），名字要靠清单反查
      await loadRemoteManifest();
      // 元数据文件名可能被 Web 构建注入（带内容 hash），统一走 assetMetaUrl
      const [atlasTable, sliceTable] = await Promise.all([
        this.fetchJson<RawAtlasTable>(assetMetaUrl('atlas')),
        this.fetchJson<RawSliceTable>(assetMetaUrl('slices')),
      ]);

      for (const atlas of atlasTable?.atlases ?? []) {
        if (!atlas?.name || !atlas.image) continue;
        for (const sprite of atlas.sprites ?? []) {
          if (!sprite?.path) continue;
          this.sprites.set(sprite.path, {
            image: atlas.image,
            x: Number(sprite.x) || 0,
            y: Number(sprite.y) || 0,
            width: Number(sprite.width) || 0,
            height: Number(sprite.height) || 0,
            slice: sprite.sliced ? normalizeSlice(sprite.slice) : null,
          });
        }
      }

      for (const entry of sliceTable?.slices ?? []) {
        if (!entry?.path) continue;
        const slice = normalizeSlice(entry);
        if (slice) this.slices.set(entry.path, slice);
      }
    } catch {
      // 没有图集（或资产未构建）时按「整图直读」处理，不影响其它 UI
      this.loading = null;
    }
  }

  private async fetchJson<T>(url: string): Promise<T | null> {
    try {
      // 走平台接缝而不是 fetch：微信小游戏没有 fetch，用 wx 文件系统读包内 JSON
      return JSON.parse(await getThreePlatform().loadText(url)) as T;
    } catch {
      return null;
    }
  }
}
