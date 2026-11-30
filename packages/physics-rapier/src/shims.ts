/**
 * Puerts (V8) 环境缺失的宿主 API 垫片。
 *
 * rapier3d-compat 会把 wasm 以 base64 内嵌在 JS 里，运行时用 atob 解码，
 * 而 Unity 的 V8 环境没有 atob/btoa/performance，因此必须补齐。
 * 这是"双端同一份物理内核"能成立的关键前提。
 */
export function ensureRuntimeShims(): void {
  const g = globalThis as any;

  if (typeof g.atob !== 'function') {
    g.atob = base64Decode;
  }
  if (typeof g.btoa !== 'function') {
    g.btoa = base64Encode;
  }
  if (typeof g.performance !== 'object' || g.performance === null) {
    g.performance = { now: () => Date.now() };
  }
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 纯 JS base64 解码（等价 atob，返回二进制字符串） */
export function base64Decode(input: string): string {
  let output = '';
  let buffer = 0;
  let bits = 0;

  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (char === '=') break;
    const value = B64_CHARS.indexOf(char);
    if (value < 0) continue; // 跳过换行/空白等

    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output += String.fromCharCode((buffer >> bits) & 0xff);
    }
  }
  return output;
}

/** 纯 JS base64 编码（等价 btoa） */
export function base64Encode(input: string): string {
  let output = '';
  for (let i = 0; i < input.length; i += 3) {
    const b1 = input.charCodeAt(i);
    const b2 = input.charCodeAt(i + 1);
    const b3 = input.charCodeAt(i + 2);
    const hasB2 = i + 1 < input.length;
    const hasB3 = i + 2 < input.length;

    output += B64_CHARS[b1 >> 2];
    output += B64_CHARS[((b1 & 0x03) << 4) | (hasB2 ? b2 >> 4 : 0)];
    output += hasB2 ? B64_CHARS[((b2 & 0x0f) << 2) | (hasB3 ? b3 >> 6 : 0)] : '=';
    output += hasB3 ? B64_CHARS[b3 & 0x3f] : '=';
  }
  return output;
}
