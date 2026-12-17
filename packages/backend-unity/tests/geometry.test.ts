import { describe, expect, it } from 'vitest';
import type { CustomGeometry, ResolvedLineDesc } from '@haots/core';
import { encodeCustomGeometry, encodeInstanceMatrices, encodeLines } from '../src/geometry';

function decodeFloats(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

describe('encodeInstanceMatrices', () => {
  it('列主序 → 行主序，并把平移的 X 取反（镜像）', () => {
    // 列主序：单位旋转 + 平移 (1, 2, 3)
    const columnMajor = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      1, 2, 3, 1,
    ]);

    const decoded = decodeFloats(encodeInstanceMatrices(columnMajor));

    // 行主序：m03 是第一行第四列 → 镜像后 x = -1
    // 归一化 -0（0 乘 -1 会得到 -0，toEqual 会把它和 +0 当成不同值）
    const normalized = Array.from(decoded).map((value) => (value === 0 ? 0 : value));
    expect(normalized).toEqual([
      1, 0, 0, -1,
      0, 1, 0, 2,
      0, 0, 1, 3,
      0, 0, 0, 1,
    ]);
  });

  it('缩放矩阵的 X 分量保持不变（第 0 行第 0 列被取反两次）', () => {
    const columnMajor = new Float32Array([
      2, 0, 0, 0,
      0, 3, 0, 0,
      0, 0, 4, 0,
      0, 0, 0, 1,
    ]);

    const decoded = decodeFloats(encodeInstanceMatrices(columnMajor));
    expect(decoded[0]).toBeCloseTo(2, 6);
    expect(decoded[5]).toBeCloseTo(3, 6);
    expect(decoded[10]).toBeCloseTo(4, 6);
  });

  it('多个实例按 16 个 float 一组处理', () => {
    const matrices = new Float32Array(32);
    matrices[12] = 5; // 实例 0 的平移 x
    matrices[16 + 12] = 7; // 实例 1 的平移 x
    matrices[0] = 1;
    matrices[5] = 1;
    matrices[10] = 1;
    matrices[15] = 1;
    matrices[16] = 1;
    matrices[16 + 5] = 1;
    matrices[16 + 10] = 1;
    matrices[16 + 15] = 1;

    const decoded = decodeFloats(encodeInstanceMatrices(matrices));

    expect(decoded[3]).toBeCloseTo(-5, 6);
    expect(decoded[16 + 3]).toBeCloseTo(-7, 6);
  });
});

describe('encodeLines', () => {
  it('顶点做 X 镜像，顶点色原样透传', () => {
    const desc: ResolvedLineDesc = {
      positions: new Float32Array([1, 2, 3, -4, 5, 6]),
      colors: new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6]),
      topology: 'segments',
      color: 0xffffff,
      opacity: 1,
    };

    const encoded = encodeLines(desc);

    expect(encoded.vertexCount).toBe(2);
    expect(Array.from(decodeFloats(encoded.positions))).toEqual([-1, 2, 3, 4, 5, 6]);

    const colors = decodeFloats(encoded.colors);
    [0.1, 0.2, 0.3, 0.4, 0.5, 0.6].forEach((value, index) => {
      expect(colors[index]).toBeCloseTo(value, 5);
    });
  });

  it('没有顶点色时返回空串（C# 侧填白）', () => {
    const encoded = encodeLines({
      positions: new Float32Array([0, 0, 0, 1, 1, 1]),
      topology: 'strip',
      color: 0xff0000,
      opacity: 1,
    });

    expect(encoded.colors).toBe('');
    expect(encoded.vertexCount).toBe(2);
  });
});

describe('encodeCustomGeometry', () => {
  it('镜像顶点/法线 X 并翻转三角形绕序，同时保持 UV 原值不翻转（图集子区域不串图）', () => {
    const geom: CustomGeometry = {
      positions: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
      normals: new Float32Array([1, 0, 0, 0, 1, 0, -1, 0, 0]),
      uvs: new Float32Array([0.1, 0.2, 0.3, 0.4, 0.25, 0.8]),
      indices: new Uint32Array([0, 1, 2]),
    };

    const encoded = encodeCustomGeometry(geom);
    expect(Array.from(decodeFloats(encoded.positions))).toEqual([-1, 2, 3, -4, 5, 6, -7, 8, 9]);
    expect(Array.from(decodeFloats(encoded.normals)).map((v) => (v === 0 ? 0 : v))).toEqual([
      -1, 0, 0, 0, 1, 0, 1, 0, 0,
    ]);

    const uvs = decodeFloats(encoded.uvs);
    [0.1, 0.2, 0.3, 0.4, 0.25, 0.8].forEach((expected, idx) => {
      expect(uvs[idx]).toBeCloseTo(expected, 5);
    });

    const binary = atob(encoded.indices);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    expect(Array.from(new Uint32Array(bytes.buffer))).toEqual([0, 2, 1]);
  });
});
