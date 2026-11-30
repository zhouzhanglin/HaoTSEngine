import { describe, expect, it } from 'vitest';
import { ThreeScene } from '../src/scene';

describe('ThreeScene 环境贴图（IBL）', () => {
  it('没有 WebGLRenderer 时声明不支持，并如实返回 false', async () => {
    const scene = new ThreeScene();

    expect(scene.capabilities.environment).toBe(false);
    await expect(scene.setEnvironment('res://env/studio.hdr')).resolves.toBe(false);
  });

  it('清除环境贴图始终成功（不需要 renderer）', async () => {
    const scene = new ThreeScene();
    await expect(scene.setEnvironment(null)).resolves.toBe(true);
    expect(scene.root.environment).toBeNull();
  });

  it('默认 capability 表其余项不受影响', () => {
    const scene = new ThreeScene();
    expect(scene.capabilities).toMatchObject({
      customGeometry: true,
      textureRepeat: true,
      dynamicGeometry: true,
    });
  });
});
