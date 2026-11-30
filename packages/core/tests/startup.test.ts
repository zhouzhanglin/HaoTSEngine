import { describe, expect, it } from 'vitest';
import { bootGame, type AssetPreloadOptions, type IEngine } from '../src/index';

function fakeEngine(preload?: (tags: readonly string[], options?: AssetPreloadOptions) => Promise<void>) {
  const calls: string[] = [];
  const engine = {
    boot: async () => {
      calls.push('boot');
    },
    waitForFirstFrame: async () => {
      calls.push('first-frame');
    },
    assets: preload ? { preloadByTags: preload } : {},
  } as unknown as IEngine;
  return { engine, calls };
}

describe('bootGame（启动 loading，不含游戏内切场景）', () => {
  it('按顺序走 code → engine → first-scene → ready，并等资源预热结束', async () => {
    let finishPreload: (() => void) | undefined;
    const { engine, calls } = fakeEngine(
      (tags, options) =>
        new Promise<void>((resolve) => {
          calls.push(`preload:${tags.join(',')}`);
          finishPreload = () => {
            options?.onProgress?.({ total: 2, loaded: 1, failed: 0 });
            resolve();
          };
        }),
    );
    const seen: Array<{ stage: string; value: number }> = [];

    const booting = bootGame(engine, {
      firstSceneTags: ['ui', 'login'],
      onProgress: (progress) => seen.push({ stage: progress.stage, value: progress.value }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen.map((item) => item.stage)).toEqual(['code', 'engine']);
    expect(finishPreload).toBeTypeOf('function');

    finishPreload?.();
    await booting;

    expect(calls).toEqual(['boot', 'preload:ui,login', 'first-frame']);
    expect(seen.map((item) => item.stage)).toEqual([
      'code',
      'engine',
      'first-scene',
      'first-frame',
      'ready',
    ]);
    expect(seen.at(-1)?.value).toBe(1);
  });

  it('首场景没有远程 tag 时直接 ready', async () => {
    const { engine, calls } = fakeEngine();
    const stages: string[] = [];
    await bootGame(engine, { onProgress: (progress) => stages.push(progress.stage) });
    expect(stages).toEqual(['code', 'engine', 'first-frame', 'ready']);
    expect(calls).toEqual(['boot', 'first-frame']);
  });

  it('boot 失败时不会报告 ready', async () => {
    const engine = {
      boot: async () => {
        throw new Error('boot failed');
      },
      assets: {},
    } as unknown as IEngine;
    const stages: string[] = [];

    await expect(bootGame(engine, { onProgress: (p) => stages.push(p.stage) })).rejects.toThrow('boot failed');
    expect(stages).toEqual(['code']);
  });
});
