import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, chmod, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export async function installNodeRuntime(destination, cacheDir, options = {}) {
  const version = 'v26.12.1';
  const rawPlatform = options.platform || process.env.HAOTS_TARGET_PLATFORM || process.platform;
  const arch = options.arch || process.env.HAOTS_TARGET_ARCH || process.arch;
  const platform = rawPlatform === 'win32' || rawPlatform === 'win' ? 'win' : rawPlatform;
  const name = `node-${version}-${platform}-${arch}`;
  const filename = `${name}.${platform === 'win' ? 'zip' : 'tar.gz'}`;
  const cached = path.join(cacheDir, name, platform === 'win' ? 'node.exe' : 'bin/node');
  if (!existsSync(cached)) {
    const temp = await mkdtemp(path.join(os.tmpdir(), 'haots-node-'));
    try {
      const base = `https://nodejs.org/dist/${version}`;
      for (const file of [filename, 'SHASUMS256.txt']) {
        execFileSync('curl', ['--fail', '--location', '--retry', '3', '--output', path.join(temp, file), `${base}/${file}`], { stdio: 'inherit' });
      }
      const sums = await readFile(path.join(temp, 'SHASUMS256.txt'), 'utf8');
      const expected = sums.split('\n').find((line) => line.endsWith(`  ${filename}`))?.split(' ')[0];
      const actual = createHash('sha256').update(await readFile(path.join(temp, filename))).digest('hex');
      if (!expected || expected !== actual) throw new Error('Node 运行时校验失败');
      await mkdir(cacheDir, { recursive: true });
      execFileSync('tar', ['-xf', path.join(temp, filename), '-C', cacheDir], { stdio: 'inherit' });
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  await copyFile(cached, destination);
  if (platform !== 'win') {
    await chmod(destination, 0o755);
  }
}
