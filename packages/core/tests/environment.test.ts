import { describe, expect, it } from 'vitest';
import { SceneBase } from '../src/index';

class BareScene extends SceneBase {}

describe('场景环境贴图默认实现', () => {
  it('后端没实现时返回 false，不抛错（游戏据此降级）', async () => {
    const scene = new BareScene();

    await expect(scene.setEnvironment('res://env/studio.hdr')).resolves.toBe(false);
    await expect(scene.setEnvironment(null)).resolves.toBe(false);
  });
});
