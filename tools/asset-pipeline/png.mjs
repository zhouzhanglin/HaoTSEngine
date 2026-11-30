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
