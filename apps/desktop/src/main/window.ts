import { app, BrowserWindow, shell } from 'electron';
import path from 'node:path';
import { activePreviewPort } from './services/preview';
import { tasks } from './services/tasks';

const isDev = !app.isPackaged;

export function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    backgroundColor: '#0A0E14',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 18, y: 20 },
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true,
      spellcheck: false,
    },
  });

  window.once('ready-to-show', () => window.show());

  // 转发预览 iframe 内游戏运行的 console.log / warn / error 到底部「任务日志」
  window.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    const port = activePreviewPort();
    if (!port) return;
    const isFromPreview =
      sourceId.startsWith(`http://127.0.0.1:${port}/`) ||
      sourceId.startsWith(`http://localhost:${port}/`) ||
      sourceId === `http://127.0.0.1:${port}` ||
      sourceId === `http://localhost:${port}`;
    if (!isFromPreview) return;

    const stream = level >= 3 ? 'stderr' : 'stdout';
    const tag = level >= 3 ? '[game:error]' : level === 2 ? '[game:warn]' : '[game]';
    let loc = '';
    if (level >= 2 && sourceId) {
      try {
        const pathname = new URL(sourceId).pathname.replace(/^\/+/, '');
        if (pathname) loc = ` (${pathname}:${line})`;
      } catch {
        // ignore
      }
    }
    const text = String(message ?? '').trim();
    if (!text) return;
    tasks.log('game', stream, `${tag} ${text}${loc}`);
  });

  // 外链一律交给系统浏览器，不在应用内开新窗口
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    if (devUrl && url.startsWith(devUrl)) return;
    if (url.startsWith('file://')) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });

  if (isDev && process.env['ELECTRON_RENDERER_URL']) {
    void window.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    void window.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  return window;
}
