/**
 * 远程资源（CDN）：目录判定 / tag 合并 / 内容 hash 命名 / 清单构建。
 *
 * 契约（`assets/manifest.json` 顶层）：
 *
 *   "remote": {
 *     "baseUrl": "https://cdn.example.com/haots",   // 可留空 = 运行时按同源相对路径取
 *     "dirs": [
 *       { "dir": "ui", "tags": ["ui", "common"] },
 *       { "dir": "audio/bgm", "tags": ["audio", "bgm"] }
 *     ]
 *   }
 *
 * - `dir` 相对 `assets/`，与 `atlas.groups` 一致：**对子目录递归生效**；
 * - 目录既打图集又设远程时，合并出的图集页也按远程导出（页的 tag 取命中链并集）；
 * - `dir: ""`（根目录）不允许，避免一键把所有资源推上 CDN。
 *
 * 本文件只有纯函数（除 hash 依赖 node:crypto），供资产管线与单测共用；
 * 编辑器的同款判定逻辑在前端内联脚本里（无法 import Node 模块）。
 */
import { createHash } from 'node:crypto';
import path from 'node:path';

/** 清单文件名（放在 Web 的 `public/assets/` 与微信的 `assets/` 分包里） */
export const REMOTE_MANIFEST_FILE = 'remote.json';

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg']);
const AUDIO_EXT = new Set(['.wav', '.mp3', '.ogg', '.m4a', '.aac']);
const MODEL_EXT = new Set(['.gltf', '.glb']);
const TEXT_EXT = new Set(['.txt', '.json', '.csv', '.xml', '.yaml', '.yml']);

/** 去掉首尾斜杠（与编辑器、atlas.mjs 同口径） */
export function normalizeDir(value) {
  return String(value ?? '').replace(/^\/+|\/+$/g, '');
}

/** tag 规范化：支持数组或逗号分隔字符串，去空白、去重、保序 */
export function normalizeTags(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  const out = [];
  for (const raw of list) {
    const tag = String(raw ?? '').trim();
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/**
 * 展开并校验 `remote.dirs`（不抛错：非法条目记 warning 后跳过，管线继续跑）。
 * @returns {{ dirs: Array<{dir: string, tags?: string[]}>, warnings: string[] }}
 */
export function buildRemoteDirs(manifest) {
  const warnings = [];
  const dirs = [];
  const raw = manifest?.remote?.dirs;
  if (raw === undefined || raw === null) return { dirs, warnings };
  if (!Array.isArray(raw)) {
    warnings.push('remote.dirs 不是数组，已忽略远程配置');
    return { dirs, warnings };
  }

  const seen = new Set();
  raw.forEach((entry, index) => {
    const dir = normalizeDir(typeof entry === 'string' ? entry : entry?.dir);
    if (!dir) {
      warnings.push(`remote.dirs[${index}] 没有 dir（根目录不能设远程），已跳过`);
      return;
    }
    if (dir.includes('..') || dir.includes('\\')) {
      warnings.push(`remote.dirs[${index}].dir 含非法路径：${dir}，已跳过`);
      return;
    }
    if (seen.has(dir)) {
      warnings.push(`remote.dirs 里 ${dir}/ 重复，已合并`);
      return;
    }
    seen.add(dir);
    const tags = normalizeTags(entry?.tags);
    dirs.push(tags.length > 0 ? { dir, tags } : { dir });
  });

  return { dirs, warnings };
}

/** CDN 基址（manifest 顶层，可空） */
export function remoteBaseUrl(manifest) {
  const baseUrl = manifest?.remote?.baseUrl;
  return typeof baseUrl === 'string' ? baseUrl.trim() : '';
}

/** 资产是否落在某个远程目录里（目录递归） */
export function isRemoteSource(dirs, source) {
  const value = String(source ?? '');
  return dirs.some(
    (entry) => entry.dir !== '' && (value === entry.dir || value.startsWith(`${entry.dir}/`)),
  );
}

/** 命中链上所有远程条目的 tag 并集（子目录叠加父目录） */
export function remoteTagsOf(dirs, source) {
  const tags = [];
  const value = String(source ?? '');
  for (const entry of dirs) {
    if (entry.dir === '' || !(value === entry.dir || value.startsWith(`${entry.dir}/`))) continue;
    for (const tag of entry.tags ?? []) {
      if (!tags.includes(tag)) tags.push(tag);
    }
  }
  return tags;
}

/** 预加载通道：image / audio / model / text / atlas / binary */
export function kindOf(fileName) {
  const ext = path.posix.extname(String(fileName ?? '')).toLowerCase();
  if (IMAGE_EXT.has(ext)) return 'image';
  if (AUDIO_EXT.has(ext)) return 'audio';
  if (MODEL_EXT.has(ext)) return 'model';
  if (TEXT_EXT.has(ext)) return 'text';
  return 'binary';
}

/**
 * 远程文件名：`<原相对路径去扩展名>_<内容 sha1 前 8 位><扩展名>`。
 *
 * 用下划线分隔（`.` 会把 hash 变成「又一个扩展名」，某些 CDN/缓存层处理起来别扭），
 * 目录层级保留：`ui/Btn_Blue.png` → `ui/Btn_Blue_3f2a1b9c.png`。
 */
export function hashedName(relativePath, bytes) {
  const value = String(relativePath ?? '').replace(/^\/+/, '');
  const ext = path.posix.extname(value);
  const base = ext ? value.slice(0, -ext.length) : value;
  const hash = createHash('sha1').update(bytes).digest('hex').slice(0, 8);
  return `${base}_${hash}${ext}`;
}

/**
 * 展开并校验 `persistent.dirs`（不卸载目录，语义与 remote.dirs 一致，递归含子目录）。
 * @returns {{ dirs: string[], warnings: string[] }}
 */
export function buildPersistentDirs(manifest) {
  const warnings = [];
  const dirs = [];
  const raw = manifest?.persistent?.dirs;
  if (raw === undefined || raw === null) return { dirs, warnings };
  if (!Array.isArray(raw)) {
    warnings.push('persistent.dirs 不是数组，已忽略不卸载目录配置');
    return { dirs, warnings };
  }
  const seen = new Set();
  raw.forEach((entry, index) => {
    const dir = normalizeDir(typeof entry === 'string' ? entry : entry?.dir);
    if (!dir) {
      warnings.push(`persistent.dirs[${index}] 为空（根目录不能整体设为不卸载），已跳过`);
      return;
    }
    if (dir.includes('..') || dir.includes('\\')) {
      warnings.push(`persistent.dirs[${index}] 含非法路径：${dir}，已跳过`);
      return;
    }
    if (seen.has(dir)) return;
    seen.add(dir);
    dirs.push(dir);
  });
  return { dirs, warnings };
}

/** 资产或目录是否命中不卸载目录（递归） */
export function isPersistentDirMatch(dirs, sourceOrDir) {
  const value = normalizeDir(sourceOrDir);
  if (!value) return false;
  return dirs.some((dir) => dir !== '' && (value === dir || value.startsWith(`${dir}/`)));
}

/**
 * 构建 `remote.json` 内容（同时承载运行时 `persistent` 不卸载资产表，供 Web/微信/Native 统一查询）。
 * @param {{ baseUrl?: string, entries: Array<{res: string, url: string, kind: string, tags?: string[]}>, persistent?: string[] }} input
 */
export function buildRemoteManifest({ baseUrl = '', entries = [], persistent = [] }) {
  const sorted = [...entries].sort((a, b) => a.res.localeCompare(b.res));
  const table = {};
  for (const entry of sorted) {
    table[entry.res] = { url: entry.url, kind: entry.kind, tags: entry.tags ?? [] };
  }
  const uniquePersistent = [...new Set(persistent.filter((p) => typeof p === 'string' && p.length > 0))].sort();
  return uniquePersistent.length > 0
    ? { version: 1, baseUrl, entries: table, persistent: uniquePersistent }
    : { version: 1, baseUrl, entries: table };
}

export function serializeRemoteManifest(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * 自检：清单条目 ↔ 实际写出的文件必须一一对应。
 * @param {Array<{res: string, url: string}>} entries
 * @param {Iterable<string>} writtenFiles 相对 remote 根目录的路径
 */
export function checkRemoteConsistency(entries, writtenFiles) {
  const errors = [];
  const written = new Set(writtenFiles);
  const listed = new Set();
  for (const entry of entries) {
    if (listed.has(entry.url)) errors.push(`远程清单里 url 重复：${entry.url}`);
    listed.add(entry.url);
    if (!written.has(entry.url)) errors.push(`远程清单条目没有对应文件：${entry.res} → ${entry.url}`);
  }
  for (const file of written) {
    if (!listed.has(file)) errors.push(`远程目录里有清单未登记的文件：${file}`);
  }
  return errors;
}
