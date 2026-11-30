/**
 * 资源 URL 守卫：禁止包内任何地方**绕过** `resolveAssetUrl` 直接拼资源地址。
 *
 * 背景（真实事故）：Web 端资源全部带内容 hash 后，
 * - `ThreeAudio` 直接拼 `${baseUrl}/${path}` → 音频 404；
 * - `WeixinAudio` 同样拼 → 微信端远程音频 404；
 * - `scene.ts` 自带一个同名 `resolveAssetUrl` → 环境贴图 404；
 * - 而 `ugui-demo` 恰好只在 boot 之后才加载资源，所以「看起来是对的」，换成 air-strike 就暴雷。
 *
 * 规则：
 * 1. 除 `backend-three/src/remote.ts`（解析器本身）外，禁止出现 `${baseUrl}/`、`${assetBase()}/` 这类拼装；
 * 2. 禁止在其它文件里定义名为 `resolveAssetUrl` 的函数（会造成同名遮蔽）；
 * 3. 确实必须例外时，在该行加注释 `asset-url-allow`。
 *
 * 该检查并入 `npm run check`，避免同类问题再次 sneak in。
 */
import { readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIRS = ['packages/backend-three/src', 'packages/backend-weixin/src', 'packages/core/src'];
/** 解析器自身允许拼装 */
const ALLOW_FILES = new Set(['packages/backend-three/src/remote.ts']);
const ALLOW_MARK = 'asset-url-allow';

const FORBIDDEN = [
  { re: /\$\{this\.baseUrl\}\//, hint: '用 resolveAssetUrl(`res://${path}`, this.baseUrl)' },
  { re: /\$\{assetBase\(\)\}\//, hint: '用 resolveAssetUrl() / assetMetaUrl() / assetFontUrl()' },
  { re: /\$\{this\.assetBase\}\//, hint: '用 resolveAssetUrl()' },
  { re: /function\s+resolveAssetUrl\s*\(/, hint: '不要在其它文件里重复定义解析器，直接从 ./remote 引入' },
];

async function listTs(dir, out = []) {
  for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) await listTs(rel, out);
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(rel);
  }
  return out;
}

const problems = [];
for (const dir of SCAN_DIRS) {
  for (const file of await listTs(dir)) {
    if (ALLOW_FILES.has(file)) continue;
    const text = readFileSync(path.join(root, file), 'utf8');
    text.split('\n').forEach((line, index) => {
      if (line.includes(ALLOW_MARK)) return;
      for (const rule of FORBIDDEN) {
        if (rule.re.test(line)) {
          problems.push(`${file}:${index + 1}  ${line.trim()}\n    → ${rule.hint}`);
        }
      }
    });
  }
}

if (problems.length > 0) {
  console.error('[check:urls] 发现绕过 resolveAssetUrl 的资源地址拼装：\n');
  for (const problem of problems) console.error(`  ${problem}\n`);
  console.error(
    '资源路径必须走 packages/backend-three/src/remote.ts 的统一解析（否则带 hash / CDN 部署会 404）。',
  );
  process.exit(1);
}

console.log('[check:urls] 通过：没有绕过 resolveAssetUrl 的资源地址拼装');
