/**
 * 图集打包：把某个目录下的碎图拼成 PNG，并生成「res:// 路径 → 图集区域」的映射表。
 *
 * 配置来自 assets/manifest.json：
 *   atlas: { maxSize, padding, powerOfTwo, groups: [{ dir, name }] }
 *   单个资产可用 `"atlasExclude": true` 退出图集（照常单独导出）。
 *
 * 单页上限 maxSize（默认 2048）：一页装不下时自动续页，
 * 页名是「目录名-1、目录名-2…」；只有一页时保持目录名本身。
 *
 * 打包算法是最朴素的 shelf packing：按高度降序、逐行摆放，放满一页就换下一页。
 * UI 碎图尺寸都小，简单算法足够；复杂场景再换 skyline 也不影响外部契约。
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { decodePng, encodePng } from './png.mjs';

const nextPow2 = (value) => {
  let size = 1;
  while (size < value) size <<= 1;
  return size;
};

const roundSlice = (value) => Math.round(Number(value) || 0);

function sliceOf(asset) {
  const raw = asset?.notes?.nineSlice;
  if (!raw) return null;
  return {
    left: roundSlice(raw.left),
    top: roundSlice(raw.top),
    right: roundSlice(raw.right),
    bottom: roundSlice(raw.bottom),
  };
}

/**
 * 在一页里按行摆放：放满一页就停，返回本页已放的项、本页内容高度、放不下的剩余项。
 * 单张超过 maxSize 的图在收集阶段已被过滤掉，所以这里不会出现死循环。
 */
function packRows(items, width, padding, maxSize) {
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  const placed = [];
  let index = 0;

  for (; index < items.length; index++) {
    const item = items[index];
    const { width: w, height: h } = item.image;
    if (x + w > width) {
      x = 0;
      y += rowHeight + padding;
      rowHeight = 0;
    }
    if (y + h > maxSize) break;
    placed.push({ ...item, x, y });
    x += w + padding;
    rowHeight = Math.max(rowHeight, h);
  }

  return { placed, height: y + rowHeight, rest: items.slice(index) };
}

/** 一页装不下就继续开新页，直到所有图都安排上 */
function packPages(items, width, padding, maxSize) {
  const pages = [];
  let rest = items;
  while (rest.length > 0) {
    const { placed, height, rest: remaining } = packRows(rest, width, padding, maxSize);
    if (placed.length === 0) break;
    pages.push({ placed, height });
    rest = remaining;
  }
  return { pages, rest };
}

/**
 * @param manifest assets/manifest.json
 * @param assetsRoot assets/ 绝对路径
 * @returns {{ config: object, images: Map<string, Buffer>, packedSources: Set<string>, warnings: string[] }}
 */
export async function buildAtlases(manifest, assetsRoot) {
  const options = manifest?.atlas ?? {};
  const groups = Array.isArray(options.groups) ? options.groups : [];
  const maxSize = Number(options.maxSize) || 2048;
  // 默认 3px：双线性采样下 2px 仍可能把相邻碎图的颜色带进来，
  // 九宫格边缘和圆角会出现细暗边，3px 是稳妥值
  const padding = Math.max(0, Number(options.padding ?? 3));
  const powerOfTwo = options.powerOfTwo !== false;

  const assets = manifest?.assets ?? [];
  const warnings = [];
  const atlases = [];
  const images = new Map();
  const packedSources = new Set();

  for (const group of groups) {
    const dir = String(group?.dir ?? '').replace(/^\/+|\/+$/g, '');
    if (!dir) {
      warnings.push('atlas.groups 里有一条没有 dir，已跳过');
      continue;
    }
    const name = String(group.name || dir.replace(/\//g, '-'));
    const members = assets.filter(
      (asset) =>
        typeof asset.source === 'string' &&
        (asset.source === dir || asset.source.startsWith(`${dir}/`)) &&
        asset.atlasExclude !== true &&
        !/\.(json|txt|xml)$/i.test(asset.source),
    );
    if (members.length === 0) {
      warnings.push(`图集 ${name}：目录 ${dir}/ 下没有可打包的图片`);
      continue;
    }

    const items = [];
    for (const asset of members) {
      const file = path.join(assetsRoot, asset.source);
      try {
        const image = decodePng(await readFile(file));
        if (image.width > maxSize || image.height > maxSize) {
          warnings.push(`图集 ${name}：${asset.source} 超过 ${maxSize}px，保持单独导出`);
          continue;
        }
        items.push({ asset, image });
      } catch (error) {
        warnings.push(`图集 ${name}：${asset.source} 无法解码（${error.message}），保持单独导出`);
      }
    }
    if (items.length === 0) {
      warnings.push(`图集 ${name}：没有可用的 PNG，已跳过`);
      continue;
    }

    // 高的先放，行高更整齐
    const sorted = [...items].sort(
      (a, b) => b.image.height - a.image.height || b.image.width - a.image.width,
    );

    // 按「目标页数」估算每页宽度：装得下就是接近正方形的一页，
    // 装不下时按面积估算页数，避免一开始把宽度算得太小导致切成很多页。
    const totalArea = items.reduce(
      (sum, item) => sum + (item.image.width + padding) * (item.image.height + padding),
      0,
    );
    const estimatedPages = Math.max(1, Math.ceil(totalArea / (maxSize * maxSize)));
    const targetWidth = Math.sqrt(totalArea / estimatedPages);
    const width = Math.min(maxSize, Math.max(64, nextPow2(Math.ceil(targetWidth))));

    const { pages, rest } = packPages(sorted, width, padding, maxSize);
    if (rest.length > 0) {
      warnings.push(`图集 ${name}：还有 ${rest.length} 张放不进 ${maxSize}×${maxSize}，保持单独导出`);
    }

    // 只有一页时不加后缀；分页时按「目录名-1、目录名-2 …」编号，和文件夹名保持关联
    const multiple = pages.length > 1;
    pages.forEach((page, index) => {
      const pageName = multiple ? `${name}-${index + 1}` : name;
      const height = powerOfTwo
        ? Math.min(maxSize, nextPow2(page.height))
        : page.height;
      const data = new Uint8Array(width * height * 4);

      // 用数组而不是字典：Unity 的 JsonUtility 不支持 Dictionary，
      // 两端都按 path 建索引即可。
      const sprites = [];
      for (const placed of page.placed) {
        const { image, x, y } = placed;
        const rowBytes = image.width * 4;
        for (let row = 0; row < image.height; row++) {
          const from = row * rowBytes;
          const to = ((y + row) * width + x) * 4;
          data.set(image.data.subarray(from, from + rowBytes), to);
        }
        packedSources.add(placed.asset.source);

        const slice = sliceOf(placed.asset);
        sprites.push({
          path: placed.asset.path,
          x: placed.x,
          y: placed.y,
          width: placed.image.width,
          height: placed.image.height,
          sliced: slice !== null,
          slice: slice ?? { left: 0, top: 0, right: 0, bottom: 0 },
        });
      }

      images.set(pageName, encodePng({ width, height, data }));
      atlases.push({
        name: pageName,
        dir,
        page: index + 1,
        pages: pages.length,
        image: `atlas/${pageName}.png`,
        width,
        height,
        sprites,
      });
    });
  }

  return {
    config: {
      version: 1,
      generatedFrom: 'assets/manifest.json',
      atlases,
    },
    images,
    packedSources,
    warnings,
  };
}
