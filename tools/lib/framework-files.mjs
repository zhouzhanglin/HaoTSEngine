/**
 * 「哪些文件属于框架」的单一判定表，供以下场景复用：
 * - apps/desktop/scripts/prepare-framework.mjs（客户端内置框架）
 * - tools/export-unity-project.mjs（导出完整 Unity 工程）
 * - tools/export-workspace.mjs（导出完整工作区）
 *
 * 与 `tools/pack-framework.mjs` 的排除规则保持一致；差别只在这里以「目录相对路径」
 * 的形式表达，方便做前缀判断。
 */
import path from 'node:path';

/** Unity 运行时生成目录：任何一级 `*-bridge` 工程下都不该进包 */
export const UNITY_GENERATED_DIRS = new Set([
  'Library',
  'Temp',
  '_Temp',
  'Obj',
  'obj',
  'Logs',
  'UserSettings',
  'MemoryCaptures',
  'Recordings',
  'Build',
  'Builds',
]);

/** Unity 工程内的可重建产物（相对 `<project>/`） */
export const UNITY_GENERATED_PATHS = [
  'Assets/HaoTS/Scenes',
  'Assets/HaoTS/Resources',
  'Assets/HaoTS/Generated',
  'Assets/HaoTS/UI Toolkit/HaoTSPanelSettings.asset',
  'Packages/nodejs',
];

/** 框架包里不该带的项目级内容（相对仓库根） */
export const FRAMEWORK_EXCLUDED_PATHS = [
  'node_modules/.cache',
  '.cache',
  '.git',
  'dist',
  'apps',
  'games',
  'unity2022-bridge/Library',
  'unity6-bridge/Library',
  'unity2022-bridge/Temp',
  'unity6-bridge/Temp',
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

/**
 * Unity 模板过滤：`rel` 相对工程根。
 * 两个 Unity 工程的 Packages/core 与 Packages/v8 由「共享 Puerts」单独存一份，
 * 因此这里也一并排除；导出工程时再复制回去。
 */
export function makeUnityTemplateFilter() {
  return (rel) => {
    const first = rel.split('/')[0];
    if (UNITY_GENERATED_DIRS.has(first)) return false;
    if (UNITY_GENERATED_PATHS.some((item) => rel === item || rel.startsWith(`${item}/`))) return false;
    if (rel === 'Packages/core' || rel.startsWith('Packages/core/')) return false;
    if (rel === 'Packages/v8' || rel.startsWith('Packages/v8/')) return false;
    return true;
  };
}

/** 框架根过滤：`rel` 相对仓库根 */
export function makeFrameworkFilter() {
  return (rel) => {
    const normalized = rel.split(path.sep).join('/');
    if (FRAMEWORK_EXCLUDED_PATHS.some((item) => normalized === item || normalized.startsWith(`${item}/`))) {
      return false;
    }
    if (normalized.startsWith('assets/') && !FRAMEWORK_ASSET_ALLOW.test(normalized)) return false;
    if (normalized.startsWith('unity2022-bridge/') || normalized.startsWith('unity6-bridge/')) return false;
    if (normalized.startsWith('weixin/')) {
      const inner = normalized.slice('weixin/'.length);
      if (WEIXIN_OUTPUT_PATHS.some((item) => inner === item || inner.startsWith(`${item}/`))) return false;
    }
    if (normalized.endsWith('.js.bin')) return false;
    return true;
  };
}
