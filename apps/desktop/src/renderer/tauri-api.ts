import type { HaotsApi, TaskLogChunk, TaskResult } from '../shared/types';

type Tauri = {
  core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> };
  event: { listen<T>(event: string, callback: (event: { payload: T }) => void): Promise<() => void> };
};
const tauri = (window as unknown as { __TAURI__: Tauri }).__TAURI__;
const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => {
  if (channel === 'dialog:pickDirectory' || channel === 'dialog:pickFile') {
    const options = (args[0] ?? {}) as { title?: string; defaultPath?: string; filters?: unknown };
    return tauri.core.invoke<T>('pick_path', { directory: channel === 'dialog:pickDirectory', ...options });
  }
  return tauri.core.invoke<T>('invoke_service', { channel, args });
};
function listen<T>(event: string, callback: (value: T) => void): () => void {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  void tauri.event.listen<T>(event, ({ payload }) => callback(payload)).then((stop) => {
    if (disposed) stop();
    else unlisten = stop;
  });
  return () => { disposed = true; unlisten?.(); };
}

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
    setAiDocsMode: (id, mode) => invoke('projects:aiDocsMode', id, mode),
    create: (req) => invoke('projects:create', req),
    open: (dir) => invoke('projects:open', dir),
    remove: (id) => invoke('projects:remove', id),
    reveal: (id) => invoke('projects:reveal', id),
    openFolder: (id, sub) => invoke('projects:openFolder', id, sub),
  },
  assets: {
    openEditor: (projectId) => invoke('assets:openEditor', projectId),
    closeEditor: () => invoke('assets:closeEditor'),
    runPipeline: (projectId) => invoke('assets:runPipeline', projectId),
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
    onLog: (callback) => listen<TaskLogChunk>('tasks:log', callback),
    onDone: (callback) => listen<TaskResult>('tasks:done', callback),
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

window.haots = api;
