#!/usr/bin/env node
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { makeFrameworkFilter } from './lib/framework-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const output = path.resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : path.join(root, 'dist/haots-framework.zip'));
const staging = await mkdtemp(path.join(tmpdir(), 'haots-framework-'));
const include = makeFrameworkFilter();
try {
  await cp(root, path.join(staging, 'haots-framework'), {
    recursive: true,
    filter: (source) => source === root || (!path.relative(root, source).split(path.sep).includes('node_modules') && include(path.relative(root, source))),
  });
  await mkdir(path.dirname(output), { recursive: true });
  const result = spawnSync('zip', ['-qr', output, 'haots-framework'], { cwd: staging, stdio: 'inherit' });
  if (result.status !== 0) throw new Error('框架压缩失败，请检查 zip 命令');
  console.log(output);
} finally {
  await rm(staging, { recursive: true, force: true });
}
