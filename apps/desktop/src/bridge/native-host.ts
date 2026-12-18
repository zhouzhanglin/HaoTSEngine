import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const handlers = new Map<string, (...args: any[]) => unknown>();
export const ipcMain = { handle: (name: string, handler: (...args: any[]) => unknown) => handlers.set(name, handler) };
export const dispatch = (name: string, args: unknown[]) => {
  const handler = handlers.get(name);
  if (!handler) throw new Error('未知操作');
  return handler(undefined, ...args);
};

export const app = {
  isPackaged: false,
  getAppPath: () => process.env.HAOTS_DESKTOP_ROOT || process.cwd(),
  getPath: (_name: string) => process.env.HAOTS_USER_DATA || path.join(os.homedir(), '.haots-studio'),
  getVersion: () => '0.1.0',
  getAppMetrics: () => [],
};

function launch(command: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { windowsHide: true, stdio: 'ignore' });
    child.on('error', (error) => resolve(error.message));
    child.on('exit', (code) => resolve(code === 0 ? '' : `操作失败 (${code})`));
  });
}
function openTarget(target: string): Promise<string> {
  if (process.platform === 'darwin') return launch('open', [target]);
  if (process.platform === 'win32') return launch('rundll32', ['url.dll,FileProtocolHandler', target]);
  return launch('xdg-open', [target]);
}
export const shell = {
  openPath: openTarget,
  openExternal: openTarget,
  showItemInFolder: (target: string) => { void openTarget(path.dirname(target)); },
  trashItem: async (target: string) => {
    if (process.platform === 'win32') {
      await new Promise<void>((resolve, reject) => {
        const script = 'Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:HAOTS_TRASH_PATH, "OnlyErrorDialogs", "SendToRecycleBin")';
        const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
          env: { ...process.env, HAOTS_TRASH_PATH: target }, windowsHide: true, stdio: 'ignore',
        });
        child.on('error', reject);
        child.on('exit', (code) => code === 0 ? resolve() : reject(new Error('移到回收站失败')));
      });
      return;
    }
    if (process.platform !== 'darwin') throw new Error('当前平台不支持移到废纸篓');
    const error = await launch('osascript', ['-e', 'on run argv\ntell application "Finder" to delete POSIX file (item 1 of argv)\nend run', target]);
    if (error) throw new Error(error);
  },
};
export type BrowserWindow = { isDestroyed(): boolean; webContents: { send(channel: string, payload: unknown): void } };
export const dialog = { showOpenDialog: async (_options?: unknown) => ({ canceled: true, filePaths: [] }) };
