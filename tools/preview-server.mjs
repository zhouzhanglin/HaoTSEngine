import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { projectExtensionRoot, resolveProjectExtension } from './lib/project-extensions.mjs';
import { resolveHaotsSpecifier } from './lib/esbuild-framework.mjs';

const framework = process.env.HAOTS_FRAMEWORK;
if (!framework) throw new Error('Missing HAOTS_FRAMEWORK');
const { createServer } = await import(pathToFileURL(path.join(framework, 'node_modules/vite/dist/node/index.js')).href);
const port = Number(process.argv[2] || 5180);
let latest;
let updatedAt = 0;
const endpoint = '/__haots_preview_metrics';
const script = `(() => {
  let resources = {};
  globalThis.__HAOTS_PREVIEW_METRICS__ = value => { resources = value; };
  async function report() {
    const heap = performance.memory;
    try {
      await fetch('${endpoint}', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsHeapUsedBytes: heap?.usedJSHeapSize, jsHeapTotalBytes: heap?.totalJSHeapSize, ...resources })
      });
    } catch {}
  }
  setInterval(report, 2000);
  void report();
})();`;
const server = await createServer({
  server: { host: '0.0.0.0', port, fs: { allow: [path.resolve(process.cwd(), '../..'), framework] } },
  resolve: {
    alias: [
      { find: 'three/addons', replacement: path.join(framework, 'node_modules/three/examples/jsm') },
      { find: 'three', replacement: path.join(framework, 'node_modules/three') },
      { find: '@dimforge/rapier3d-compat', replacement: path.join(framework, 'node_modules/@dimforge/rapier3d-compat') },
    ],
  },
  optimizeDeps: { force: process.argv.includes('--force') },
  plugins: [{
    name: 'haots-project-extensions',
    enforce: 'pre',
    resolveId(source) {
      return resolveProjectExtension(projectExtensionRoot(process.cwd()), source) ||
        (source.startsWith('@haots/') ? resolveHaotsSpecifier(framework, source) : null);
    },
  }, {
    name: 'haots-preview-metrics',
    transformIndexHtml() {
      return [{ tag: 'script', children: script, injectTo: 'head-prepend' }];
    },
    configureServer(vite) {
      vite.middlewares.use(endpoint, (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/json');
        if (req.method === 'GET') {
          res.end(JSON.stringify(Date.now() - updatedAt < 10000 ? latest ?? {} : {}));
          return;
        }
        if (req.method !== 'POST') { res.statusCode = 405; res.end('{}'); return; }
        let body = '';
        req.on('data', chunk => {
          body += chunk;
          if (body.length > 2048) req.destroy();
        });
        req.on('end', () => {
          try {
            const data = JSON.parse(body);
            const clean = {};
            for (const key of ['jsHeapUsedBytes', 'jsHeapTotalBytes', 'textureCount', 'geometryCount']) {
              if (Number.isFinite(data[key]) && data[key] >= 0) clean[key] = data[key];
            }
            latest = clean;
            updatedAt = Date.now();
            res.end('{}');
          } catch { res.statusCode = 400; res.end('{}'); }
        });
      });
    },
  }],
});
await server.listen();
server.printUrls();
