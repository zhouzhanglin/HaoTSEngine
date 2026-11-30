/**
 * 一份 TS 代码，多个 Unity 目标工程。
 *
 * 这里集中声明要构建 / 同步的工程列表，避免每个脚本各写一份路径。
 * 约定：列表里第一个是「源工程」，它的 Assets/HaoTS 会被 npm run sync:unity
 * 覆盖到其它工程（C# / shader / UI Toolkit / Resources / 场景）。
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 顺序有意义：第一个是源工程。
 *
 * 只保留**实际存在**的工程目录：`npm run pack:framework` 出的框架包按 Unity 版本分开，
 * 每个包只带一个桥接工程（另一个目录根本不存在），此时 sync / build / install / models
 * 这些脚本应当自动只处理现有的那个，而不是报「找不到 unity*-bridge」。
 */
export const UNITY_PROJECTS = ['unity6-bridge', 'unity2022-bridge'].filter((name) =>
  existsSync(path.join(root, name)),
);

export const SOURCE_PROJECT = UNITY_PROJECTS[0];

/**
 * 解析 --project 参数。
 *   不传 / all      → 全部工程
 *   unity6-bridge   → 只构建这个
 *   2022            → 允许简写，按后缀匹配
 */
export function resolveProjects(value) {
  const raw = (value ?? 'all').trim().replace(/\/+$/, '');
  if (raw === '' || raw === 'all') return UNITY_PROJECTS;

  const hit = UNITY_PROJECTS.find((name) => name === raw) ??
    UNITY_PROJECTS.find((name) => name.endsWith(raw));

  if (!hit) {
    throw new Error(
      `未知 Unity 工程: ${raw}（可选 ${UNITY_PROJECTS.join(' / ')} / all）`,
    );
  }
  return [hit];
}
