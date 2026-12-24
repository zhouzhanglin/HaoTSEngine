/** Resource format shared with tools/lib/resource-offset-encryption.mjs and HaoEngineCpp. */
const RESOURCE_MAGIC = [0x48, 0x41, 0x4f, 0x52, 0x45, 0x53, 0x30, 0x31];
const RESOURCE_KEY = [0x826b6f06, 0x94096400, 0x13fe2747, 0xa25439f2, 0xead5d026, 0x1af7e5a8, 0xe1a823ac, 0xeafa87f5];

function maskWord(seed: number, block: number): number {
  let x = (seed ^ block ^ RESOURCE_KEY[block & 7]) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}

export function isOffsetResource(buffer: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buffer);
  return bytes.length >= RESOURCE_MAGIC.length && RESOURCE_MAGIC.every((byte, i) => bytes[i] === byte);
}

/** Decode into a payload buffer. Plain resources are returned unchanged. */
export function decodeOffsetResource(buffer: ArrayBuffer): ArrayBuffer {
  if (!isOffsetResource(buffer)) return buffer;
  if (buffer.byteLength < 12) throw new Error('Truncated HaoTS resource header');
  const seed = new DataView(buffer).getUint32(8, true);
  const decoded = buffer.slice(12);
  const bytes = new Uint8Array(decoded);
  for (let offset = 0; offset < bytes.length; offset += 4) {
    const mask = maskWord(seed, Math.floor(offset / 4) >>> 0);
    for (let i = 0; i < 4 && offset + i < bytes.length; i++) bytes[offset + i] ^= (mask >>> (i * 8)) & 255;
  }
  return decoded;
}

/** UTF-8 decoding for hosts that do not provide TextDecoder. */
export function decodeResourceText(buffer: ArrayBuffer): string {
  return decodeUtf8(decodeOffsetResource(buffer));
}

export function decodeUtf8(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  let result = '';
  for (let i = 0; i < bytes.length;) {
    const first = bytes[i++];
    if (first < 0x80) { result += String.fromCharCode(first); continue; }
    let count = first >= 0xc2 && first <= 0xdf ? 1 : first >= 0xe0 && first <= 0xef ? 2 : first >= 0xf0 && first <= 0xf4 ? 3 : 0;
    if (!count) { result += '\ufffd'; continue; }
    let code = first & (0x7f >> (count + 1));
    let valid = true;
    while (count > 0) {
      const next = bytes[i];
      if (next === undefined || (next & 0xc0) !== 0x80) { valid = false; break; }
      code = (code << 6) | (next & 0x3f);
      i++;
      count--;
    }
    if (!valid || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) result += '\ufffd';
    else result += String.fromCodePoint(code);
  }
  return result.charCodeAt(0) === 0xfeff ? result.slice(1) : result;
}

export function offsetResourcesEnabled(): boolean {
  return (globalThis as { __HAOTS_OFFSET_RESOURCES__?: boolean }).__HAOTS_OFFSET_RESOURCES__ === true;
}
