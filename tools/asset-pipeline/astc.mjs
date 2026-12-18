import { ASTCConfig, ASTCContext, ASTCImage, ASTCProfile, ASTCQualityPreset, ASTCSwizzle, ASTCType } from 'astc-encoder.js';
import { decodePng } from './png.mjs';

let context;
const swizzle = new ASTCSwizzle();
const block = 6;

/** Encode a PNG as a 2D LDR ASTC texture with the standard 16-byte header. */
export async function encodePngAstc(png, { flipY = true } = {}) {
  const { width, height, data } = decodePng(png);
  if (width > 0xffffff || height > 0xffffff) throw new Error('ASTC image dimensions exceed header limits');
  context ??= new ASTCContext(new ASTCConfig(ASTCProfile.LDR_SRGB, block, block, 1, ASTCQualityPreset.MEDIUM));
  // Match the usual WebGL PNG upload with flipY enabled.
  const flipped = flipY ? new Uint8Array(data.length) : data;
  const stride = width * 4;
  for (let y = 0; flipY && y < height; y++) {
    flipped.set(data.subarray(y * stride, (y + 1) * stride), (height - 1 - y) * stride);
  }
  const payload = await context.compress(new ASTCImage(ASTCType.U8, width, height, 1, flipped), swizzle);
  const header = Buffer.alloc(16);
  header.writeUInt32LE(0x5ca1ab13, 0);
  header[4] = block;
  header[5] = block;
  header[6] = 1;
  header.writeUIntLE(width, 7, 3);
  header.writeUIntLE(height, 10, 3);
  header.writeUIntLE(1, 13, 3);
  return Buffer.concat([header, payload]);
}
