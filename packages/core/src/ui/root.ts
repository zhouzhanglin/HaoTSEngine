import type { UINode, UINodeType, UIStyle } from './types';

/** 各端实现的 UI 渲染器 */
export interface IUIRenderer {
  createNode(id: number, parentId: number, type: UINodeType, node: UINode): void;
  /**
   * 应用完整样式。
   * 后端需要先清掉上一次写入的受管属性，再写入本次样式，避免残留（例如从 absolute 切回 relative）。
   */
  /**
   * 应用样式。`mode` 区分来源：
   * - `static`：来自结构（创建/复用），Unity 端可以走样式表去重 + 批量下发；
   * - `dynamic`：来自每帧求值的函数，值一直在变，直接下发（不进样式表）。
   */
  setStyle(id: number, style: UIStyle, mode?: 'static' | 'dynamic'): void;
  setText(id: number, text: string): void;
  setImage(id: number, src: string): void;
  setVisible(id: number, visible: boolean): void;
  /**
   * 更新点击回调（`null` 表示不可点击）。
   *
   * 为什么需要单独的方法：结构复用时节点对象会换成新的一棵（游戏每次重建都会 new 一遍），
   * 渲染器不能在创建时把回调闭包"焊死"在元素上，否则复用后会调用到旧闭包。
   */
  setHandler(id: number, handler: (() => void) | null): void;
  /** 移除单个节点（子树由 UIRoot 自底向上逐个移除） */
  removeNode(id: number): void;
  /** 每帧末批量提交（Unity 端可在此合并跨语言调用） */
  flush?(): void;
  clear(): void;
  dispose(): void;
}

export interface IUIRoot {
  readonly current: UINode | null;
  mount(node: UINode): void;
  update(): void;
  unmount(): void;
}

/** 内部节点记录：保存 id、上一次下发的值与子树 */
interface NodeRecord {
  id: number;
  /** 复用判据（`UINode.key` → `UINode.id` → `type#序号`） */
  key: string;
  parentId: number;
  node: UINode;
  children: NodeRecord[];
  lastText: string | null;
  lastVisible: boolean | null;
  lastStyle: UIStyle | null;
  lastSrc: string | null;
  lastHandler: (() => void) | null;
}

interface FlatNode {
  id: number;
  record: NodeRecord;
}

const EMPTY_STYLE: UIStyle = {};

/**
 * UI 树管理器：负责遍历、ID 分配、结构复用与动态值刷新。
 * 渲染细节全部交给后端，保证两端行为一致。
 *
 * 两个关键机制：
 *
 * 1. **结构复用（keyed reconcile）**：再次 `mount()` 时按 key 比对上一棵树，
 *    同 key 同类型的节点**保留原 id**、只更新变化的部分，只对增删的节点调用 create/remove。
 *    早期版本是「整树销毁重建」——一次面板切换要重建 358 个节点、479 次样式调用，
 *    而且 id 会重排，桥接层任何按 id 缓存的状态（尺寸规格、待派发点击）都会串到无关节点上。
 *
 * 2. **动态值**：`text/style/visible` 支持函数形式，每帧求值并浅比较，仅在变化时下发，
 *    摇杆旋钮这类跟手元素因此不需要每帧跨语言调用。
 */
export class UIRoot implements IUIRoot {
  private records: NodeRecord[] = [];
  private flat: FlatNode[] = [];
  private _current: UINode | null = null;
  private nextId = 1;

  constructor(private readonly renderer: IUIRenderer) {}

  get current(): UINode | null {
    return this._current;
  }

  /** 当前存活节点数（诊断/单测用） */
  get nodeCount(): number {
    return this.flat.length;
  }

  mount(node: UINode): void {
    this.records = this.reconcile(-1, this.records, [node]);
    this._current = node;
    this.rebuildFlat();
    this.renderer.flush?.();
  }

  update(): void {
    if (this.flat.length === 0) return;

    for (const item of this.flat) {
      const record = item.record;
      const node = record.node;

      if (typeof node.text === 'function') {
        const value = node.text();
        if (value !== record.lastText) {
          record.lastText = value;
          this.renderer.setText(record.id, value);
        }
      }

      if (typeof node.visible === 'function') {
        const visible = node.visible();
        if (visible !== record.lastVisible) {
          record.lastVisible = visible;
          this.renderer.setVisible(record.id, visible);
        }
      }

      if (typeof node.style === 'function') {
        const style = node.style();
        if (!styleEquals(style, record.lastStyle)) {
          record.lastStyle = style;
          this.renderer.setStyle(record.id, style, 'dynamic');
        }
      }
    }

    this.renderer.flush?.();
  }

  unmount(): void {
    this.renderer.clear();
    this.records = [];
    this.flat = [];
    this._current = null;
    this.nextId = 1;
  }

  // ---------------------------------------------------------------- 结构比对

  /**
   * 比对同一父级下的子节点：同 key 同类型复用，其余新建；旧的没被用上就整棵移除。
   * 返回值就是新的子树结构（已包含复用节点的新 node 引用）。
   */
  private reconcile(parentId: number, previous: NodeRecord[], next: UINode[]): NodeRecord[] {
    const buckets = new Map<string, NodeRecord[]>();
    for (const record of previous) {
      const bucket = buckets.get(record.key);
      if (bucket) bucket.push(record);
      else buckets.set(record.key, [record]);
    }

    const kept = new Set<NodeRecord>();
    const result: NodeRecord[] = [];

    next.forEach((node, index) => {
      const key = nodeKey(node, index);
      const candidate = buckets.get(key)?.shift();

      if (candidate && candidate.node.type === node.type) {
        kept.add(candidate);
        this.applyNode(candidate, node);
        candidate.children = this.reconcile(candidate.id, candidate.children, node.children ?? []);
        result.push(candidate);
        return;
      }

      // 同 key 但类型变了：旧元素不能复用（UI Toolkit 里 Label 和 Button 不是一回事）
      if (candidate) {
        kept.add(candidate); // 已消费：避免末尾「未复用」循环再销毁一次
        this.destroySubtree(candidate);
      }
      result.push(this.createSubtree(parentId, node, key));
    });

    for (const record of previous) {
      if (!kept.has(record)) this.destroySubtree(record);
    }

    return result;
  }

  private createSubtree(parentId: number, node: UINode, key: string): NodeRecord {
    const id = this.nextId++;
    const record: NodeRecord = {
      id,
      key,
      parentId,
      node,
      children: [],
      lastText: null,
      lastVisible: null,
      lastStyle: null,
      lastSrc: null,
      lastHandler: null,
    };

    // 注意顺序：父节点必须先创建，后端的 createNode 才有地方挂
    this.renderer.createNode(id, parentId, node.type, node);

    if (node.text !== undefined && typeof node.text === 'string') {
      record.lastText = node.text;
      this.renderer.setText(id, node.text);
    }

    if (node.src) {
      record.lastSrc = node.src;
      this.renderer.setImage(id, node.src);
    }

    if (node.onClick) {
      record.lastHandler = node.onClick;
      this.renderer.setHandler(id, node.onClick);
    }

    const style = resolveStyle(node);
    record.lastStyle = style;
    this.renderer.setStyle(id, style);

    const visible = this.resolveVisible(node);
    record.lastVisible = visible;
    this.renderer.setVisible(id, visible);

    record.children = (node.children ?? []).map((child, index) =>
      this.createSubtree(id, child, nodeKey(child, index)),
    );

    return record;
  }

  private destroySubtree(record: NodeRecord): void {
    // 先子后父：UI Toolkit 里移除父级会连带移除子级，桥接层的 id 映射就漏了
    for (const child of record.children) this.destroySubtree(child);
    record.children = [];
    this.renderer.removeNode(record.id);
  }

  /** 复用节点时只下发变化的部分 */
  private applyNode(record: NodeRecord, node: UINode): void {
    record.node = node;

    if (typeof node.text === 'string') {
      if (node.text !== record.lastText) {
        record.lastText = node.text;
        this.renderer.setText(record.id, node.text);
      }
    } else {
      // 切成函数形式：清掉缓存，交给 update() 下次求值时下发
      record.lastText = null;
    }

    const src = node.src ?? null;
    if (src !== record.lastSrc) {
      record.lastSrc = src;
      if (src) this.renderer.setImage(record.id, src);
    }

    const handler = node.onClick ?? null;
    if (handler !== record.lastHandler) {
      record.lastHandler = handler;
      this.renderer.setHandler(record.id, handler);
    }

    const style = resolveStyle(node);
    if (!styleEquals(style, record.lastStyle)) {
      record.lastStyle = style;
      this.renderer.setStyle(record.id, style);
    }

    const visible = this.resolveVisible(node);
    if (visible !== record.lastVisible) {
      record.lastVisible = visible;
      this.renderer.setVisible(record.id, visible);
    }
  }

  private rebuildFlat(): void {
    this.flat = [];
    const walk = (records: NodeRecord[]): void => {
      for (const record of records) {
        this.flat.push({ id: record.id, record });
        walk(record.children);
      }
    };
    walk(this.records);
  }

  private resolveVisible(node: UINode): boolean {
    if (typeof node.visible === 'boolean') return node.visible;
    if (typeof node.visible === 'function') return node.visible();
    return true;
  }
}

/** 复用判据：显式 key > 调试 id > 类型 + 序号 */
function nodeKey(node: UINode, index: number): string {
  return node.key ?? node.id ?? `${node.type}#${index}`;
}

function resolveStyle(node: UINode): UIStyle {
  if (!node.style) return EMPTY_STYLE;
  return typeof node.style === 'function' ? node.style() : node.style;
}

/**
 * 样式浅比较：只比较一层，够用且没有分配。
 *
 * `translate` / `scale` 是元组，而动态样式通常长这样：`style: () => ({ translate: [x, y] })` ——
 * 每帧都是**新数组**。按引用比较会把「值没变」误判成变化，于是每帧推一次完整样式
 * （Unity 端就是每帧一次跨语言调用）。数组按元素比较即可，不做深比较。
 */
function styleEquals(a: UIStyle, b: UIStyle | null): boolean {
  if (b === null) return false;
  if (a === b) return true;

  const keysA = Object.keys(a) as Array<keyof UIStyle>;
  const keysB = Object.keys(b) as Array<keyof UIStyle>;
  if (keysA.length !== keysB.length) return false;

  for (const key of keysA) {
    const left = a[key];
    const right = b[key];
    if (left === right) continue;

    if (Array.isArray(left) && Array.isArray(right) && left.length === right.length) {
      let same = true;
      for (let i = 0; i < left.length; i++) {
        if ((left as unknown[])[i] !== (right as unknown[])[i]) {
          same = false;
          break;
        }
      }
      if (same) continue;
    }

    return false;
  }
  return true;
}

/** 空渲染器：用于无 UI 能力的后端 */
export class NullUIRenderer implements IUIRenderer {
  createNode(): void {}
  setStyle(): void {}
  setText(): void {}
  setImage(): void {}
  setVisible(): void {}
  setHandler(): void {}
  removeNode(): void {}
  clear(): void {}
  dispose(): void {}
}

export type { UIStyle };
