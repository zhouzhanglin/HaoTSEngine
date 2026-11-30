import { bootGame } from '@haots/core';
import { createThreeEngine, getWebStartupLoader } from '@haots/backend-three';
import { createGame, FIRST_SCENE_TAGS } from '../game';

const container = document.getElementById('app');
if (!container) throw new Error('找不到 #app 容器');

// index.html 里的启动壳在 bundle 下载期间就可见；这里只推进它的进度。
const startup = getWebStartupLoader();
startup.setProgress(0.08);

// 视口与指针由 ThreeInput 维护（已换算成设计稿像素），不要自己读 clientWidth
const engine = createThreeEngine({ container });
const game = createGame(engine);

void bootGame(engine, {
  firstSceneTags: FIRST_SCENE_TAGS,
  onProgress: ({ value }) => startup.setProgress(value),
})
  .then(() => startup.finish())
  .catch((error) => {
    console.error('[HaoTSGame] 启动失败', error);
    startup.fail('游戏加载失败，请刷新重试');
  });

(globalThis as unknown as Record<string, unknown>).__GAME__ = { engine, game };
