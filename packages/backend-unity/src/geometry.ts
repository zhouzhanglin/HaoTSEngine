/**
 * 自建几何的编组：把 `MeshDesc.customGeometry` 变成 C# 能直接吃的 base64 缓冲。
 *
 * 坐标系与 UV 语义约定：
 *   - Unity 侧 `SetTransform` 对位置做了 X 轴取反（右手系 → 左手系补偿），
 *     因此这里把顶点与法线的 x 取反，并把每个三角形的绕序反过来
 *     （镜像会翻转手性，不反绕序会看到内表面）。
 *   - **UV 保持原值透传（不做 `1 - u` 翻转）**：游戏自定义网格常指向固定图集子区域，
 *     顶点镜像后每个顶点的 UV 仍应采样原来的纹素位置，翻转 U 会采到图集里的其他部件。
 */
import type { CustomGeometry, ResolvedLineDesc } from '@haots/core';

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBase64(bytes: Uint8Array): string {
  let out = '';
  const length = bytes.length;
  for (let i = 0; i < length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < length ? bytes[i + 1] : 0;
    const b2 = i + 2 < length ? bytes[i + 2] : 0;
    out += BASE64_CHARS[b0 >> 2];
    out += BASE64_CHARS[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += i + 1 < length ? BASE64_CHARS[((b1 & 0x0f) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < length ? BASE64_CHARS[b2 & 0x3f] : '=';
  }
  return out;
}

export function encodeFloats(values: Float32Array | readonly number[]): string {
  if (values.length === 0) return '';
  const typed = values instanceof Float32Array ? values : new Float32Array(values);
  return encodeBase64(new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength));
}

export function encodeInt32(values: Int32Array | readonly number[]): string {
  if (values.length === 0) return '';
  const typed = values instanceof Int32Array ? values : new Int32Array(values);
  return encodeBase64(new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength));
}

function encodeUint32(values: Uint32Array): string {
  return encodeBase64(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
}

export interface EncodedGeometry {
  positions: string;
  normals: string;
  uvs: string;
  indices: string;
  /** 顶点色（RGB float，没有就是空串）；C# 侧据此开启 _HAOTS_VERTEX_COLOR 关键字 */
  colors: string;
  vertexCount: number;
}

/** 顶点/法线做 X 镜像（与 C# 侧的 SetTransform 一致） */
function mirrorVectors(source: Float32Array): Float32Array {
  const out = new Float32Array(source.length);
  for (let i = 0; i < source.length; i += 3) {
    out[i] = -source[i];
    out[i + 1] = source[i + 1];
    out[i + 2] = source[i + 2];
  }
  return out;
}

/**
 * 只更新逐帧变形的数据（拖尾 / 布料 / 粒子的顶点与法线）。
 * UV / 索引不重复编码；顶点色只有粒子这类需要逐帧改颜色的场景才传（空串表示不变）。
 */
export function encodeGeometryUpdate(geometry: CustomGeometry): {
  positions: string;
  normals: string;
  colors: string;
} {
  return {
    positions: encodeFloats(mirrorVectors(geometry.positions)),
    normals: encodeFloats(mirrorVectors(geometry.normals)),
    colors: geometry.colors && geometry.colors.length > 0 ? encodeFloats(geometry.colors) : '',
  };
}

/** 线段：顶点镜像（与其它几何一致），顶点色不参与镜像 */
export function encodeLines(desc: ResolvedLineDesc): {
  positions: string;
  colors: string;
  vertexCount: number;
} {
  const mirrored = mirrorVectors(desc.positions);
  return {
    positions: encodeFloats(mirrored),
    colors: desc.colors && desc.colors.length > 0 ? encodeFloats(desc.colors) : '',
    vertexCount: mirrored.length / 3,
  };
}

/**
 * 实例矩阵：列主序（three）→ 行主序（Unity `Matrix4x4` 构造参数）+ X 轴镜像。
 *
 * 镜像的数学与 `SetTransform` 一致：`M' = S · M · S`，`S = diag(-1, 1, 1)`，
 * 等价于「第 0 行取反、第 0 列取反」——(0,0) 元素被取反两次，实际不变。
 */
export function encodeInstanceMatrices(matrices: Float32Array): string {
  const count = Math.floor(matrices.length / 16);
  const out = new Float32Array(count * 16);

  for (let i = 0; i < count; i++) {
    const base = i * 16;
    for (let column = 0; column < 4; column++) {
      for (let row = 0; row < 4; row++) {
        const value = matrices[base + column * 4 + row];
        const negate = (row === 0) !== (column === 0);
        // 列主序 → 行主序：目标下标 = row * 4 + column
        out[base + row * 4 + column] = negate ? -value : value;
      }
    }
  }

  return encodeFloats(out);
}

/** 镜像 + 反绕序后编码成四段 base64（UV 原值透传，保证图集子区域采样一致） */
export function encodeCustomGeometry(geometry: CustomGeometry): EncodedGeometry {
  const { positions, normals, uvs, indices } = geometry;
  const meshVertexCount = positions.length / 3;

  const mirroredPositions = mirrorVectors(positions);
  const mirroredNormals = mirrorVectors(normals);

  // 镜像会翻转手性：交换每个三角形的后两个索引
  const flipped = new Uint32Array(indices.length);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    flipped[i] = indices[i];
    flipped[i + 1] = indices[i + 2];
    flipped[i + 2] = indices[i + 1];
  }

  return {
    positions: encodeFloats(mirroredPositions),
    normals: encodeFloats(mirroredNormals),
    uvs: encodeFloats(uvs),
    indices: encodeUint32(flipped),
    // 顶点色是线性 RGB，颜色通道不参与镜像，直接透传
    colors: geometry.colors ? encodeFloats(geometry.colors) : '',
    vertexCount: meshVertexCount,
  };
}
