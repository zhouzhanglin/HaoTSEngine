#!/usr/bin/env node
/**
 * 为每个 Electron 打包目标生成独立的 node_modules 覆盖层。
 *
 * 为什么不能直接复用宿主 node_modules：
 *   esbuild / rollup 的原生二进制按 os + cpu 安装（@esbuild/win32-x64、
 *   @rollup/rollup-darwin-x64 等）。在 macOS arm64 上打包 Windows 或 mac x64 时，
 *   直接复制根 node_modules 会把 darwin-arm64 的二进制带进目标 App。
 *
 * 输出布局：
 *
 *   resources/platform-deps/<os>-<arch>/
 *     node_modules/       # 以宿主 node_modules 为底，替换成目标平台原生包
 *     framework.json      # platform / arch 改成目标值
 *
 * electron-builder 会用 `${os}-${arch}` 选择对应目录覆盖框架里的 node_modules。
 *
 * 用法：
 *   node scripts/prepare-platform-deps.mjs                     # 当前宿主
 *   node scripts/prepare-platform-deps.mjs mac                 # macOS arm64 + x64
 *   node scripts/prepare-platform-deps.mjs win                 # Windows x64
 *   node scripts/prepare-platform-deps.mjs mac-x64 win-x64     # 指定多个目标
 *   node scripts/prepare-platform-deps.mjs all                 # mac arm64/x64 + win x64
 *   node scripts/prepare-platform-deps.mjs win-x64 --out /tmp/deps
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyTree, makeProgressPrinter } from '../../../tools/lib/copy-tree.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, '..');
const root = path.resolve(appDir, '../..');

const args = process.argv.slice(2);
const valueOf = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const outRoot = path.resolve(valueOf('--out', path.join(appDir, 'resources/platform-deps')));

/** electron-builder 的 ${os}-${arch} 与这里的目标目录一一对应 */
const TARGETS = {
  'mac-arm64': { platform: 'darwin', arch: 'arm64' },
  'mac-x64': { platform: 'darwin', arch: 'x64' },
  'win-x64': { platform: 'win32', arch: 'x64' },
  'win-arm64': { platform: 'win32', arch: 'arm64' },
  'linux-x64': { platform: 'linux', arch: 'x64' },
  'linux-arm64': { platform: 'linux', arch: 'arm64' },
};
const ALL_TARGETS = ['mac-arm64', 'mac-x64', 'win-x64'];

const sourceModules = path.join(root, 'node_modules');
const cacheRoot = path.join(outRoot, '.cache');
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const installCache = new Map();

function fail(message) {
  throw new Error(`[platform-deps] ${message}`);
}

function hostTargetKey() {
  const os = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux';
  const key = `${os}-${process.arch}`;
  if (!TARGETS[key]) {
    fail(`当前宿主 ${process.platform}/${process.arch} 没有对应的打包目标（支持：${Object.keys(TARGETS).join(', ')}）`);
  }
  return key;
}

function positionalArgs() {
  const result = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--out') {
      i += 1;
      continue;
    }
    result.push(args[i]);
  }
  return result;
}

function expandTargets(values) {
  if (values.length === 0) return [hostTargetKey()];
  const result = [];
  for (const value of values) {
    if (value === 'host') result.push(hostTargetKey());
    else if (value === 'all') result.push(...ALL_TARGETS);
    else if (value === 'mac') result.push('mac-arm64', 'mac-x64');
    else if (value === 'win') result.push('win-x64');
    else if (value === 'linux') result.push('linux-x64');
    else if (TARGETS[value]) result.push(value);
    else fail(`未知目标 ${value}（可用：${Object.keys(TARGETS).join(', ')} / mac / win / linux / all / host）`);
  }
  return [...new Set(result)];
}

/** 只沿着 node_modules 层级扫描，避免深入每个依赖包的源码目录 */
async function collectNativeHints(nodeModulesDir) {
  const hints = [];

  async function inspectPackage(packageDir) {
    const packageFile = path.join(packageDir, 'package.json');
    if (existsSync(packageFile)) {
      const pkg = JSON.parse(await readFile(packageFile, 'utf8'));
      if (pkg.name === 'esbuild' || pkg.name === 'rollup') {
        hints.push({
          kind: pkg.name,
          version: pkg.version,
          optionalDependencies: pkg.optionalDependencies ?? {},
          nodeModulesParent: path.dirname(packageDir),
        });
      }
    }
    const nested = path.join(packageDir, 'node_modules');
    if (existsSync(nested)) await scan(nested);
  }

  async function scan(dir) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === '.bin') continue;
      const full = path.join(dir, entry.name);
      if (entry.name.startsWith('@')) {
        const scoped = await readdir(full, { withFileTypes: true }).catch(() => []);
        for (const sub of scoped) {
          if (sub.isDirectory()) await inspectPackage(path.join(full, sub.name));
        }
      } else {
        await inspectPackage(full);
      }
    }
  }

  await scan(nodeModulesDir);
  return hints;
}

/** 目标平台的 rollup 原生包；Windows/Linux 同时存在 msvc/gnu 或 gnu/musl 变体 */
function rollupPackages(optionalDependencies, target) {
  const prefix = `@rollup/rollup-${target.platform}-${target.arch}`;
  return Object.entries(optionalDependencies)
    .filter(([name]) => name === prefix || name.startsWith(`${prefix}-`))
    .map(([name, version]) => ({ name, version }));
}

async function ensureNativePackage(name, version, target) {
  const key = `${target.platform}-${target.arch}:${name}@${version}`;
  const cached = installCache.get(key);
  if (cached) return cached;

  const cacheDir = path.join(
    cacheRoot,
    `${target.platform}-${target.arch}`,
    name.replace(/^@/, '').replace(/\//g, '__'),
    version,
  );
  if (existsSync(path.join(cacheDir, 'package.json'))) {
    installCache.set(key, cacheDir);
    return cacheDir;
  }

  const tmp = path.join(
    cacheRoot,
    '.tmp',
    `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  await mkdir(tmp, { recursive: true });
  await writeFile(
    path.join(tmp, 'package.json'),
    `${JSON.stringify({ name: 'haots-platform-deps-tmp', private: true }, null, 2)}\n`,
    'utf8',
  );

  console.log(`[platform-deps] 安装 ${name}@${version}（${target.platform}/${target.arch}）`);
  try {
    execFileSync(
      npmCommand,
      [
        'install',
        '--prefix',
        tmp,
        '--no-save',
        '--ignore-scripts',
        '--force',
        '--no-audit',
        '--no-fund',
        `--os=${target.platform}`,
        `--cpu=${target.arch}`,
        `${name}@${version}`,
      ],
      {
        cwd: tmp,
        stdio: 'inherit',
        shell: process.platform === 'win32',
      },
    );

    const installed = path.join(tmp, 'node_modules', ...name.split('/'));
    if (!existsSync(path.join(installed, 'package.json'))) {
      fail(`npm 安装后找不到 ${name}：${installed}`);
    }
    await rm(cacheDir, { recursive: true, force: true });
    await copyTree(installed, cacheDir, { concurrency: 8 });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }

  installCache.set(key, cacheDir);
  return cacheDir;
}

async function copyNativePackage(name, version, target, destination) {
  const source = await ensureNativePackage(name, version, target);
  await rm(destination, { recursive: true, force: true });
  await copyTree(source, destination, { concurrency: 8 });
}

async function copyTargetNativeRunner(targetRoot, key, target) {
  const exe = target.platform === 'win32' ? 'hao_runner.exe' : 'hao_runner';
  const destDir = path.join(targetRoot, 'native-runner');
  await mkdir(destDir, { recursive: true });

  const hostKey = hostTargetKey();
  const candidates = [
    path.join(appDir, 'resources/native-runners', key, exe),
    path.resolve(root, '../HaoEngineCpp', `build-${key}`, exe),
    path.resolve(root, '../HaoEngineCpp', `build-${key}`, 'Release', exe),
  ];
  if (key === hostKey) {
    candidates.push(
      path.resolve(root, '../HaoEngineCpp/build', exe),
      path.resolve(root, '../HaoEngineCpp/build/Release', exe),
      path.join(appDir, 'resources/framework/native-runner', exe),
    );
  }

  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    console.warn(
      `[platform-deps] 提示：未找到 ${key} 的 ${exe}（可放入 apps/desktop/resources/native-runners/${key}/${exe} 后重新打包）`,
    );
    return '';
  }

  const dest = path.join(destDir, exe);
  await copyFile(found, dest);
  if (target.platform !== 'win32') {
    await chmod(dest, 0o755).catch(() => {});
  }
  console.log(`[platform-deps] 已内置 ${key} native-runner：${found}`);
  return `native-runner/${exe}`;
}

async function writeTargetManifest(targetRoot, target, nativeRunnerRel = '') {
  const baseFile = path.join(appDir, 'resources/framework/framework.json');
  const manifest = existsSync(baseFile)
    ? JSON.parse(await readFile(baseFile, 'utf8'))
    : { name: 'haots-framework', version: '0.0.0' };
  manifest.platform = target.platform;
  manifest.arch = target.arch;
  if (nativeRunnerRel) manifest.nativeRunner = nativeRunnerRel;
  else delete manifest.nativeRunner;
  await writeFile(path.join(targetRoot, 'framework.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

async function prepareTarget(key, target) {
  const targetRoot = path.join(outRoot, key);
  const targetModules = path.join(targetRoot, 'node_modules');
  console.log(`\n[platform-deps] 准备 ${key}（${target.platform}/${target.arch}）`);

  await rm(targetRoot, { recursive: true, force: true });
  await copyTree(sourceModules, targetModules, {
    filter: (rel) => !rel.split('/').includes('.DS_Store') && !rel.startsWith('.cache/'),
    concurrency: 24,
    onProgress: makeProgressPrinter(`deps/${key}`, 1000),
  });

  const hints = await collectNativeHints(targetModules);
  if (hints.length === 0) fail(`没有在 node_modules 里找到 esbuild / rollup，无法准备 ${key}`);

  const parents = [...new Set(hints.map((hint) => hint.nodeModulesParent))];
  for (const parent of parents) {
    // 先清掉宿主平台的原生包，再按目标平台重新填入，避免 App 里同时带两套二进制
    await rm(path.join(parent, '@esbuild'), { recursive: true, force: true });
    await rm(path.join(parent, '@rollup'), { recursive: true, force: true });
    if (target.platform !== 'darwin') {
      await rm(path.join(parent, 'fsevents'), { recursive: true, force: true });
    }
  }

  const planned = new Map();
  for (const hint of hints) {
    if (hint.kind === 'esbuild') {
      const name = `@esbuild/${target.platform}-${target.arch}`;
      const version = hint.optionalDependencies[name] ?? hint.version;
      if (hint.optionalDependencies[name] == null) {
        console.warn(`[platform-deps] esbuild ${hint.version} 不支持 ${target.platform}/${target.arch}，跳过`);
        continue;
      }
      planned.set(path.join(hint.nodeModulesParent, '@esbuild', `${target.platform}-${target.arch}`), {
        name,
        version,
      });
      continue;
    }

    const packages = rollupPackages(hint.optionalDependencies, target);
    if (packages.length === 0) {
      console.warn(`[platform-deps] rollup ${hint.version} 不支持 ${target.platform}/${target.arch}，跳过`);
      continue;
    }
    for (const { name, version } of packages) {
      planned.set(path.join(hint.nodeModulesParent, '@rollup', name.split('/')[1]), { name, version });
    }
  }

  for (const [destination, pkg] of planned) {
    await copyNativePackage(pkg.name, pkg.version, target, destination);
  }

  const nativeRunnerRel = await copyTargetNativeRunner(targetRoot, key, target);
  await writeTargetManifest(targetRoot, target, nativeRunnerRel);
  console.log(`[platform-deps] ${key} 完成：${path.relative(root, targetRoot)}`);
}

async function main() {
  if (!existsSync(sourceModules)) {
    fail(`缺少 ${sourceModules}，请先在仓库根执行 npm install`);
  }

  const targets = expandTargets(positionalArgs());
  console.log(`[platform-deps] 输出：${outRoot}`);
  console.log(`[platform-deps] 目标：${targets.join(', ')}`);
  for (const key of targets) await prepareTarget(key, TARGETS[key]);
  console.log('\n[platform-deps] 全部完成');
}

main().catch((error) => {
  console.error(error?.stack ?? error);
  process.exit(1);
});
