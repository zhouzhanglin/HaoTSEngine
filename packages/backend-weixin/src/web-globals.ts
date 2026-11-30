import { getBinaryUrl } from '@haots/backend-three/platform';
import { getWx, hasWx } from './wx';

/**
 * 小游戏缺失的浏览器全局：`Image` / `Blob` / `URL.createObjectURL`。
 *
 * 谁需要它们：Hao2D 的 three 运行库（`vendor/hao2d-three.js`）解码图集页的方式是
 *
 * ```js
 * if (typeof Image !== 'undefined') {
 *   const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
 *   const image = new Image(); image.src = url; await image.decode();
 *   texture = new THREE.Texture(image);
 * }
 * ```
 *
 * 小游戏里这三个全局都不存在，于是 `typeof Image === 'undefined'` → **所有图集页被跳过**，
 * 骨骼只剩 1×1 白纹理 × 材质色（表现为「Hao2D 动画没有贴图、只有一个灰剪影」）。
 *
 * 两种宿主、两条路，互不干扰：
 *
 * | 宿主 | 用到的实现 | 解出来的图片 URL |
 * | --- | --- | --- |
 * | 自带 `Blob` + `URL.createObjectURL`（开发者工具 / Chromium） | 原生，我们不覆盖 | 原生 `blob:` URL |
 * | 都没有（真机） | 本文件的垫片 | 字节上登记的**资产路径**（代码包内 / CDN），其次临时文件，最后 data URI |
 *
 * 因此 `hao2d.ts` 一律传**真字节**并登记资产 URL：只传占位字节会让第一种宿主拿到
 * 1 字节的 blob → 解码失败 → 「灰剪影」。`Blob` 与 `createObjectURL` 必须成对安装
 * （原生 createObjectURL 不认我们自己的 Blob）。
 */

const IMAGE_DECODE_TIMEOUT_MS = 15000;

let objectUrlSeq = 0;
const tempFiles = new Set<string>();

function byteLengthOf(part: unknown): number {
  if (typeof part === 'string') return part.length;
  if (part instanceof ArrayBuffer) return part.byteLength;
  const view = part as ArrayBufferView | undefined;
  return view && typeof view.byteLength === 'number' ? view.byteLength : 0;
}

/** Blob 的最小实现：只保留字节与 MIME（Hao2D 只用 `new Blob([bytes], { type })`） */
class WeixinBlob {
  readonly parts: unknown[];
  readonly type: string;

  constructor(parts: unknown[] = [], options: { type?: string } = {}) {
    this.parts = parts;
    this.type = options.type ?? '';
  }

  get size(): number {
    return this.parts.reduce<number>((total, part) => total + byteLengthOf(part), 0);
  }
}

function toBytes(parts: unknown[]): Uint8Array {
  const total = parts.reduce<number>((sum, part) => sum + byteLengthOf(part), 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    if (typeof part === 'string') {
      for (let i = 0; i < part.length; i++) out[offset++] = part.charCodeAt(i) & 0xff;
      continue;
    }
    if (part instanceof ArrayBuffer) {
      out.set(new Uint8Array(part), offset);
      offset += part.byteLength;
      continue;
    }
    const view = part as ArrayBufferView | undefined;
    if (view && view.buffer) {
      out.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), offset);
      offset += view.byteLength;
    }
  }
  return out;
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 纯 JS base64（小游戏没有 btoa；图集页约 250KB，分块拼接避免爆栈） */
function toBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  let chunk = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b1 = bytes[i];
    const b2 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b3 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    chunk += BASE64_CHARS[b1 >> 2];
    chunk += BASE64_CHARS[((b1 & 0x03) << 4) | (b2 >> 4)];
    chunk += i + 1 < bytes.length ? BASE64_CHARS[((b2 & 0x0f) << 2) | (b3 >> 6)] : '=';
    chunk += i + 2 < bytes.length ? BASE64_CHARS[b3 & 0x3f] : '=';
    if (chunk.length >= 8192) {
      chunks.push(chunk);
      chunk = '';
    }
  }
  if (chunk) chunks.push(chunk);
  return chunks.join('');
}

let strategyLogged = false;

/** 只打印一次加载策略：真机上排查「贴图丢失」时，这一行能直接说明问题出在哪一步 */
function logStrategy(strategy: string, sample: string): void {
  if (strategyLogged) return;
  strategyLogged = true;
  console.info(`[HaoTSGame] 图集页加载方式：${strategy}（${sample}）`);
}

function createObjectURL(blob: unknown): string {
  const source = blob as { parts?: unknown[]; type?: string } | null;
  const parts = source?.parts ?? [];

  // 1) 调用方登记过资产 URL（Hao2D 图集页）：直接用代码包内路径 / CDN 地址
  const direct = getBinaryUrl(parts[0]);
  if (direct) {
    logStrategy('资产 URL', direct);
    return direct;
  }

  const bytes = toBytes(parts);
  const wx = hasWx() ? getWx() : null;

  // 2) 本地临时文件（带字节的通用 Blob）
  const fs = wx?.getFileSystemManager?.();
  const dir = wx?.env?.USER_DATA_PATH;
  if (fs?.writeFileSync && dir) {
    const file = `${dir}/hao2d-${Date.now()}-${objectUrlSeq++}.png`;
    try {
      fs.writeFileSync(file, bytes.buffer as ArrayBuffer);
      tempFiles.add(file);
      logStrategy('临时文件', file);
      return file;
    } catch {
      // 写文件失败就退回 data URI
    }
  }

  // 3) 兜底：data URI
  logStrategy('data URI', `${bytes.length} 字节`);
  return `data:${source?.type || 'image/png'};base64,${toBase64(bytes)}`;
}

function revokeObjectURL(url: string): void {
  if (!tempFiles.delete(url)) return;
  const fs = hasWx() ? getWx().getFileSystemManager?.() : null;
  try {
    fs?.unlinkSync?.(url);
  } catch {
    // 临时文件删不掉不影响运行（系统会按存储策略清理）
  }
}

/**
 * `wx.createImage()` + `decode()`。
 *
 * 直接返回宿主对象（不能代理）：three 的 `Texture` 会把它原样交给 `texImage2D`。
 * Hao2D 的调用顺序是 `image.src = url` 然后 `await image.decode()`，
 * 所以 `decode()` 自己挂 onload/onerror，并带超时兜底（加载失败时 onerror 可能已错过）。
 */
function createImageElement(): HTMLImageElement {
  const raw = getWx().createImage() as unknown as HTMLImageElement & {
    decode?: () => Promise<void>;
    onload: (() => void) | null;
    onerror: ((error?: unknown) => void) | null;
  };

  if (typeof raw.decode !== 'function') {
    const decode = (): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        if (raw.width > 0 && raw.height > 0) {
          resolve();
          return;
        }
        let settled = false;
        const fail = (reason: string): void => {
          // 运行库会 catch 掉异常并静默跳过这张图，所以这里必须自己报出来
          console.error(`[HaoTSGame] 图片解码${reason}：${raw.src}`);
          reject(new Error(`[HaoTSGame] 图片解码${reason}: ${raw.src}`));
        };
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          fail('超时');
        }, IMAGE_DECODE_TIMEOUT_MS);
        raw.onload = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (!raw.width || !raw.height) {
            fail('成功但尺寸为 0');
            return;
          }
          resolve();
        };
        raw.onerror = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fail('失败');
        };
      });

    try {
      Object.defineProperty(raw, 'decode', { value: decode, configurable: true, writable: true });
    } catch {
      // 宿主对象不可扩展：退回「只依赖 onload」的路径（Hao2D 会用 onload 兜底）
    }
  }

  return raw;
}

/** 供 `new Image()` 使用：构造函数返回宿主对象（覆盖 this） */
function WeixinImage(): HTMLImageElement {
  return createImageElement();
}

let installed = false;

/**
 * 安装 `Image` / `Blob` / `URL.createObjectURL`（幂等）。
 *
 * `installWeixinPlatform()` 会自动调用；单独使用 Hao2D 时也可以手动调一次。
 */
export function installWebGlobals(): void {
  if (installed) return;
  installed = true;

  const g = globalThis as Record<string, any>;
  if (typeof g.Image === 'undefined') g.Image = WeixinImage;

  // Blob 与 createObjectURL 必须成对：原生 createObjectURL 不认自定义 Blob
  const nativeBlob = typeof g.Blob === 'function';
  if (!nativeBlob) g.Blob = WeixinBlob;

  try {
    if (typeof g.URL !== 'function') g.URL = function URLShim(): void {};
    if (!nativeBlob || typeof g.URL.createObjectURL !== 'function') {
      g.URL.createObjectURL = createObjectURL;
      if (typeof g.URL.revokeObjectURL !== 'function') g.URL.revokeObjectURL = revokeObjectURL;
    }
  } catch (error) {
    // URL 被宿主冻结时保留原样：Hao2D 会退回运行库自己的 onload 分支
    console.warn('[HaoTSGame] 无法扩展全局 URL，图集页可能无法解码', error);
  }

  // 一行能力快照：真机/工具上排查「Hao2D 没贴图」时，先看这行
  console.info(
    `[HaoTSGame] 浏览器全局：Image=${typeof g.Image}` +
      `, Blob=${nativeBlob ? 'native' : 'shim'}` +
      `, createObjectURL=${typeof g.URL?.createObjectURL}`,
  );
}
