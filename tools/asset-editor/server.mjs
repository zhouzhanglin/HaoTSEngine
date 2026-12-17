#!/usr/bin/env node
/**
 * Web 资源编辑器的本地服务（独立工具，零依赖）。
 *
 * 只做一件事：让浏览器能安全地读写 assets/manifest.json，并提供 assets/ 下文件的只读预览。
 * 零 npm 依赖、不参与构建；会随 `npm run pack:framework` 一起分发，但删掉整目录对框架毫无影响。
 *
 *   node tools/asset-editor/server.mjs [--port 5199] [--assets <dir>] [--backup-dir <dir>]
 *
 * 客户端用法（每个项目打开自己的资源目录）：
 *   node server.mjs --assets <project>/assets --port 0
 *   → stdout 打印 `HAOTS_ASSET_EDITOR_PORT=<实际端口>`，由主进程解析。
 *
 * 安全边界：
 *   - 只监听 127.0.0.1，不对外暴露
 *   - 唯一可写文件是 <assets>/manifest.json（原子替换），写前备份
 *   - 预览路径 resolve 后必须仍在 assets/ 内，且不允许读 manifest.json
 *   - 请求体限 2MB，只接受 application/json
 *   - 保存前校验契约字段（path/source/unity），未知字段（含 notes）原样保留
 */
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const editorDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(editorDir, '../..');

const args = process.argv.slice(2);
const valueOf = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const assetsRoot = path.resolve(valueOf('--assets', path.join(root, 'assets')));
const manifestPath = path.join(assetsRoot, 'manifest.json');
const backupDir = path.resolve(valueOf('--backup-dir', path.join(root, '.cache/asset-editor')));
const indexPath = path.join(editorDir, 'index.html');

/** 0 = 让系统分配随机端口（客户端用） */
const port = Number(valueOf('--port', '5199'));
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`[asset-editor] --port 必须是 0~65535 的整数，收到：${valueOf('--port', '(空)')}`);
  process.exit(2);
}
if (!existsSync(manifestPath)) {
  console.error(`[asset-editor] 找不到资源清单：${manifestPath}`);
  process.exit(2);
}

const HOST = '127.0.0.1';
const MAX_BODY = 2 * 1024 * 1024;
const MAX_BACKUPS = 10;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.otf': 'font/otf',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.gltf': 'model/gltf+json',
  '.glb': 'model/gltf-binary',
  '.hdr': 'application/octet-stream',
  '.exr': 'application/octet-stream',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, body, type = 'application/json; charset=utf-8', cacheControl = 'no-store') {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    // 端口被占用时用它判断「已经有一个编辑器实例在跑」
    'X-HaoTS-Asset-Editor': '1',
  });
  res.end(payload);
}

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function readManifest() {
  const text = await readFile(manifestPath, 'utf8');
  return JSON.parse(text);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY) throw new HttpError(413, '请求体超过 2MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function validateNotes(notes, label) {
  if (notes === undefined || notes === null) return;
  if (typeof notes !== 'object' || Array.isArray(notes)) {
    throw new HttpError(400, `${label}.notes 必须是对象`);
  }
  for (const key of ['description', 'aiHint']) {
    if (notes[key] !== undefined && notes[key] !== null && typeof notes[key] !== 'string') {
      throw new HttpError(400, `${label}.notes.${key} 必须是字符串`);
    }
  }
  if (notes.tags !== undefined && notes.tags !== null) {
    if (!Array.isArray(notes.tags) || notes.tags.some((tag) => typeof tag !== 'string')) {
      throw new HttpError(400, `${label}.notes.tags 必须是字符串数组`);
    }
  }
  const slice = notes.nineSlice;
  if (slice !== undefined && slice !== null) {
    if (typeof slice !== 'object' || Array.isArray(slice)) {
      throw new HttpError(400, `${label}.notes.nineSlice 必须是对象`);
    }
    for (const key of ['left', 'top', 'right', 'bottom']) {
      const value = slice[key];
      if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
        throw new HttpError(400, `${label}.notes.nineSlice.${key} 必须是非负数字`);
      }
    }
    if (slice.unit !== undefined && slice.unit !== 'px' && slice.unit !== '%') {
      throw new HttpError(400, `${label}.notes.nineSlice.unit 只能是 px 或 %`);
    }
  }
}

/**
 * 远程资源目录（`remote`）：目录级标记 + 多 tag。
 *
 * 语义与 `atlas.groups` 一致：`dir` 相对 `assets/`，对子目录递归生效；
 * 根目录（`dir: ""`）不能整体设远程（否则等于把所有资源推上 CDN）。
 */
function validateRemote(remote) {
  if (remote === undefined || remote === null) return;
  if (typeof remote !== 'object' || Array.isArray(remote)) {
    throw new HttpError(400, 'remote 必须是对象');
  }
  if (remote.baseUrl !== undefined && remote.baseUrl !== null) {
    if (typeof remote.baseUrl !== 'string') throw new HttpError(400, 'remote.baseUrl 必须是字符串');
    const baseUrl = remote.baseUrl.trim();
    if (baseUrl.length > 0 && !/^https?:\/\//i.test(baseUrl)) {
      throw new HttpError(400, 'remote.baseUrl 必须以 http:// 或 https:// 开头（或留空表示同源）');
    }
  }
  if (remote.dirs === undefined || remote.dirs === null) return;
  if (!Array.isArray(remote.dirs)) throw new HttpError(400, 'remote.dirs 必须是数组');

  const seen = new Set();
  remote.dirs.forEach((entry, index) => {
    const label = `remote.dirs[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new HttpError(400, `${label} 必须是对象`);
    }
    if (typeof entry.dir !== 'string' || entry.dir.trim().length === 0) {
      throw new HttpError(400, `${label}.dir 不能为空（根目录不能整体设远程）`);
    }
    const dir = entry.dir.replace(/^\/+|\/+$/g, '');
    if (dir.includes('..') || dir.includes('\\')) {
      throw new HttpError(400, `${label}.dir 含非法路径：${entry.dir}`);
    }
    if (seen.has(dir)) throw new HttpError(400, `${label}.dir 重复：${dir}`);
    seen.add(dir);
    if (entry.tags !== undefined && entry.tags !== null) {
      if (!Array.isArray(entry.tags) || entry.tags.some((tag) => typeof tag !== 'string')) {
        throw new HttpError(400, `${label}.tags 必须是字符串数组`);
      }
    }
  });
}

/** 只校验管线依赖的契约字段；其余字段（notes 或将来新增的字段）一律原样放行 */
function validatePersistent(persistent) {
  if (persistent === undefined || persistent === null) return;
  if (typeof persistent !== 'object' || Array.isArray(persistent)) {
    throw new HttpError(400, 'persistent 必须是对象');
  }
  if (persistent.dirs === undefined || persistent.dirs === null) return;
  if (!Array.isArray(persistent.dirs)) throw new HttpError(400, 'persistent.dirs 必须是数组');
  const seen = new Set();
  persistent.dirs.forEach((raw, index) => {
    const label = `persistent.dirs[${index}]`;
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      throw new HttpError(400, `${label} 不能为空`);
    }
    const dir = raw.replace(/^\/+|\/+$/g, '');
    if (dir.includes('..') || dir.includes('\\')) {
      throw new HttpError(400, `${label} 含非法路径：${raw}`);
    }
    if (seen.has(dir)) throw new HttpError(400, `${label} 重复：${dir}`);
    seen.add(dir);
  });
}

function validateManifest(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError(400, '根节点必须是对象');
  }
  if (typeof data.version !== 'number') throw new HttpError(400, 'version 必须是数字');
  if (!Array.isArray(data.assets)) throw new HttpError(400, 'assets 必须是数组');

  if (data.atlas !== undefined && data.atlas !== null) {
    const atlas = data.atlas;
    if (typeof atlas !== 'object' || Array.isArray(atlas)) {
      throw new HttpError(400, 'atlas 必须是对象');
    }
    if (atlas.groups !== undefined) {
      if (!Array.isArray(atlas.groups)) throw new HttpError(400, 'atlas.groups 必须是数组');
      const dirs = new Set();
      atlas.groups.forEach((group, index) => {
        const label = `atlas.groups[${index}]`;
        if (!group || typeof group !== 'object' || Array.isArray(group)) {
          throw new HttpError(400, `${label} 必须是对象`);
        }
        if (typeof group.dir !== 'string' || group.dir.trim().length === 0) {
          throw new HttpError(400, `${label}.dir 不能为空`);
        }
        const dir = group.dir.replace(/^\/+|\/+$/g, '');
        if (dir.includes('..') || dir.includes('\\')) {
          throw new HttpError(400, `${label}.dir 含非法路径：${group.dir}`);
        }
        if (dirs.has(dir)) throw new HttpError(400, `${label}.dir 重复：${dir}`);
        dirs.add(dir);
        if (group.name !== undefined && typeof group.name !== 'string') {
          throw new HttpError(400, `${label}.name 必须是字符串`);
        }
      });
    }
    if (atlas.maxSize !== undefined && (!Number.isFinite(atlas.maxSize) || atlas.maxSize <= 0)) {
      throw new HttpError(400, 'atlas.maxSize 必须是正数');
    }
    if (atlas.padding !== undefined && (!Number.isFinite(atlas.padding) || atlas.padding < 0)) {
      throw new HttpError(400, 'atlas.padding 必须是非负数');
    }
  }

  validateRemote(data.remote);
  validatePersistent(data.persistent);

  const seen = new Set();
  data.assets.forEach((asset, index) => {
    const label = `assets[${index}]`;
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) {
      throw new HttpError(400, `${label} 必须是对象`);
    }
    if (typeof asset.path !== 'string' || !asset.path.startsWith('res://')) {
      throw new HttpError(400, `${label}.path 必须是 res:// 开头的字符串`);
    }
    if (seen.has(asset.path)) throw new HttpError(400, `${label}.path 重复：${asset.path}`);
    seen.add(asset.path);

    if (typeof asset.source !== 'string' || asset.source.length === 0) {
      throw new HttpError(400, `${label}.source 不能为空`);
    }
    if (
      path.isAbsolute(asset.source) ||
      asset.source.includes('\\') ||
      asset.source.split('/').includes('..')
    ) {
      throw new HttpError(400, `${label}.source 含非法路径：${asset.source}`);
    }
    if (asset.unity !== undefined && asset.unity !== null && typeof asset.unity !== 'string') {
      throw new HttpError(400, `${label}.unity 必须是字符串`);
    }
    if (asset.atlasExclude !== undefined && typeof asset.atlasExclude !== 'boolean') {
      throw new HttpError(400, `${label}.atlasExclude 必须是布尔值`);
    }
    if (asset.persistent !== undefined && typeof asset.persistent !== 'boolean') {
      throw new HttpError(400, `${label}.persistent 必须是布尔值`);
    }
    validateNotes(asset.notes, label);
  });
}

async function collectWarnings(data) {
  const warnings = [];
  for (const asset of data.assets) {
    if (!(await exists(path.join(assetsRoot, asset.source)))) {
      warnings.push(`源文件不存在：assets/${asset.source}`);
    }
  }
  // 远程目录不存在时不会报错，但打包出来是空的 —— 提前提醒
  for (const entry of data.remote?.dirs ?? []) {
    const dir = String(entry.dir ?? '').replace(/^\/+|\/+$/g, '');
    if (dir && !(await exists(path.join(assetsRoot, dir)))) {
      warnings.push(`远程目录不存在：assets/${dir}/`);
    }
  }
  return warnings;
}

async function backupFile(filePath, prefix) {
  if (!(await exists(filePath))) return;
  await mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await copyFile(filePath, path.join(backupDir, `${prefix}-${stamp}.json`));

  const files = (await readdir(backupDir))
    .filter((name) => name.startsWith(`${prefix}-`) && name.endsWith('.json'))
    .sort();
  for (const old of files.slice(0, Math.max(0, files.length - MAX_BACKUPS))) {
    await unlink(path.join(backupDir, old)).catch(() => {});
  }
}

async function backupCurrent() {
  await backupFile(manifestPath, 'manifest');
}

function validateUguiDoc(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError(400, 'UGUI 配置根节点必须是对象');
  }
  if (data.format !== 'haots-ugui') {
    throw new HttpError(400, 'UGUI 配置必须包含 format: "haots-ugui"');
  }
  if (!data.root || typeof data.root !== 'object' || Array.isArray(data.root)) {
    throw new HttpError(400, 'UGUI 配置必须包含 root 节点对象');
  }
  if (typeof data.root.name !== 'string' || data.root.name.trim().length === 0) {
    throw new HttpError(400, 'UGUI root.name 必须是非空字符串');
  }
}

async function saveAtomic(filePath, text) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  await writeFile(tmp, text, 'utf8');
  await rename(tmp, filePath);
}

/** 同目录临时文件 + rename，避免写一半留下坏 JSON */
async function saveManifest(text) {
  await saveAtomic(manifestPath, text);
}

async function scanAssets(registeredSources) {
  const out = [];
  async function walk(dir, relative) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const absolute = path.join(dir, entry.name);
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(absolute, rel);
        continue;
      }
      // manifest.json 走 /api/manifest；slices.json / atlas.json / atlas/ 都是
      // npm run assets 的生成物，不该出现在「未登记文件」里
      if (
        rel === 'manifest.json' ||
        rel === 'slices.json' ||
        rel === 'atlas.json' ||
        rel.startsWith('atlas/')
      ) {
        continue;
      }
      const info = await stat(absolute);
      const ext = path.extname(rel).toLowerCase();
      let isUgui = rel.toLowerCase().endsWith('.ugui.json');
      if (!isUgui && ext === '.json' && info.size > 0 && info.size <= 512 * 1024) {
        try {
          const head = (await readFile(absolute, 'utf8')).slice(0, 256);
          if (head.includes('"haots-ugui"')) isUgui = true;
        } catch {
          // ignore
        }
      }
      out.push({
        source: rel,
        size: info.size,
        ext,
        isUgui,
        registered: registeredSources.has(rel),
      });
    }
  }
  await walk(assetsRoot, '');
  return out.sort((a, b) => a.source.localeCompare(b.source));
}

/** 预览路径：解析后必须仍在 assets/ 内，且不允许借它读 manifest */
function resolveAsset(relative) {
  let decoded;
  try {
    decoded = decodeURIComponent(relative);
  } catch {
    return null;
  }
  const absolute = path.resolve(assetsRoot, decoded);
  if (!absolute.startsWith(assetsRoot + path.sep)) return null;
  if (absolute === manifestPath) return null;
  return absolute;
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/') {
      const html = await readFile(indexPath);
      return send(res, 200, html, MIME['.html']);
    }

    if (req.method === 'GET' && pathname === '/ugui-editor.js') {
      const js = await readFile(path.join(editorDir, 'ugui-editor.js'));
      return send(res, 200, js, MIME['.js']);
    }

    if (req.method === 'GET' && pathname === '/api/manifest') {
      return send(res, 200, await readManifest());
    }

    if (req.method === 'PUT' && pathname === '/api/manifest') {
      const contentType = req.headers['content-type'] ?? '';
      if (!contentType.includes('application/json')) {
        throw new HttpError(415, '只接受 application/json');
      }
      const raw = await readBody(req);
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new HttpError(400, 'JSON 解析失败');
      }
      validateManifest(data);

      const warnings = await collectWarnings(data);
      await backupCurrent();
      await saveManifest(`${JSON.stringify(data, null, 2)}\n`);
      return send(res, 200, { ok: true, count: data.assets.length, warnings });
    }

    if (req.method === 'GET' && pathname === '/api/scan') {
      const manifest = await readManifest();
      const sources = new Set((manifest.assets ?? []).map((asset) => asset.source));
      return send(res, 200, { files: await scanAssets(sources) });
    }

    if (req.method === 'PUT' && pathname.startsWith('/api/ugui/')) {
      const contentType = req.headers['content-type'] ?? '';
      if (!contentType.includes('application/json')) {
        throw new HttpError(415, '只接受 application/json');
      }
      const relative = pathname.slice('/api/ugui/'.length);
      const absolute = resolveAsset(relative);
      if (!absolute || !absolute.toLowerCase().endsWith('.json')) {
        throw new HttpError(400, 'UGUI 配置路径非法（必须是 assets/ 内的 .json 文件）');
      }
      const relNorm = path.relative(assetsRoot, absolute).replace(/\\/g, '/');
      if (
        relNorm === 'manifest.json' ||
        relNorm === 'slices.json' ||
        relNorm === 'atlas.json' ||
        relNorm.startsWith('atlas/')
      ) {
        throw new HttpError(403, '不允许覆盖系统清单文件');
      }
      const raw = await readBody(req);
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new HttpError(400, 'UGUI JSON 解析失败');
      }
      validateUguiDoc(data);
      const safePrefix = 'ugui-' + relNorm.replace(/[^a-zA-Z0-9_-]+/g, '_');
      await backupFile(absolute, safePrefix);
      await saveAtomic(absolute, `${JSON.stringify(data, null, 2)}\n`);
      return send(res, 200, { ok: true, source: relNorm });
    }

    if (req.method === 'GET' && pathname.startsWith('/asset/')) {
      const absolute = resolveAsset(pathname.slice('/asset/'.length));
      if (!absolute || !(await exists(absolute))) {
        throw new HttpError(404, '文件不存在或路径非法');
      }
      const ext = path.extname(absolute).toLowerCase();
      const body = await readFile(absolute);
      const isStaticMedia = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.otf', '.ttf'].includes(ext);
      return send(res, 200, body, MIME[ext] ?? 'application/octet-stream', isStaticMedia ? 'private, max-age=10' : 'no-store');
    }

    return send(res, 404, { error: 'Not found' });
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    return send(res, status, { error: error instanceof Error ? error.message : String(error) });
  }
});

/** 端口占用时，先确认是不是本编辑器自己已经在跑（避免双实例同时写 manifest） */
async function isEditorRunning(targetPort) {
  try {
    const res = await fetch(`http://${HOST}:${targetPort}/api/manifest`, {
      signal: AbortSignal.timeout(800),
    });
    return res.ok && res.headers.get('x-haots-asset-editor') === '1';
  } catch {
    return false;
  }
}

server.on('error', async (error) => {
  if (error.code === 'EADDRINUSE') {
    if (await isEditorRunning(port)) {
      console.log(`[asset-editor] 编辑器已在运行：http://${HOST}:${port}`);
      console.log(`HAOTS_ASSET_EDITOR_PORT=${port}`);
      console.log('[asset-editor] 直接打开该地址即可，无需再启动一个。');
      process.exit(0);
    }
    const suggestion = port < 65535 ? port + 1 : port - 1;
    console.error(`[asset-editor] 端口 ${port} 被其它程序占用。`);
    console.error(`[asset-editor] 换一个端口：npm run edit:assets -- --port ${suggestion}`);
    process.exit(1);
  }
  console.error('[asset-editor] 服务启动失败：', error);
  process.exit(1);
});

server.listen(port, HOST, () => {
  const address = server.address();
  const actualPort = address && typeof address === 'object' ? address.port : port;
  // 客户端从这行解析真实端口（尤其 --port 0）
  console.log(`HAOTS_ASSET_EDITOR_PORT=${actualPort}`);
  console.log(`[asset-editor] http://${HOST}:${actualPort}  (PID ${process.pid})`);
  console.log(`[asset-editor] 资源目录：${assetsRoot}`);
  console.log(`[asset-editor] 唯一可写文件：${manifestPath}（保存前自动备份到 ${backupDir}）`);
  console.log('[asset-editor] 停止：Ctrl+C，或结束该进程');
});
