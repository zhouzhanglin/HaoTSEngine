import type { HaotsApi } from '../../shared/types';

/** preload 注入的唯一入口（contextBridge） */
export const api: HaotsApi = window.haots;

/** IPC 抛出的错误统一提取可读消息 */
export function errorMessage(error: unknown): string {
  if (!error) return '未知错误';
  const raw = error instanceof Error ? error.message : String(error);
  // Electron 会把主进程错误包成 "Error invoking remote method 'xxx': Error: 真实消息"
  return raw.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '');
}
