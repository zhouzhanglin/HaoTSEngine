/**
 * 从 assets/manifest.json 的 notes.nineSlice 生成运行时切片表。
 *
 * 编辑器只负责「记」，这里负责「导出」——产物 assets/slices.json 由 npm run assets
 * 同步到各游戏的 public/assets/ 与两个 Unity 工程的 Resources/haots/，
 * Web（border-image）和 Unity（-unity-slice-*）各自在 setImage 时按 res:// 路径查表。
 *
 * 单位是统一的 px：编辑器允许填 %，导出阶段读原图宽高换算成 px，
 * 这样两端运行时都不需要知道图片尺寸，也不用处理百分比语义差异。
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const KEYS = ['left', 'top', 'right', 'bottom'];

/** 读常见图片格式的原始像素尺寸，用于把 % 切片换算成 px */
export async function imageSize(file) {
  let buf;
  try {
    buf = await readFile(file);
  } catch {
    return null;
  }

  // PNG: 8 字节签名 + IHDR 里的宽高（big endian）
  if (buf.length >= 24 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }

  // JPEG: 扫 SOF 段
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      const length = buf.readUInt16BE(i + 2);
      if (length < 2) break;
      i += 2 + length;
    }
  }

  return null;
}

// Unity 的 -unity-slice-* 是 StyleInt，只接受整数像素；这里统一取整，保证两端渲染一致
const roundSlice = (value) => Math.round(value);

/**
 * @param manifest assets/manifest.json 解析后的对象
 * @param assetsRoot assets/ 绝对路径（% 换算时要读原图）
 * @returns {{ version: number, generatedFrom: string, slices: Array, warnings: string[] }}
 */
export async function buildSlices(manifest, assetsRoot) {
  const slices = [];
  const warnings = [];

  for (const asset of manifest?.assets ?? []) {
    const raw = asset?.notes?.nineSlice;
    if (!raw) continue;

    const values = {};
    let valid = true;
    for (const key of KEYS) {
      const value = Number(raw[key] ?? 0);
      if (!Number.isFinite(value) || value < 0) {
        warnings.push(`assets/${asset.source}: nineSlice.${key} 不是非负数字，已跳过九宫格`);
        valid = false;
        break;
      }
      values[key] = value;
    }
    if (!valid) continue;

    if (raw.unit === '%') {
      const size = await imageSize(path.join(assetsRoot, asset.source));
      if (!size || !size.width || !size.height) {
        warnings.push(`assets/${asset.source}: % 切片需要读原图尺寸（仅支持 PNG/JPEG），已跳过九宫格`);
        continue;
      }
      values.left = values.left / 100 * size.width;
      values.right = values.right / 100 * size.width;
      values.top = values.top / 100 * size.height;
      values.bottom = values.bottom / 100 * size.height;
    } else if (raw.unit !== undefined && raw.unit !== 'px') {
      warnings.push(`assets/${asset.source}: 未知的 nineSlice.unit「${raw.unit}」，已跳过九宫格`);
      continue;
    }

    slices.push({
      path: asset.path,
      left: roundSlice(values.left),
      top: roundSlice(values.top),
      right: roundSlice(values.right),
      bottom: roundSlice(values.bottom),
    });
  }

  return {
    version: 1,
    generatedFrom: 'assets/manifest.json',
    slices,
    warnings,
  };
}
