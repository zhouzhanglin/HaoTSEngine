import { spawn, type ChildProcess } from 'node:child_process';
import { app } from 'electron';
import path from 'node:path';
import type { AssetEditorInfo } from '../../shared/types';
import { requireFrameworkRoot } from './framework';

interface EditorSession {
  child: ChildProcess;
  projectId: string;
  assetsDir: string;
  url: string;
  port: number;
}

let session: EditorSession | null = null;

/**
 * 资源编辑器是常驻进程：同一时刻只保留一个，切换项目时先停旧的。
 * server.mjs 用 `--port 0` 让系统分配端口，再从 stdout 的
 * `HAOTS_ASSET_EDITOR_PORT=<port>` 读出真实端口。
 */
export async function startAssetEditor(projectId: string, assetsDir: string): Promise<AssetEditorInfo> {
  stopAssetEditor();
  const framework = requireFrameworkRoot();
  const script = path.join(framework, 'tools/asset-editor/server.mjs');
  // 备份写到用户数据目录：内置框架可能位于只读的 app 资源目录
  const backupDir = path.join(app.getPath('userData'), 'asset-editor-backups');

  const child = spawn(
    process.execPath,
    [script, '--assets', assetsDir, '--port', '0', '--backup-dir', backupDir],
    {
      cwd: framework,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );

  const port = await new Promise<number>((resolve, reject) => {
    let buffer = '';
    const timeout = setTimeout(() => reject(new Error('资源编辑器启动超时（10s），请查看日志')), 10_000);
    const onData = (chunk: Buffer | string) => {
      buffer += String(chunk);
      const match = buffer.match(/HAOTS_ASSET_EDITOR_PORT=(\d+)/);
      if (match) {
        clearTimeout(timeout);
        child.stdout?.off('data', onData);
        resolve(Number(match[1]));
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', (chunk) => {
      buffer += String(chunk);
    });
    child.on('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`资源编辑器进程退出（code=${code}）：${buffer.slice(-500)}`));
    });
  });

  session = { child, projectId, assetsDir, port, url: `http://127.0.0.1:${port}/` };
  child.on('exit', () => {
    if (session?.child === child) session = null;
  });

  return { url: session.url, port, projectId };
}

export function stopAssetEditor(): void {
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

export function assetEditorSession(): EditorSession | null {
  return session;
}
