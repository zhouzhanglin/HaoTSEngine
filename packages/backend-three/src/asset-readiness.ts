/**
 * 渲染资源就绪追踪。
 *
 * Three / 微信后端的贴图是「同步创建 Texture、异步填 image」，组件挂载时对象已经在场景里，
 * 但图片可能还没上传 GPU。启动 loading 如果只看 `engine.boot()`，就会在资源真正显示前关掉，
 * 表现就是「白一下 / 空一下，然后贴图才出现」。
 *
 * 渲染层在创建异步资源时把对应 Promise 注册到这里；`bootGame()` 在关闭 loading 前
 * 调 `waitForRenderAssets()` 等它们全部落地。
 */
const pending = new Set<Promise<unknown>>();

/** 注册一个渲染资源加载任务；失败也算完成（避免 loading 卡死，错误由加载方自己打印） */
export function trackRenderAsset(work: Promise<unknown>): void {
  const tracked = Promise.resolve(work).then(cleanup, cleanup);
  function cleanup(): void {
    pending.delete(tracked);
  }
  pending.add(tracked);
}

/** 当前未完成的渲染资源数（调试用） */
export function pendingRenderAssetCount(): number {
  return pending.size;
}

/**
 * 等到当前所有已注册的渲染资源完成。
 *
 * 新资源可能在等待期间继续加入，所以循环 drain；超时只告警不强等，避免坏 URL 把启动永久卡住。
 */
export async function waitForRenderAssets(timeoutMs = 10000): Promise<void> {
  const drain = async (): Promise<void> => {
    while (pending.size > 0) {
      await Promise.all([...pending]);
    }
  };

  if (timeoutMs <= 0) {
    await drain();
    return;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    drain(),
    new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        if (pending.size > 0) {
          console.warn(`[HaoTSGame] 等待渲染资源超过 ${timeoutMs}ms，仍有 ${pending.size} 项未完成`);
        }
        resolve();
      }, timeoutMs);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
}
