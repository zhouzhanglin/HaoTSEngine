import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '../src/storage';
import {
  Component,
  EngineBase,
  InputState,
  NullAudio,
  NullPhysicsWorld,
  NullUIRenderer,
  SceneBase,
  UIRoot,
  Vec3,
  type EngineTime,
  type IAssetManager,
  type IEntity,
  type IUIRenderer,
} from '../src/index';

class TestScene extends SceneBase {
  created: string[] = [];
  destroyed: string[] = [];

  protected override handleEntityCreated(entity: IEntity): void {
    this.created.push(entity.name);
  }

  protected override handleEntityDestroyed(entity: IEntity): void {
    this.destroyed.push(entity.name);
  }
}

class Counter extends Component {
  updates = 0;
  lateUpdates = 0;
  attachCount = 0;
  detachCount = 0;

  override onAttach(): void {
    this.attachCount++;
  }
  override onDetach(): void {
    this.detachCount++;
  }
  override onUpdate(_time: EngineTime): void {
    this.updates++;
  }
  override onLateUpdate(_time: EngineTime): void {
    this.lateUpdates++;
  }
}

/** 记录调用的 UI 渲染器：用来断言「卸载场景不会清掉 UI」 */
class RecordingRenderer implements IUIRenderer {
  clearCalls = 0;
  created = 0;

  createNode(): void {
    this.created++;
  }
  setStyle(): void {}
  setText(): void {}
  setImage(): void {}
  setVisible(): void {}
  setHandler(): void {}
  removeNode(): void {}
  clear(): void {
    this.clearCalls++;
    this.created = 0;
  }
  dispose(): void {}
}

const emptyAssets = {} as IAssetManager;

describe('SceneBase / Entity', () => {
  it('创建实体时触发后端钩子并可通过名称查找', () => {
    const scene = new TestScene();
    const a = scene.createEntity('Alice');
    scene.createEntity('Bob');

    expect(scene.entities).toHaveLength(2);
    expect(scene.find('Alice')).toBe(a);
    expect(scene.find('Nobody')).toBeNull();
    expect(scene.created).toEqual(['Alice', 'Bob']);
    expect(a.transform.position.toJSON()).toEqual([0, 0, 0]);
  });

  it('组件的挂载、更新与移除', () => {
    const scene = new TestScene();
    const entity = scene.createEntity('E');
    const counter = entity.addComponent(new Counter());

    expect(counter.entity).toBe(entity);
    expect(counter.attachCount).toBe(1);

    entity.update({ dt: 1 / 60, elapsed: 0.016, frame: 0 });
    entity.lateUpdate({ dt: 1 / 60, elapsed: 0.016, frame: 0 });
    expect(counter.updates).toBe(1);
    expect(counter.lateUpdates).toBe(1);

    counter.enabled = false;
    entity.update({ dt: 1 / 60, elapsed: 0.032, frame: 1 });
    expect(counter.updates).toBe(1);

    entity.removeComponent(counter);
    expect(counter.detachCount).toBe(1);
    expect(counter.entity).toBeNull();
    expect(entity.getComponent(Counter)).toBeNull();
  });

  it('销毁实体后从场景移除', () => {
    const scene = new TestScene();
    const entity = scene.createEntity('Doomed');
    entity.destroy();

    expect(scene.entities).toHaveLength(0);
    expect(scene.destroyed).toEqual(['Doomed']);
    expect(scene.getEntity(entity.id)).toBeNull();
  });

  it('Transform 支持父子关系与朝向计算', () => {
    const scene = new TestScene();
    const parent = scene.createEntity('Parent');
    const child = scene.createEntity('Child');
    parent.transform.setPosition(10, 0, 0);
    child.transform.setParent(parent.transform);

    expect(child.transform.parent).toBe(parent.transform);
    expect(parent.transform.children).toHaveLength(1);
    expect(child.transform.getWorldPosition().x).toBeCloseTo(10, 6);

    child.transform.setPosition(0, 0, 0).lookAt(new Vec3(0, 0, -5));
    const forward = child.transform.getForward();
    expect(forward.z).toBeCloseTo(-1, 6);
  });
});

describe('场景作用域（SceneScope）', () => {
  it('dispose 回收作用域内的实体与子树，作用域外的实体不受影响', () => {
    const scene = new TestScene();
    const outside = scene.createEntity('Outside');

    const scope = scene.createScope('cave');
    const root = scope.createEntity('CaveRoot');
    const rock = scene.createEntity('Rock');
    rock.transform.setParent(root.transform);
    const deeper = scene.createEntity('RockCore');
    deeper.transform.setParent(rock.transform);
    scope.adopt(scene.createEntity('Lamp'));

    expect(scope.created).toBe(1);
    expect(scope.alive).toBe(2); // 自己创建的 CaveRoot + 收养的 Lamp
    expect(scene.entities).toHaveLength(5);

    scope.dispose();

    expect(scene.entities).toEqual([outside]);
    expect(scene.find('Rock')).toBeNull();
    expect(scene.find('RockCore')).toBeNull();
    expect(scope.disposed).toBe(true);
    expect(scope.alive).toBe(0);
  });

  it('重复 dispose 安全，dispose 后再创建会抛错', () => {
    const scene = new TestScene();
    const scope = scene.createScope('temp');
    scope.createEntity('A');

    scope.dispose();
    expect(() => scope.dispose()).not.toThrow();
    expect(() => scope.createEntity('B')).toThrow(/已销毁/);
  });

  it('卸载场景作用域不会影响已经挂载的 UI', () => {
    const scene = new TestScene();
    const renderer = new RecordingRenderer();
    const ui = new UIRoot(renderer);
    ui.mount({ type: 'panel', children: [{ type: 'text', text: 'HUD' }] });

    const clearsBefore = renderer.clearCalls;

    const scope = scene.createScope('cave');
    scope.createEntity('CaveRoot');
    scope.dispose();

    expect(scene.entities).toHaveLength(0);
    expect(ui.current).not.toBeNull();
    expect(renderer.clearCalls).toBe(clearsBefore);
  });

  it('销毁父实体时级联子实体（entity.destroy 本身不级联）', () => {
    const scene = new TestScene();
    const parent = scene.createEntity('Parent');
    const child = scene.createEntity('Child');
    child.transform.setParent(parent.transform);

    child.destroy();
    expect(scene.entities).toEqual([parent]);

    const other = scene.createEntity('Other');
    other.transform.setParent(parent.transform);
    scene.destroyEntity(parent);

    expect(scene.entities).toHaveLength(0);
    expect(scene.find('Other')).toBeNull();
  });
});

describe('EngineBase 帧调度', () => {
  it('按固定顺序执行：逻辑 -> lateUpdate -> 渲染', async () => {
    const order: string[] = [];
    const scene = new TestScene();
    const ui = new UIRoot(new NullUIRenderer());

    let uiUpdates = 0;
    ui.update = () => {
      uiUpdates++;
    };

    const engine = new EngineBase({
      scene,
      input: new InputState(),
      assets: emptyAssets,
      physics: new NullPhysicsWorld(),
      audio: new NullAudio(),
      ui,
      storage: new MemoryStorage(),
      onFrame: () => order.push('render'),
    });

    await engine.boot();

    const entity = scene.createEntity('E');
    entity.addComponent(
      new (class extends Component {
        override onUpdate(): void {
          order.push('component');
        }
        override onLateUpdate(): void {
          order.push('componentLate');
        }
      })(),
    );

    engine.onUpdate(() => order.push('engineUpdate'));
    engine.onLateUpdate(() => order.push('engineLate'));

    engine.tick(1 / 60);

    expect(order).toEqual([
      'engineUpdate',
      'component',
      'engineLate',
      'componentLate',
      'render',
    ]);
    expect(uiUpdates).toBe(1);
    expect(engine.time.frame).toBe(1);
  });

  it('对异常大的 dt 做上限保护', async () => {
    const engine = new EngineBase({
      scene: new TestScene(),
      input: new InputState(),
      assets: emptyAssets,
      physics: new NullPhysicsWorld(),
      audio: new NullAudio(),
      ui: new UIRoot(new NullUIRenderer()),
      storage: new MemoryStorage(),
    });
    await engine.boot();

    engine.tick(5);
    expect(engine.time.dt).toBeCloseTo(0.1, 6);

    engine.tick(-1);
    expect(engine.time.dt).toBe(0);
  });
});
