import { createUnityEngine, type UnityEngineHandle } from '@haots/backend-unity';
import { createGame, type GameHandle } from '../game';

// C# 只认这四个全局函数名，名字不能改
const globals = globalThis as unknown as Record<string, unknown>;
let engine: UnityEngineHandle | null = null;
let game: GameHandle | null = null;

globals.HaoTSMainStart = (bridge: unknown): void => {
  engine = createUnityEngine({ bridge });
  game = createGame(engine);
  void engine.boot();
};

globals.HaoTSFrame = (dt: number): void => {
  engine?.tick(dt);
};

globals.HaoTSDispose = (): void => {
  game?.dispose();
  engine?.dispose();
  game = null;
  engine = null;
};

/** 冒烟测试读取：框架只认 physics 字段 */
globals.HaoTSGameState = (): Record<string, unknown> => ({
  ...(game?.state() ?? {}),
  physics: engine?.physics.kind ?? 'unity-physics',
});
