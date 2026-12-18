/**
 * 「哪些文件属于框架」的单一判定表，供以下场景复用：
 * - apps/desktop/scripts/prepare-framework.mjs（客户端内置框架）
 * - tools/export-workspace.mjs（导出完整工作区）
 *
 * 与 `tools/pack-framework.mjs` 的排除规则保持一致；差别只在这里以「目录相对路径」
 * 的形式表达，方便做前缀判断。
 */
import path from 'node:path';

export const FRAMEWORK_EXCLUDED_PATHS = [
  'node_modules/.cache',
  '.cache',
  '.git',
  'dist',
  'apps',
  'games',
  'puerts-master',
  'node_modules',
  'puerts-shared',
  'unity-templates',
];

/** `assets/` 下只带 UI 字体与清单（游戏素材归项目自己） */
export const FRAMEWORK_ASSET_ALLOW = /^assets\/(fonts($|\/)|manifest\.json$)/;

/** `weixin/` 里属于构建产物的内容 */
export const WEIXIN_OUTPUT_PATHS = [
  'assets',
  'remote',
  'physics',
  'node_modules',
  'game.js',
];

/** 框架根过滤：`rel` 相对仓库根 */
export function makeFrameworkFilter() {
  return (rel) => {
    const normalized = rel.split(path.sep).join('/');
    if (FRAMEWORK_EXCLUDED_PATHS.some((item) => normalized === item || normalized.startsWith(`${item}/`))) {
      return false;
    }
    if (normalized.startsWith('assets/') && !FRAMEWORK_ASSET_ALLOW.test(normalized)) return false;
    if (normalized.startsWith('weixin/')) {
      const inner = normalized.slice('weixin/'.length);
      if (WEIXIN_OUTPUT_PATHS.some((item) => inner === item || inner.startsWith(`${item}/`))) return false;
    }
    if (normalized.endsWith('.js.bin')) return false;
    return true;
  };
}
