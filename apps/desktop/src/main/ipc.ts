import { spawn } from 'node:child_process';
import { app, BrowserWindow, dialog, ipcMain, shell } from '../bridge/native-host';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { AppSettings, CreateExportReq, CreateProjectReq, SyncAssetsReq } from '../shared/types';
import { frameworkRoot } from './paths';
import { loadSettings, saveSettings } from './settings';
import { startAssetEditor, stopAssetEditor } from './services/asset-editor';
import { digestDirectory } from './services/digest';
import {
  buildAndroidApk,
  buildQuickNativeBundle,
  createExport,
  exportWorkspace,
  syncAssets,
  syncPreviewAssets,
} from './services/exporter';
import { getFrameworkInfo } from './services/framework';
import { nativeRunnerState, startNativeRunner, stopNativeRunner } from './services/native-runner';
import { previewState, startPreview, stopPreview } from './services/preview';
import {
  createProject,
  exportDirOf,
  isValidId,
  listProjects,
  openProject,
  projectPaths,
  readProject,
  setProjectAiDocsMode,
  removeExport,
  removeProject,
  revealProject,
  touchAssets,
} from './services/projects';
import { tasks } from './services/tasks';

type WindowGetter = () => BrowserWindow | null;

function assertString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`参数 ${label} 必须是非空字符串`);
  return value;
}

function assertProjectId(value: unknown): string {
  const id = assertString(value, 'projectId');
  if (!isValidId(id)) throw new Error(`非法项目 ID：${id}`);
  return id;
}

function sendToRenderer(getWindow: WindowGetter, channel: string, payload: unknown): void {
  const window = getWindow();
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

/** 把 pipeline 的输出目标收集起来：Web/微信写 game/public */
async function pipelineTargets(projectId: string, exportIds?: string[]) {
  const project = await projectPaths(projectId);
  const record = await readProject(projectId);
  const exports = record.exports.filter((item) => !exportIds?.length || exportIds.includes(item.id));
  return {
    project,
    webPublic: exports.some(
      (item) =>
        item.type === 'web' ||
        item.type === 'weixin' ||
        item.type === 'native' ||
        item.type === 'windows' ||
        item.type === 'macos' ||
        item.type === 'ios' ||
        item.type === 'android',
    )
      ? path.join(project.gameDir, 'public')
      : undefined,

  };
}

export function registerIpcHandlers(getWindow: WindowGetter): void {
  tasks.onLog((chunk) => sendToRenderer(getWindow, 'tasks:log', chunk));
  tasks.onDone((result) => sendToRenderer(getWindow, 'tasks:done', result));

  ipcMain.handle('framework:info', () => getFrameworkInfo(true));
  ipcMain.handle('framework:reveal', () => shell.openPath(frameworkRoot()));

  ipcMain.handle('settings:get', () => loadSettings());
  ipcMain.handle('settings:update', (_event, patch: Partial<AppSettings>) => saveSettings(patch ?? {}));

  ipcMain.handle('tasks:cancel', (_event, taskId: unknown) => tasks.cancel(assertString(taskId, 'taskId')));
  ipcMain.handle('tasks:running', () => tasks.list());

  // ---------------------------------------------------------------- 项目
  ipcMain.handle('projects:list', () => listProjects());
  ipcMain.handle('projects:aiDocsMode', (_event, id: unknown, mode: unknown) => {
    if (mode !== 'shared' && mode !== 'offline') throw new Error('无效的 AI 文档模式');
    return setProjectAiDocsMode(assertProjectId(id), mode);
  });
  ipcMain.handle('projects:get', (_event, id: unknown) => readProject(assertProjectId(id)));
  ipcMain.handle('projects:create', (_event, req: CreateProjectReq) => createProject(req ?? { name: '' }));
  ipcMain.handle('projects:open', (_event, dir: unknown) => openProject(assertString(dir, 'dir')));
  ipcMain.handle('projects:remove', (_event, id: unknown) => removeProject(assertProjectId(id)));
  ipcMain.handle('projects:reveal', (_event, id: unknown) => revealProject(assertProjectId(id)));
  ipcMain.handle('projects:openFolder', (_event, id: unknown, sub: unknown) =>
    revealProject(assertProjectId(id), typeof sub === 'string' ? sub : undefined),
  );

  // ---------------------------------------------------------------- 资源
  ipcMain.handle('assets:openEditor', async (_event, id: unknown) => {
    const projectId = assertProjectId(id);
    const project = await projectPaths(projectId);
    return startAssetEditor(projectId, project.assetsDir);
  });
  ipcMain.handle('assets:closeEditor', () => stopAssetEditor());

  ipcMain.handle('assets:runPipeline', async (_event, id: unknown, exportIds?: string[]) => {
    const projectId = assertProjectId(id);
    const targets = await pipelineTargets(
      projectId,
      Array.isArray(exportIds) ? exportIds.filter((item): item is string => typeof item === 'string') : undefined,
    );
    const framework = frameworkRoot();
    const args = [
      '--assets',
      targets.project.assetsDir,
      '--library',
      path.join(targets.project.dir, 'library'),
      '--web-public',
      targets.webPublic ?? path.join(targets.project.gameDir, 'public'),
    ];
    const result = await tasks.start({
      label: '运行资源管线',
      script: path.join(framework, 'tools/asset-pipeline/pipeline.mjs'),
      args,
      cwd: framework,
    });
    if (result.ok) {
      const settings = await loadSettings();
      const digest = await digestDirectory(targets.project.assetsDir, settings.digestMode);
      await touchAssets(projectId, digest, settings.digestMode);
    }
    return result;
  });

  ipcMain.handle('assets:digest', async (_event, id: unknown) => {
    const projectId = assertProjectId(id);
    const project = await projectPaths(projectId);
    const settings = await loadSettings();
    const digest = await digestDirectory(project.assetsDir, settings.digestMode);
    await touchAssets(projectId, digest, settings.digestMode);
    return digest;
  });

  // ---------------------------------------------------------------- 导出
  ipcMain.handle('exports:create', (_event, id: unknown, req: CreateExportReq) =>
    createExport(assertProjectId(id), req),
  );
  ipcMain.handle('exports:sync', (_event, id: unknown, req?: SyncAssetsReq) =>
    syncAssets(assertProjectId(id), req),
  );
  ipcMain.handle('exports:remove', (_event, id: unknown, exportId: unknown) =>
    removeExport(assertProjectId(id), assertString(exportId, 'exportId')),
  );
  ipcMain.handle('exports:reveal', async (_event, id: unknown, exportId: unknown) => {
    const projectId = assertProjectId(id);
    const project = await projectPaths(projectId);
    const record = await readProject(projectId);
    const target = record.exports.find((item) => item.id === exportId);
    if (!target) throw new Error('导出记录不存在');
    const dir = exportDirOf(project, target);
    shell.showItemInFolder(dir);
  });
  ipcMain.handle('exports:runNative', async (_event, id: unknown, exportId: unknown) => {
    const projectId = assertProjectId(id);
    const targetId = assertString(exportId, 'exportId');
    const project = await projectPaths(projectId);
    const record = await readProject(projectId);
    const target = record.exports.find((item) => item.id === targetId);
    if (!target) throw new Error('导出记录不存在');
    if (target.type !== 'native') throw new Error('仅 Native 导出支持原生运行');
    const dir = exportDirOf(project, target);
    return startNativeRunner({ projectId, exportId: target.id, bundleDir: dir });
  });
  ipcMain.handle('exports:openIosXcode', async (_event, id: unknown, exportId: unknown) => {
    const projectId = assertProjectId(id);
    const targetId = assertString(exportId, 'exportId');
    const project = await projectPaths(projectId);
    const record = await readProject(projectId);
    const target = record.exports.find((item) => item.id === targetId);
    if (!target || target.type !== 'ios') throw new Error('iOS 导出记录不存在');
    const dir = exportDirOf(project, target);
    const primary = path.join(dir, 'HaoGame.xcodeproj');
    const legacy = path.join(dir, 'xcode/HaoEngineCpp.xcodeproj');
    const xcodeproj = existsSync(primary) ? primary : legacy;
    const err = await shell.openPath(xcodeproj);
    if (err) throw new Error(`打开 Xcode 工程失败：${err}`);
  });
  ipcMain.handle('exports:openAndroidStudio', async (_event, id: unknown, exportId: unknown) => {
    const projectId = assertProjectId(id);
    const targetId = assertString(exportId, 'exportId');
    const project = await projectPaths(projectId);
    const record = await readProject(projectId);
    const target = record.exports.find((item) => item.id === targetId);
    if (!target || target.type !== 'android') throw new Error('Android 导出记录不存在');
    const dir = exportDirOf(project, target);
    if (process.platform === 'darwin' && existsSync('/Applications/Android Studio.app')) {
      const child = spawn('open', ['-a', 'Android Studio', dir], { detached: true, stdio: 'ignore' });
      child.unref();
      return;
    }
    const err = await shell.openPath(dir);
    if (err) throw new Error(`打开 Android 工程目录失败：${err}`);
  });
  ipcMain.handle('exports:buildAndroidApk', (_event, id: unknown, exportId: unknown) =>
    buildAndroidApk(assertProjectId(id), assertString(exportId, 'exportId')),
  );

  // ---------------------------------------------------------------- 预览
  ipcMain.handle('preview:start', async (_event, id: unknown) => {
    const projectId = assertProjectId(id);
    const project = await projectPaths(projectId);
    await syncPreviewAssets(projectId);
    return startPreview(projectId, project.gameDir);
  });
  ipcMain.handle('preview:syncAssets', async (_event, id: unknown) => {
    const projectId = assertProjectId(id);
    await syncPreviewAssets(projectId);
  });
  ipcMain.handle('preview:stop', () => stopPreview());
  ipcMain.handle('preview:state', () => previewState(null));
  ipcMain.handle(
    'preview:startNative',
    async (_event, id: unknown, options?: { width?: number; height?: number }) => {
      const projectId = assertProjectId(id);
      const bundleDir = await buildQuickNativeBundle(projectId);
      return startNativeRunner({
        projectId,
        bundleDir,
        width: options?.width,
        height: options?.height,
      });
    },
  );
  ipcMain.handle('preview:stopNative', () => stopNativeRunner());
  ipcMain.handle('preview:nativeState', () => nativeRunnerState());

  // ---------------------------------------------------------------- 工作区
  ipcMain.handle('workspace:export', (_event, id: unknown, targetDir: unknown) =>
    exportWorkspace(assertProjectId(id), assertString(targetDir, 'targetDir')),
  );

  // ---------------------------------------------------------------- 杂项
  ipcMain.handle(
    'dialog:pickDirectory',
    async (_event, options?: { title?: string; defaultPath?: string }) => {
      const result = await dialog.showOpenDialog({
        title: options?.title ?? '选择目录',
        defaultPath: options?.defaultPath,
        properties: ['openDirectory', 'createDirectory'],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
  );

  ipcMain.handle(
    'dialog:pickFile',
    async (_event, options?: { title?: string; filters?: Array<{ name: string; extensions: string[] }> }) => {
      const result = await dialog.showOpenDialog({
        title: options?.title ?? '选择文件',
        filters: options?.filters,
        properties: ['openFile'],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
  );

  ipcMain.handle('shell:openExternal', async (_event, url: unknown) => {
    const value = assertString(url, 'url');
    if (!/^https?:/i.test(value)) throw new Error('只允许打开 http(s) 链接');
    await shell.openExternal(value);
  });

  ipcMain.handle('shell:showItemInFolder', (_event, target: unknown) => {
    shell.showItemInFolder(assertString(target, 'target'));
  });

  ipcMain.handle('app:version', () => ({
    app: app.getVersion(),
    node: process.versions.node,
  }));
}
