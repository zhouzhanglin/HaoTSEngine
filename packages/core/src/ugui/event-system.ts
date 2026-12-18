import { KeyCode, type IInput, type IPointerState } from '../input';
import type { UGUIObject } from './object';
import type { UGUIRoot } from './root';
import { hasPointerHandler, type UGUIPointerEventName } from './component';
import { Selectable, type MoveDirection } from './selectable';
import type { UGUIPointerEventData, UGUIVector2 } from './types';
import { GraphicRaycaster, type UGUIRaycastResult } from './raycaster';

interface PointerTrack {
  position: UGUIVector2;
  pressPosition: UGUIVector2;
  /** 本帧位置增量 */
  delta: UGUIVector2;
  hover: UGUIObject | null;
  press: UGUIObject | null;
  /** 按下时向上找到的拖拽接收者（IDragHandler），null = 本次按下不可拖 */
  dragTarget: UGUIObject | null;
  dragging: boolean;
}

/**
 * EventSystem：多指事件派发。
 *
 * 每个 pointerId 拥有一条完全独立的 PointerEventData 流
 * （Down/Up/Click/Enter/Exit/Move/Drag），互不干扰——
 * three 端 PointerEvent.pointerId 与 Unity 端 touch.fingerId 透传到同一模型。
 *
 * 派发采用 ExecuteEvents 语义：从命中元素沿父链向上找第一个实现了
 * 对应 IPointerXXXHandler 的组件，再执行该元素上所有匹配组件。
 *
 * 拖拽语义与 Unity 一致：
 * - 按下时锁定「拖拽接收者」（沿父链向上找 onBeginDrag 实现者），并派发
 *   onInitializePotentialDrag；
 * - 位移超过 dragThreshold（默认 10）才触发 onBeginDrag，之后每帧 onDrag；
 * - 抬手触发 onEndDrag；拖动结束时指针下方若有 onDrop 接收者也会收到 onDrop；
 * - 拖动过的这次按下不再派发 onPointerClick。
 *
 * 焦点（Navigation）：按下可交互元素即选中；方向键（含 WASD）按
 * Automatic/Horizontal/Vertical/Explicit 规则跳转，Submit（Enter/Space）
 * 派发给当前选中项，Escape 派发 onCancel；没有可跳转目标时由控件自身消费
 * （Slider/Scrollbar 调值）。选中项每帧先收到 onUpdateSelected，
 * 返回 true（如 InputField 正在输入）时本帧跳过导航与 Submit。
 */
export class EventSystem {
  /** 拖拽判定阈值（UI 单位，同 Unity pixelDragThreshold） */
  dragThreshold = 10;

  /** 当前键盘/手柄焦点（null = 无） */
  selected: Selectable | null = null;

  private readonly pointers = new Map<number, PointerTrack>();

  constructor(private readonly root: UGUIRoot) {}

  /** UGUIRoot 在布局解析完成后调用（保证命中测试用的是本帧 rect） */
  update(input: IInput): void {
    for (const pointerId of input.activePointers) {
      const state = input.getPointer(pointerId);
      if (state.pressed) {
        this.handlePress(pointerId, state);
      } else if (state.down) {
        this.handleDragMove(pointerId, state);
      } else if (!state.released) {
        this.handleHoverMove(pointerId, state);
      }
      // 原生事件队列可能在同一帧收到按下和抬起。
      if (state.released) this.handleRelease(pointerId, state);
    }
    this.handleScroll(input);
    // 选中项优先消费输入（InputField 等），消费后本帧不再导航/Submit
    const consumed = this.selected?.onUpdateSelected(input) ?? false;
    if (consumed) {
      this.ensureSelectionValid();
    } else {
      this.handleNavigation(input);
    }
  }

  /** 设置焦点（等价 Unity EventSystem.SetSelectedGameObject） */
  setSelected(selectable: Selectable | null): void {
    if (selectable) {
      const element = selectable.element;
      if (!selectable.enabled || !element || element.isDestroyed || !element.activeInHierarchy) {
        selectable = null;
      }
    }
    if (this.selected === selectable) return;

    const previous = this.selected;
    this.selected = selectable;
    previous?.onDeselect();
    selectable?.onSelect();
  }

  private handlePress(pointerId: number, state: IPointerState): void {
    const track = this.track(pointerId);
    track.position = { x: state.downX, y: state.downY };
    track.pressPosition = { x: state.downX, y: state.downY };
    track.delta = { x: 0, y: 0 };

    const hit = this.raycast(track.position);
    const data = this.eventData(pointerId, track, state);
    this.updateHover(track, hit?.element ?? null, data);
    track.press = hit?.element ?? null;
    // 拖拽链只有左键与触摸参与（Unity 的 ScrollRect/Slider 在组件层
    // 检查 eventData.button，这里统一在派发层拦截）
    track.dragTarget = pointerId >= -1 ? this.findHandler(track.press, 'onBeginDrag') : null;
    track.dragging = false;

    if (track.dragTarget) {
      // Unity 在按下时就通知「可能开始拖拽」，用于 ScrollRect 等提前准备
      this.dispatch(track.dragTarget, 'onInitializePotentialDrag', data);
    }

    // 焦点只跟随左键与触摸（对齐 Unity：右/中键不改变选中）
    if (pointerId >= -1) {
      if (track.press) {
        this.dispatch(track.press, 'onPointerDown', data);
        // 按下即获得焦点（Unity StandaloneInputModule 行为）；点空白处清空
        this.setSelected(this.selectableFrom(track.press));
      } else {
        this.setSelected(null);
      }
    } else if (track.press) {
      this.dispatch(track.press, 'onPointerDown', data);
    }
  }

  private handleDragMove(pointerId: number, state: IPointerState): void {
    const track = this.track(pointerId);
    track.delta = { x: state.x - track.position.x, y: state.y - track.position.y };
    track.position = { x: state.x, y: state.y };
    const data = this.eventData(pointerId, track, state);

    if (track.dragTarget && !track.dragging) {
      const dx = track.position.x - track.pressPosition.x;
      const dy = track.position.y - track.pressPosition.y;
      if (dx * dx + dy * dy >= this.dragThreshold * this.dragThreshold) {
        track.dragging = true;
        this.dispatch(track.dragTarget, 'onBeginDrag', data);
      }
    }

    if (track.dragging && track.dragTarget) {
      // 拖动期间不派发 hover 流：避免 ScrollView 内的按钮被一路点亮
      this.dispatch(track.dragTarget, 'onDrag', data);
      return;
    }

    const hit = this.raycast(track.position);
    this.updateHover(track, hit?.element ?? null, data);
    if (track.hover) this.dispatch(track.hover, 'onPointerMove', data);
  }

  private handleRelease(pointerId: number, state: IPointerState): void {
    const track = this.track(pointerId);
    track.delta = { x: state.x - track.position.x, y: state.y - track.position.y };
    track.position = { x: state.x, y: state.y };

    const hit = this.raycast(track.position);
    const data = this.eventData(pointerId, track, state);

    if (track.dragging && track.dragTarget) {
      // 拖动结束且指针下方有接收者时先派发 onDrop（Unity ReleaseMouse 顺序）
      if (hit) this.dispatch(hit.element, 'onDrop', data);
      this.dispatch(track.dragTarget, 'onEndDrag', data);
    }

    this.updateHover(track, hit?.element ?? null, data);
    if (track.press) {
      this.dispatch(track.press, 'onPointerUp', data);
      // 拖动过的按下不视为点击
      if (hit && hit.element === track.press && !track.dragging) {
        this.dispatch(track.press, 'onPointerClick', data);
      }
    }

    // 触摸指：抬起后结束 hover 流；鼠标保留 hover
    if (pointerId >= 0) {
      this.updateHover(track, null, data);
      track.hover = null;
    }
    track.press = null;
    track.dragTarget = null;
    track.dragging = false;
  }

  private handleHoverMove(pointerId: number, state: IPointerState): void {
    const track = this.track(pointerId);
    if (track.position.x === state.x && track.position.y === state.y) return;

    track.delta = { x: state.x - track.position.x, y: state.y - track.position.y };
    track.position = { x: state.x, y: state.y };
    const data = this.eventData(pointerId, track, state);
    const hit = this.raycast(track.position);
    this.updateHover(track, hit?.element ?? null, data);
    if (track.hover) {
      this.dispatch(track.hover, 'onPointerMove', data);
    }
  }

  /** 鼠标滚轮：派发给悬停元素（Unity 同为 raycast 命中处） */
  private handleScroll(input: IInput): void {
    const wheel = input.mouse.wheel;
    if (!wheel) return;
    const track = this.pointers.get(-1);
    if (!track || !track.hover) return;

    const data: UGUIPointerEventData = {
      ...this.eventData(-1, track, input.getPointer(-1)),
      scrollDelta: { x: 0, y: wheel },
    };
    this.dispatch(track.hover, 'onScroll', data);
  }

  private track(pointerId: number): PointerTrack {
    let track = this.pointers.get(pointerId);
    if (!track) {
      track = {
        position: { x: 0, y: 0 },
        pressPosition: { x: 0, y: 0 },
        delta: { x: 0, y: 0 },
        hover: null,
        press: null,
        dragTarget: null,
        dragging: false,
      };
      this.pointers.set(pointerId, track);
    }
    return track;
  }

  private updateHover(track: PointerTrack, next: UGUIObject | null, data: UGUIPointerEventData): void {
    if (track.hover === next) return;
    if (track.hover) this.dispatch(track.hover, 'onPointerExit', data);
    track.hover = next;
    if (next) this.dispatch(next, 'onPointerEnter', data);
  }

  private eventData(pointerId: number, track: PointerTrack, state: IPointerState): UGUIPointerEventData {
    return {
      pointerId,
      // 鼠标键指针为负数 id（-1 左 / -2 右 / -3 中），反推回按钮号；触摸恒为左键
      button: pointerId <= -1 ? -1 - pointerId : 0,
      position: { ...track.position },
      pressPosition: { ...track.pressPosition },
      delta: { ...track.delta },
      scrollDelta: { x: 0, y: 0 },
      pressed: state.down,
      released: state.released,
    };
  }

  // ---------------------------------------------------------------- 焦点导航

  private handleNavigation(input: IInput): void {
    this.ensureSelectionValid();

    // Escape：取消（InputField 结束编辑等）
    if (this.selected && input.isKeyPressed(KeyCode.Escape)) {
      this.selected.onCancel();
    }

    const direction = this.pressedDirection(input);
    if (direction) {
      if (this.selected) {
        this.move(this.selected, direction);
      } else {
        // 无焦点时方向键选中第一个可交互项（Unity 键盘导航的起步行为）
        this.setSelected(this.collectSelectables()[0] ?? null);
      }
    }

    if (this.selected && (input.isKeyPressed(KeyCode.Enter) || input.isKeyPressed(KeyCode.Space))) {
      this.selected.onSubmit();
    }
  }

  /** 选中项被销毁/隐藏时自动失焦 */
  private ensureSelectionValid(): void {
    if (!this.selected) return;
    const element = this.selected.element;
    if (!element || element.isDestroyed || !element.activeInHierarchy) this.setSelected(null);
  }

  /** 方向键（含 WASD，同 Unity 默认 InputManager 的水平/垂直轴） */
  private pressedDirection(input: IInput): MoveDirection | null {
    if (input.isKeyPressed(KeyCode.ArrowUp) || input.isKeyPressed(KeyCode.KeyW)) return 'Up';
    if (input.isKeyPressed(KeyCode.ArrowDown) || input.isKeyPressed(KeyCode.KeyS)) return 'Down';
    if (input.isKeyPressed(KeyCode.ArrowLeft) || input.isKeyPressed(KeyCode.KeyA)) return 'Left';
    if (input.isKeyPressed(KeyCode.ArrowRight) || input.isKeyPressed(KeyCode.KeyD)) return 'Right';
    return null;
  }

  /** 按 Navigation 模式决定焦点去向；无目标时交给控件自己消费（Slider/Scrollbar 调值） */
  private move(current: Selectable, direction: MoveDirection): void {
    const target = this.navigationTarget(current, direction);
    if (target) {
      this.setSelected(target);
      return;
    }
    current.onMove(direction);
  }

  private navigationTarget(current: Selectable, direction: MoveDirection): Selectable | null {
    const navigation = current.navigation;
    if (navigation.mode === 'None') return null;
    if (navigation.mode === 'Explicit') return navigation.target(direction);

    const horizontal = direction === 'Left' || direction === 'Right';
    if (navigation.mode === 'Horizontal' && !horizontal) return null;
    if (navigation.mode === 'Vertical' && horizontal) return null;
    return this.findNearest(current, direction);
  }

  /**
   * Automatic 寻路：候选中心必须落在方向半平面内，
   * 以「主轴距离 + 2 × 垂直偏移」打分取最小（近似 Unity 的最近邻）。
   */
  private findNearest(current: Selectable, direction: MoveDirection): Selectable | null {
    const from = current.element?.transform.worldRect;
    if (!from) return null;
    const cx = from.x + from.width / 2;
    const cy = from.y + from.height / 2;
    const horizontal = direction === 'Left' || direction === 'Right';
    const sign = direction === 'Right' || direction === 'Down' ? 1 : -1;

    let best: Selectable | null = null;
    let bestScore = Infinity;
    for (const candidate of this.collectSelectables()) {
      if (candidate === current) continue;
      const rect = candidate.element!.transform.worldRect;
      const dx = rect.x + rect.width / 2 - cx;
      const dy = rect.y + rect.height / 2 - cy;
      const primary = (horizontal ? dx : dy) * sign;
      if (primary <= 0) continue;
      const secondary = Math.abs(horizontal ? dy : dx);
      const score = primary + secondary * 2;
      if (score < bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
    return best;
  }

  /** DFS 收集当前可交互的 Selectable（画布/子级顺序 = 渲染顺序） */
  private collectSelectables(): Selectable[] {
    const result: Selectable[] = [];
    const visit = (object: UGUIObject): void => {
      if (!object.activeInHierarchy) return;
      const selectable = object.getComponent(Selectable);
      if (selectable?.enabled && selectable.interactableInHierarchy) result.push(selectable);
      for (const child of object.children) visit(child);
    };
    for (const canvasObject of this.root.getCanvasObjects()) visit(canvasObject);
    return result;
  }

  /** 命中元素沿父链向上的第一个可交互 Selectable */
  private selectableFrom(element: UGUIObject | null): Selectable | null {
    let current = element;
    while (current) {
      const selectable = current.getComponent(Selectable);
      if (selectable?.enabled && selectable.interactableInHierarchy) return selectable;
      current = current.parent;
    }
    return null;
  }

  private raycast(point: UGUIVector2): UGUIRaycastResult | null {
    let best: UGUIRaycastResult | null = null;
    for (const canvasObject of this.root.getCanvasObjects()) {
      const raycaster = canvasObject.getComponent(GraphicRaycaster);
      if (!raycaster) continue;
      const hit = raycaster.raycast(point)[0];
      if (hit && (!best || hit.element.transform.renderOrder > best.element.transform.renderOrder)) {
        best = hit;
      }
    }
    return best;
  }

  /** 沿父链向上找第一个实现了该事件的元素（ExecuteEvents.GetEventHandler） */
  private findHandler(element: UGUIObject | null, event: UGUIPointerEventName): UGUIObject | null {
    let current = element;
    while (current) {
      if (current.activeInHierarchy) {
        for (const component of current.components) {
          if (component.enabled && hasPointerHandler(component, event)) return current;
        }
      }
      current = current.parent;
    }
    return null;
  }

  /** ExecuteEvents：沿父链向上找处理者，并执行该元素上所有匹配组件（ExecuteAll） */
  private dispatch(element: UGUIObject, event: UGUIPointerEventName, data: UGUIPointerEventData): boolean {
    const target = this.findHandler(element, event);
    if (!target) return false;
    let handled = false;
    for (const component of target.components) {
      if (!component.enabled) continue;
      if (!hasPointerHandler(component, event)) continue;
      (component as unknown as Record<string, (data: UGUIPointerEventData) => void>)[event](data);
      handled = true;
    }
    return handled;
  }
}
