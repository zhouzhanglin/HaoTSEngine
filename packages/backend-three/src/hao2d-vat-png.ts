import { unzlibSync } from 'three/addons/libs/fflate.module.js';

function paeth(left: number, up: number, upperLeft: number): number {
  const target = left + up - upperLeft;
  const a = Math.abs(target - left);
  const b = Math.abs(target - up);
  const c = Math.abs(target - upperLeft);
  return a <= b && a <= c ? left : b <= c ? up : upperLeft;
}

/** Decode the editor's non-interlaced RGBA8 PNG without changing RGB under transparent alpha. */
export function decodeVatPng(buffer: ArrayBuffer, width: number, height: number): Uint8Array<ArrayBuffer> {
  const data = new DataView(buffer);
  const invalid = () => new Error('[HaoTSGame] 无效的 Hao2D VAT RGBA8 PNG');
  if (data.byteLength < 33 || data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a ||
      data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452 ||
      data.getUint32(16) !== width || data.getUint32(20) !== height ||
      data.getUint8(24) !== 8 || data.getUint8(25) !== 6 ||
      data.getUint8(26) !== 0 || data.getUint8(27) !== 0 || data.getUint8(28) !== 0) throw invalid();

  const chunks: Uint8Array[] = [];
  let compressedSize = 0;
  for (let offset = 33; offset + 12 <= data.byteLength;) {
    const length = data.getUint32(offset);
    if (length > data.byteLength - offset - 12) throw invalid();
    const type = data.getUint32(offset + 4);
    if (type === 0x49454e44) break; // IEND
    if (type === 0x49444154) { // IDAT
      chunks.push(new Uint8Array(buffer, offset + 8, length));
      compressedSize += length;
    }
    offset += length + 12;
  }
  if (!compressedSize) throw invalid();
  const compressed = new Uint8Array(compressedSize);
  let offset = 0;
  for (const chunk of chunks) {
    compressed.set(chunk, offset);
    offset += chunk.length;
  }

  const stride = width * 4;
  const scanlineSize = (stride + 1) * height;
  const scanlines = unzlibSync(compressed, { out: new Uint8Array(scanlineSize + 1) });
  if (scanlines.length !== scanlineSize) throw invalid();
  const pixels = new Uint8Array(stride * height);
  let source = 0;
  for (let y = 0; y < height; y++) {
    const filter = scanlines[source++];
    if (filter > 4) throw invalid();
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const i = row + x;
      const left = x >= 4 ? pixels[i - 4] : 0;
      const up = y > 0 ? pixels[i - stride] : 0;
      const upperLeft = y > 0 && x >= 4 ? pixels[i - stride - 4] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      if (filter === 2) predictor = up;
      if (filter === 3) predictor = (left + up) >>> 1;
      if (filter === 4) predictor = paeth(left, up, upperLeft);
      pixels[i] = scanlines[source++] + predictor;
    }
  }
  return pixels;
}
