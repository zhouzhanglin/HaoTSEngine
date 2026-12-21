import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const magic = Buffer.from('HAORES01', 'ascii');

const resourceKey = [0x826b6f06, 0x94096400, 0x13fe2747, 0xa25439f2, 0xead5d026, 0x1af7e5a8, 0xe1a823ac, 0xeafa87f5];

function maskWord(seed, block) {
  let x = (seed ^ block ^ resourceKey[block & 7]) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}

function encodeChunk(chunk, seed, offset) {
  let i = 0;
  while (i < chunk.length) {
    const position = offset + i;
    const mask = maskWord(seed, Math.floor(position / 4) >>> 0);
    for (let byte = position % 4; byte < 4 && i < chunk.length; byte++, i++) {
      chunk[i] ^= (mask >>> (byte * 8)) & 255;
    }
  }
}

async function encryptFile(file) {
  const seedBytes = randomBytes(4);
  const seed = seedBytes.readUInt32LE();
  const header = Buffer.concat([magic, seedBytes]);
  let offset = 0;
  const transform = new Transform({
    transform(chunk, _encoding, callback) {
      encodeChunk(chunk, seed, offset);
      offset += chunk.length;
      callback(null, chunk);
    },
  });
  const temporary = file + '.hao-encrypt-tmp';
  try {
    const output = createWriteStream(temporary, { flags: 'wx' });
    output.write(header);
    await pipeline(createReadStream(file), transform, output);
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

// Only operate on the copied export tree, after all metadata edits are complete.
export async function encryptResourceTree(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await encryptResourceTree(file);
    else if (entry.isFile()) await encryptFile(file);
    else throw new Error(`Unsupported resource entry: ${file}`);
  }
}
