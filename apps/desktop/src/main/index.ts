import { app, BrowserWindow } from 'electron';
import { registerIpcHandlers } from './ipc';
import { stopAssetEditor } from './services/asset-editor';
import { stopNativeRunner } from './services/native-runner';
import { stopPreview } from './services/preview';
import { tasks } from './services/tasks';
import { loadSettings } from './settings';
import { createMainWindow } from './window';

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;

app.whenReady().then(async () => {
  await loadSettings();
  registerIpcHandlers(() => mainWindow);
  mainWindow = createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createMainWindow();
  });
});

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  tasks.cancelAll();
  stopAssetEditor();
  stopPreview();
  stopNativeRunner();
});
