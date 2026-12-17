import { contextBridge, ipcRenderer } from 'electron';
import type { HaotsApi, TaskLogChunk, TaskResult } from '../shared/types';

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>;

const api: HaotsApi = {
  framework: {
    info: () => invoke('framework:info'),
    reveal: () => invoke('framework:reveal'),
  },
  settings: {
    get: () => invoke('settings:get'),
    update: (patch) => invoke('settings:update', patch),
  },
  projects: {
    list: () => invoke('projects:list'),
    get: (id) => invoke('projects:get', id),
    create: (req) => invoke('projects:create', req),
    open: (dir) => invoke('projects:open', dir),
    remove: (id) => invoke('projects:remove', id),
    reveal: (id) => invoke('projects:reveal', id),
    openFolder: (id, sub) => invoke('projects:openFolder', id, sub),
  },
  assets: {
    openEditor: (projectId) => invoke('assets:openEditor', projectId),
    closeEditor: () => invoke('assets:closeEditor'),
    runPipeline: (projectId, unityProjectIds) => invoke('assets:runPipeline', projectId, unityProjectIds),
    digest: (projectId) => invoke('assets:digest', projectId),
  },
  exports: {
    create: (projectId, req) => invoke('exports:create', projectId, req),
    sync: (projectId, req) => invoke('exports:sync', projectId, req),
    remove: (projectId, exportId) => invoke('exports:remove', projectId, exportId),
    reveal: (projectId, exportId) => invoke('exports:reveal', projectId, exportId),
    runNative: (projectId, exportId) => invoke('exports:runNative', projectId, exportId),
    openIosXcode: (projectId, exportId) => invoke('exports:openIosXcode', projectId, exportId),
    openAndroidStudio: (projectId, exportId) => invoke('exports:openAndroidStudio', projectId, exportId),
    buildAndroidApk: (projectId, exportId) => invoke('exports:buildAndroidApk', projectId, exportId),
  },
  preview: {
    start: (projectId) => invoke('preview:start', projectId),
    syncAssets: (projectId) => invoke('preview:syncAssets', projectId),
    stop: () => invoke('preview:stop'),
    state: () => invoke('preview:state'),
    startNative: (projectId, options) => invoke('preview:startNative', projectId, options),
    stopNative: () => invoke('preview:stopNative'),
    nativeState: () => invoke('preview:nativeState'),
  },
  workspace: {
    export: (projectId, targetDir) => invoke('workspace:export', projectId, targetDir),
  },
  tasks: {
    cancel: (taskId) => invoke('tasks:cancel', taskId),
    running: () => invoke('tasks:running'),
    onLog: (callback) => {
      const listener = (_event: unknown, chunk: TaskLogChunk) => callback(chunk);
      ipcRenderer.on('tasks:log', listener);
      return () => ipcRenderer.off('tasks:log', listener);
    },
    onDone: (callback) => {
      const listener = (_event: unknown, result: TaskResult) => callback(result);
      ipcRenderer.on('tasks:done', listener);
      return () => ipcRenderer.off('tasks:done', listener);
    },
  },
  dialog: {
    pickDirectory: (options) => invoke('dialog:pickDirectory', options),
    pickFile: (options) => invoke('dialog:pickFile', options),
  },
  shell: {
    openExternal: (url) => invoke('shell:openExternal', url),
    showItemInFolder: (target) => invoke('shell:showItemInFolder', target),
  },
};

contextBridge.exposeInMainWorld('haots', api);
