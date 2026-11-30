import { describe, expect, it } from 'vitest';
import {
  Ease,
  Tween,
  TweenSystem,
  Transform,
  evaluateEase,
  lerpValue,
  resolveEase,
  type EaseName,
} from '../src/index';

describe('缓动曲线', () => {
  const names = Object.keys(Ease) as EaseName[];

  it('DOTween 的 30 条曲线 + Linear 全部存在', () => {
    expect(names).toHaveLength(31);
    expect(names).toContain('InSine');
    expect(names).toContain('InOutBounce');
  });

  it('所有曲线端点都是 0 和 1', () => {
    for (const name of names) {
      expect(evaluateEase(name, 0), name).toBeCloseTo(0, 6);
      expect(evaluateEase(name, 1), name).toBeCloseTo(1, 6);
    }
  });

  it('图片里的 easeInSine 写法也能解析', () => {
    expect(resolveEase('easeInSine')(0.5)).toBeCloseTo(evaluateEase('InSine', 0.5));
    expect(resolveEase('EASEINOUTQUAD')(0.3)).toBeCloseTo(evaluateEase('InOutQuad', 0.3));
  });

  it('Back 有过冲，InOutSine 在中点对称', () => {
    expect(evaluateEase('OutBack', 0.7)).toBeGreaterThan(1);
    expect(evaluateEase('InBack', 0.5)).toBeLessThan(0);
    expect(evaluateEase('InOutSine', 0.5)).toBeCloseTo(0.5, 6);
  });

  it('Back 的 overshoot 参数生效', () => {
    expect(evaluateEase('InBack', 0.5, { overshoot: 3 })).toBeCloseTo(-0.25, 6);
  });

  it('Elastic 的 period 参数生效', () => {
    const slow = evaluateEase('OutElastic', 0.4, { period: 0.6 });
    const fast = evaluateEase('OutElastic', 0.4, { period: 0.2 });
    expect(slow).not.toBeCloseTo(fast, 3);
  });
});

describe('属性补间', () => {
  it('按 dt 推进并在终点精确落值', () => {
    const state = { x: 0 };
    const system = new TweenSystem();
    const tween = system.to(state, { x: 10 }, 1, { ease: 'Linear' });

    system.update(0.5);
    expect(state.x).toBeCloseTo(5, 6);
    expect(tween.isComplete).toBe(false);

    system.update(0.5);
    expect(state.x).toBe(10);
    expect(tween.isComplete).toBe(true);
    expect(system.count).toBe(0);
  });

  it('delay 期间的 dt 会被正确消耗', () => {
    const state = { x: 0 };
    const system = new TweenSystem();
    system.to(state, { x: 10 }, 1, { delay: 0.5, ease: 'Linear' });

    system.update(0.25);
    expect(state.x).toBe(0);
    system.update(0.5);
    expect(state.x).toBeCloseTo(2.5, 6);
  });

  it('yoyo 两圈后回到起点', () => {
    const state = { x: 0 };
    const system = new TweenSystem();
    system.to(state, { x: 10 }, 1, { ease: 'Linear', loops: 2, loopType: 'yoyo' });

    system.update(1);
    expect(state.x).toBeCloseTo(10, 6);
    system.update(0.5);
    expect(state.x).toBeCloseTo(5, 6);
    system.update(0.5);
    expect(state.x).toBe(0);
  });

  it('incremental 相对补间每圈累加', () => {
    const state = { x: 0 };
    const system = new TweenSystem();
    system.to(state, { x: 1 }, 1, {
      ease: 'Linear',
      relative: true,
      loops: 2,
      loopType: 'incremental',
    });

    system.update(1);
    expect(state.x).toBeCloseTo(1, 6);
    system.update(1);
    expect(state.x).toBeCloseTo(2, 6);
  });

  it('pause / complete / kill', () => {
    const state = { x: 0 };
    const system = new TweenSystem();
    const tween = system.to(state, { x: 10 }, 1, { ease: 'Linear' });

    tween.pause();
    system.update(0.5);
    expect(state.x).toBe(0);

    tween.play();
    tween.complete();
    expect(state.x).toBe(10);
    expect(tween.isComplete).toBe(true);

    const another = system.to(state, { x: 0 }, 1, { ease: 'Linear' });
    another.kill();
    system.update(0.5);
    expect(another.isKilled).toBe(true);
    expect(state.x).toBe(10);
  });

  it('颜色在 sRGB 空间插值', () => {
    expect(lerpValue('#000000', '#ffffff', 0.5)).toBe('#808080');
  });
});

describe('时间线', () => {
  it('append 串行、join 并行、interval 与 callback 生效', () => {
    const state = { x: 0, y: 0 };
    const system = new TweenSystem();
    let callbackCount = 0;

    const sequence = system.sequence({ ease: 'Linear' });
    sequence.append(system.to(state, { x: 10 }, 1, { ease: 'Linear' }));
    sequence.join(system.to(state, { y: 10 }, 1, { ease: 'Linear' }));
    sequence.appendInterval(0.5);
    sequence.appendCallback(() => {
      callbackCount++;
    });
    sequence.append(system.to(state, { x: 0 }, 1, { ease: 'Linear' }));

    // system.to 创建的补间被序列接管，驱动器里只剩序列本身
    expect(system.count).toBe(1);
    expect(sequence.totalDuration).toBeCloseTo(2.5, 6);

    system.update(1);
    expect(state.x).toBeCloseTo(10, 6);
    expect(state.y).toBeCloseTo(10, 6);

    system.update(0.25);
    expect(callbackCount).toBe(0);

    system.update(0.25);
    expect(callbackCount).toBe(1);
    expect(state.x).toBeCloseTo(10, 6);

    system.update(0.5);
    expect(state.x).toBeCloseTo(5, 6);

    system.update(0.5);
    expect(state.x).toBe(0);
    expect(sequence.isComplete).toBe(true);
  });

  it('序列循环时会重置子补间', () => {
    const state = { x: 0 };
    const system = new TweenSystem();
    const sequence = system.sequence({ ease: 'Linear', loops: 2 });
    sequence.append(system.to(state, { x: 1 }, 1, { ease: 'Linear' }));

    system.update(0.75);
    expect(state.x).toBeCloseTo(0.75, 6);

    // 第一圈结束的瞬间进入循环边界，子补间被重置回起点
    system.update(0.5);
    expect(state.x).toBeCloseTo(0.25, 6);

    system.update(0.75);
    expect(state.x).toBe(1);
    expect(sequence.isComplete).toBe(true);
  });
});

describe('游戏对象快捷方法', () => {
  it('doMove 写入 Transform 的本地坐标', () => {
    const transform = new Transform();
    const system = new TweenSystem();
    system.doMove(transform, { x: 4, y: 0, z: 0 }, 1, { ease: 'Linear' });

    system.update(0.25);
    expect(transform.position.x).toBeCloseTo(1, 6);
    system.update(0.75);
    expect(transform.position.x).toBeCloseTo(4, 6);
  });

  it('doJump 走抛物线并在终点落地', () => {
    const transform = new Transform();
    const system = new TweenSystem();
    system.doJump(transform, { x: 4, y: 0, z: 0 }, 2, 1, 1, { ease: 'Linear' });

    system.update(0.5);
    expect(transform.position.x).toBeCloseTo(2, 6);
    expect(transform.position.y).toBeCloseTo(2, 6);

    system.update(0.5);
    expect(transform.position.x).toBeCloseTo(4, 6);
    expect(transform.position.y).toBeCloseTo(0, 6);
  });

  it('doJump 的 numJumps 控制跳跃次数', () => {
    const transform = new Transform();
    const system = new TweenSystem();
    system.doLocalJump(transform, { x: 4, y: 0, z: 0 }, 2, 2, 1, { ease: 'Linear' });

    system.update(0.5);
    expect(transform.position.x).toBeCloseTo(2, 6);
    expect(transform.position.y).toBeCloseTo(0, 6);

    system.update(0.25);
    expect(transform.position.y).toBeCloseTo(2, 6);
  });

  it('doJump 按世界坐标换算到父节点本地坐标', () => {
    const parent = new Transform();
    parent.position.set(10, 0, 0);
    const child = new Transform();
    child.setParent(parent);

    const system = new TweenSystem();
    system.doJump(child, { x: 12, y: 0, z: 0 }, 1, 1, 1, { ease: 'Linear' });

    system.update(0.5);
    expect(child.position.x).toBeCloseTo(1, 6);
    expect(child.position.y).toBeCloseTo(1, 6);

    system.update(0.5);
    expect(child.position.x).toBeCloseTo(2, 6);
    expect(child.position.y).toBeCloseTo(0, 6);
  });

  it('doShakePosition 相同种子在两套系统里逐帧一致，并回到原位', () => {
    const a = new Transform();
    const b = new Transform();
    const systemA = new TweenSystem();
    const systemB = new TweenSystem();

    systemA.doShakePosition(a, 1, 0.5, { seed: 7, vibrato: 10 });
    systemB.doShakePosition(b, 1, 0.5, { seed: 7, vibrato: 10 });

    for (let i = 0; i < 5; i++) {
      systemA.update(0.1);
      systemB.update(0.1);
      expect(a.position.x).toBeCloseTo(b.position.x, 10);
      expect(a.position.y).toBeCloseTo(b.position.y, 10);
      expect(Math.abs(a.position.x)).toBeLessThanOrEqual(0.5);
    }

    systemA.update(0.5);
    expect(a.position.x).toBeCloseTo(0, 6);
    expect(a.position.y).toBeCloseTo(0, 6);
  });

  it('kill 按 Transform 终止，且不会再写入数值', () => {
    const transform = new Transform();
    const system = new TweenSystem();
    system.doMove(transform, { x: 5, y: 0, z: 0 }, 1, { ease: 'Linear' });

    expect(system.kill(transform)).toBe(1);
    system.update(0.5);
    expect(transform.position.x).toBe(0);
    expect(system.count).toBe(0);
  });

  it('doRotate 以度为单位并保持起点', () => {
    const transform = new Transform();
    const system = new TweenSystem();
    system.doRotate(transform, { x: 0, y: 90, z: 0 }, 1, { ease: 'Linear' });

    system.update(0.5);
    expect(transform.rotation.w).toBeCloseTo(Math.cos(Math.PI / 8), 5);
    expect(transform.rotation.y).toBeCloseTo(Math.sin(Math.PI / 8), 5);
  });
});

describe('UI 样式补间', () => {
  it('fade / move 写入动态样式函数，静态样式保持不变', () => {
    const system = new TweenSystem();
    const hero = system.ui({ position: 'absolute' }, { opacity: 0 });

    expect(hero.style().opacity).toBe(0);
    expect(hero.style().position).toBe('absolute');

    hero.fade(1, 1, { ease: 'Linear' });
    system.update(0.5);
    expect(hero.style().opacity).toBeCloseTo(0.5, 6);

    hero.moveTo(100, 50, 1, { ease: 'Linear' });
    system.update(0.5);
    expect(hero.style().translate).toEqual([50, 25]);
  });

  it('相对位移 moveBy 以当前值为起点', () => {
    const system = new TweenSystem();
    const hero = system.ui({}, { translateX: 10 });
    hero.moveBy(20, -10, 1, { ease: 'Linear' });

    system.update(1);
    expect(hero.style().translate).toEqual([30, -10]);
  });

  it('颜色补间从透明过渡到目标色', () => {
    const system = new TweenSystem();
    const hero = system.ui({}, { backgroundColor: '#000000' });
    hero.colorTo('#ffffff', 1, { ease: 'Linear' });

    system.update(0.5);
    expect(hero.style().backgroundColor).toBe('#808080');
    system.update(0.5);
    expect(hero.style().backgroundColor).toBe('#ffffff');
  });

  it('scale 与 rotate 输出到 UIStyle', () => {
    const system = new TweenSystem();
    const hero = system.ui({}, { scaleX: 1, scaleY: 1, rotate: 0 });
    hero.scaleTo([2, 3], 1, { ease: 'Linear' });
    hero.rotateTo(180, 1, { ease: 'Linear' });

    system.update(0.5);
    expect(hero.style().scale).toEqual([1.5, 2]);
    expect(hero.style().rotate).toBe(90);
  });
});

describe('补间组合', () => {
  it('Tween.to 可直接被序列接管而不重复推进', () => {
    const state = { x: 0 };
    const system = new TweenSystem();
    const child = Tween.to(state, { x: 10 }, 1, { ease: 'Linear' });
    const sequence = system.sequence({ ease: 'Linear' });
    sequence.append(child);

    system.update(0.5);
    expect(state.x).toBeCloseTo(5, 6);
    expect(system.count).toBe(1);
  });
});
