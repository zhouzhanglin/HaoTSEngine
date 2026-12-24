import { build } from 'esbuild';
import path from 'node:path';
import { mkdir, rm } from 'node:fs/promises';
import { installNodeRuntime } from './node-runtime.mjs';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resources = path.join(root, 'src-tauri/resources');
await mkdir(resources, { recursive: true });
await build({
  entryPoints: [path.join(root, 'src/bridge/service.ts')],
  outfile: path.join(resources, 'service.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
});
const targetPlatform = process.env.HAOTS_TARGET_PLATFORM || process.platform;
const targetArch = process.env.HAOTS_TARGET_ARCH || process.arch;
const isWin = targetPlatform === 'win32' || targetPlatform === 'win';
const node = path.join(resources, isWin ? 'node.exe' : 'node');
const staleNode = path.join(resources, isWin ? 'node' : 'node.exe');
await rm(staleNode, { force: true });
await installNodeRuntime(node, path.join(root, 'resources/node-runtime-cache'), {
  platform: targetPlatform,
  arch: targetArch,
});
