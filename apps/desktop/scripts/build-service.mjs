import { build } from 'esbuild';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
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
const node = path.join(resources, process.platform === 'win32' ? 'node.exe' : 'node');
await installNodeRuntime(node, path.join(root, 'resources/node-runtime-cache'));
