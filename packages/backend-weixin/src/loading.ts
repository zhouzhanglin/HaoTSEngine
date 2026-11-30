import * as THREE from 'three';
import { cancelFrame, requestFrame } from './timing';
import { getWx } from './wx';

/**
 * 启动 loading 屏：**一张底图 + 一个进度条**，不渲染任何文字。
 *
 * 为什么不用 `wx.showLoading`：系统弹层放不了自己的底图与进度条。
 * 为什么不做文字：底图 + 进度条就够了，文字要光栅化一张图集纹理（还要挑字体），
 * 启动阶段完全没必要 —— 这也让 loading 屏不依赖项目字体 / `wx.loadFont`。
 *
 * 生命周期：
 * ```
 * createWeixinEngine()    → 立刻显示（进度 0：进度条走「不确定」的滑动动画）
 * boot()                  → 代码包之后的分包 / 引擎进度 0→60%：进度条变成确定态
 * bootGame() 的首场景段     → 60→100%（微信 TS 无法观测 Native 主包下载进度）
 * 首场景就绪 / finishLoading() → 移除
 * ```
 */
export interface WeixinLoadingOptions {
  /**
   * 底图：相对小游戏根目录的路径（如 `loading.png`）/ `res://` / https / data URI。
   *
   * **必须放在主包内**：loading 显示时 `assets` 分包还没下载完，指向 `res://` 的图会读不到。
   * 推荐把 `loading.png` 直接放在 `weixin/` 根目录（构建不会删它）。
   */
  image?: string;
  /** 底图填充方式，默认 `cover`（铺满、允许裁切）；`contain` 完整显示 */
  imageFit?: 'cover' | 'contain';
  /** 底图没加载出来时的背景色，默认 0x000000 */
  background?: number;
  /** 进度条已完成部分，默认 0x4a9eff */
  barColor?: number;
  /** 进度条轨道，默认 0x2f3542 */
  trackColor?: number;
  /** 进度条宽度占屏宽比例，默认 0.5 */
  barWidthRatio?: number;
  /** 进度条高度（CSS 像素），默认 6 */
  barHeight?: number;
  /** 进度条距屏幕垂直中心的偏移（-1 顶部 / 1 底部），默认 0.75（靠下） */
  barOffset?: number;
  /** 最短显示时长（毫秒），默认 800：加载太快也留一会儿，避免闪一下就没了 */
  minDurationMs?: number;
  /** 淡出时长（毫秒），默认 300；填 0 = 直接移除 */
  fadeMs?: number;
}

type Viewport = () => { width: number; height: number };

/** 不确定态：滑块的宽度占进度条的比例 */
const INDETERMINATE_CHUNK = 0.28;
/** 不确定态滑块扫过一趟的时长（毫秒） */
const INDETERMINATE_PERIOD = 1200;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export class WeixinLoadingScreen {
  readonly scene = new THREE.Scene();
  /** 归一化坐标：屏幕宽/高都映射到 -1..1 */
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);

  private readonly planeGeometry = new THREE.PlaneGeometry(1, 1);
  private readonly trackMaterial: THREE.MeshBasicMaterial;
  private readonly barMaterial: THREE.MeshBasicMaterial;
  private readonly backgroundMaterial: THREE.MeshBasicMaterial;

  private readonly background: THREE.Mesh;
  private readonly track: THREE.Mesh;
  private readonly bar: THREE.Mesh;

  private backgroundTexture: THREE.Texture | null = null;
  private backgroundAspect = 0;

  private progress = 0;
  private readonly startedAt = nowMs();
  /** 创建时刻：最短显示时长从这里算 */
  private readonly shownAt = this.startedAt;
  private lastFrameAt = 0;
  private rafId = 0;
  private pumping = false;
  private disposed = false;
  private dismissed = false;
  private fading = false;
  private fadeStartedAt = 0;
  private alpha = 1;
  /** 是否仍在画面上（淡出结束才变 false） */
  active = true;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly getViewport: Viewport,
    private readonly options: WeixinLoadingOptions = {},
  ) {
    this.trackMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color().setHex(options.trackColor ?? 0x2f3542),
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    this.barMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color().setHex(options.barColor ?? 0x4a9eff),
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    this.backgroundMaterial = new THREE.MeshBasicMaterial({
      depthTest: false,
      depthWrite: false,
      transparent: true,
      // 底图没到之前整块隐藏，露出清屏色
      visible: false,
    });

    this.background = new THREE.Mesh(this.planeGeometry, this.backgroundMaterial);
    this.track = new THREE.Mesh(this.planeGeometry, this.trackMaterial);
    this.bar = new THREE.Mesh(this.planeGeometry, this.barMaterial);
    this.background.renderOrder = 0;
    this.track.renderOrder = 1;
    this.bar.renderOrder = 2;

    this.scene.add(this.background, this.track, this.bar);

    this.loadBackground();
    this.layout();
  }

  /** 更新进度（0~1）；<= 0 时进度条走不确定态动画 */
  setProgress(value: number): void {
    if (this.disposed) return;
    const next = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
    if (next === this.progress) return;
    this.progress = next;
    this.layout();
    if (this.pumping) this.render();
  }

  /** 开始自绘帧循环（引擎主循环启动前用它把 loading 顶住） */
  start(): void {
    if (this.disposed || this.pumping) return;
    this.pumping = true;
    const loop = (): void => {
      if (!this.pumping || this.disposed) return;
      this.render();
      this.rafId = requestFrame(loop);
    };
    this.render();
    this.rafId = requestAnimationFrame(loop);
  }

  /** 引擎主循环接手时停掉自绘循环 */
  stopPump(): void {
    this.pumping = false;
    cancelFrame(this.rafId);
    this.rafId = 0;
  }

  /**
   * 请求关闭：先满足最短显示时长，再淡出。
   *
   * 为什么要有最短时长：引擎初始化常常只要几十毫秒，直接关会「闪一下就没了」，
   * 玩家反而以为卡了一下。默认留 800ms，可从 `config.json` 的 `loading.minDurationMs` 调。
   */
  dismiss(): void {
    if (this.disposed || this.dismissed) return;
    this.dismissed = true;
    const minDuration = this.options.minDurationMs ?? 800;
    const wait = Math.max(0, minDuration - (nowMs() - this.shownAt));
    if (wait > 0) {
      setTimeout(() => this.beginFade(), wait);
      return;
    }
    this.beginFade();
  }

  /** 独立渲染（启动阶段：引擎主循环还没起，画面只有 loading） */
  render(): void {
    if (this.disposed || !this.active) return;
    this.lastFrameAt = nowMs();
    this.updateFade();
    if (!this.active) return;
    this.updateBar();
    this.renderer.setClearColor(this.options.background ?? 0x000000, 1);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * 叠加渲染（**盖在游戏画面之上**）。
   *
   * 引擎主循环里先渲游戏、再渲 loading：不清颜色缓冲（否则把游戏擦了），
   * 只清深度 + 关掉 autoClear，材质都是 `depthTest: false`，按 renderOrder 盖上去。
   */
  renderOverlay(): void {
    if (this.disposed || !this.active) return;
    this.lastFrameAt = nowMs();
    this.updateFade();
    if (!this.active) return;
    this.updateBar();

    const autoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.clearDepth();
    this.renderer.render(this.scene, this.camera);
    this.renderer.autoClear = autoClear;
  }

  /** 淡出开始 */
  private beginFade(): void {
    if (this.disposed || this.fading) return;
    this.fading = true;
    this.fadeStartedAt = nowMs();
  }

  /** 每帧推进淡出；淡完直接释放 */
  private updateFade(): void {
    if (!this.fading) return;
    const duration = Math.max(0, this.options.fadeMs ?? 300);
    const progress = duration <= 0 ? 1 : Math.min(1, (nowMs() - this.fadeStartedAt) / duration);
    this.alpha = 1 - progress;
    this.applyAlpha();
    if (progress >= 1) this.done();
  }

  private applyAlpha(): void {
    const alpha = Math.max(0, Math.min(1, this.alpha));
    this.backgroundMaterial.opacity = alpha;
    this.trackMaterial.opacity = alpha;
    this.barMaterial.opacity = alpha;
  }

  /** 结束 loading：停止渲染并释放 GL 资源（可重复调用） */
  done(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.alpha = 0;
    this.applyAlpha();
    this.stopPump();
    this.scene.remove(this.background, this.track, this.bar);
    this.planeGeometry.dispose();
    this.trackMaterial.dispose();
    this.barMaterial.dispose();
    this.backgroundMaterial.dispose();
    this.backgroundTexture?.dispose();
    this.backgroundTexture = null;
  }

  /**
   * 底图：直接 `wx.createImage()`，**不走平台 `loadImage`** ——
   * 后者要等资产分包下载完，而 loading 本身就在等这一步。
   */
  private loadBackground(): void {
    const source = this.options.image;
    if (!source) return;

    const image = getWx().createImage();
    image.onload = () => {
      if (this.disposed) return;
      const texture = new THREE.Texture(image as unknown as HTMLImageElement);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.needsUpdate = true;

      this.backgroundTexture?.dispose();
      this.backgroundTexture = texture;
      this.backgroundAspect = image.width / Math.max(1, image.height);
      this.backgroundMaterial.map = texture;
      this.backgroundMaterial.visible = true;
      this.backgroundMaterial.needsUpdate = true;
      this.layout();
    };
    image.onerror = () => {
      console.warn(
        `[HaoTSGame] loading 底图加载失败：${source}（底图要放主包，例如 weixin/loading.png）`,
      );
    };
    image.src = source.replace(/^res:\/\//, '');
  }

  /** 依当前视口 / 进度排布底图与进度条（归一化坐标，中心为 0） */
  private layout(): void {
    if (this.disposed) return;
    const { width, height } = this.getViewport();
    const safeWidth = Math.max(1, width);
    const safeHeight = Math.max(1, height);
    const viewportAspect = safeWidth / safeHeight;

    // 底图：cover / contain
    if (this.backgroundAspect > 0) {
      const fit = this.options.imageFit ?? 'cover';
      const imageWider = this.backgroundAspect >= viewportAspect;
      let scaleX: number;
      let scaleY: number;
      if (fit === 'cover') {
        scaleY = imageWider ? 2 : 2 * (viewportAspect / this.backgroundAspect);
        scaleX = imageWider ? 2 * (this.backgroundAspect / viewportAspect) : 2;
      } else {
        scaleY = imageWider ? 2 * (this.backgroundAspect / viewportAspect) : 2;
        scaleX = imageWider ? 2 : 2 * (viewportAspect / this.backgroundAspect);
      }
      this.background.scale.set(scaleX, scaleY, 1);
      this.background.position.set(0, 0, 0);
    }

    const barWidthPx = safeWidth * (this.options.barWidthRatio ?? 0.5);
    const barHeightPx = Math.max(2, this.options.barHeight ?? 6);
    const barY = -(this.options.barOffset ?? 0.75);

    this.track.scale.set(barWidthPx * (2 / safeWidth), barHeightPx * (2 / safeHeight), 1);
    this.track.position.set(0, barY, 0);
    this.barY = barY;
    this.barTrackWidth = barWidthPx * (2 / safeWidth);
    this.barTrackHeight = barHeightPx * (2 / safeHeight);
  }

  private barY = 0;
  private barTrackWidth = 0;
  private barTrackHeight = 0;

  /** 确定态：左端固定按进度填充；不确定态（progress 仍为 0）：滑块来回扫 */
  private updateBar(): void {
    if (this.disposed) return;
    const { barTrackWidth: trackWidth, barTrackHeight: trackHeight } = this;
    if (trackWidth <= 0) return;

    if (this.progress > 0) {
      const filled = this.progress;
      this.bar.scale.set(Math.max(0.0001, trackWidth * filled), trackHeight, 1);
      this.bar.position.set(-trackWidth / 2 + (trackWidth * filled) / 2, this.barY, 0);
      return;
    }

    // 还在等第一批字节：给一段滑动提示，避免「卡在 0%」的错觉
    const elapsed = this.lastFrameAt - this.startedAt;
    const phase = ((elapsed % INDETERMINATE_PERIOD) / INDETERMINATE_PERIOD) * 2 - 1; // -1..1
    const chunkWidth = trackWidth * INDETERMINATE_CHUNK;
    const travel = trackWidth - chunkWidth;
    const center = phase * (travel / 2);
    this.bar.scale.set(Math.max(0.0001, chunkWidth), trackHeight, 1);
    this.bar.position.set(center, this.barY, 0);
  }
}
