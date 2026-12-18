import { execFile } from 'node:child_process';
import type { BrowserWindow } from '../../bridge/native-host';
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

export async function getWebPreviewMemory(
  _window: BrowserWindow | null,
  _previewUrl: string,
  vitePid?: number,
): Promise<PreviewMemoryStats> {
  const serverRssBytes = await getProcessRssBytes(vitePid);
  return serverRssBytes === undefined ? {} : { serverRssBytes };
}
