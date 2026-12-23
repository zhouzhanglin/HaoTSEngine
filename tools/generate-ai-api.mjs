#!/usr/bin/env node
import ts from 'typescript';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.resolve(process.argv[2] || path.join(root, 'docs/haots-api'));

async function sourceFiles(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await sourceFiles(file));
    else if (entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name)) files.push(file);
  }
  return files;
}

const packages = [];
for (const entry of await readdir(path.join(root, 'packages'), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const dir = path.join(root, 'packages', entry.name);
  let manifest;
  try { manifest = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')); }
  catch { continue; }
  if (!manifest.name?.startsWith('@haots/')) continue;
  packages.push({ dir, name: manifest.name, exports: manifest.exports });
}
packages.sort((a, b) => a.name.localeCompare(b.name));
const config = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const files = (await Promise.all(packages.map(p => sourceFiles(path.join(p.dir, 'src'))))).flat();
const program = ts.createProgram(files, {
  ...parsed.options, noEmit: false, declaration: true, emitDeclarationOnly: true,
  noEmitOnError: false, declarationMap: false, incremental: false,
  outDir: path.join(root, '.ai-api-virtual'),
});
const declarations = new Map();
const result = program.emit(undefined, (_file, data, _bom, _error, sources) => {
  if (sources?.length === 1) declarations.set(path.resolve(sources[0].fileName), data);
});
if (result.emitSkipped || !declarations.size) throw new Error('API 声明生成失败');

await mkdir(output, { recursive: true });
const hash = createHash('sha256');
const roles = {
  'core': '游戏逻辑、场景、组件、数学、UGUI 和子系统接口',
  'backend-three': 'Web 的 Three.js 渲染和输入实现',
  'backend-weixin': '微信小游戏平台适配与宿主桥接',
  'backend-native': 'Native、iOS、Android 平台适配与宿主桥接',
  'physics-rapier': 'Rapier 物理实现',
};
const index = ['# HaoTS API 索引', '', '此文档由 TypeScript 声明自动生成。按包和模块查找类型、方法与参数。具体行为可结合 [框架说明](../ai/FRAMEWORK.md)和[开发示例](../ai/AI-RECIPES.md)和共享源码确认。', '',
  '## 功能与平台', '', ...packages.map(p => '- `' + p.name + '`：' + (roles[p.name.slice('@haots/'.length)] || '框架模块')), '',
  '游戏逻辑优先引用公开入口。模块声明中的内部类型用于理解实现，未从公开入口导出的成员不保证可直接导入。', ''];
for (const pkg of packages) {
  const short = pkg.name.slice('@haots/'.length);
  const modules = [];
  for (const file of files.filter(f => f.startsWith(path.join(pkg.dir, 'src') + path.sep)).sort()) {
    const rel = path.relative(path.join(pkg.dir, 'src'), file).split(path.sep).join('/');
    const declaration = declarations.get(path.resolve(file)) || (file.endsWith('.d.ts') ? await readFile(file, 'utf8') : '');
    if (!declaration) continue;
    const link = short + '/' + rel.replace(/\.d\.ts$|\.tsx?$/, '.md');
    const body = '# ' + pkg.name + ' / ' + rel + '\n\n源码位置 `packages/' + short + '/src/' + rel +
      '`\n\n\x60\x60\x60ts\n' + declaration.trimEnd() + '\n\x60\x60\x60\n';
    await mkdir(path.dirname(path.join(output, link)), { recursive: true });
    await writeFile(path.join(output, link), body);
    hash.update(link); hash.update(body);
    modules.push({ rel, link });
  }
  index.push('## ' + pkg.name, '');
  if (pkg.exports && typeof pkg.exports === 'object') {
    index.push('公开入口', '');
    for (const [key, target] of Object.entries(pkg.exports)) {
      if (typeof target !== 'string') continue;
      const rel = target.replace(/^\.\/src\//, '');
      const module = modules.find(m => m.rel === rel);
      if (module) index.push('- `' + pkg.name + (key === '.' ? '' : key.slice(1)) + '` → [' + rel + '](' + module.link + ')');
    }
    index.push('');
  }
  index.push('模块声明', '', ...modules.map(m => '- [' + m.rel + '](' + m.link + ')'), '');
}
const text = index.join('\n');
hash.update(text);
await writeFile(path.join(output, 'README.md'), text);
const version = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
await writeFile(path.join(output, 'manifest.json'), JSON.stringify({ generator: 'haots-ai-api-v1', version, hash: hash.digest('hex') }, null, 2) + '\n');
console.log('[ai-api] ' + declarations.size + ' 个模块 → ' + output);
