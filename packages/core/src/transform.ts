import { Mat4 } from './math/mat4';
import { Quat, type EulerOrder } from './math/quat';
import type { Vec3Like } from './math/types';
import { Vec3 } from './math/vec3';

export interface ITransform {
  readonly position: Vec3;
  readonly rotation: Quat;
  readonly scale: Vec3;
  readonly parent: ITransform | null;
  readonly children: readonly ITransform[];

  setPosition(x: number, y: number, z: number): this;
  setPositionVec(v: Vec3Like): this;
  translate(dx: number, dy: number, dz: number): this;
  setRotationEuler(x: number, y: number, z: number, order?: EulerOrder): this;
  setScale(x: number, y: number, z: number): this;
  /** 让 -Z 方向朝向目标点 */
  lookAt(target: Vec3Like): this;
  setParent(parent: ITransform | null): this;
  /** 前方向量（框架约定为 -Z） */
  getForward(out?: Vec3): Vec3;
  /** 右方向量（+X） */
  getRight(out?: Vec3): Vec3;
  /** 上方向量（+Y） */
  getUp(out?: Vec3): Vec3;
  getWorldMatrix(out?: Mat4): Mat4;
  getWorldPosition(out?: Vec3): Vec3;
}

/**
 * 节点变换。
 *
 * 前后端同步策略：后端每帧比较 position/rotation/scale 的值与上一帧缓存，
 * 只有变化了才写引擎，因此直接修改 `transform.position.x` 也是安全的。
 */
export class Transform implements ITransform {
  readonly position = new Vec3();
  readonly rotation = new Quat();
  readonly scale = new Vec3(1, 1, 1);

  parent: Transform | null = null;
  private readonly _children: Transform[] = [];

  get children(): readonly Transform[] {
    return this._children;
  }

  setPosition(x: number, y: number, z: number): this {
    this.position.set(x, y, z);
    return this;
  }

  setPositionVec(v: Vec3Like): this {
    return this.setPosition(v.x, v.y, v.z);
  }

  translate(dx: number, dy: number, dz: number): this {
    this.position.x += dx;
    this.position.y += dy;
    this.position.z += dz;
    return this;
  }

  setRotationEuler(x: number, y: number, z: number, order: EulerOrder = 'YXZ'): this {
    this.rotation.setFromEuler(x, y, z, order);
    return this;
  }

  setScale(x: number, y: number, z: number): this {
    this.scale.set(x, y, z);
    return this;
  }

  lookAt(target: Vec3Like): this {
    const matrix = new Mat4().lookAt(this.position, target);
    this.rotation.setFromRotationMatrix(matrix);
    return this;
  }

  setParent(parent: ITransform | null): this {
    const nextParent = (parent as Transform | null) ?? null;
    if (this.parent === nextParent) return this;

    if (this.parent) {
      const index = this.parent._children.indexOf(this);
      if (index >= 0) this.parent._children.splice(index, 1);
    }

    this.parent = nextParent;
    if (nextParent && !nextParent._children.includes(this)) {
      nextParent._children.push(this);
    }
    return this;
  }

  getForward(out = new Vec3()): Vec3 {
    return out.set(0, 0, -1).applyQuat(this.rotation);
  }

  getRight(out = new Vec3()): Vec3 {
    return out.set(1, 0, 0).applyQuat(this.rotation);
  }

  getUp(out = new Vec3()): Vec3 {
    return out.set(0, 1, 0).applyQuat(this.rotation);
  }

  getWorldMatrix(out = new Mat4()): Mat4 {
    const local = new Mat4().compose(this.position, this.rotation, this.scale);
    if (!this.parent) return out.copy(local);
    return out.copy(this.parent.getWorldMatrix()).multiply(local);
  }

  getWorldPosition(out = new Vec3()): Vec3 {
    if (!this.parent) return out.copy(this.position);
    return out.copy(this.position).applyMat4(this.parent.getWorldMatrix());
  }

  /** 与父节点断开，与实体销毁时调用 */
  detach(): void {
    this.setParent(null);
    this._children.length = 0;
  }
}
