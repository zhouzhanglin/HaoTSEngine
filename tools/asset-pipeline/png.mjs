/**
 * 零依赖 PNG 编解码（只依赖 node:zlib）。
 *
 * 图集打包只需要「读碎图 → 拼大图 → 写 PNG」，所以这里只实现必要的子集：
 *   - 解码：8/16 位、非隔行，color type 0/2/3/4/6（灰度、RGB、调色板、带 alpha）
 *   - 编码：8 位 RGBA，filter None
 * 遇到不支持的类型（隔行、位深异常）直接抛错，由调用方跳过该图并警告。
 */
import { deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** 反滤波：raw 是「每行 1 字节 filter + 行数据」 */
function unfilter(raw, width, height, bpp) {
  const stride = width * bpp;
  const out = Buffer.alloc(stride * height);
  let offset = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[offset++];
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const value = raw[offset++];
      const left = x >= bpp ? out[rowStart + x - bpp] : 0;
      const up = y > 0 ? out[prevStart + x] : 0;
      const upLeft = y > 0 && x >= bpp ? out[prevStart + x - bpp] : 0;
      let result;
      switch (filter) {
        case 0: result = value; break;
        case 1: result = value + left; break;
        case 2: result = value + up; break;
        case 3: result = value + ((left + up) >> 1); break;
        case 4: result = value + paeth(left, up, upLeft); break;
        default: throw new Error(`不支持的 PNG filter: ${filter}`);
      }
      out[rowStart + x] = result & 0xff;
    }
  }
  return out;
}

/**
 * 解码 PNG。
 * @returns {{ width: number, height: number, data: Uint8Array }} data 为 RGBA8
 */
export function decodePng(buffer) {
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error('不是 PNG 文件');
  }

  let offset = 8;
  let header = null;
  let palette = null;
  let transparency = null;
  const idat = [];

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === 'IHDR') {
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        depth: data[8],
        colorType: data[9],
        interlace: data[12],
      };
    } else if (type === 'PLTE') {
      palette = Buffer.from(data);
    } else if (type === 'tRNS') {
      transparency = Buffer.from(data);
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'IEND') {
      break;
    }
  }

  if (!header) throw new Error('PNG 缺少 IHDR');
  if (header.interlace !== 0) throw new Error('不支持隔行 PNG');
  if (header.depth !== 8 && header.depth !== 16) throw new Error(`不支持 ${header.depth} 位 PNG`);

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[header.colorType];
  if (!channels) throw new Error(`不支持 PNG colorType=${header.colorType}`);

  const bpp = channels * (header.depth / 8);
  const raw = inflateSync(Buffer.concat(idat));
  const pixels = unfilter(raw, header.width, header.height, bpp);

  const { width, height, depth, colorType } = header;
  const out = new Uint8Array(width * height * 4);
  const step = depth / 8;

  for (let i = 0, p = 0; i < width * height; i++, p += bpp) {
    let r;
    let g;
    let b;
    let a = 255;

    if (colorType === 3) {
      const index = pixels[p];
      if (!palette) throw new Error('调色板 PNG 缺少 PLTE');
      r = palette[index * 3];
      g = palette[index * 3 + 1];
      b = palette[index * 3 + 2];
      if (transparency && index < transparency.length) a = transparency[index];
    } else if (colorType === 0 || colorType === 4) {
      r = pixels[p];
      g = r;
      b = r;
      if (colorType === 4) a = pixels[p + step];
      if (colorType === 0 && transparency && transparency.length >= 2) {
        const key = transparency.readUInt16BE(0);
        if (pixels[p] === key) a = 0;
      }
    } else if (colorType === 2) {
      r = pixels[p];
      g = pixels[p + step];
      b = pixels[p + 2 * step];
    } else {
      r = pixels[p];
      g = pixels[p + step];
      b = pixels[p + 2 * step];
      a = pixels[p + 3 * step];
    }

    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = a;
  }

  return { width, height, data: out };
}

/**
 * 编码 8 位 RGBA PNG。
 * @param {{ width: number, height: number, data: Uint8Array }} image
 */
export function encodePng({ width, height, data }) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 对已打包像素行执行自适应 PNG 滤波（None / Sub / Up / Average / Paeth 中选每行代价最小的） */
function filterAdaptive(pixels, width, height, bpp) {
  const stride = width * bpp;
  const out = Buffer.alloc((stride + 1) * height);
  const candidates = [
    Buffer.alloc(stride),
    Buffer.alloc(stride),
    Buffer.alloc(stride),
    Buffer.alloc(stride),
    Buffer.alloc(stride),
  ];

  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;
    let bestFilter = 0;
    let bestScore = Infinity;

    for (let f = 0; f < 5; f++) {
      const buf = candidates[f];
      let score = 0;
      for (let x = 0; x < stride; x++) {
        const cur = pixels[rowStart + x];
        const left = x >= bpp ? pixels[rowStart + x - bpp] : 0;
        const up = y > 0 ? pixels[prevStart + x] : 0;
        const upLeft = y > 0 && x >= bpp ? pixels[prevStart + x - bpp] : 0;
        let pred = 0;
        if (f === 1) pred = left;
        else if (f === 2) pred = up;
        else if (f === 3) pred = (left + up) >> 1;
        else if (f === 4) pred = paeth(left, up, upLeft);
        const diff = (cur - pred) & 0xff;
        buf[x] = diff;
        score += diff < 128 ? diff : 256 - diff;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = f;
      }
    }

    const dstOffset = y * (stride + 1);
    out[dstOffset] = bestFilter;
    candidates[bestFilter].copy(out, dstOffset + 1);
  }
  return out;
}

function buildPng({ width, height, colorType, bpp, pixels, plte, trns }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = filterAdaptive(pixels, width, height, bpp);
  const parts = [SIGNATURE, chunk('IHDR', ihdr)];
  if (plte) parts.push(chunk('PLTE', plte));
  if (trns) parts.push(chunk('tRNS', trns));
  parts.push(chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

/**
 * PNG 无损压缩（零依赖、100% 像素无损）：
 * - 透明像素 RGB 归零（视觉完全一致，显著提升压缩率）
 * - 自动降维到最优无损色彩类型：调色板（≤256 色，含 tRNS）/ 灰度 / RGB / RGBA
 * - 逐行自适应 PNG 滤波（None/Sub/Up/Avg/Paeth）+ zlib level 9 + 去除冗余辅助块
 * - 若压缩后未变小，原样返回输入字节（绝不增大体积）
 */
export function optimizePngLossless(buffer) {
  let decoded;
  try {
    decoded = decodePng(buffer);
  } catch {
    return buffer;
  }

  const { width, height, data } = decoded;
  const pixelCount = width * height;
  if (pixelCount === 0) return buffer;

  let hasAlpha = false;
  let isGray = true;
  const paletteMap = new Map();
  const paletteColors = [];
  let tooManyColors = false;

  // 第一遍扫描：规范化全透明像素 RGB，并统计透明度、灰度与唯一色数
  const norm = new Uint8Array(data.length);
  for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
    const a = data[p + 3];
    const r = a === 0 ? 0 : data[p];
    const g = a === 0 ? 0 : data[p + 1];
    const b = a === 0 ? 0 : data[p + 2];
    norm[p] = r;
    norm[p + 1] = g;
    norm[p + 2] = b;
    norm[p + 3] = a;

    if (a !== 255) hasAlpha = true;
    if (r !== g || g !== b) isGray = false;

    if (!tooManyColors) {
      const key = (((r << 24) | (g << 16) | (b << 8) | a) >>> 0);
      if (!paletteMap.has(key)) {
        if (paletteColors.length >= 256) {
          tooManyColors = true;
        } else {
          paletteMap.set(key, paletteColors.length);
          paletteColors.push([r, g, b, a]);
        }
      }
    }
  }

  let best = buffer;
  const tryCandidate = (candidate) => {
    if (candidate.length < best.length) best = candidate;
  };

  // 1) 调色板（≤256 唯一色，1 byte/px，对 UI/图标/扁平插画压缩极佳且完全无损）
  if (!tooManyColors && paletteColors.length > 0) {
    // 把含透明的颜色排前面，让 tRNS 只需写到最后一个非 255 alpha
    paletteColors.sort((c1, c2) => c1[3] - c2[3]);
    const remap = new Map();
    const plte = Buffer.alloc(paletteColors.length * 3);
    let lastAlphaIdx = -1;
    for (let i = 0; i < paletteColors.length; i++) {
      const [r, g, b, a] = paletteColors[i];
      remap.set((((r << 24) | (g << 16) | (b << 8) | a) >>> 0), i);
      plte[i * 3] = r;
      plte[i * 3 + 1] = g;
      plte[i * 3 + 2] = b;
      if (a !== 255) lastAlphaIdx = i;
    }
    const trns = lastAlphaIdx >= 0 ? Buffer.alloc(lastAlphaIdx + 1) : null;
    if (trns) {
      for (let i = 0; i <= lastAlphaIdx; i++) trns[i] = paletteColors[i][3];
    }
    const indices = Buffer.alloc(pixelCount);
    for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
      const key = (((norm[p] << 24) | (norm[p + 1] << 16) | (norm[p + 2] << 8) | norm[p + 3]) >>> 0);
      indices[i] = remap.get(key) ?? 0;
    }
    tryCandidate(buildPng({ width, height, colorType: 3, bpp: 1, pixels: indices, plte, trns }));
  }

  // 2) 真彩色 / 灰度最优无损色彩类型
  if (!hasAlpha && isGray) {
    const gray = Buffer.alloc(pixelCount);
    for (let i = 0, p = 0; i < pixelCount; i++, p += 4) gray[i] = norm[p];
    tryCandidate(buildPng({ width, height, colorType: 0, bpp: 1, pixels: gray }));
  } else if (!hasAlpha) {
    const rgb = Buffer.alloc(pixelCount * 3);
    for (let i = 0, p = 0, q = 0; i < pixelCount; i++, p += 4, q += 3) {
      rgb[q] = norm[p];
      rgb[q + 1] = norm[p + 1];
      rgb[q + 2] = norm[p + 2];
    }
    tryCandidate(buildPng({ width, height, colorType: 2, bpp: 3, pixels: rgb }));
  } else if (isGray) {
    const ga = Buffer.alloc(pixelCount * 2);
    for (let i = 0, p = 0, q = 0; i < pixelCount; i++, p += 4, q += 2) {
      ga[q] = norm[p];
      ga[q + 1] = norm[p + 3];
    }
    tryCandidate(buildPng({ width, height, colorType: 4, bpp: 2, pixels: ga }));
  } else {
    tryCandidate(buildPng({ width, height, colorType: 6, bpp: 4, pixels: Buffer.from(norm) }));
  }

  return best;
}
