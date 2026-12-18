import createDecoder, { type AstcDecoderModule } from '../vendor/astc/decoder.mjs';
import { astcWasmBase64 } from '../vendor/astc/wasm-data';

type WasmRuntime = {
  Module: new (bytes: Uint8Array) => unknown;
  Instance: new (module: unknown, imports: WebAssembly.Imports) => WebAssembly.Instance;
};

let decoder: Promise<AstcDecoderModule> | undefined;

function wasmBytes(): Uint8Array<ArrayBuffer> {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const out = new Uint8Array(Math.floor(astcWasmBase64.replace(/=+$/, '').length * 6 / 8));
  let bits = 0, value = 0, offset = 0;
  for (const char of astcWasmBase64) {
    const n = alphabet.indexOf(char);
    if (n < 0) break;
    value = (value << 6) | n;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[offset++] = (value >> bits) & 255;
    }
  }
  return out;
}

function getDecoder(): Promise<AstcDecoderModule> {
  if (!decoder) {
    decoder = (async () => {
      const g = globalThis as unknown as { WXWebAssembly?: WasmRuntime; wx?: { WXWebAssembly?: WasmRuntime }; WebAssembly?: WasmRuntime };
      const wxRuntime = g.WXWebAssembly ?? g.wx?.WXWebAssembly;
      const bytes = wasmBytes();
      if (wxRuntime) {
        const module = new wxRuntime.Module(bytes);
        return createDecoder({
          instantiateWasm(imports, receive) {
            receive(new wxRuntime.Instance(module, imports));
            return {};
          },
        });
      }
      if (typeof WebAssembly === 'undefined') throw new Error('WebAssembly is unavailable for ASTC decoding');
      // Browsers can forbid synchronous compilation on the main thread.
      return new Promise<AstcDecoderModule>((resolve, reject) => {
        createDecoder({
          instantiateWasm(imports, receive) {
            void WebAssembly.instantiate(bytes, imports).then(({ instance }) => receive(instance), reject);
            return {};
          },
        }).then(resolve, reject);
      });
    })().catch((error) => {
      decoder = undefined;
      throw error;
    });
  }
  return decoder;
}

/** Decode a validated 6×6 LDR ASTC payload to RGBA8 in upload orientation. */
export async function decodeAstcRgba(
  blocks: Uint8Array, width: number, height: number, srgb: boolean,
): Promise<Uint8Array<ArrayBuffer>> {
  const module = await getDecoder();
  const size = width * height * 4;
  const src = module._malloc(blocks.length);
  const dst = module._malloc(size);
  try {
    if (!src || !dst) throw new Error('ASTC decoder allocation failed');
    module.HEAPU8.set(blocks, src);
    const status = module._tco_astc_decompress_ldr_rgba8(
      src, blocks.length, dst, size, width, height, 1, 6, 6, 1, srgb ? 1 : 0,
    );
    if (status !== 0) throw new Error(`ASTC decode failed: ${status}`);
    return new Uint8Array(module.HEAPU8.subarray(dst, dst + size));
  } finally {
    if (src) module._free(src);
    if (dst) module._free(dst);
  }
}
