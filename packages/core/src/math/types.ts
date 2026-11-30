/**
 * 结构化的数学类型。
 *
 * 这些接口刻意只描述「形状」而非具体类，目的有两个：
 * 1. 避免 core 内部模块间循环依赖；
 * 2. 允许后端传入自己的类型（例如 three.Vector3 的相似结构）而不做拷贝 —— 前提是只读。
 */
export interface Vec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface QuatLike {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

export interface Mat4Like {
  /** 列主序 16 元素 */
  readonly elements: ArrayLike<number>;
}
