import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { transform } from 'esbuild';
import { encryptResourceTree } from './resource-offset-encryption.mjs';

const source = await readFile(new URL('../../packages/backend-three/src/resource-offset.ts', import.meta.url), 'utf8');
const { code } = await transform(source, { loader: 'ts', format: 'esm', target: 'es2020' });
const { decodeOffsetResource, decodeResourceText, isOffsetResource } =
  await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));

const vector = '48414f5245533031785634122084611b84d976bf833885429d15b4b0194bd27ad55f6b8ec5a768c92ce59683d9';
const arrayBuffer = bytes => Uint8Array.from(bytes).buffer;

test('decodes the shared format vector and accepts plain resources', () => {
  assert.equal(decodeResourceText(arrayBuffer(Buffer.from(vector, 'hex'))), 'HaoTS resource vector 0123456789!');
  const plain = arrayBuffer([1, 2, 3]);
  assert.equal(decodeOffsetResource(plain), plain);
  assert.throws(() => decodeOffsetResource(arrayBuffer(Buffer.from('HAORES01'))), /Truncated/);
});

test('exported files round-trip across stream boundaries without changing source files', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'haots-resource-test-'));
  try {
    const original = Buffer.alloc(256 * 1024 + 3);
    for (let i = 0; i < original.length; i++) original[i] = (i * 37) & 255;
    await writeFile(path.join(dir, 'large.bin'), original);
    await writeFile(path.join(dir, 'empty.bin'), '');
    await writeFile(path.join(dir, 'text.json'), '{"文字":"猫🐈"}');
    await encryptResourceTree(dir);
    const encrypted = arrayBuffer(await readFile(path.join(dir, 'large.bin')));
    assert.ok(isOffsetResource(encrypted));
    assert.deepEqual(Buffer.from(decodeOffsetResource(encrypted)), original);
    assert.equal(decodeOffsetResource(arrayBuffer(await readFile(path.join(dir, 'empty.bin')))).byteLength, 0);
    assert.equal(decodeResourceText(arrayBuffer(await readFile(path.join(dir, 'text.json')))), '{"文字":"猫🐈"}');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
