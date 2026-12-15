import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, readlink, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import type { PreviewInfo } from '../../shared/types';
import { requireFrameworkRoot } from './framework';

interface PreviewSession {
  child: ChildProcess;
  projectId: string;
  url: string;
  port: number;
  logs: string[];
  startedAt: number;
}

let session: PreviewSession | null = null;

function viteBin(framework: string): string {
  const candidate = path.join(framework, 'node_modules/vite/bin/vite.js');
  if (!existsSync(candidate)) throw new Error(`找不到 vite：${candidate}（内置框架不完整）`);
  return candidate;
}

/**
 * 本地预览：在项目的 game 目录启动 vite dev server。
 *
 * 不用 `--port 0`（vite 会把它当成 falsy 回退默认值），而是从起始端口开始，
 * 让 vite 自己在被占用时递增，再从 stdout 的 `Local: http://localhost:<port>/` 解析。
 */
export async function startPreview(projectId: string, gameDir: string, startPort = 5173): Promise<PreviewInfo> {
  stopPreview();
  const framework = requireFrameworkRoot();
  const bin = viteBin(framework);

  // 确保项目根 node_modules 软链接指向当前客户端的 framework/node_modules，
  // 避免从旧版安装包/其他路径切换过来时被 Vite server.fs.allow 拦截 403 导致黑屏
  let relinked = false;
  const projectRoot = path.resolve(gameDir, '../..');
  const modulesSource = path.join(framework, 'node_modules');
  const modulesTarget = path.join(projectRoot, 'node_modules');
  const modulesInfo = await lstat(modulesTarget).catch(() => null);
  if (existsSync(modulesSource) && modulesInfo?.isSymbolicLink()) {
    const currentTarget = path.resolve(projectRoot, await readlink(modulesTarget).catch(() => ''));
    if (currentTarget !== path.resolve(modulesSource)) {
      await rm(modulesTarget, { force: true }).catch(() => {});
      await symlink(modulesSource, modulesTarget, process.platform === 'win32' ? 'junction' : 'dir').catch(() => {});
      relinked = true;
    }
  }

  const viteArgs = [bin, '--host', '0.0.0.0', '--port', String(startPort)];
  if (relinked) viteArgs.push('--force');

  const child = spawn(process.execPath, viteArgs, {
    cwd: gameDir,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_OPTIONS: '',
      HAOTS_FRAMEWORK: framework,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const logs: string[] = [];
  const startedAt = Date.now();

  const port = await new Promise<number>((resolve, reject) => {
    let buffer = '';
    const timeout = setTimeout(() => reject(new Error(`预览启动超时（20s）：\n${logs.slice(-20).join('\n')}`)), 20_000);

    const handle = (chunk: Buffer | string) => {
      const text = String(chunk);
      buffer += text;
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        logs.push(line);
        if (logs.length > 400) logs.splice(0, logs.length - 400);
      }
      const match = buffer.match(/https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(Number(match[1]));
      }
    };

    child.stdout?.on('data', handle);
    child.stderr?.on('data', handle);
    child.on('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`预览进程退出（code=${code}）：\n${logs.slice(-20).join('\n')}`));
    });
  });

  session = {
    child,
    projectId,
    port,
    url: `http://127.0.0.1:${port}/`,
    logs,
    startedAt,
  };

  child.on('exit', () => {
    if (session?.child === child) session = null;
  });

  return { url: session.url, port, projectId, pid: child.pid, logs: session.logs };
}

export function stopPreview(): void {
  if (!session) return;
  const { child } = session;
  session = null;
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, 2000);
    timer.unref?.();
  }
}

export function previewState(): PreviewInfo | null {
  if (!session) return null;
  return {
    url: session.url,
    port: session.port,
    projectId: session.projectId,
    pid: session.child.pid,
    logs: session.logs,
  };
}
