/**
 * TS ↔ C# 桥接契约。
 *
 * 由 unity6-bridge/Assets/HaoTS/Scripts/HaoTSBridge.cs 实现（方法名完全对应）。
 * 原则：所有跨语言调用都是"标量参数"，避免数组/对象编组开销与版本兼容问题。
 */
export type UnityObjectKind =
  | 'empty'
  | 'box'
  | 'sphere'
  | 'plane'
  | 'cylinder'
  | 'capsule'
  | 'cone'
  | 'model';

export type UnityLightType = 'ambient' | 'directional' | 'point' | 'spot';

import type { GeneratedBridge } from './bridge.generated';

/**
 * 桥接契约：直接由 C# 源码生成（见 `bridge.generated.ts`）。
 *
 * 为什么要生成：手写接口和 C# 实现是两份东西，给 `PhysicsCreateBody` 加参数时忘了同步 TS，
 * 只会在真机上炸成 `Argument count mismatch`。现在 CI 用 `gen:bridge --check` 守住漂移。
 *
 * 如果某个成员确实只能在 JS 侧存在（C# 没有），不要在这里手写，而是：
 * 1) 在调用处用局部 interface 断言；或
 * 2) 给 C# 补一个空实现，让它进生成结果。
 */
export type PuertsBridge = GeneratedBridge;

/** 把 Puerts 传入的 C# 对象标记为桥接接口 */
export function asPuertsBridge(csObject: unknown): PuertsBridge {
  if (!csObject) {
    throw new Error('[HaoTSGame] 未收到 Unity 桥接对象，请检查 HaoTSDriver 是否正确启动');
  }
  return csObject as PuertsBridge;
}
