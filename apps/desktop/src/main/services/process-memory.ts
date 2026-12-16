import { execFile } from 'node:child_process';
import { app, type BrowserWindow, type WebFrameMain } from 'electron';
import type { PreviewMemoryStats } from '../../shared/types';

/**
 * 查询指定系统 PID 的物理常驻内存 RSS（字节）。
 * 失败或进程已退出时返回 undefined，不抛错。
 */
export function getProcessRssBytes(pid?: number): Promise<number | undefined> {
  if (!pid || !Number.isFinite(pid) || pid <= 0) return Promise.resolve(undefined);

  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        'tasklist',
        ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
        { timeout: 1500, windowsHide: true },
        (err, stdout) => {
          if (err || !stdout) return resolve(undefined);
          // CSV 格式："hao_runner.exe","1234","Console","1","45,678 K"
          const match = stdout.match(/"([\d,]+)\s*K"/i);
          if (!match) return resolve(undefined);
          const kb = Number(match[1].replace(/,/g, ''));
          resolve(Number.isFinite(kb) && kb > 0 ? kb * 1024 : undefined);
        },
      );
    });
  }

  return new Promise((resolve) => {
    execFile('ps', ['-o', 'rss=', '-p', String(pid)], { timeout: 1500 }, (err, stdout) => {
      if (err || !stdout) return resolve(undefined);
      const kb = Number(stdout.trim());
      resolve(Number.isFinite(kb) && kb > 0 ? kb * 1024 : undefined);
    });
  });
}

function findPreviewFrame(root: WebFrameMain | null | undefined, previewUrl: string): WebFrameMain | null {
  if (!root) return null;
  let origin = '';
  try {
    origin = new URL(previewUrl).origin;
  } catch {
    return null;
  }
  const stack: WebFrameMain[] = [...root.frames];
  while (stack.length > 0) {
    const frame = stack.pop()!;
    try {
      if (frame.url && frame.url.startsWith(origin)) return frame;
      for (const child of frame.frames) stack.push(child);
    } catch {
      // frame 可能已销毁
    }
  }
  return null;
}

/**
 * 采集 Web 预览内存：
 * - 游戏所在 iframe 的 JS 堆（performance.memory）
 * - 渲染进程 & GPU 进程工作集内存（app.getAppMetrics）
 * - Vite dev server 子进程 RSS
 */
export async function getWebPreviewMemory(
  win: BrowserWindow | null,
  previewUrl: string,
  vitePid?: number,
): Promise<PreviewMemoryStats> {
  const stats: PreviewMemoryStats = {};
  const [serverRssBytes] = await Promise.all([getProcessRssBytes(vitePid)]);
  if (serverRssBytes !== undefined) stats.serverRssBytes = serverRssBytes;

  let gameFrameOsPid: number | undefined;
  if (win && !win.isDestroyed()) {
    try {
      const frame = findPreviewFrame(win.webContents.mainFrame, previewUrl);
      if (frame) {
        gameFrameOsPid = frame.osProcessId;
        const heap = (await frame.executeJavaScript(
          '(() => { const m = performance && performance.memory; return m ? { used: m.usedJSHeapSize, total: m.totalJSHeapSize } : null; })()',
        )) as { used?: number; total?: number } | null;
        if (heap && typeof heap.used === 'number' && Number.isFinite(heap.used)) {
          stats.jsHeapUsedBytes = heap.used;
        }
        if (heap && typeof heap.total === 'number' && Number.isFinite(heap.total)) {
          stats.jsHeapTotalBytes = heap.total;
        }
      }
    } catch {
      // iframe 正在刷新或尚未就绪
    }
  }

  try {
    const metrics = app.getAppMetrics();
    const targetPid =
      gameFrameOsPid ?? (win && !win.isDestroyed() ? win.webContents.getOSProcessId() : undefined);
    for (const m of metrics) {
      const wsKb = m.memory?.workingSetSize;
      if (!wsKb || !Number.isFinite(wsKb)) continue;
      if (targetPid !== undefined && m.pid === targetPid) {
        stats.rendererWorkingSetBytes = wsKb * 1024;
      }
      if (m.type === 'GPU') {
        stats.gpuWorkingSetBytes = (stats.gpuWorkingSetBytes ?? 0) + wsKb * 1024;
      }
    }
  } catch {
    // ignore
  }

  return stats;
}
