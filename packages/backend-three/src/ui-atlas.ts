import * as THREE from 'three';
import { getThreePlatform } from './platform';

/** 图集里的一块区域（canvas 像素，y 向下） */
export interface AtlasSlot {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 归一化 UV 窗口（v0 为底、v1 为顶，对齐 CanvasTexture 默认 flipY） */
export interface UvWindow {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

/**
 * UI 动态图集：把文本光栅化结果与「纯色」占位块放进同一张纹理。
 *
 * 为什么需要它：文本若各自一张 canvas 纹理，每段文本就是一个独立材质，
 * 也就必然是一次独立 draw call —— demo 整页 114 段文本 ≈ 114 次提交，
 * 手机上单这一项就要十几毫秒。打进同一张图集后，文本与纯色图片
 * （UV 指向预留白块）共用一份材质，可以被 `rebuildBatches` 合批。
 *
 * 分配策略：按行（shelf）打包；容量用满返回 null，调用方回落到独立纹理。
 * 上传策略：同一帧内的多次绘制只标脏一次，帧末统一 `needsUpdate`。
 */
export class UiTextAtlas {
  readonly canvas: HTMLCanvasElement;
  readonly texture: THREE.CanvasTexture;
  /** 预留的白色块：纯色 Image 的 UV 指向它，从而与文本共用材质 */
  readonly whiteSlot: AtlasSlot;
  private readonly ctx: CanvasRenderingContext2D;
  private cursorX: number;
  private cursorY = 0;
  private rowHeight = 0;
  private dirty = true;

  constructor(readonly size = 2048) {
    this.canvas = getThreePlatform().createCanvas();
    this.canvas.width = size;
    this.canvas.height = size;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('[haots] UI 图集需要 2D canvas 上下文');
    this.ctx = ctx;

    // 白块放左上角（4×4，留出线性过滤的取样余量）
    this.whiteSlot = { x: 0, y: 0, width: 4, height: 4 };
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, this.whiteSlot.width, this.whiteSlot.height);
    this.cursorX = this.whiteSlot.width + 1;

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    // UI 是 1:1 像素映射，不要 mipmap（也避免图集重绘后 mip 链失配）
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
  }

  get context(): CanvasRenderingContext2D {
    return this.ctx;
  }

  /** 区域 → 归一化 UV 窗口 */
  windowOf(slot: AtlasSlot): UvWindow {
    const size = this.size;
    return {
      u0: slot.x / size,
      u1: (slot.x + slot.width) / size,
      v0: 1 - (slot.y + slot.height) / size,
      v1: 1 - slot.y / size,
    };
  }

  /** 按行打包分配；放不下返回 null（调用方用独立纹理兜底） */
  allocate(width: number, height: number): AtlasSlot | null {
    const gap = 1;
    if (width > this.size || height > this.size) return null;
    if (this.cursorX + width + gap > this.size) {
      this.cursorY += this.rowHeight + gap;
      this.cursorX = 0;
      this.rowHeight = 0;
    }
    if (this.cursorY + height + gap > this.size) return null;

    const slot = { x: this.cursorX, y: this.cursorY, width, height };
    this.cursorX += width + gap;
    this.rowHeight = Math.max(this.rowHeight, height);
    return slot;
  }

  /**
   * 把一张图片（sprite 源图）画进图集并返回区域；放不下返回 null。
   *
   * 只接受同源图片：跨域图片会污染 canvas，导致整张图集上传时抛
   * SecurityError，调用方需自行判断来源后再调用。
   */
  drawImage(image: CanvasImageSource, width: number, height: number): AtlasSlot | null {
    const slot = this.allocate(width, height);
    if (!slot) return null;
    try {
      this.ctx.drawImage(image, slot.x, slot.y, width, height);
    } catch {
      return null;
    }
    this.markDirty();
    return slot;
  }

  /** 标记内容变化（帧末统一上传） */
  markDirty(): void {
    this.dirty = true;
  }

  commit(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
    this.canvas.width = 1;
    this.canvas.height = 1;
  }
}
