/**
 * 远程资源（CDN）运行时解析。
 *
 * `npm run assets` 会把 manifest 里设了 `remote.dirs` 的目录导出到
 * `games/<name>/public/remote/`（文件名带内容 hash），并生成 `assets/remote.json`。
 * Web 生产构建会把 remote.json / atlas.json / slices.json 也改名带 hash，并通过
 * `__HAOTS_ASSET_MANIFEST__` 注入（见 {@link assetMetaFileName}）：
 *
 *   { "version": 1, "baseUrl": "https://cdn.example.com/haots",
 *     "entries": { "res://ui/a.png": { "url": "ui/a_3f2a1b9c.png", "kind": "image", "tags": ["ui"] } } }
 *
 * 运行时约定：
 * - 游戏代码仍然只写 `res://...`；命中清单的自动拼成远程地址，未命中走本地包（`assetBase`）；
 * - CDN 基址优先级：运行时覆盖（微信 `config.json` 的 `remoteBase`）> 清单里的 `baseUrl` > 同源 `remote/`；
 * - `remote.json` 只加载一次（懒加载 + 失败降级为空表），查表 O(1)，不进每帧热路径。
 */
import type { AssetPreloadOptions } from '@haots/core';
import { getThreePlatform } from './platform';

export type RemoteKind = 'image' | 'audio' | 'model' | 'text' | 'atlas' | 'binary';

export interface RemoteEntry {
  /** 相对远程根目录的路径（已带内容 hash） */
  url: string;
  kind: RemoteKind;
  tags: string[];
}

export interface RemoteManifest {
  version: number;
  /** CDN 基址（可空 = 同源） */
  baseUrl: string;
  entries: Record<string, RemoteEntry>;
  /** 标记为「不卸载（persistent）」的 res:// 资产路径（含继承自目录的图集页） */
  persistent?: string[];
}

export interface RemotePreloadResult {
  /** 命中的远程条目数（去重后） */
  total: number;
  /** 成功预热数 */
  loaded: number;
  /** 失败数（失败不抛错，便于「预加载失败也用得上」的场景） */
  failed: number;
}

export interface RemotePreloadOptions extends AssetPreloadOptions {
  concurrency?: number;
}

const KINDS: ReadonlySet<string> = new Set(['image', 'audio', 'model', 'text', 'atlas', 'binary']);

/** 资产基址：与字体、3D 资源、res:// 图片共用同一个前缀 */
export function assetBase(): string {
  return (globalThis as { __HAOTS_ASSET_BASE__?: string }).__HAOTS_ASSET_BASE__ ?? '/assets';
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function isAbsoluteUrl(value: string): boolean {
  return /^(?:[a-z]+:)?\/\//i.test(value) || value.startsWith('data:') || value.startsWith('blob:');
}

/**
 * 资源元数据文件名。
 *
 * Web 生产构建会把 `remote.json` / `atlas.json` / `slices.json` 也带上内容 hash，
 * 并在页面里注入 `__HAOTS_ASSET_MANIFEST__ = { remote, atlas, slices }`；
 * 没有注入时（微信分包 / 开发服务器）沿用固定名。
 */
export type AssetMetaKind = 'remote' | 'atlas' | 'slices';

export function assetMetaFileName(kind: AssetMetaKind): string {
  const injected = (globalThis as { __HAOTS_ASSET_MANIFEST__?: Partial<Record<AssetMetaKind, string>> })
    .__HAOTS_ASSET_MANIFEST__?.[kind];
  return typeof injected === 'string' && injected.length > 0 ? injected : `${kind}.json`;
}

/** UI 字体档位（与 assets/fonts/NotoSansSC-* 对应） */
export type AssetFontKind = 'regular' | 'bold';

const FONT_FILES: Record<AssetFontKind, string> = {
  regular: 'fonts/NotoSansSC-Regular.otf',
  bold: 'fonts/NotoSansSC-Bold.otf',
};

/**
 * 字体文件 URL。
 *
 * 字体是在渲染器构造时同步注入 `@font-face` 的（早于 remote.json 加载），
 * 所以 Web 构建把「带 hash 的字体文件名」也写进 `__HAOTS_ASSET_MANIFEST__.fonts` 一并注入；
 * 没注入时退回固定名（微信分包 / 开发服务器）。
 */
export function assetFontUrl(kind: AssetFontKind): string {
  const injected = (
    globalThis as { __HAOTS_ASSET_MANIFEST__?: { fonts?: Partial<Record<AssetFontKind, string>> } }
  ).__HAOTS_ASSET_MANIFEST__?.fonts?.[kind];
  const base = stripTrailingSlash(assetBase());
  if (typeof injected === 'string' && injected.length > 0) {
    return `${base}/${injected.replace(/^\/+/, '')}`;
  }
  return `${base}/${FONT_FILES[kind]}`;
}

/** 元数据（remote / atlas / slices）的完整 URL */
export function assetMetaUrl(kind: AssetMetaKind): string {
  return `${stripTrailingSlash(assetBase())}/${assetMetaFileName(kind).replace(/^\/+/, '')}`;
}

/** 清单地址（本地包内，启动即可读；Web 生产构建下是带 hash 的名字） */
export function remoteManifestUrl(): string {
  return assetMetaUrl('remote');
}

/** 运行时覆盖的 CDN 基址（微信 config.json 的 remoteBase） */
let baseOverride = '';

/** 覆盖 CDN 基址；传空表示回退到清单里的 baseUrl。会重置清单缓存以便重新解析。 */
export function setRemoteBaseOverride(base: string | null | undefined): void {
  const next = typeof base === 'string' ? base.trim() : '';
  if (next === baseOverride) return;
  baseOverride = next;
  manifestPromise = null;
}

/** 直接注入清单（Unity 侧或测试用）；传 null 表示清空、下次访问重新读文件 */
export function setRemoteManifest(data: RemoteManifest | null): void {
  if (data) {
    manifest = normalizeManifest(data);
    manifestPromise = Promise.resolve(manifest);
    return;
  }
  manifest = null;
  manifestPromise = null;
}

let manifest: RemoteManifest | null = null;
let manifestPromise: Promise<RemoteManifest | null> | null = null;
let persistentSet = new Set<string>();

/** 查询某 res:// 路径在清单中是否标记为「不卸载（persistent）」 */
export function isManifestPersistentAsset(resPathOrRel: string): boolean {
  if (persistentSet.size === 0) return false;
  const key = resPathOrRel.startsWith('res://')
    ? resPathOrRel
    : `res://${resPathOrRel.replace(/^\/+/, '')}`;
  return persistentSet.has(key);
}

/** 返回清单中所有标记为「不卸载」的 res:// 路径集合 */
export function getManifestPersistentAssets(): ReadonlySet<string> {
  return persistentSet;
}

/**
 * Web 生产构建会把整份清单内联进页面（`__HAOTS_REMOTE_MANIFEST__`）：
 * 资源文件名带 hash 后，「游戏模块顶层就 `res://audio/x.wav`」这类代码必须在
 * 第一个请求之前就知道映射，光靠 boot() 里异步读文件来不及。
 */
const injectedManifest = (
  globalThis as { __HAOTS_REMOTE_MANIFEST__?: RemoteManifest }
).__HAOTS_REMOTE_MANIFEST__;
if (injectedManifest) {
  manifest = normalizeManifest(injectedManifest);
  manifestPromise = Promise.resolve(manifest);
}

function normalizeManifest(raw: unknown): RemoteManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Partial<RemoteManifest>;
  const entries: Record<string, RemoteEntry> = {};
  for (const [key, value] of Object.entries(source.entries ?? {})) {
    if (!value || typeof value !== 'object') continue;
    const entry = value as Partial<RemoteEntry>;
    if (typeof entry.url !== 'string' || entry.url.length === 0) continue;
    const kind = typeof entry.kind === 'string' && KINDS.has(entry.kind) ? (entry.kind as RemoteKind) : 'binary';
    const tags = Array.isArray(entry.tags) ? entry.tags.filter((tag): tag is string => typeof tag === 'string') : [];
    entries[key.startsWith('res://') ? key : `res://${key.replace(/^\/+/, '')}`] = {
      url: entry.url.replace(/^\/+/, ''),
      kind,
      tags,
    };
  }
  const persistent = Array.isArray(source.persistent)
    ? source.persistent
        .filter((item): item is string => typeof item === 'string' && item.length > 0)
        .map((item) => (item.startsWith('res://') ? item : `res://${item.replace(/^\/+/, '')}`))
    : [];
  persistentSet = new Set(persistent);
  return {
    version: Number(source.version) || 1,
    baseUrl: typeof source.baseUrl === 'string' ? source.baseUrl.trim() : '',
    entries,
    ...(persistent.length > 0 ? { persistent } : {}),
  };
}

/** 懒加载 `remote.json`：一次、失败降级为空表（不抛错，避免影响启动） */
export function loadRemoteManifest(): Promise<RemoteManifest | null> {
  if (manifestPromise) return manifestPromise;
  manifestPromise = (async () => {
    try {
      const text = await getThreePlatform().loadText(remoteManifestUrl());
      manifest = normalizeManifest(JSON.parse(text));
      return manifest;
    } catch {
      // 没有清单（项目未使用远程资源）是正常情况，静默降级
      manifest = null;
      return null;
    }
  })();
  return manifestPromise;
}

/** 同步读取已加载的清单（未加载时为 null） */
export function loadedRemoteManifest(): RemoteManifest | null {
  return manifest;
}

export function remoteEntryOf(resPathOrRel: string): RemoteEntry | null {
  if (!manifest) return null;
  const key = resPathOrRel.startsWith('res://')
    ? resPathOrRel
    : `res://${resPathOrRel.replace(/^\/+/, '')}`;
  return manifest.entries[key] ?? null;
}

// Resolve the ASTC sidecar using the same manifest as its PNG. Production
// builds and CDN files can have different content hashes.
let variantManifest: RemoteManifest | null = null;
let variantBase = '';
let variantUrls = new Map<string, string>();
let mappedUrls = new Set<string>();

export function astcUrlForImage(url: string): string | null {
  if (/\.astc(?:[?#].*)?$/i.test(url)) return url;
  if (!/\.png(?:[?#].*)?$/i.test(url)) return null;
  const currentBase = remoteBase();
  if (variantManifest !== manifest || variantBase !== currentBase) {
    variantManifest = manifest;
    variantBase = currentBase;
    variantUrls = new Map();
    mappedUrls = new Set();
    if (manifest) {
      for (const [key, entry] of Object.entries(manifest.entries)) {
        mappedUrls.add(remoteUrlOf(entry));
        if (!key.toLowerCase().endsWith('.png')) continue;
        const variant = manifest.entries[`${key}.astc`];
        if (variant) variantUrls.set(remoteUrlOf(entry), remoteUrlOf(variant));
      }
    }
  }
  const mapped = variantUrls.get(url);
  if (mapped) return mapped;
  // A mapped PNG without a variant was deliberately exported as PNG only.
  if (mappedUrls.has(url)) return null;
  const match = /^(.*\.png)([?#].*)?$/i.exec(url);
  return match ? `${match[1]}.astc${match[2] ?? ''}` : null;
}

/** 当前生效的 CDN 基址（运行时覆盖 > 清单 baseUrl > 同源 remote/） */
export function remoteBase(): string {
  if (baseOverride) return stripTrailingSlash(baseOverride);
  if (manifest?.baseUrl) return stripTrailingSlash(manifest.baseUrl);

  // 同源：远程目录与 assets 同级（games/<name>/public/remote/）
  const base = stripTrailingSlash(assetBase());
  const root = base.replace(/\/?assets$/, '');
  if (root) return `${root}/remote`;
  return base.startsWith('/') ? '/remote' : 'remote';
}

function remoteUrlOf(entry: RemoteEntry): string {
  return `${remoteBase()}/${entry.url}`.replace(/([^:]\/)\/+/g, '$1');
}

/**
 * 把 `res://` 路径（或已在清单里的相对路径）解析成最终 URL。
 * 未命中远程清单 → 走本地包（`assetBase`），行为与引入远程前完全一致。
 */
export function resolveAssetUrl(resPathOrRel: string, base = assetBase()): string {
  // 注意：`res://` 也长得像协议头，必须先排除它，否则会被当成绝对 URL 原样返回
  if (!resPathOrRel.startsWith('res://') && isAbsoluteUrl(resPathOrRel)) return resPathOrRel;
  const entry = remoteEntryOf(resPathOrRel);
  if (entry) return remoteUrlOf(entry);
  const rel = resPathOrRel.startsWith('res://') ? resPathOrRel.slice(6) : resPathOrRel;
  return `${stripTrailingSlash(base)}/${rel.replace(/^\/+/, '')}`;
}

/** 命中这些 tag 的条目（多 tag 取并集，按 url 去重） */
export function remoteEntriesByTags(tags: readonly string[]): RemoteEntry[] {
  if (!manifest || tags.length === 0) return [];
  const wanted = new Set(tags.map((tag) => tag.trim()).filter(Boolean));
  const seen = new Set<string>();
  const out: RemoteEntry[] = [];
  for (const entry of Object.values(manifest.entries)) {
    if (!entry.tags.some((tag) => wanted.has(tag))) continue;
    if (seen.has(entry.url)) continue;
    seen.add(entry.url);
    out.push(entry);
  }
  return out;
}

async function preloadOne(entry: RemoteEntry): Promise<void> {
  const platform = getThreePlatform();
  const url = remoteUrlOf(entry);
  // Hosts may warm their file cache without keeping decoded images or buffers.
  if (platform.preloadResource) {
    await platform.preloadResource(url);
    return;
  }
  if (entry.kind === 'image' || entry.kind === 'atlas') {
    await platform.loadImage(url);
    return;
  }
  if (entry.kind === 'text') {
    await platform.loadText(url);
    return;
  }
  await platform.loadArrayBuffer(url);
}

/**
 * 按 tag 预加载（多 tag 取并集）。
 *
 * - 失败不抛错：返回统计，游戏可据此决定是否继续（下载失败时正式加载还会再试一次）；
 * - 复用平台层缓存：预加载过的资源正式使用时不会重复下载；
 *   微信加密导出只预下载文件，首次使用时再解密和创建图片或音频；
 * - 并发默认 4，避免小游戏 `wx.downloadFile` 一次打满。
 */
export async function preloadRemoteTags(
  tags: readonly string[],
  options: RemotePreloadOptions = {},
): Promise<RemotePreloadResult> {
  await loadRemoteManifest();
  const entries = remoteEntriesByTags(tags);
  const result: RemotePreloadResult = { total: entries.length, loaded: 0, failed: 0 };
  const notify = (): void => options.onProgress?.({ ...result });
  notify();
  if (entries.length === 0) return result;

  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 4));
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < entries.length) {
      const entry = entries[cursor];
      cursor += 1;
      try {
        await preloadOne(entry);
        result.loaded += 1;
      } catch {
        result.failed += 1;
      }
      notify();
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, worker));
  return result;
}

/** 单个 tag 的便捷版本 */
export function preloadRemoteTag(tag: string, options?: RemotePreloadOptions): Promise<RemotePreloadResult> {
  return preloadRemoteTags([tag], options);
}
