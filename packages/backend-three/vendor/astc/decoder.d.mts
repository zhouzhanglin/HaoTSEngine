export interface AstcDecoderModule {
  HEAPU8: Uint8Array;
  _malloc(size: number): number;
  _free(ptr: number): void;
  _tco_astc_decompress_ldr_rgba8(src: number, srcSize: number, dst: number, dstSize: number,
    width: number, height: number, depth: number, blockX: number, blockY: number, blockZ: number, srgb: number): number;
}
export default function createDecoder(options: {
  instantiateWasm(imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance) => void): object;
}): Promise<AstcDecoderModule>;
