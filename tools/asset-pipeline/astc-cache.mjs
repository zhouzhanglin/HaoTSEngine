import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { encodePngAstc } from './astc.mjs';

// Include the encoder version and local encoding code in the cache key.
const ENCODER_VERSION = createHash('sha256')
  .update('astc-encoder.js@1.0.0')
  .update(await readFile(new URL('./astc.mjs', import.meta.url)))
  .update(await readFile(new URL('./png.mjs', import.meta.url)))
  .digest('hex');

function validAstc(bytes) {
  if (bytes.length < 16 || bytes.readUInt32LE(0) !== 0x5ca1ab13 ||
      bytes[4] !== 6 || bytes[5] !== 6 || bytes[6] !== 1 ||
      bytes.readUIntLE(13, 3) !== 1) return false;
  const width = bytes.readUIntLE(7, 3);
  const height = bytes.readUIntLE(10, 3);
  return width > 0 && height > 0 && bytes.length === 16 + Math.ceil(width / 6) * Math.ceil(height / 6) * 16;
}

/** Content addressed cache. Each export also shares in-flight work for identical images. */
export function createAstcCache(libraryDir, warn = console.warn) {
  const pending = new Map();
  const stats = { hits: 0, encoded: 0 };
  async function get(png, flipY) {
    const key = createHash('sha256')
      .update(ENCODER_VERSION).update(flipY ? ':flip:' : ':straight:').update(png).digest('hex');
    if (!pending.has(key)) {
      pending.set(key, (async () => {
        const file = path.join(libraryDir, 'astc', key.slice(0, 2), `${key}.astc`);
        try {
          const cached = await readFile(file);
          if (validAstc(cached)) {
            stats.hits++;
            return cached;
          }
        } catch (error) {
          if (error.code !== 'ENOENT') warn(`读取 ASTC 缓存失败：${error.message}`);
        }
        const bytes = await encodePngAstc(png, { flipY });
        stats.encoded++;
        const temp = `${file}.${randomUUID()}.tmp`;
        try {
          await mkdir(path.dirname(file), { recursive: true });
          await writeFile(temp, bytes);
          await rename(temp, file);
        } catch (error) {
          warn(`写入 ASTC 缓存失败：${error.message}`);
        } finally {
          await rm(temp, { force: true }).catch(() => {});
        }
        return bytes;
      })());
    }
    return pending.get(key);
  }
  return { get, stats };
}
