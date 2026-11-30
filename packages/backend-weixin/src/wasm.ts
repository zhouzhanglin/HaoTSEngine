import { getWx, hasWx } from './wx';

/**
 * WXWebAssembly 垫片 + 分包加载。
 *
 * 为什么需要：
 * - iOS 的 JS 引擎是 JavaScriptCore，**没有标准 `WebAssembly`**，微信提供 `WXWebAssembly`；
 * - Rapier 的 `rapier3d-compat` 把 wasm 以 base64 内嵌在 JS 里，初始化时调用
 *   `WebAssembly.instantiate(bytes, imports)` 并期待返回 `{ instance, module }`；
 * - `WXWebAssembly.instantiate(path)` 只接受**代码包内的路径**，但 `WXWebAssembly.Module`
 *   接受 `ArrayBuffer` / TypedArray，所以这里用 `new Module(bytes)` + `new Instance(...)`
 *   把「二进制 → 实例」这条路补齐，并把结果包成标准形状。
 *
 * 没有 `WXWebAssembly`（开发者工具 / Android 自带标准实现）时什么都不做。
 */

interface WXWebAssemblyLike {
  Module: new (bytes: ArrayBuffer | ArrayBufferView) => unknown;
  Instance: new (module: unknown, imports?: unknown) => { exports: Record<string, unknown> };
  Memory?: unknown;
  Table?: unknown;
  Global?: unknown;
  CompileError?: unknown;
  RuntimeError?: unknown;
}

interface WxWasmGlobal {
  __HAOTS_WXWASM_INSTALLED__?: boolean;
  WXWebAssembly?: WXWebAssemblyLike;
  WebAssembly?: unknown;
}

function findWXWebAssembly(): WXWebAssemblyLike | null {
  const g = globalThis as WxWasmGlobal;
  if (g.WXWebAssembly) return g.WXWebAssembly;
  if (!hasWx()) return null;
  const fromWx = (getWx() as unknown as { WXWebAssembly?: WXWebAssemblyLike }).WXWebAssembly;
  return fromWx ?? null;
}

/**
 * 把全局 `WebAssembly` 指向 `WXWebAssembly` 的兼容包装（幂等）。
 *
 * 已经在标准 `WebAssembly` 环境里（浏览器 / 单测）时保持原样。
 */
export function installWXWebAssemblyShim(): void {
  const g = globalThis as WxWasmGlobal;
  if (g.__HAOTS_WXWASM_INSTALLED__) return;

  const wxwa = findWXWebAssembly();
  if (!wxwa) return;

  g.WebAssembly = {
    Module: wxwa.Module,
    Instance: wxwa.Instance,
    Memory: wxwa.Memory,
    Table: wxwa.Table,
    Global: wxwa.Global,
    CompileError: wxwa.CompileError,
    RuntimeError: wxwa.RuntimeError,
    // 二进制 → 实例：wamr 的 instantiate 只收路径，这里换成 Module/Instance
    instantiate: async (
      bytes: ArrayBuffer | ArrayBufferView,
      imports?: unknown,
    ): Promise<{ instance: { exports: Record<string, unknown> }; module: unknown }> => {
      const module = new wxwa.Module(bytes);
      const instance = new wxwa.Instance(module, imports);
      return { instance, module };
    },
  };
  g.__HAOTS_WXWASM_INSTALLED__ = true;
}

const loadedSubpackages = new Set<string>();

/**
 * 下载并注册一个分包（幂等）。
 *
 * - 没有 `wx.loadSubpackage`（旧基础库 / 单测）时直接返回，交给调用方按「已在主包」处理；
 * - 分包里的 JS 不会自动执行，加载完成后由 `runtimeRequire` 引入。
 */
export async function loadSubpackage(
  name: string,
  onProgress?: (progress: number) => void,
): Promise<void> {
  const wx = getWx();
  if (typeof wx.loadSubpackage !== 'function') {
    onProgress?.(1);
    return;
  }
  if (loadedSubpackages.has(name)) {
    onProgress?.(1);
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const task = wx.loadSubpackage!({
      name,
      success: () => {
        loadedSubpackages.add(name);
        onProgress?.(1);
        resolve();
      },
      fail: (error) => {
        reject(new Error(`[HaoTSGame] 分包 ${name} 加载失败：${error?.errMsg ?? String(error)}`));
      },
    });
    task?.onProgressUpdate?.((progress) => {
      const value = Number.isFinite(progress?.progress) ? progress.progress : 0;
      onProgress?.(Math.max(0, Math.min(1, value)));
    });
  });
}

/** 测试 / 热重载用：清掉「已加载」缓存 */
export function resetSubpackageCache(): void {
  loadedSubpackages.clear();
}
