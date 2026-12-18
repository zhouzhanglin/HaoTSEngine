import * as THREE from 'three';
import {
  Animation,
  Camera,
  DEFAULT_CULLING_MASK,
  Hao2dAnimation,
  Light,
  LineSet,
  MeshRenderer,
  PARTICLE_STRIDE,
  ParticleSystem,
  SHADOW_DISTANCE,
  SHADOW_MAP_SIZE,
  SceneBase,
  Vec3,
  advanceClipTime,
  approachWeight,
  eventsCrossed,
  type AnimationClipEvent,
  type CameraRenderTexture,
  type CustomGeometry,
  type Entity,
  type EnvironmentOptions,
  type IComponent,
  type ResolvedLineDesc,
  type MeshDesc,
  type SceneCapabilities,
} from '@haots/core';
import { trackRenderAsset } from './asset-readiness';
import { createHao2dView, type Hao2dHandle } from './hao2d';
import { configureAstcGltfLoader, loadGltfLoader } from './gltf';
import { createTextureFromUrl, getThreePlatform, loadTextureFromUrl } from './platform';
import { resolveAssetUrl } from './remote';

/** Hao2D 视图状态：异步加载完成前 view 为空，期间的命令会在加载后补发 */
interface Hao2dState {
  handle: Hao2dHandle | null;
  loading: Promise<void> | null;
  /** 已应用到的组件版本号 */
  version: number;
  /** 事件订阅的退订函数（销毁时执行） */
  unsubscribes: Array<() => void>;
}

interface MeshState {
  mesh: THREE.Mesh;
  primitive: string;
  sizeKey: string;
  /** 材质重建签名（unlit / blending / texture） */
  materialSignature: string;
  version: number;
  /** 动态几何版本号：只重传顶点/法线（拖尾、布料） */
  geometryVersion: number;
  /** 可见性版本号：setVisible 之后需要同步到 Object3D */
  visibleVersion: number;
  /** 已应用的渲染层级（desc.layer ?? 0） */
  layer: number;
  /** 自建几何的数组引用：就地更新时用它判断是不是同一份数据 */
  customGeometry?: CustomGeometry;
  /** 是否是 InstancedMesh：实例数变化只能重建对象，不能就地改 */
  instanced: boolean;
}

/** 线段状态：拓扑变化要换类（Line / LineSegments），所以整体重建 */
interface LineState {
  object: THREE.Line | THREE.LineSegments;
  version: number;
}

/** 粒子状态：buffer 由 core 原地写，这里只标记 needsUpdate 与绘制数量 */
interface ParticleState {
  points: THREE.Points;
  material: THREE.ShaderMaterial;
  interleaved: THREE.InterleavedBuffer;
  geometry: THREE.BufferGeometry;
  version: number;
  descVersion: number;
}

/** 单层播放状态：时间与权重都由我们推进，mixer 只负责把当前姿态刷到骨架上 */
interface LayerState {
  clip: string;
  action: THREE.AnimationAction;
  duration: number;
  /** 当前权重（逐帧逼近 `target`） */
  weight: number;
  target: number;
  speed: number;
  loop: boolean;
  time: number;
  events: readonly AnimationClipEvent[];
  removing: boolean;
}

interface AnimationState {
  mixer: THREE.AnimationMixer;
  layers: LayerState[];
  /** 结构签名（片段 / 循环 / 速度），变化时才重建 action */
  structureKey: string;
  /** Animation 组件的版本号 */
  version: number;
  playing: boolean;
  fade: number;
}

interface CameraState {
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  version: number;
  /** 离屏渲染目标（RawImage 以 rt://<实体 id> 引用其 texture）；null = 直接渲到屏幕 */
  renderTarget: THREE.WebGLRenderTarget | null;
  /** RT 尺寸签名（'w×h'），变化时重建 RenderTarget */
  rtKey: string;
  /** 本相机专属背景色（RT 渲染时用）；null = 全局背景色 */
  clearColor: number | null;
  /** 剔除掩码：与 Object3D.layers 同步 */
  cullingMask: number;
}

/** 每帧同步用的 transform 快照长度：pos(3) + quat(4) + scale(3) */
const TRANSFORM_STRIDE = 10;

// ---- 阴影盒计算用的临时量（每帧复用，避免 GC 抖动） ----
const _shadowLightPos = new THREE.Vector3();
const _shadowTargetPos = new THREE.Vector3();
const _shadowAxisX = new THREE.Vector3();
const _shadowAxisY = new THREE.Vector3();
const _shadowAxisZ = new THREE.Vector3();
const _shadowWorldUp = new THREE.Vector3(0, 1, 0);
/** 视锥台 8 个角点（相机近面 4 个 + 覆盖距离处 4 个） */
const _shadowCorners = Array.from({ length: 8 }, () => new THREE.Vector3());

/**
 * SceneBase 的 Three.js 实现。
 *
 * 只做两件事：
 * 1. 把实体/组件的变化映射成 Object3D / Mesh / Light / Camera
 * 2. 每帧比较 transform 快照，有变化才写入 three（避免无谓的对象操作）
 */
export class ThreeScene extends SceneBase {
  readonly root = new THREE.Scene();

  /**
   * three 端支持自建顶点缓冲，因此合批几何可以走 MeshDesc.customGeometry。
   * `environment` 取决于构造时是否带 WebGLRenderer（PMREM 预卷积需要真实 GL 上下文）。
   */
  readonly capabilities: SceneCapabilities;

  private readonly objects = new Map<number, THREE.Object3D>();
  private readonly objectByTransform = new WeakMap<object, THREE.Object3D>();
  private readonly meshes = new Map<number, MeshState>();
  /** 线段（LineSet）状态 */
  private readonly lines = new Map<number, LineState>();
  /** 粒子（ParticleSystem）状态 */
  private readonly particles = new Map<number, ParticleState>();
  /** 实体的动画状态（模型加载完成后才有） */
  private readonly animations = new Map<number, AnimationState>();
  /** Hao2D（2D 骨骼动画）视图状态 */
  private readonly hao2dViews = new Map<number, Hao2dState>();
  /** 模型路径 → 动画片段（同一模型被多个实体复用时只解析一次） */
  private readonly modelClips = new Map<string, THREE.AnimationClip[]>();
  /** 贴图缓存（实例级，避免跨引擎/跨 WebGLContext 泄露，支持切场景卸载与销毁清理） */
  private readonly textureCache = new Map<string, THREE.Texture>();
  /** 平铺克隆缓存：同一路径 + 同一平铺次数只克隆一份，四个贴图槽共用 */
  private readonly repeatTextureCache = new Map<string, THREE.Texture>();
  private readonly cameras = new Map<number, CameraState>();
  private readonly cameraOrder: number[] = [];
  /** 需要每帧重算阴影盒的平行光（castShadow 的 directional） */
  private readonly shadowLights = new Set<THREE.DirectionalLight>();
  private readonly signatures = new Map<number, Float32Array>();
  private aspect = 1;
  private fallbackCamera: THREE.PerspectiveCamera | null = null;
  private clearColor = 0x0b0d12;

  /** 环境贴图的 PMREM 渲染目标：换图时必须显式 dispose，否则显存一路涨 */
  private environmentTarget: THREE.WebGLRenderTarget | null = null;

  constructor(private readonly renderer?: THREE.WebGLRenderer) {
    super();
    this.root.name = 'HaoTSScene';
    this.capabilities = {
      customGeometry: true,
      textureRepeat: true,
      dynamicGeometry: true,
      environment: renderer !== undefined,
    };
  }

  /**
   * 设置环境贴图（IBL）。
   *
   * three 的 `scene.environment` 要求纹理是**预卷积**过的，直接把等距柱状 HDR 丢进去
   * 会让粗糙表面出现明显接缝，所以这里统一走 `PMREMGenerator`（与 three 官方示例一致）。
   */
  override async setEnvironment(path: string | null, options: EnvironmentOptions = {}): Promise<boolean> {
    // 清除不需要 renderer：没有 GL 上下文时也应该能安全地回到“无环境贴图”状态
    if (!path) {
      this.disposeEnvironment();
      return true;
    }

    if (!this.renderer) return false;

    try {
      const equirectangular = await loadEquirectangular(path);
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const target = pmrem.fromEquirectangular(equirectangular);
      pmrem.dispose();
      equirectangular.dispose();

      this.disposeEnvironment();
      this.environmentTarget = target;
      this.root.environment = target.texture;
      this.root.environmentIntensity = Math.max(0, options.intensity ?? 1);
      return true;
    } catch (error) {
      console.warn(`[HaoTSGame] 环境贴图加载失败: ${path}`, error);
      return false;
    }
  }

  /** 释放环境贴图（换图 / 销毁引擎时调用） */
  disposeEnvironment(): void {
    this.root.environment = null;
    this.environmentTarget?.dispose();
    this.environmentTarget = null;
  }

  /**
   * 卸载当前场景中不再被任何活跃材质/粒子引用且非「不卸载（persistent）」的贴图缓存
   * （含基础贴图 textureCache 与平铺克隆贴图 repeatTextureCache）。
   */
  unloadUnusedTextures(isPersistent: (resPath: string) => boolean): {
    unloaded: string[];
    keptPersistent: string[];
    keptInUse: string[];
  } {
    const unloaded: string[] = [];
    const keptPersistent: string[] = [];
    const keptInUse: string[] = [];

    const activeTextures = new Set<THREE.Texture>();
    const collectMaterialTextures = (material: THREE.Material | THREE.Material[] | null | undefined): void => {
      if (!material) return;
      if (Array.isArray(material)) {
        for (const m of material) collectMaterialTextures(m);
        return;
      }
      const m = material as THREE.MeshStandardMaterial & THREE.ShaderMaterial;
      if (m.map) activeTextures.add(m.map);
      if (m.normalMap) activeTextures.add(m.normalMap);
      if (m.aoMap) activeTextures.add(m.aoMap);
      if (m.roughnessMap) activeTextures.add(m.roughnessMap);
      if (m.metalnessMap) activeTextures.add(m.metalnessMap);
      if (m.emissiveMap) activeTextures.add(m.emissiveMap);
      if (m.alphaMap) activeTextures.add(m.alphaMap);
      if (m.uniforms) {
        for (const u of Object.values(m.uniforms)) {
          if (u?.value instanceof THREE.Texture) activeTextures.add(u.value);
        }
      }
    };

    this.root.traverse((obj) => {
      const renderable = obj as THREE.Mesh | THREE.Points | THREE.Sprite | THREE.Line;
      if (renderable.material) collectMaterialTextures(renderable.material);
    });
    for (const state of this.particles.values()) {
      collectMaterialTextures(state.material);
    }

    const activeBasePaths = new Set<string>();
    for (const [key, tex] of [...this.repeatTextureCache.entries()]) {
      const sep = key.lastIndexOf('|');
      const basePath = sep >= 0 ? key.slice(0, sep) : key;
      const resPath = normalizeSceneResPath(basePath);
      if (activeTextures.has(tex)) {
        activeBasePaths.add(basePath);
        continue;
      }
      if (isPersistent(resPath)) continue;
      tex.dispose();
      this.repeatTextureCache.delete(key);
    }

    for (const [path, tex] of [...this.textureCache.entries()]) {
      const resPath = normalizeSceneResPath(path);
      if (isPersistent(resPath)) {
        keptPersistent.push(resPath);
        continue;
      }
      if (activeTextures.has(tex) || activeBasePaths.has(path)) {
        keptInUse.push(resPath);
        continue;
      }
      tex.dispose();
      this.textureCache.delete(path);
      unloaded.push(resPath);
    }

    return { unloaded, keptPersistent, keptInUse };
  }

  /** 彻底销毁场景及其持有的全部 GPU 资源（引擎退出时调用） */
  dispose(): void {
    this.disposeEnvironment();
    for (const id of [...this.cameras.keys()]) {
      this.disposeRenderTexture(id);
    }
    this.cameras.clear();
    this.cameraOrder.length = 0;

    for (const anim of this.animations.values()) {
      anim.mixer.stopAllAction();
      anim.mixer.uncacheRoot(anim.mixer.getRoot());
    }
    this.animations.clear();

    for (const id of [...this.hao2dViews.keys()]) {
      this.destroyHao2d(id);
    }

    disposeObject3D(this.root);
    this.root.clear();

    for (const tex of this.repeatTextureCache.values()) tex.dispose();
    this.repeatTextureCache.clear();
    for (const tex of this.textureCache.values()) tex.dispose();
    this.textureCache.clear();

    this.objects.clear();
    this.meshes.clear();
    this.lines.clear();
    this.particles.clear();
    this.modelClips.clear();
    this.shadowLights.clear();
    this.signatures.clear();
  }

  get activeCamera(): THREE.Camera {
    for (const id of this.cameraOrder) {
      const state = this.cameras.get(id);
      // 离屏相机（renderTexture）只喂 RenderTexture，不占用主画面
      if (state && !state.renderTarget) return state.camera;
    }
    if (!this.fallbackCamera) {
      this.fallbackCamera = new THREE.PerspectiveCamera(60, this.aspect, 0.1, 1000);
      this.fallbackCamera.position.set(0, 0, 5);
    }
    return this.fallbackCamera;
  }

  get background(): number {
    return this.clearColor;
  }

  setAspect(aspect: number): void {
    if (!Number.isFinite(aspect) || aspect <= 0) return;
    this.aspect = aspect;
    for (const state of this.cameras.values()) {
      // RT 相机：aspect 由 RenderTexture 尺寸决定，不跟屏幕走
      if (state.renderTarget) continue;
      if (state.camera instanceof THREE.PerspectiveCamera) {
        state.camera.aspect = aspect;
      }
      state.camera.updateProjectionMatrix();
    }
    if (this.fallbackCamera) {
      this.fallbackCamera.aspect = aspect;
      this.fallbackCamera.updateProjectionMatrix();
    }
  }

  /**
   * 取相机的离屏渲染目标（RawImage 的 `rt://<实体 id>` 纹理源）。
   * 相机没有 renderTexture 描述时返回 null。
   */
  getRenderTexture(entityId: number): THREE.WebGLRenderTarget | null {
    return this.cameras.get(entityId)?.renderTarget ?? null;
  }

  /**
   * 渲染所有带 RenderTexture 的相机（实体须 active）。
   *
   * 在主画面渲染前调用：RT 内容是 linear（three 渲到 RT 时不做 tone mapping、
   * 不做 sRGB 编码），由引用它的 RawImage 在 UI pass（渲到 canvas）补上
   * tone mapping 与输出编码——观感与直接渲到屏幕一致。
   */
  renderRenderTextureCameras(): void {
    const renderer = this.renderer;
    if (!renderer) return;

    let rendered = false;
    const previousClearColor = new THREE.Color();
    renderer.getClearColor(previousClearColor);

    for (const id of this.cameraOrder) {
      const state = this.cameras.get(id);
      if (!state?.renderTarget) continue;
      const entity = this.getEntity(id);
      if (!entity || !entity.active) continue;

      rendered = true;
      renderer.setClearColor(state.clearColor ?? this.clearColor, 1);
      renderer.setRenderTarget(state.renderTarget);
      renderer.render(this.root, state.camera);
    }

    if (rendered) {
      renderer.setRenderTarget(null);
      renderer.setClearColor(previousClearColor, 1);
    }
  }

  /** 释放（并移除索引）某个实体的离屏渲染目标 */
  private disposeRenderTexture(entityId: number): void {
    const state = this.cameras.get(entityId);
    state?.renderTarget?.dispose();
    if (state) state.renderTarget = null;
  }

  // ---- 后端钩子 ----

  protected override handleEntityCreated(entity: Entity): void {
    const object = new THREE.Object3D();
    object.name = entity.name;
    object.userData.entityId = entity.id;
    this.root.add(object);
    this.objects.set(entity.id, object);
    this.objectByTransform.set(entity.transform, object);
    this.signatures.set(entity.id, this.readTransform(entity, new Float32Array(TRANSFORM_STRIDE)));
  }

  protected override handleEntityDestroyed(entity: Entity): void {
    const object = this.objects.get(entity.id);
    if (object) {
      object.removeFromParent();
      // 阴影盒列表里存的是 light 引用：实体销毁后必须一并摘掉，否则每帧还在算死对象
      for (const child of object.children) {
        if (child instanceof THREE.DirectionalLight) this.shadowLights.delete(child);
      }
      disposeObject3D(object);
      this.objects.delete(entity.id);
    }
    this.meshes.delete(entity.id);
    this.lines.delete(entity.id);
    this.particles.delete(entity.id);

    const animation = this.animations.get(entity.id);
    if (animation) {
      animation.mixer.stopAllAction();
      // 断开 mixer 对骨架根节点的引用，否则 Object3D 会被 mixer 一直持有
      animation.mixer.uncacheRoot(animation.mixer.getRoot());
      this.animations.delete(entity.id);
    }

    this.destroyHao2d(entity.id);

    this.disposeRenderTexture(entity.id);
    this.cameras.delete(entity.id);
    this.signatures.delete(entity.id);
    const orderIndex = this.cameraOrder.indexOf(entity.id);
    if (orderIndex >= 0) this.cameraOrder.splice(orderIndex, 1);
  }

  protected override handleComponentAdded(entity: Entity, component: IComponent): void {
    const object = this.objects.get(entity.id);
    if (!object) return;

    if (component instanceof Hao2dAnimation) {
      this.attachHao2d(entity, object, component);
      return;
    }

    if (component instanceof MeshRenderer) {
      this.attachMesh(entity, object, component);
      return;
    }

    if (component instanceof ParticleSystem) {
      this.attachParticles(entity, object, component);
      return;
    }

    if (component instanceof LineSet) {
      this.attachLine(entity, object, component);
      return;
    }

    if (component instanceof Camera) {
      const desc = component.desc;
      const camera = desc.orthographic
        ? new THREE.OrthographicCamera(-this.aspect, this.aspect, 1, -1, desc.near, desc.far)
        : new THREE.PerspectiveCamera(desc.fov, this.aspect, desc.near, desc.far);
      camera.userData.priority = desc.priority ?? 0;

      // 剔除掩码：缺省 = 除模型预览层外的全部层（预览模型天然不会漏进主画面）
      const cullingMask = desc.cullingMask ?? DEFAULT_CULLING_MASK;
      camera.layers.mask = cullingMask;

      // 离屏渲染目标：aspect 跟 RT 尺寸走，不跟屏幕走（setAspect 也会跳过它）
      const rtSize = desc.renderTexture;
      const renderTarget = rtSize ? createRenderTexture(rtSize, this.renderer) : null;
      if (renderTarget && rtSize && camera instanceof THREE.PerspectiveCamera) {
        camera.aspect = rtSize.width / Math.max(1, rtSize.height);
      }
      camera.updateProjectionMatrix();

      // 关键：相机必须挂到实体节点下，才能随实体 transform 一起同步
      object.add(camera);

      this.cameras.set(entity.id, {
        camera,
        version: component.version,
        renderTarget,
        rtKey: rtKeyOf(desc.renderTexture),
        clearColor: desc.clearColor ?? null,
        cullingMask,
      });
      this.cameraOrder.push(entity.id);
      this.cameraOrder.sort((a, b) => {
        const pa = this.cameras.get(a)?.camera.userData.priority ?? 0;
        const pb = this.cameras.get(b)?.camera.userData.priority ?? 0;
        return pa - pb;
      });
      if (desc.clearColor !== undefined) this.clearColor = desc.clearColor;
      return;
    }

    if (component instanceof Animation) {
      this.applyAnimation(entity);
      return;
    }

    if (component instanceof Light) {
      const desc = component.desc;
      const color = new THREE.Color(desc.color);

      let light: THREE.Light;
      switch (desc.type) {
        case 'ambient':
          light = new THREE.AmbientLight(color, desc.intensity);
          break;
        case 'point':
          light = new THREE.PointLight(color, desc.intensity, desc.range);
          break;
        case 'spot':
          light = new THREE.SpotLight(color, desc.intensity, desc.range);
          break;
        case 'directional':
        default:
          light = new THREE.DirectionalLight(color, desc.intensity);
          break;
      }
      light.name = `${entity.name}_light`;
      light.userData.entityId = entity.id;

      // 光照层级：只照亮这些层（three 的光对象同样受相机 layers 过滤）
      const lightLayer = desc.layer ?? 0;
      if (lightLayer !== 0) {
        light.layers.set(lightLayer);
        const aimed = light as THREE.DirectionalLight | THREE.SpotLight;
        if (aimed.target) aimed.target.layers.set(lightLayer);
      }

      // 平行光/聚光灯：实体朝向即光线方向，因此光源放在"前方"的反方向（本地 +Z）
      if (desc.type === 'directional' || desc.type === 'spot') {
        light.position.set(0, 0, 12);
        const aimed = light as THREE.DirectionalLight | THREE.SpotLight;
        if (aimed.target) object.add(aimed.target);
      }

      if (desc.castShadow) {
        light.castShadow = true;
        if (light.shadow) {
          light.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
          light.shadow.bias = -0.0005;
          // 只有平行光走「正交阴影盒 + 每帧贴合主相机」这条路（见 updateShadowCameras）。
          // 聚光灯的阴影相机是透视的，near 不能为负，交给 three 自己按 range/angle 算。
          const shadowCamera = light.shadow.camera;
          if (shadowCamera instanceof THREE.OrthographicCamera) {
            // 初值先铺满覆盖距离，避免第一帧（还没跑到 lateUpdate）投影全黑
            shadowCamera.left = -SHADOW_DISTANCE;
            shadowCamera.right = SHADOW_DISTANCE;
            shadowCamera.top = SHADOW_DISTANCE;
            shadowCamera.bottom = -SHADOW_DISTANCE;
            shadowCamera.near = -SHADOW_DISTANCE;
            shadowCamera.far = SHADOW_DISTANCE * 2;
            shadowCamera.updateProjectionMatrix();
          }
        }
        // 平行光是唯一的「覆盖范围由相机决定」的阴影类型（URP 的主光阴影同口径）
        if (desc.type === 'directional' && light instanceof THREE.DirectionalLight) {
          this.shadowLights.add(light);
        }
      }
      object.add(light);
    }
  }

  protected override handleComponentRemoved(entity: Entity, component: IComponent): void {
    const object = this.objects.get(entity.id);
    if (!object) return;

    if (component instanceof MeshRenderer) {
      const state = this.meshes.get(entity.id);
      if (state) {
        state.mesh.removeFromParent();
        disposeObject3D(state.mesh);
        this.meshes.delete(entity.id);
      }
    } else if (component instanceof Hao2dAnimation) {
      this.destroyHao2d(entity.id);
    } else if (component instanceof Camera) {
      this.cameras.get(entity.id)?.camera.removeFromParent();
      this.disposeRenderTexture(entity.id);
      this.cameras.delete(entity.id);
      const index = this.cameraOrder.indexOf(entity.id);
      if (index >= 0) this.cameraOrder.splice(index, 1);
    } else if (component instanceof Light) {
      for (const child of [...object.children]) {
        if (child instanceof THREE.Light) {
          child.removeFromParent();
          child.dispose?.();
          if (child instanceof THREE.DirectionalLight) this.shadowLights.delete(child);
        }
      }
    } else if (component instanceof LineSet) {
      const state = this.lines.get(entity.id);
      if (state) {
        state.object.removeFromParent();
        disposeObject3D(state.object);
        this.lines.delete(entity.id);
      }
    } else if (component instanceof ParticleSystem) {
      const state = this.particles.get(entity.id);
      if (state) {
        state.points.removeFromParent();
        disposeObject3D(state.points);
        this.particles.delete(entity.id);
      }
    }
  }

  protected override handleActiveChanged(entity: Entity, active: boolean): void {
    const object = this.objects.get(entity.id);
    if (object) object.visible = active;
  }

  protected override handleLateUpdate(_time: unknown): void {
    this.syncTransforms();
    this.syncMeshes();
    this.syncParticles();
    this.syncLines();
    this.syncCameras();
    this.syncBillboards();
    this.updateShadowCameras();
  }

  /**
   * 平行光阴影盒：每帧贴合主相机可见范围（与 URP 的 Shadow Distance 同口径）。
   *
   * three 没有内置级联，这里用等效做法：取主相机 [近裁剪面, SHADOW_DISTANCE] 这段
   * 视锥台的 8 个角点，投到光空间求包围盒，再把正交盒对上去（并对齐纹素，避免相机
   * 移动时阴影边缘一格一格地爬）。
   *
   * 旧实现是固定 ±12m 的盒子：距离超过 24m 的物体哪怕 `castShadow: true` 也不会投影，
   * 而 URP 按 50m 阴影距离照投 —— 同一块地面一端有影子、一端没有。
   */
  private updateShadowCameras(): void {
    if (this.shadowLights.size === 0) return;

    const camera = this.activeCamera;
    camera.updateWorldMatrix(true, false);

    // 视锥台两端：近裁剪面与阴影覆盖距离处，各取相机空间的矩形四角
    let rectNear: [number, number, number, number];
    let rectFar: [number, number, number, number];
    let nearDepth: number;
    let farDepth: number;

    if (camera instanceof THREE.PerspectiveCamera) {
      nearDepth = Math.max(0.05, camera.near);
      farDepth = Math.max(nearDepth + 0.5, Math.min(camera.far, SHADOW_DISTANCE));
      const tanHalfFov = Math.tan((camera.fov * Math.PI) / 360);
      const hNear = tanHalfFov * nearDepth;
      const hFar = tanHalfFov * farDepth;
      rectNear = [-hNear * camera.aspect, -hNear, hNear * camera.aspect, hNear];
      rectFar = [-hFar * camera.aspect, -hFar, hFar * camera.aspect, hFar];
    } else if (camera instanceof THREE.OrthographicCamera) {
      nearDepth = Math.max(0.05, camera.near);
      farDepth = Math.max(nearDepth + 0.5, Math.min(camera.far, SHADOW_DISTANCE));
      // 正交相机的 left/right 未必对称，按它自己的矩形取
      rectNear = rectFar = [camera.left, camera.bottom, camera.right, camera.top];
    } else {
      return;
    }

    // 相机空间 8 个角点 → 世界空间
    let cornerIndex = 0;
    for (const [depth, rect] of [
      [nearDepth, rectNear],
      [farDepth, rectFar],
    ] as const) {
      for (const y of [rect[1], rect[3]]) {
        for (const x of [rect[0], rect[2]]) {
          _shadowCorners[cornerIndex++].set(x, y, -depth).applyMatrix4(camera.matrixWorld);
        }
      }
    }

    for (const light of this.shadowLights) {
      const shadow = light.shadow;
      if (!shadow || !light.visible) continue;

      light.updateWorldMatrix(true, false);
      _shadowLightPos.setFromMatrixPosition(light.matrixWorld);
      const target = light.target;
      target.updateWorldMatrix(true, false);
      _shadowTargetPos.setFromMatrixPosition(target.matrixWorld);

      // 光空间的三个基向量：与 three 的 shadowCamera.lookAt 同口径（Up 取世界 Y）
      _shadowAxisZ.subVectors(_shadowLightPos, _shadowTargetPos);
      if (_shadowAxisZ.lengthSq() < 1e-8) continue;
      _shadowAxisZ.normalize();
      _shadowAxisX.crossVectors(_shadowWorldUp, _shadowAxisZ);
      if (_shadowAxisX.lengthSq() < 1e-8) _shadowAxisX.set(1, 0, 0);
      _shadowAxisX.normalize();
      _shadowAxisY.crossVectors(_shadowAxisZ, _shadowAxisX).normalize();

      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const corner of _shadowCorners) {
        const dx = corner.x - _shadowLightPos.x;
        const dy = corner.y - _shadowLightPos.y;
        const dz = corner.z - _shadowLightPos.z;
        const x = dx * _shadowAxisX.x + dy * _shadowAxisX.y + dz * _shadowAxisX.z;
        const y = dx * _shadowAxisY.x + dy * _shadowAxisY.y + dz * _shadowAxisY.z;
        const z = dx * _shadowAxisZ.x + dy * _shadowAxisZ.y + dz * _shadowAxisZ.z;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }

      const mapSize = shadow.mapSize.x || SHADOW_MAP_SIZE;
      // 外扩一点：紧贴视锥边界的高墙/立柱也要能投进画面里
      const spanX = Math.max(1, maxX - minX) * 1.15;
      const spanY = Math.max(1, maxY - minY) * 1.15;
      const texelX = spanX / mapSize;
      const texelY = spanY / mapSize;

      // 对齐纹素网格：盒子尺寸在同一相机姿态下保持整数个纹素，阴影边缘不抖
      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;
      const left = Math.floor((centerX - spanX / 2) / texelX) * texelX;
      const bottom = Math.floor((centerY - spanY / 2) / texelY) * texelY;

      const shadowCamera = shadow.camera as THREE.OrthographicCamera;
      shadowCamera.left = left;
      shadowCamera.right = left + spanX;
      shadowCamera.bottom = bottom;
      shadowCamera.top = bottom + spanY;
      // 深度范围要往光源「背后」留余量：
      // 平行光的 Shadows 与光源摆放位置无关（URP 也一样），但 three 的阴影相机就架在
      // 光源节点上，位于光源后方的物体（例如镜头后方、比光源更靠近太阳的门楼）会被
      // 近平面裁掉、整栋不投影 —— 表现就是同一块地面一端有影子一端没有。
      // 所以允许负 near：向光源侧多包住与阴影盒同量级的一段。
      const depthBack = Math.max(spanX, spanY) * 0.5 + 8;
      shadowCamera.near = -depthBack;
      shadowCamera.far = Math.max(depthBack + 1, -minZ + 8);
      shadowCamera.updateProjectionMatrix();

      // 纹素变大后按世界单位给一点法线偏移，压掉斜面上的自阴影条纹
      shadow.normalBias = Math.max(texelX, texelY) * 1.5;
    }
  }

  /** 公告牌：把 quad 的朝向直接对齐相机 */
  private syncBillboards(): void {
    const camera = this.activeCamera;
    if (!camera) return;
    camera.getWorldQuaternion(_billboardQuat);
    for (const entity of this._entities) {
      const renderer = entity.getComponent(MeshRenderer);
      if (!renderer?.desc.billboard) continue;
      const object = this.objects.get(entity.id);
      if (object) object.quaternion.copy(_billboardQuat);
    }
  }

  /**
   * 粒子：core 已经算好每帧位置/颜色/尺寸，这里只建一个常驻 Points。
   * 用 InterleavedBuffer 直接引用 core 的 Float32Array，避免每帧再拷一遍数组。
   */
  private attachParticles(entity: Entity, object: THREE.Object3D, component: ParticleSystem): void {
    const interleaved = new THREE.InterleavedBuffer(component.buffer, PARTICLE_STRIDE);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(interleaved, 3, 0));
    geometry.setAttribute('aColor', new THREE.InterleavedBufferAttribute(interleaved, 3, 3));
    geometry.setAttribute('aSize', new THREE.InterleavedBufferAttribute(interleaved, 1, 7));
    geometry.setDrawRange(0, 0);

    const material = this.createParticleMaterial(component);
    const points = new THREE.Points(geometry, material);
    points.name = `${entity.name}_particles`;
    points.userData.entityId = entity.id;
    // 粒子位置随时在变，按首帧包围球裁剪会把整簇误裁掉
    points.frustumCulled = false;
    object.add(points);

    this.particles.set(entity.id, {
      points,
      material,
      interleaved,
      geometry,
      version: component.geometryVersion,
      descVersion: component.version,
    });
  }

  private createParticleMaterial(component: ParticleSystem): THREE.ShaderMaterial {
    const texture = component.desc.texture ? this.getTexture(component.desc.texture) : null;
    return new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: texture },
        uUseMap: { value: texture ? 1 : 0 },
        uScale: { value: 800 },
      },
      vertexShader: PARTICLE_VERTEX_SHADER,
      fragmentShader: PARTICLE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: component.desc.blending === 'alpha' ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
  }

  /** 逐帧只做两件事：版本号变化时标脏缓冲，以及同步相机决定的点尺寸缩放 */
  private syncParticles(): void {
    const camera = this.activeCamera;
    const fov = camera instanceof THREE.PerspectiveCamera ? camera.fov : 45;
    const height = this.renderer?.domElement?.height || 800;
    const scale = height / (2 * Math.tan((fov * Math.PI) / 360));

    for (const entity of this._entities) {
      const component = entity.getComponent(ParticleSystem);
      if (!component) continue;
      const state = this.particles.get(entity.id);
      if (!state) continue;

      if (state.descVersion !== component.version) {
        const material = this.createParticleMaterial(component);
        state.points.material = material;
        state.material.dispose();
        state.material = material;
        state.descVersion = component.version;
      }
      state.material.uniforms.uScale.value = scale;
      if (state.version !== component.geometryVersion) {
        state.interleaved.needsUpdate = true;
        state.geometry.setDrawRange(0, component.count);
        state.version = component.geometryVersion;
      }
    }
  }

  // ---- 同步 ----

  private syncTransforms(): void {
    for (const entity of this._entities) {
      const object = this.objects.get(entity.id);
      if (!object) continue;

      const signature = this.signatures.get(entity.id) ?? new Float32Array(TRANSFORM_STRIDE);
      const previous = signature.slice();
      this.readTransform(entity, signature);

      // 父子关系变化时重新挂载。
      // 必须放在「本地变换是否变化」的判断之前：只是换父节点、本地变换没动的实体
      // （例如挂在玩家身上的特效根节点）否则会一直留在场景根目录下。
      const parentTransform = entity.transform.parent as object | null;
      const parentObject = parentTransform ? this.objectByTransform.get(parentTransform) : null;
      const desiredParent = parentObject ?? this.root;
      if (object.parent !== desiredParent) desiredParent.add(object);

      let changed = false;
      for (let i = 0; i < TRANSFORM_STRIDE; i++) {
        if (previous[i] !== signature[i]) {
          changed = true;
          break;
        }
      }
      if (!changed) continue;

      const t = entity.transform;
      object.position.set(t.position.x, t.position.y, t.position.z);
      object.quaternion.set(t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w);
      object.scale.set(t.scale.x, t.scale.y, t.scale.z);
    }
  }

  private syncMeshes(): void {
    for (const entity of this._entities) {
      const renderer = entity.getComponent(MeshRenderer);
      if (!renderer) continue;
      const state = this.meshes.get(entity.id);
      if (!state) continue;

      if (state.version !== renderer.version) {
        // 实例数在 InstancedMesh 构造时固定，实例增减只能重建对象
        if (state.instanced || renderer.desc.instances) {
          this.rebuildMesh(entity, renderer);
          continue;
        }

        this.updateMesh(state, renderer.desc);
        state.version = renderer.version;
      }

      // 渲染层级变化（不含子树重建）：子对象 traverse 一次
      const layer = renderer.desc.layer ?? 0;
      if (state.layer !== layer) {
        setObjectLayers(state.mesh, layer);
        state.layer = layer;
      }

      // 动态几何（拖尾 / 布料）：材质没变，只把改写的顶点标记重传
      if (state.geometryVersion !== renderer.geometryVersion) {
        this.updateDynamicGeometry(state, renderer.desc);
        state.geometryVersion = renderer.geometryVersion;
      }

      // 运行期 setVisible：Unity 侧一直有这条同步，three 侧之前只在建 Mesh 时读一次
      if (state.visibleVersion !== renderer.visibleVersion) {
        state.mesh.visible = renderer.visible;
        state.visibleVersion = renderer.visibleVersion;
      }
    }
  }

  /** 线段：顶点就地改写时只标记重传，拓扑/颜色通道变化才重建 */
  private syncLines(): void {
    for (const entity of this._entities) {
      const component = entity.getComponent(LineSet);
      if (!component) continue;

      const object = this.objects.get(entity.id);
      const state = this.lines.get(entity.id);

      if (!state) {
        if (object) this.attachLine(entity, object, component);
        continue;
      }
      if (state.version === component.version) continue;

      // Line 与 LineSegments 是两个类，拓扑变了只能换对象
      const isSegments = state.object instanceof THREE.LineSegments;
      const wantSegments = component.desc.topology !== 'strip';
      if (isSegments !== wantSegments) {
        state.object.removeFromParent();
        disposeObject3D(state.object);
        this.lines.delete(entity.id);
        if (object) this.attachLine(entity, object, component);
        continue;
      }

      updateLineState(state, component.desc);
      state.version = component.version;
    }
  }

  private syncCameras(): void {
    for (const [entityId, state] of this.cameras) {
      const entity = this.getEntity(entityId);
      const component = entity?.getComponent(Camera);
      if (!component || component.version === state.version) continue;

      const desc = component.desc;
      const camera = state.camera;
      if (camera instanceof THREE.PerspectiveCamera && desc.fov !== undefined) {
        camera.fov = desc.fov;
      }
      camera.near = desc.near ?? camera.near;
      camera.far = desc.far ?? camera.far;

      // 剔除掩码：给了 cullingMask 才覆盖，缺省保持创建时的默认掩码
      const cullingMask = desc.cullingMask ?? state.cullingMask;
      if (cullingMask !== state.cullingMask) {
        camera.layers.mask = cullingMask;
        state.cullingMask = cullingMask;
      }

      // RT 尺寸变化：换 desc 对象时只在签名不同才重建
      const nextKey = rtKeyOf(desc.renderTexture);
      if (nextKey !== state.rtKey) {
        state.renderTarget?.dispose();
        state.renderTarget = desc.renderTexture
          ? createRenderTexture(desc.renderTexture, this.renderer)
          : null;
        state.rtKey = nextKey;
      }
      if (state.renderTarget && desc.renderTexture) {
        const rtSize = desc.renderTexture;
        if (camera instanceof THREE.PerspectiveCamera) {
          camera.aspect = rtSize.width / Math.max(1, rtSize.height);
        }
      } else if (!state.renderTarget && camera instanceof THREE.PerspectiveCamera) {
        camera.aspect = this.aspect;
      }
      camera.updateProjectionMatrix();

      state.clearColor = desc.clearColor ?? state.clearColor;
      if (desc.clearColor !== undefined) this.clearColor = desc.clearColor;
      state.version = component.version;
    }
  }

  // ---- 内部 ----

  private attachMesh(entity: Entity, object: THREE.Object3D, renderer: MeshRenderer): void {
    const desc = renderer.desc;
    const geometry = createGeometry(desc);
    const material = this.createMaterial(desc);
    const mesh = createMeshObject(desc, geometry, material);
    mesh.name = `${entity.name}_mesh`;
    mesh.castShadow = desc.castShadow ?? true;
    mesh.receiveShadow = desc.receiveShadow ?? true;
    mesh.visible = renderer.visible;
    // 动态几何的包围球建立时还是初始状态，之后顶点会跑出包围球，
    // 按包围球裁剪会整块消失（披风"看不见"就是这个原因），直接关掉视锥裁剪。
    if (desc.customGeometry?.dynamic) mesh.frustumCulled = false;

    const layer = desc.layer ?? 0;
    if (layer !== 0) setObjectLayers(mesh, layer);

    object.add(mesh);
    this.meshes.set(entity.id, {
      mesh,
      primitive: desc.primitive ?? 'box',
      sizeKey: sizeKey(desc),
      materialSignature: materialSignature(desc),
      version: renderer.version,
      geometryVersion: renderer.geometryVersion,
      visibleVersion: renderer.visibleVersion,
      layer,
      customGeometry: desc.customGeometry,
      instanced: desc.instances !== undefined,
    });

    // 实例化不支持模型（实例的网格必须是同一份）
    if (desc.asset && !desc.instances) {
      trackRenderAsset(this.attachAssetMesh(entity, mesh, desc.asset));
    }
  }

  /** 实例数 / 拓扑变化时重建整个对象（InstancedMesh 的 count 构造后不可变） */
  private rebuildMesh(entity: Entity, renderer: MeshRenderer): void {
    const object = this.objects.get(entity.id);
    const state = this.meshes.get(entity.id);
    if (!object || !state) return;

    state.mesh.removeFromParent();
    disposeObject3D(state.mesh);
    this.meshes.delete(entity.id);
    this.attachMesh(entity, object, renderer);
  }

  private attachLine(entity: Entity, object: THREE.Object3D, component: LineSet): void {
    const desc = component.desc;
    const geometry = createLineGeometry(desc.positions, desc.colors);
    const material = createLineMaterial(desc);
    const line =
      desc.topology === 'strip'
        ? new THREE.Line(geometry, material)
        : new THREE.LineSegments(geometry, material);

    line.name = `${entity.name}_lines`;
    // 轨迹这类顶点会逐帧变化，包围球永远不可靠
    line.frustumCulled = false;

    object.add(line);
    this.lines.set(entity.id, { object: line, version: component.version });
  }

  private async attachAssetMesh(entity: Entity, target: THREE.Mesh, asset: string): Promise<void> {
    try {
      const GLTFLoader = await loadGltfLoader();
      const url = resolveAssetUrl(asset);
      // 由平台读二进制再 parse：GLTFLoader.loadAsync 走 FileLoader（fetch / XHR），
      // 微信小游戏两者都没有。glTF 若有外部贴图，仍按同目录相对路径解析。
      const buffer = await getThreePlatform().loadArrayBuffer(url);
      const loader = new GLTFLoader();
      configureAstcGltfLoader(loader);
      const gltf = await loader.parseAsync(buffer, url.replace(/[^/]*$/, ''));
      target.clear();
      target.add(gltf.scene);

      // 模型是异步挂载的：层级跟随实体当前的 MeshRenderer 描述（预览层模型常见）
      const layer = entity.getComponent(MeshRenderer)?.desc.layer ?? 0;
      if (layer !== 0) setObjectLayers(gltf.scene, layer);

      // 动画片段挂在 gltf 上而不是 Object3D 上，必须显式保留
      if (gltf.animations?.length > 0) {
        this.modelClips.set(asset, gltf.animations);
        // 模型到位（或被替换）后必须**重建** mixer：上一份可能绑定在旧骨架、
        // 或者干脆没绑上（模型迟到），只更新权重是救不回来的。
        this.resetAnimation(entity);
      }
    } catch (error) {
      console.warn(`[HaoTSGame] 模型加载失败: ${asset}`, error);
    }
  }

  /**
   * 逐帧推进所有动画层。
   *
   * 刻意**不**让 `AnimationMixer` 自己走时间：多层混合、交叉淡化、片段事件都要求
   * 「同一 dt、同一套算法」，而 Unity 侧是由 C# 自己 `SetTime` 的。
   * 时间与权重都归我们管，mixer 只在 `update(0)` 时把当前时间/权重刷到骨架。
   */
  protected override handleUpdate(time: { dt?: number }): void {
    const dt = Math.max(0, time.dt ?? 0);

    for (const entity of this._entities) {
      const animation = entity.getComponent(Animation);
      if (!animation) continue;

      let state = this.animations.get(entity.id);
      if (!state || state.version !== animation.version) {
        this.applyAnimation(entity);
        state = this.animations.get(entity.id);
      }
      if (!state || state.layers.length === 0) continue;

      let total = 0;
      for (const layer of state.layers) {
        // 淡出完成的旧层不再推进时间：否则它会在权重 0 的情况下继续触发片段事件
        const inert = layer.removing && layer.weight <= 0;
        if (state.playing && dt > 0 && !inert && layer.speed !== 0 && layer.duration > 0) {
          const previous = layer.time;
          layer.time = advanceClipTime(layer.time, dt * layer.speed, layer.duration, layer.loop);
          layer.action.time = layer.time;

          for (const event of eventsCrossed(layer.events, previous, layer.time, layer.duration, layer.loop)) {
            animation.emitEvent(event.name, layer.clip);
          }
          // 非循环片段走到末尾：触发一次 finished（clampWhenFinished 会停在最后一帧）
          if (!layer.loop && previous < layer.duration && layer.time >= layer.duration) {
            animation.emitFinished(layer.clip);
          }
        }

        layer.weight = approachWeight(layer.weight, layer.target, state.fade, dt);
        total += layer.weight;
      }

      // 权重归一化：两端都按「相对权重」解释，单层 weight=0.5 与 weight=1 结果相同
      for (const layer of state.layers) {
        layer.action.setEffectiveWeight(total > 1e-5 ? layer.weight / total : 0);
      }

      state.mixer.update(0);
    }

    this.updateHao2d(dt);
  }

  // ---- Hao2D（2D 骨骼动画）----

  /** 异步加载视图；加载完成前积压的命令在就绪后统一补发 */
  private attachHao2d(entity: Entity, object: THREE.Object3D, component: Hao2dAnimation): void {
    const state: Hao2dState = { handle: null, loading: null, version: component.version, unsubscribes: [] };
    this.hao2dViews.set(entity.id, state);

    state.loading = createHao2dView(component.path, object, component.unitScale)
      .then((handle) => {
        // 加载期间组件可能已被移除 / 实体销毁：state 被清掉时直接丢弃视图
        if (this.hao2dViews.get(entity.id) !== state) {
          handle.node.removeFromParent();
          handle.view.destroy();
          return;
        }
        state.handle = handle;
        const { view } = handle;
        // 帧事件 / 非循环播完 → 组件事件（与 Unity 端 Hao2DSetEventCallback 同语义）
        state.unsubscribes.push(
          view.onEvent((event) => component.emitEvent(event.name)),
          view.onFinished((animation) => component.emitFinished(animation)),
        );
        // 初始动画：组件 initialClip 为空时用骨架自带的默认动画（与 hao2d 预览页行为一致）
        if (component.initialClip) view.play(component.initialClip, component.loop);
        else if (view.defaultAnimation) view.play(view.defaultAnimation, component.loop);
        if (component.initialSkin) view.setSkin(component.initialSkin);
        // 加载期间游戏可能已经调了 play / 换装：补发积压命令
        this.applyHao2dOps(entity, component);
        state.version = component.version;
      })
      .catch((error) => {
        console.warn(`[HaoTSGame] Hao2D 视图加载失败: ${component.path}`, error);
      });
    trackRenderAsset(state.loading);
  }

  /** 把组件积压的命令逐条应用到视图（每条一次运行库调用，量级是玩家操作而非每帧） */
  private applyHao2dOps(entity: Entity, component: Hao2dAnimation): void {
    const state = this.hao2dViews.get(entity.id);
    if (!state?.handle) return;

    for (const op of component.drainPending()) {
      const view = state.handle.view;
      switch (op.type) {
        case 'play':
          view.play(op.clip, op.loop);
          break;
        case 'crossFade':
          view.crossFade(op.clip, op.duration, op.loop);
          break;
        case 'paused':
          if (op.value) view.pause();
          else view.resume();
          break;
        case 'seek':
          view.seek(op.time);
          break;
        case 'skin':
          view.setSkin(op.name);
          break;
        case 'slotAttachment':
          view.setSlotAttachment(op.slot, op.attachment);
          break;
        case 'slotVisible':
          view.setSlotVisible(op.slot, op.visible);
          break;
        case 'slotDisplayIndex':
          view.setSlotDisplayIndex(op.slot, op.displayIndex, op.force);
          break;
      }
    }
    state.version = component.version;
  }

  private updateHao2d(dt: number): void {
    for (const entity of this._entities) {
      const component = entity.getComponent(Hao2dAnimation);
      if (!component) continue;

      const state = this.hao2dViews.get(entity.id);
      if (!state) continue;

      // 版本变化 = 有新命令；视图没就绪时先不 drain（加载完成后会补发）
      if (state.handle && state.version !== component.version) {
        this.applyHao2dOps(entity, component);
      }
      // 播放推进由视图自己完成（root 驱动时间；嵌套子骨架由父级驱动）
      state.handle?.view.update(dt);
    }
  }

  private destroyHao2d(entityId: number): void {
    const state = this.hao2dViews.get(entityId);
    if (!state) return;
    this.hao2dViews.delete(entityId);
    for (const unsubscribe of state.unsubscribes) unsubscribe();
    state.unsubscribes.length = 0;
    state.handle?.node.removeFromParent();
    state.handle?.view.destroy();
  }

  /**
   * 丢弃已建立的 mixer 并重新绑定。
   *
   * 只在「模型到位 / 被替换」时用：three 的 `AnimationMixer` 在构造时一次性解析
   * 属性绑定，之后 `clipAction()` 拿到的 binding 不会自动重定向到新骨架。
   */
  private resetAnimation(entity: Entity): void {
    const state = this.animations.get(entity.id);
    if (state) {
      state.mixer.stopAllAction();
      state.mixer.uncacheRoot(state.mixer.getRoot());
      this.animations.delete(entity.id);
    }
    this.applyAnimation(entity);
  }

  /**
   * 按实体上的 `Animation` 组件建立/更新 mixer。
   *
   * 需要四样东西同时就绪：模型已加载（拿到片段）、有 MeshRenderer（知道 res:// 路径）、
   * 有 Animation 组件、实体还有 Object3D。任何一样缺失都先返回，下一次事件再补。
   */
  private applyAnimation(entity: Entity): void {
    const animation = entity.getComponent(Animation);
    if (!animation) return;

    const asset = entity.getComponent(MeshRenderer)?.desc.asset;
    if (!asset) return;

    const clips = this.modelClips.get(asset);
    if (!clips || clips.length === 0) return;

    const object = this.objects.get(entity.id);
    if (!object) return;

    // 模型是**异步**挂载的：`addComponent(Animation)` 往往早于模型到位。
    // 此时建 mixer 会绑定到「还没有骨架」的 object 上，而 three 的 mixer 只在创建时
    // 解析一次绑定 —— 之后模型挂上也永远不会重绑，表现就是「时间在走、事件在触发，
    // 但骨骼保持初始姿势」（切一次模块再回来必现：那时片段走缓存，不再等待加载）。
    if (!object.getObjectByProperty('isSkinnedMesh', true)) return;

    let state = this.animations.get(entity.id);
    if (!state) {
      state = {
        mixer: new THREE.AnimationMixer(object),
        layers: [],
        structureKey: '',
        version: -1,
        playing: true,
        fade: 0,
      };
      this.animations.set(entity.id, state);
    }

    const previous = new Map(state.layers.map((layer) => [layer.clip, layer]));
    const structureKey = animation.layers
      .map((layer) => `${layer.clip}|${layer.loop ? 1 : 0}|${layer.speed}`)
      .join('~');

    if (state.structureKey !== structureKey) {
      // 结构变化才重建 action；同名片段保留播放进度，避免过渡瞬间跳回第 0 帧
      state.mixer.stopAllAction();
      const hasOutgoing = animation.layers.some((layer) => layer.removing);
      const layers: LayerState[] = [];

      for (const desc of animation.layers) {
        const clip = findClip(clips, desc.clip);
        if (!clip) {
          console.warn(`[HaoTSGame] 模型 ${asset} 里找不到动画片段 "${desc.clip}"`);
          continue;
        }

        const action = state.mixer.clipAction(clip);
        action.setLoop(desc.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
        action.clampWhenFinished = !desc.loop;
        action.enabled = true;
        action.play();

        const old = previous.get(desc.clip);
        const time = old ? old.time : desc.offset;
        action.time = time;

        layers.push({
          clip: desc.clip,
          action,
          duration: clip.duration,
          // 新层从 0 升上来才有淡化效果；没有淡出层时直接给目标权重（首帧不该看到 T-pose）
          weight: old ? old.weight : hasOutgoing && !desc.removing ? 0 : desc.weight,
          target: desc.weight,
          speed: desc.speed,
          loop: desc.loop,
          time,
          events: desc.events,
          removing: desc.removing,
        });
      }

      state.layers = layers;
      state.structureKey = structureKey;
    } else {
      // 只是 play()/setWeight()/setFade()：action 保留，改目标值即可
      for (const desc of animation.layers) {
        const layer = state.layers.find((item) => item.clip === desc.clip);
        if (!layer) continue;
        layer.target = desc.weight;
        layer.loop = desc.loop;
        layer.speed = desc.speed;
        layer.events = desc.events;
        layer.removing = desc.removing;
      }
    }

    state.playing = animation.isPlaying;
    state.fade = animation.fade;
    state.version = animation.version;
  }

  /** 动态几何（拖着走的面片）：数组被就地改写，只需标记属性重传，不重建网格 */
  private updateDynamicGeometry(state: MeshState, desc: MeshDesc): void {
    const custom = desc.customGeometry;
    if (!custom?.dynamic || state.customGeometry !== custom) return;
    const attributes = state.mesh.geometry.attributes;
    if (attributes.position) attributes.position.needsUpdate = true;
    if (attributes.normal) attributes.normal.needsUpdate = true;
    if (attributes.color) attributes.color.needsUpdate = true;
  }

  private updateMesh(state: MeshState, desc: MeshDesc): void {
    // 动态几何（布料/拖尾）：数组被就地改写，只需要标记属性重传，不重建网格
    const custom = desc.customGeometry;
    if (custom?.dynamic && state.customGeometry === custom) {
      this.updateDynamicGeometry(state, desc);
      return;
    }

    const nextPrimitive = desc.primitive ?? 'box';
    const nextSizeKey = sizeKey(desc);

    if (nextPrimitive !== state.primitive || nextSizeKey !== state.sizeKey) {
      state.mesh.geometry.dispose();
      state.mesh.geometry = createGeometry(desc);
      state.primitive = nextPrimitive;
      state.sizeKey = nextSizeKey;
      state.customGeometry = desc.customGeometry;
    }

    // 材质类型（unlit / 混合 / 贴图 / 平铺）变化时整体重建，避免同一材质在两种 shader 间切换
    const signature = materialSignature(desc);
    if (state.materialSignature !== signature) {
      const old = state.mesh.material;
      if (Array.isArray(old)) old.forEach((m) => m.dispose());
      else old.dispose();
      state.mesh.material = this.createMaterial(desc);
      state.materialSignature = signature;
      return;
    }

    const material = state.mesh.material as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial;
    if (desc.color !== undefined) material.color.setHex(desc.color);
    if (material instanceof THREE.MeshStandardMaterial) {
      if (desc.metalness !== undefined) material.metalness = desc.metalness;
      if (desc.roughness !== undefined) material.roughness = desc.roughness;
    }
    if (desc.opacity !== undefined) {
      material.opacity = desc.opacity;
      material.transparent = desc.opacity < 1;
    }
    state.mesh.castShadow = desc.castShadow ?? state.mesh.castShadow;
    state.mesh.receiveShadow = desc.receiveShadow ?? state.mesh.receiveShadow;
  }

  private readTransform(entity: Entity, out: Float32Array): Float32Array {
    const t = entity.transform;
    out[0] = t.position.x;
    out[1] = t.position.y;
    out[2] = t.position.z;
    out[3] = t.rotation.x;
    out[4] = t.rotation.y;
    out[5] = t.rotation.z;
    out[6] = t.rotation.w;
    out[7] = t.scale.x;
    out[8] = t.scale.y;
    out[9] = t.scale.z;
    return out;
  }

  private getTexture(path: string): THREE.Texture | null {
    const cached = this.textureCache.get(path);
    if (cached) return cached;
    // 同步拿纹理、图片异步填充（对齐 TextureLoader.load 的语义）；
    // 平台实现决定图片从哪来：浏览器 Image / 小游戏 wx.createImage。
    const texture = createTextureFromUrl(resolveAssetUrl(path), { colorSpace: THREE.SRGBColorSpace });
    this.textureCache.set(path, texture);
    return texture;
  }

  /**
   * 取贴图并按 `textureRepeat` 平铺。
   *
   * 缓存里的纹理是共享的，不能直接改它的 repeat（会污染别的物体），命中平铺时克隆一份；
   * 克隆本身也要缓存 —— 四个槽位 × 多个物体，每次重建材质都克隆会白吃显存。
   */
  private textureFor(
    path: string | undefined,
    repeat: { x: number; y: number } | undefined,
  ): THREE.Texture | null {
    if (!path) return null;

    const base = this.getTexture(path);
    if (!base) return null;
    if (!repeat || (repeat.x === 1 && repeat.y === 1)) return base;

    const key = `${path}|${repeat.x}x${repeat.y}`;
    const cached = this.repeatTextureCache.get(key);
    if (cached) return cached;

    const texture = base.clone();
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(repeat.x, repeat.y);
    texture.needsUpdate = true;
    this.repeatTextureCache.set(key, texture);
    return texture;
  }

  private createMaterial(desc: MeshDesc): THREE.Material {
    const opacity = desc.opacity ?? 1;
    const blending = desc.blending ?? (opacity < 1 ? 'alpha' : 'opaque');
    const vertexColors = (desc.customGeometry?.colors?.length ?? 0) > 0;
    const repeat = desc.textureRepeat;
    const map = this.textureFor(desc.texture, repeat);

    if (desc.unlit) {
      // 无光照材质只有 albedo：法线 / ORM / 自发光在 unlit 下没有意义
      return new THREE.MeshBasicMaterial({
        color: desc.color ?? 0xffffff,
        opacity,
        transparent: blending !== 'opaque',
        blending: blending === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending,
        depthWrite: blending === 'opaque',
        side: THREE.DoubleSide,
        map,
        vertexColors,
      });
    }

    // 一张 ORM 图喂三个槽：three 分别取 .r / .g / .b，与 glTF 的打包约定一致
    const orm = this.textureFor(desc.ormMap, repeat);
    if (orm) {
      // aoMap 默认取 uv（channel 0）。显式写一次，避免不同 three 版本的默认值差异
      orm.channel = 0;
    }

    const material = new THREE.MeshStandardMaterial({
      color: desc.color ?? 0xcccccc,
      opacity,
      transparent: blending !== 'opaque',
      vertexColors,
      metalness: desc.metalness ?? 0,
      roughness: desc.roughness ?? 0.6,
      blending: blending === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending,
      depthWrite: blending === 'opaque',
      // 布料这类薄片要双面，否则背面会被剔掉
      side: vertexColors ? THREE.DoubleSide : THREE.FrontSide,
      map,
      normalMap: this.textureFor(desc.normalMap, repeat),
      normalScale: new THREE.Vector2(desc.normalScale ?? 1, desc.normalScale ?? 1),
      aoMap: orm,
      roughnessMap: orm,
      metalnessMap: orm,
      emissive: desc.emissive ?? 0x000000,
      emissiveMap: this.textureFor(desc.emissiveMap, repeat),
    });

    return material;
  }
}

/**
 * 有 `instances` 时建 `InstancedMesh`（它继承自 `Mesh`，状态结构不用改），否则普通 Mesh。
 *
 * 实例矩阵是列主序（与 three 的 `Matrix4.fromArray` 一致）；
 * 包围球必须按实例矩阵重算，否则视锥裁剪会把整簇实例当成「在原点的一个小物件」裁掉。
 */
function createMeshObject(
  desc: MeshDesc,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
): THREE.Mesh {
  const instances = desc.instances;
  if (!instances) return new THREE.Mesh(geometry, material);

  const count = Math.floor(instances.matrices.length / 16);
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, count));
  const matrix = new THREE.Matrix4();

  for (let i = 0; i < count; i++) {
    matrix.fromArray(instances.matrices, i * 16);
    mesh.setMatrixAt(i, matrix);
  }

  mesh.count = count;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

function createLineGeometry(positions: Float32Array, colors: Float32Array | undefined): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  if (colors && colors.length > 0) {
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  return geometry;
}

function createLineMaterial(desc: ResolvedLineDesc): THREE.LineBasicMaterial {
  return new THREE.LineBasicMaterial({
    color: desc.color,
    opacity: desc.opacity,
    transparent: desc.opacity < 1,
    depthWrite: desc.opacity >= 1,
    vertexColors: (desc.colors?.length ?? 0) > 0,
  });
}

function updateLineState(state: LineState, desc: ResolvedLineDesc): void {
  const geometry = state.object.geometry;
  updateLineAttribute(geometry, 'position', desc.positions);
  updateLineAttribute(geometry, 'color', desc.colors);

  const material = state.object.material as THREE.LineBasicMaterial;
  const vertexColors = (desc.colors?.length ?? 0) > 0;
  if (material.vertexColors !== vertexColors) {
    material.vertexColors = vertexColors;
    // 顶点色开关会改变材质 program，必须显式重编译
    material.needsUpdate = true;
  }

  material.color.setHex(desc.color);
  material.opacity = desc.opacity;
  material.transparent = desc.opacity < 1;
  material.depthWrite = desc.opacity >= 1;
}

function updateLineAttribute(
  geometry: THREE.BufferGeometry,
  name: 'position' | 'color',
  data: Float32Array | undefined,
): void {
  const existing = geometry.getAttribute(name) as THREE.BufferAttribute | undefined;

  if (!data || data.length === 0) {
    if (existing) geometry.deleteAttribute(name);
    return;
  }

  // 同一份数组就地改写（轨迹逐帧追加）：只标记重传，不重建 attribute
  if (existing && existing.array === data) {
    existing.needsUpdate = true;
    return;
  }

  geometry.setAttribute(name, new THREE.BufferAttribute(data, 3));
}

function sizeKey(desc: MeshDesc): string {
  const size = desc.size ?? { x: 1, y: 1, z: 1 };
  const custom = desc.customGeometry ? `#${desc.geometryKey ?? 'custom'}` : '';
  return `${size.x}|${size.y}|${size.z}${custom}`;
}

/** 自建顶点缓冲（静态合批用）：索引按三角形列表给 */
function createCustomGeometry(desc: MeshDesc): THREE.BufferGeometry {
  const data = desc.customGeometry!;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  if (data.uvs.length > 0) {
    geometry.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  }
  if (data.colors && data.colors.length > 0) {
    geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  }
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

function createGeometry(desc: MeshDesc): THREE.BufferGeometry {
  if (desc.customGeometry) return createCustomGeometry(desc);
  const size = desc.size ?? new Vec3(1, 1, 1);
  switch (desc.primitive) {
    case 'sphere':
      return new THREE.SphereGeometry(size.x / 2, 32, 16);
    case 'plane': {
      // 统一为 XZ 平面（与 Unity Plane 一致），避免两端朝向不同
      const plane = new THREE.PlaneGeometry(size.x, size.z);
      plane.rotateX(-Math.PI / 2);
      return plane;
    }
    case 'quad':
      // XY 平面，朝向 +Z：配合公告牌朝向相机使用
      return new THREE.PlaneGeometry(size.x, size.y);
    case 'cylinder':
      return new THREE.CylinderGeometry(size.x / 2, size.x / 2, size.y, 24);
    case 'capsule':
      return new THREE.CapsuleGeometry(size.x / 2, Math.max(size.y - size.x, 0.001), 8, 16);
    case 'cone':
      // 底面直径 = size.x，高度 = size.y
      return new THREE.ConeGeometry(size.x / 2, size.y, 20, 1);
    case 'box':
    default:
      return new THREE.BoxGeometry(size.x, size.y, size.z);
  }
}

const _billboardQuat = new THREE.Quaternion();

function normalizeSceneResPath(path: string): string {
  return path.startsWith('res://') ? path : `res://${path.replace(/^\/+/, '')}`;
}

/**
 * 粒子 shader：颜色已由 core 按 alpha 预乘，这里只负责把世界尺寸换算成屏幕点大小。
 * 没有贴图时画纯色方块（与 Unity 端 unlit quad 一致），有贴图时按贴图 alpha 裁剪。
 */
const PARTICLE_VERTEX_SHADER = `
attribute vec3 aColor;
attribute float aSize;
uniform float uScale;
varying vec3 vColor;
void main() {
  vColor = aColor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = max(1.0, aSize * uScale / max(0.001, -mv.z));
  gl_Position = projectionMatrix * mv;
}`;

const PARTICLE_FRAGMENT_SHADER = `
uniform sampler2D uMap;
uniform float uUseMap;
varying vec3 vColor;
void main() {
  vec4 tex = uUseMap > 0.5 ? texture2D(uMap, gl_PointCoord) : vec4(1.0);
  if (tex.a < 0.01) discard;
  gl_FragColor = vec4(vColor * (uUseMap > 0.5 ? tex.rgb : vec3(1.0)), 1.0);
}`;

/** 材质重建签名：任一项变化都要换材质 */
function materialSignature(desc: MeshDesc): string {
  const blending = desc.blending ?? ((desc.opacity ?? 1) < 1 ? 'alpha' : 'opaque');
  const repeat = desc.textureRepeat;
  const repeatKey = repeat ? `${repeat.x}x${repeat.y}` : '1x1';
  const vertexColors = (desc.customGeometry?.colors?.length ?? 0) > 0 ? 1 : 0;
  return [
    desc.unlit ? 1 : 0,
    blending,
    desc.texture ?? '',
    repeatKey,
    `vc${vertexColors}`,
    desc.normalMap ?? '',
    desc.normalScale ?? 1,
    desc.ormMap ?? '',
    desc.emissive ?? 0,
    desc.emissiveMap ?? '',
  ].join('|');
}

/**
 * 按名字找片段：精确 → 忽略大小写 → 第一个。
 *
 * 最后那层兜底是刻意保留的：glTF 里的片段常带 `Armature|Idle` 这类前缀，
 * 用户写的 `Idle` 匹配不上时，退回第一个片段总比什么都不播好（与 C# 侧一致）。
 */
function findClip(clips: THREE.AnimationClip[], name: string): THREE.AnimationClip | null {
  return (
    THREE.AnimationClip.findByName(clips, name) ??
    clips.find((clip) => clip.name.toLowerCase() === name.toLowerCase()) ??
    clips[0] ??
    null
  );
}

function disposeObject3D(object: THREE.Object3D): void {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) material.forEach((m) => m.dispose());
    else material?.dispose();
  });
}

/**
 * 相机的离屏渲染目标（RawImage 的 `rt://<实体 id>` 纹理源）。
 *
 * three r170 渲到 RT 时**不**做 tone mapping、输出强制 linear ——
 * 这正好让引用它的 RawImage 在 UI pass（渲到 canvas）里统一补上
 * Neutral tone mapping 与 sRGB 编码，观感与直接渲屏一致。
 */
/**
 * RT 的深度附件形态。
 *
 * - `renderbuffer`：默认（桌面端 / 大多数安卓）；
 * - `texture`：改用 `DepthTexture` 附件 —— 部分机型（iOS 原生 GL 桥）不认 renderbuffer 深度，
 *   但支持深度纹理；**没有深度的 RT 会导致 3D 预览遮挡关系错乱**（正是「深度不对」的现象）；
 * - `none`：两者都不支持时的最后兜底，只能放弃深度排序（模型会穿插）。
 */
type RtDepthMode = 'renderbuffer' | 'texture' | 'none';

/** 本机的深度附件形态（null = 还没探测过） */
let renderTargetDepthMode: RtDepthMode | null = null;

/**
 * 用一个 4×4 探针 RT 走一遍「切 FBO → 画一个三角形 → clear → 切回」，检查 GL 错误。
 *
 * 只 clear 不够：部分驱动在 clear 时不报错，真正 draw 才暴露问题（深度附件不完整）。
 */
function probeRenderTargetDepth(
  renderer: THREE.WebGLRenderer,
  mode: 'renderbuffer' | 'texture',
): boolean {
  const gl = renderer.getContext();
  // 先把历史错误清空，避免把别处的错误算到探测头上（有上限，防驱动一直返回错误）
  for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++) {
    /* drain */
  }

  let probe: THREE.WebGLRenderTarget | null = null;
  const previous = renderer.getRenderTarget();
  const probeScene = new THREE.Scene();
  const probeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const probeGeometry = new THREE.BufferGeometry();
  probeGeometry.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
  );
  const probeMesh = new THREE.Mesh(probeGeometry, new THREE.MeshBasicMaterial());
  probeMesh.frustumCulled = false;
  probeScene.add(probeMesh);

  try {
    probe = new THREE.WebGLRenderTarget(4, 4, {
      depthBuffer: true,
      stencilBuffer: false,
      samples: 0,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
    });
    if (mode === 'texture') probe.depthTexture = new THREE.DepthTexture(4, 4);
    renderer.setRenderTarget(probe);
    renderer.clear(true, true, true);
    // 真正提交一次 draw：深度附件损坏时这一步才会报错
    renderer.render(probeScene, probeCamera);
    // 回读 4×4：有些驱动不报 GL 错误，但深度附件不完整 → 整块渲染全黑。
    // 一次性成本，能挡住「不报错但黑屏」这一类，避免又掉回「模型不见了」。
    const pixels = new Uint8Array(4 * 4 * 4);
    renderer.readRenderTargetPixels(probe, 0, 0, 4, 4, pixels);
    let painted = false;
    for (let i = 0; i < pixels.length; i += 1) {
      if (pixels[i] !== 0) {
        painted = true;
        break;
      }
    }
    renderer.setRenderTarget(previous ?? null);
    return gl.getError() === gl.NO_ERROR && painted;
  } catch {
    return false;
  } finally {
    renderer.setRenderTarget(previous ?? null);
    probe?.dispose();
    probeGeometry.dispose();
    probeMesh.material.dispose();
  }
}

/**
 * 决定本机 RenderTexture 用哪种深度附件（只探测一次、结果缓存）。
 *
 * 背景：部分机型（尤其 iOS 的原生 GL 桥）对带 depth attachment 的 FBO 支持不完整，
 * 表现为 `gl.getError()` 报 1282 INVALID_OPERATION、RT 区域黑块/花屏；开发者工具正常。
 * 探测顺序 renderbuffer → depth texture → 无深度，尽量保住 3D 预览的遮挡关系。
 * `config.json` 的 `renderTextureCompat: true` 可强制跳过探测直接用无深度。
 */
function resolveRenderTargetDepthMode(renderer: THREE.WebGLRenderer | undefined): RtDepthMode {
  if (renderTargetDepthMode !== null) return renderTargetDepthMode;

  const forceCompat =
    (globalThis as { __HAOTS_WEIXIN__?: { renderTextureCompat?: boolean } }).__HAOTS_WEIXIN__
      ?.renderTextureCompat === true;
  if (forceCompat) {
    renderTargetDepthMode = 'none';
    return renderTargetDepthMode;
  }
  if (!renderer) {
    renderTargetDepthMode = 'renderbuffer';
    return renderTargetDepthMode;
  }

  if (probeRenderTargetDepth(renderer, 'renderbuffer')) {
    renderTargetDepthMode = 'renderbuffer';
  } else if (probeRenderTargetDepth(renderer, 'texture')) {
    renderTargetDepthMode = 'texture';
    console.warn('[HaoTSGame] 本机不支持 renderbuffer 深度附件，已改用 DepthTexture（遮挡关系不变）');
  } else {
    renderTargetDepthMode = 'none';
    console.warn(
      '[HaoTSGame] 本机不支持任何 RenderTexture 深度附件，已降级为无深度：' +
        'RT 内的 3D 预览会失去遮挡关系（可在 config.json 里设 renderTextureCompat 覆盖）',
    );
  }
  return renderTargetDepthMode;
}

function createRenderTexture(
  size: CameraRenderTexture,
  renderer?: THREE.WebGLRenderer,
): THREE.WebGLRenderTarget {
  const depthMode = resolveRenderTargetDepthMode(renderer);
  const width = Math.max(1, Math.floor(size.width));
  const height = Math.max(1, Math.floor(size.height));
  const target = new THREE.WebGLRenderTarget(width, height, {
    // 显式声明：真机上 FBO 的默认值不如桌面端「宽容」，
    // 尤其是 mipmap / 采样率，隐式默认在部分 GPU 上会得到不完整纹理（画面花/黑）
    depthBuffer: depthMode !== 'none',
    stencilBuffer: false,
    samples: 0,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
  });
  if (depthMode === 'texture') target.depthTexture = new THREE.DepthTexture(width, height);
  // UI 贴图管道（ugui.ts 的 sRGBTexture）按该标记跳过 sRGB 采样声明：
  // RT 内容是 linear，被当 sRGB 解码会整体发灰。
  target.texture.userData.keepLinear = true;
  // RT 纹理永远不该生成 mipmap / 各向异性：每帧重绘的内容生成 mip 既慢又容易不完整
  target.texture.generateMipmaps = false;
  target.texture.minFilter = THREE.LinearFilter;
  target.texture.magFilter = THREE.LinearFilter;
  target.texture.wrapS = THREE.ClampToEdgeWrapping;
  target.texture.wrapT = THREE.ClampToEdgeWrapping;
  target.texture.anisotropy = 1;
  target.texture.colorSpace = THREE.NoColorSpace;
  return target;
}

/** RT 尺寸签名：desc 对象换新但尺寸没变时不重建纹理 */
function rtKeyOf(size: CameraRenderTexture | undefined): string {
  return size ? `${Math.floor(size.width)}x${Math.floor(size.height)}` : '';
}

/** 把整棵子树（含 glTF 模型的子节点）挪到指定渲染层级 */
function setObjectLayers(object: THREE.Object3D, layer: number): void {
  object.traverse((child) => child.layers.set(layer));
}

/**
 * 加载等距柱状环境贴图。
 *
 * `.hdr` / `.exr` 走 `RGBELoader`（像素是线性的，不能当 sRGB 再解码一次）；
 * 其余图片按 sRGB 处理 —— 用 LDR 全景图当环境光时这是唯一正确选择。
 */
async function loadEquirectangular(path: string): Promise<THREE.Texture> {
  const url = resolveAssetUrl(path);
  const lower = path.toLowerCase();

  if (lower.endsWith('.hdr') || lower.endsWith('.exr')) {
    const { RGBELoader } = await import('three/examples/jsm/loaders/RGBELoader.js');
    // 同样是「平台读字节 → loader.parse」：RGBELoader.loadAsync 走 FileLoader（fetch / XHR）。
    // parse() 只返回 RGBE 数据，纹理要按 DataTextureLoader 的规则自己装（flipY=false / HalfFloat）。
    const buffer = await getThreePlatform().loadArrayBuffer(url);
    const rgbe = new RGBELoader().parse(buffer) as {
      width: number;
      height: number;
      data: Uint16Array | Float32Array;
      type?: THREE.TextureDataType;
    };
    const texture = new THREE.DataTexture();
    texture.image.width = rgbe.width;
    texture.image.height = rgbe.height;
    // DataTexture 的 image.data 类型声明只覆盖 8 位数组，HDR 是 HalfFloat / Float
    (texture.image as { data: unknown }).data = rgbe.data;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.flipY = false;
    texture.type = rgbe.type ?? THREE.HalfFloatType;
    texture.mapping = THREE.EquirectangularReflectionMapping;
    texture.needsUpdate = true;
    return texture;
  }

  const texture = await loadTextureFromUrl(url, { colorSpace: THREE.SRGBColorSpace });
  texture.mapping = THREE.EquirectangularReflectionMapping;
  return texture;
}
