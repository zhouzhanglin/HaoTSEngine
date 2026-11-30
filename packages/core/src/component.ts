import type { IEntity } from './entity';
import type { EngineTime } from './lifecycle';

/** 组件生命周期钩子，由 Entity 驱动 */
export interface IComponent {
  /** 挂载后由 Entity 回填 */
  entity: IEntity | null;
  /** 关闭后不再收到 update，也不参与渲染同步（由后端判断） */
  enabled: boolean;
  onAttach?(): void;
  onDetach?(): void;
  onUpdate?(time: EngineTime): void;
  onLateUpdate?(time: EngineTime): void;
}

/**
 * 组件基类。
 * 游戏逻辑继承它即可，双端表现完全由后端解释，无需任何后端依赖。
 */
export abstract class Component implements IComponent {
  entity: IEntity | null = null;
  enabled = true;

  onAttach(): void {
    /* 子类按需实现 */
  }

  onDetach(): void {
    /* 子类按需实现 */
  }

  onUpdate(_time: EngineTime): void {
    /* 子类按需实现 */
  }

  onLateUpdate(_time: EngineTime): void {
    /* 子类按需实现 */
  }
}
