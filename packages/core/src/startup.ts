import type { AssetPreloadProgress } from './assets';
import type { IEngine } from './engine';

/**
 * 启动阶段（**不是游戏内切场景**）。
 *
 * - `code`：游戏 bundle 已开始执行，引擎尚未 boot；
 * - `engine`：`engine.boot()` 完成，资源清单/物理内核就绪；
 * - `first-scene`：预热首场景资源（按资源 tag）；
 * - `ready`：首场景可用，可以关闭启动 loading。
 *
 * 游戏内切换场景请自己用 `scene.createScope()` + 游戏内 loading UI，不要复用这个流程。
 */
export type GameStartupStage = 'code' | 'engine' | 'first-scene' | 'first-frame' | 'ready';

export interface GameStartupProgress {
  stage: GameStartupStage;
  /** 总体进度 0~1，可直接喂给 Web / 微信的启动 loading */
  value: number;
  /** `first-scene` 阶段的资源计数（其它阶段没有） */
  detail?: AssetPreloadProgress;
}

export interface GameStartupOptions {
  /**
   * 首场景资源 tag。
   *
   * tag 来自资源清单里 `remote.dirs[].tags`，不是 `notes.tags`；
   * 首场景资源少时留空数组即可，loading 会跳过预热直接 ready。
   */
  firstSceneTags?: readonly string[];
  onProgress?: (progress: GameStartupProgress) => void;
}

const CODE_PROGRESS = 0.2;
const ENGINE_PROGRESS = 0.6;

/**
 * 引擎启动 + 首场景资源预热。
 *
 * 这是**进程级 / 首个界面专用**的 bootstrap：Web 端在 bundle 执行后调用，
 * 微信端在主包代码执行后调用。它和后续登录 → 大厅 → 关卡的场景切换无关。
 */
export async function bootGame(engine: IEngine, options: GameStartupOptions = {}): Promise<void> {
  const report = (
    stage: GameStartupStage,
    value: number,
    detail?: AssetPreloadProgress,
  ): void => {
    options.onProgress?.({ stage, value, ...(detail ? { detail } : {}) });
  };

  report('code', CODE_PROGRESS);
  await engine.boot();
  report('engine', ENGINE_PROGRESS);

  const tags = options.firstSceneTags ?? [];
  if (tags.length > 0 && engine.assets.preloadByTags) {
    await engine.assets.preloadByTags(tags, {
      onProgress: (detail) => {
        const done = detail.loaded + detail.failed;
        const ratio = detail.total > 0 ? Math.min(1, done / detail.total) : 1;
        report('first-scene', ENGINE_PROGRESS + ratio * (1 - ENGINE_PROGRESS), detail);
      },
    });
  }

  // 关键：贴图 / 模型是异步填充的，`engine.boot()` 结束不等于画面已经能看。
  if (engine.waitForFirstFrame) {
    report('first-frame', 0.98);
    await engine.waitForFirstFrame();
  }
  report('ready', 1);
}
