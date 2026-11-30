import { bootGame } from '@haots/core';
import { installWeixinPlatform } from '@haots/backend-weixin/platform';
import { createWeixinEngine } from '@haots/backend-weixin';
import { createGame, FIRST_SCENE_TAGS } from '../game';

// 必须在建引擎之前：引擎构造期要拿上屏画布 / 像素比
installWeixinPlatform();
// antialias / shadows 等渲染开关由 weixin/config.json 控制，入口不要再传（会覆盖配置）
// holdLoading：让启动 loading 覆盖到首场景资源预热结束，而不是 boot() 一结束就关。
const engine = createWeixinEngine({ holdLoading: true });
createGame(engine);

void bootGame(engine, {
  firstSceneTags: FIRST_SCENE_TAGS,
  onProgress: ({ value }) => engine.setLoadingProgress(value),
})
  .then(() => engine.finishLoading())
  .catch((error) => {
    console.error('[HaoTSGame] 启动失败', error);
    engine.finishLoading();
  });
