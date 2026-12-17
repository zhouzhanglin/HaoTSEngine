import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, readlink, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import type { PreviewInfo } from '../../shared/types';
import { requireFrameworkRoot } from './framework';
import { getWebPreviewMemory } from './process-memory';
import { tasks } from './tasks';

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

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
export async function startPreview(projectId: string, gameDir: string, startPort = 5180): Promise<PreviewInfo> {
  stopPreview();
  // 避开 electron-vite 开发服务器端口（默认 5173），否则 macOS IPv4/IPv6 双栈下
  // 预览 iframe 会误连到客户端自身的 <App> 页面，导致 window.haots 为 undefined 报错
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  if (rendererUrl) {
    try {
      const rendererPort = Number(new URL(rendererUrl).port);
      if (rendererPort && startPort === rendererPort) startPort = rendererPort + 7;
    } catch {
      // ignore
    }
  }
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
  tasks.log('preview', 'system', `[vite] 启动本地预览（${path.basename(gameDir)}）…`);

  const port = await new Promise<number>((resolve, reject) => {
    let buffer = '';
    const timeout = setTimeout(() => reject(new Error(`预览启动超时（20s）：\n${logs.slice(-20).join('\n')}`)), 20_000);

    const handle = (stream: 'stdout' | 'stderr') => (chunk: Buffer | string) => {
      const text = stripAnsi(String(chunk));
      buffer += text;
      const lines: string[] = [];
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        logs.push(trimmed);
        if (logs.length > 400) logs.splice(0, logs.length - 400);
        lines.push(`[vite] ${trimmed}`);
      }
      if (lines.length > 0) tasks.log('preview', stream, lines);
      const match = buffer.match(/https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(Number(match[1]));
      }
    };

    child.stdout?.on('data', handle('stdout'));
    child.stderr?.on('data', handle('stderr'));
    child.on('error', (error) => {
      clearTimeout(timeout);
      tasks.log('preview', 'stderr', `[vite] 启动出错：${error.message}`);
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
  tasks.log('preview', 'system', `[vite] 预览已就绪：${session.url}（PID ${child.pid ?? '—'}）`);

  child.on('exit', (code, signal) => {
    tasks.log('preview', 'system', `[vite] 预览服务器已停止（code=${code ?? 'null'}, signal=${signal ?? 'null'}）`);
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

/** 当前运行中的 Web 预览端口（用于过滤 iframe console 日志来源） */
export function activePreviewPort(): number | null {
  return session ? session.port : null;
}

export async function previewState(win?: BrowserWindow | null): Promise<PreviewInfo | null> {
  if (!session) return null;
  const current = session;
  const memory = await getWebPreviewMemory(win ?? null, current.url, current.child.pid);
  if (session !== current) return null;
  return {
    url: current.url,
    port: current.port,
    projectId: current.projectId,
    pid: current.child.pid,
    logs: current.logs,
    memory,
  };
}
