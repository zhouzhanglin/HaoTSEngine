import test from 'node:test';
import assert from 'node:assert/strict';
import { ASTCConfig, ASTCContext, ASTCImage, ASTCProfile, ASTCQualityPreset, ASTCSwizzle, ASTCType } from 'astc-encoder.js';
import { encodePngAstc } from './astc.mjs';
import { encodePng } from './png.mjs';

test('ASTC has a valid header and matches the texture upload orientation', async () => {
  const width = 12;
  const height = 12;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data.set(y < 6 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * width + x) * 4);
    }
  }
  const bytes = await encodePngAstc(encodePng({ width, height, data }));
  assert.equal(bytes.readUInt32LE(0), 0x5ca1ab13);
  assert.deepEqual([...bytes.subarray(4, 7)], [6, 6, 1]);
  assert.equal(bytes.readUIntLE(7, 3), width);
  assert.equal(bytes.readUIntLE(10, 3), height);
  assert.equal(bytes.length, 16 + 4 * 16);
  const context = new ASTCContext(new ASTCConfig(ASTCProfile.LDR_SRGB, 6, 6, 1, ASTCQualityPreset.FAST));
  const image = await context.decompress(bytes.subarray(16), new ASTCImage(ASTCType.U8, width, height, 1), new ASTCSwizzle());
  assert.ok(image.data[2] > 240 && image.data[0] < 15);
  assert.ok(image.data[(height - 1) * width * 4] > 240);
});

test('decode-only runtime works with the WeChat WebAssembly constructors', async () => {
  const { build } = await import('esbuild');
  const bundle = await build({
    entryPoints: ['packages/backend-three/src/astc-decode.ts'],
    bundle: true, platform: 'browser', format: 'esm', write: false,
  });
  const code = Buffer.from(bundle.outputFiles[0].contents).toString();
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  const data = new Uint8Array(12 * 12 * 4);
  for (let i = 0; i < 144; i++) data.set(i < 72 ? [255, 0, 0, 255] : [0, 0, 255, 255], i * 4);
  const astc = await encodePngAstc(encodePng({ width: 12, height: 12, data }));
  const previous = globalThis.WXWebAssembly;
  globalThis.WXWebAssembly = WebAssembly;
  try {
    const rgba = await runtime.decodeAstcRgba(astc.subarray(16), 12, 12, true);
    assert.equal(rgba.length, 12 * 12 * 4);
    assert.ok(rgba[2] > 240);
    assert.ok(rgba[rgba.length - 4] > 240);
  } finally {
    if (previous === undefined) delete globalThis.WXWebAssembly;
    else globalThis.WXWebAssembly = previous;
  }
  if (previous === undefined) {
    const browserRuntime = await import(`data:text/javascript;base64,${Buffer.from(code + '\n// browser').toString('base64')}`);
    const rgba = await browserRuntime.decodeAstcRgba(astc.subarray(16), 12, 12, true);
    assert.ok(rgba[2] > 240);
  }
});

test('exports local, remote and Hao2D PNGs as ASTC without modifying sources', async () => {
  const { mkdtemp, mkdir, readFile, readdir, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const root = await mkdtemp(path.join(tmpdir(), 'haots-astc-test-'));
  try {
    const assets = path.join(root, 'assets');
    const pub = path.join(root, 'public');
    await mkdir(path.join(assets, 'remote'), { recursive: true });
    await mkdir(path.join(assets, 'hao2d/demo'), { recursive: true });
    await mkdir(path.join(assets, 'models'), { recursive: true });
    for (const project of ['vat-local', 'vat-remote']) {
      const dir = path.join(assets, 'hao2d', project);
      await mkdir(dir, { recursive: true });
      const pixels = new Uint8Array([195, 67, 142, 0]);
      const vatPng = encodePng({ width: 1, height: 1, data: pixels });
      await writeFile(path.join(dir, 'pose.vat.json'), '{"format":"hao2d-vat","positionTexture":"pose_vat_pos.png","colorTexture":"pose_vat_color.png"}');
      await writeFile(path.join(dir, 'pose_vat_pos.png'), vatPng);
      await writeFile(path.join(dir, 'pose_vat_color.png'), vatPng);
      await writeFile(path.join(dir, 'page.png'), vatPng);
    }
    const png = encodePng({ width: 6, height: 6, data: new Uint8Array(6 * 6 * 4).fill(255) });
    for (const file of ['local.png', 'remote/page.png', 'hao2d/demo/page.png']) {
      await writeFile(path.join(assets, file), png);
    }
    await writeFile(path.join(assets, 'hao2d/demo/demo_ske.json'), '{}');
    await writeFile(path.join(assets, 'models/tex.png'), png);
    await writeFile(path.join(assets, 'models/model.gltf'), JSON.stringify({ images: [{ uri: 'tex.png' }] }));
    await writeFile(path.join(assets, 'manifest.json'), JSON.stringify({
      assets: [{ source: 'local.png', path: 'res://local.png' }, { source: 'remote/page.png', path: 'res://remote/page.png' }, { source: 'models/model.gltf', path: 'res://models/model.gltf' }],
      remote: { dirs: [{ dir: 'remote' }, { dir: 'hao2d/vat-remote' }] },
    }));
    const result = spawnSync(process.execPath, ['tools/asset-pipeline/pipeline.mjs', '--assets', assets, '--web-public', pub], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const again = spawnSync(process.execPath, ['tools/asset-pipeline/pipeline.mjs', '--assets', assets, '--web-public', pub], { encoding: 'utf8' });
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /缓存命中 [1-9]\d*，新编码 0/);
    assert.ok((await readdir(path.join(pub, 'assets'))).includes('local.png.astc'));
    assert.ok(!(await readdir(path.join(pub, 'assets'))).includes('local.png'));
    assert.deepEqual(await readFile(path.join(assets, 'local.png')), png);
    assert.ok((await readdir(path.join(pub, 'assets/hao2d/demo'))).includes('page.png.astc'));
    const model = JSON.parse(await readFile(path.join(pub, 'assets/models/model.gltf'), 'utf8'));
    assert.match(model.images[0].uri, /\.gltf_[0-9a-f]{8}\.astc$/);
    assert.equal((await readFile(path.join(pub, 'assets/models', model.images[0].uri))).readUInt32LE(0), 0x5ca1ab13);
    const manifest = JSON.parse(await readFile(path.join(pub, 'assets/remote.json'), 'utf8'));
    assert.match(manifest.entries['res://remote/page.png'].url, /\.astc$/);
    for (const suffix of ['pos', 'color']) {
      const file = `pose_vat_${suffix}.png`;
      const local = `hao2d/vat-local/${file}`;
      const remote = `hao2d/vat-remote/${file}`;
      const remoteEntry = manifest.entries[`res://${remote}`];
      assert.equal(remoteEntry.kind, 'binary');
      assert.match(remoteEntry.url, /\.png$/);
      assert.deepEqual(await readFile(path.join(pub, 'assets', local)), await readFile(path.join(assets, local)));
      assert.deepEqual(await readFile(path.join(pub, 'remote', remoteEntry.url)), await readFile(path.join(assets, remote)));
    }
    assert.ok((await readdir(path.join(pub, 'assets/hao2d/vat-local'))).includes('page.png.astc'));
    assert.match(manifest.entries['res://hao2d/vat-remote/page.png'].url, /\.astc$/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('ASTC cache persists across exports and invalidates changed or damaged entries', async () => {
  const { createAstcCache } = await import('./astc-cache.mjs');
  const { mkdtemp, readdir, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const library = await mkdtemp(path.join(tmpdir(), 'haots-library-test-'));
  try {
    const pixels = new Uint8Array(6 * 6 * 4).fill(255);
    const png = encodePng({ width: 6, height: 6, data: pixels });
    const first = createAstcCache(library);
    const encoded = await first.get(png, true);
    assert.deepEqual(first.stats, { hits: 0, encoded: 1 });

    const second = createAstcCache(library);
    assert.deepEqual(await second.get(png, true), encoded);
    assert.deepEqual(second.stats, { hits: 1, encoded: 0 });
    await second.get(png, false);
    pixels[0] = 0;
    await second.get(encodePng({ width: 6, height: 6, data: pixels }), true);
    assert.deepEqual(second.stats, { hits: 1, encoded: 2 });

    const files = await readdir(path.join(library, 'astc'), { recursive: true });
    const original = await Promise.all(files.filter((file) => file.endsWith('.astc')).map(async (file) => {
      const { readFile } = await import('node:fs/promises');
      return { file, bytes: await readFile(path.join(library, 'astc', file)) };
    }));
    const match = original.find(({ bytes }) => bytes.equals(encoded));
    assert.ok(match);
    // Both orientations of a solid image can have identical output.
    for (const { file } of original) await writeFile(path.join(library, 'astc', file), Buffer.from('broken'));
    const repaired = createAstcCache(library);
    assert.deepEqual(await repaired.get(png, true), encoded);
    assert.deepEqual(repaired.stats, { hits: 0, encoded: 1 });
  } finally {
    await rm(library, { recursive: true, force: true });
  }
});
