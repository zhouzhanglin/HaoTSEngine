#!/usr/bin/env node
/**
 * Unity 包新鲜度守卫。
 *
 * 为什么需要：Web 端 vite 有 HMR，改 `games/<name>/src` 立刻生效；Unity 端跑的是
 * `Resources/haots/haots-<name>.bytes`，只能手动 `npm run build:unity -- <name>`。
 * 两条链路互不感知，于是「改了代码/贴图 → Web 有图、Unity 还是纯色块」必然会发生
 * （ugui-demo 就踩过一次：资源已同步，代码包还是 20 分钟前的）。
 *
 * 这里只提醒、不自动构建：Unity 包要连着 Unity 工程一起更新，静默重打包成本高，
 * 也容易让人误以为 Unity 侧已经是最新的。
 *
 * 调用点：
 *   tools/asset-pipeline/pipeline.mjs 收尾（`npm run assets` 后最大的误解来源）
 *   tools/dev.mjs 启动前
 *   tools/build-unity.mjs 打包后（只用 --project 打单个工程时，另一个工程会落后）
 *
 * 局限（有意为之）：只比较 `games/<name>` 下的源码 mtime，不含 `packages/*`。
 * 改了框架代码后如果没有新动游戏源码，这里不会提示——那种情况下请自觉重打包，
 * 或者顺手 touch 一下游戏的入口文件。
 */
import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UNITY_PROJECTS } from './unity-projects.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 这些目录是产物，不能参与「源码是否比包新」的判断：
 * `public/assets` 每次 `npm run assets` 都会被刷新，算进来的话包永远显示为过期。
 */
const IGNORED_DIRS = new Set(['node_modules', 'public', 'dist', '.cache']);

/** 递归取目录（或文件）里最新的 mtime；不存在返回 0 */
async function newestMtime(target) {
  const info = await stat(target).catch(() => null);
  if (!info) return 0;
  if (!info.isDirectory()) return info.mtimeMs;

  let newest = 0;
  const entries = await readdir(target, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
    const child = await newestMtime(path.join(target, entry.name));
    if (child > newest) newest = child;
  }
  return newest;
}

function formatTime(time) {
  const date = new Date(time);
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 找出「Unity 里的包比游戏源码旧」的条目。
 *
 * @param {{ onlyGames?: string[] | null }} [options] 只看这些游戏（build-unity 打完单个游戏后校验用）
 * @returns {Promise<{ stale: Array<object>, missing: Array<object> }>}
 *   stale   —— 包比源码旧，需要重新打包
 *   missing —— 该游戏从未给这个工程出过包（不算过期，交给调用方决定是否提示）
 */
export async function findStaleBundles({ onlyGames = null } = {}) {
  const gamesDir = path.join(root, 'games');
  const games = (await readdir(gamesDir, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(path.join(gamesDir, name, 'package.json')))
    .filter((name) => !onlyGames || onlyGames.includes(name))
    .sort();

  const stale = [];
  const missing = [];

  for (const game of games) {
    const sourceTime = await newestMtime(path.join(gamesDir, game));
    if (sourceTime === 0) continue;

    for (const project of UNITY_PROJECTS) {
      const bundle = path.join(root, project, 'Assets/HaoTS/Resources/haots', `haots-${game}.bytes`);
      if (!existsSync(bundle)) {
        missing.push({ project, game, bundle: path.relative(root, bundle) });
        continue;
      }
      const bundleTime = (await stat(bundle)).mtimeMs;
      if (bundleTime < sourceTime) {
        stale.push({ project, game, bundleTime, sourceTime, bundle: path.relative(root, bundle) });
      }
    }
  }

  return { stale, missing };
}

/**
 * 打印「包落后于源码」的提示。同一游戏在多个工程里都旧时合并成一行，避免刷屏。
 *
 * @param {{ onlyGames?: string[] | null, log?: (message: string) => void }} [options]
 * @returns {Promise<Array<object>>} 过期的条目（已按工程展开）
 */
export async function reportStaleBundles({ onlyGames = null, log = console.warn } = {}) {
  const { stale } = await findStaleBundles({ onlyGames });
  if (stale.length === 0) return [];

  const byGame = new Map();
  for (const item of stale) {
    const merged = byGame.get(item.game) ?? {
      game: item.game,
      projects: [],
      bundleTime: item.bundleTime,
      sourceTime: item.sourceTime,
    };
    merged.projects.push(item.project);
    // 展示最保守的时间：最旧的包 / 最新的源码
    merged.bundleTime = Math.min(merged.bundleTime, item.bundleTime);
    merged.sourceTime = Math.max(merged.sourceTime, item.sourceTime);
    byGame.set(item.game, merged);
  }

  for (const merged of byGame.values()) {
    log(
      `[freshness] ${merged.projects.join(' / ')} 的 haots-${merged.game}.bytes（${formatTime(merged.bundleTime)}）` +
        `比 games/${merged.game} 的源码（${formatTime(merged.sourceTime)}）旧 —— ` +
        `Unity 里会跑到旧代码，先跑：npm run build:unity -- ${merged.game}`,
    );
  }

  return stale;
}
