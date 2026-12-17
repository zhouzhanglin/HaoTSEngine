import {
  Animation,
  Camera,
  Hao2dAnimation,
  Light,
  LineSet,
  MeshRenderer,
  ParticleSystem,
  SceneBase,
  assertResPath,
  type CustomGeometry,
  type Entity,
  type EnvironmentOptions,
  type IComponent,
  type SceneCapabilities,
} from '@haots/core';
import type { PuertsBridge, UnityObjectKind } from './bridge';
import { encodeAnimationPayload } from './animation-payload';
import {
  encodeCustomGeometry,
  encodeGeometryUpdate,
  encodeInstanceMatrices,
  encodeLines,
} from './geometry';

const TRANSFORM_STRIDE = 10;

/**
 * SceneBase 的 Unity 实现。
 *
 * 与 Three 后端的关键差异：所有变化都通过桥接调用推给 C#，
 * 因此这里严格使用「快照比较 + 只推变化」的策略，避免每帧 N 次跨语言调用。
 */
export class UnityScene extends SceneBase {
  /**
   * Unity 侧支持一次性推送顶点缓冲（合批），也支持 `UpdateMeshGeometry` 复用 Mesh 更新动态几何。
   * 布料每帧只有 108 个顶点（两份 base64 缓冲），测得开销可接受。
   *
   * `nativePhysics`：当前 JS 运行时（Puerts V8）没有 WebAssembly，物理走 Unity PhysX，
   * 与 Web/Android 的 Rapier 数值不同 —— 游戏可以据此降级或换参数。
   */
  readonly capabilities: SceneCapabilities;

  private readonly signatures = new Map<number, Float32Array>();
  /** 合批几何的内容签名（geometryKey），变化时才重推顶点缓冲 */
  private readonly geometryKeys = new Map<number, string>();
  private readonly meshVersions = new Map<number, number>();
  /** 动态几何版本号：只触发 UpdateMeshGeometry（不重推材质外观） */
  private readonly geometryVersions = new Map<number, number>();
  private readonly meshVisibleVersions = new Map<number, number>();
  private readonly cameraVersions = new Map<number, number>();
  private readonly lightVersions = new Map<number, number>();
  private readonly animationVersions = new Map<number, number>();
  /** Hao2D（2D 骨骼动画）：已下发的组件版本号 */
  private readonly hao2dVersions = new Map<number, number>();
  private readonly lineVersions = new Map<number, number>();
  /** 粒子：已下发的 geometryVersion（逐帧只更新顶点/颜色） */
  private readonly particleVersions = new Map<number, number>();
  private readonly objectIds = new WeakMap<object, number>();
  private readonly parentIds = new Map<number, number>();

  constructor(
    private readonly bridge: PuertsBridge,
    options: { nativePhysics?: boolean } = {},
  ) {
    super();
    this.capabilities = {
      customGeometry: true,
      textureRepeat: true,
      dynamicGeometry: true,
      environment: true,
      nativePhysics: options.nativePhysics ?? false,
    };

    this.bindAnimationCallbacks();
  }

  /**
   * 设置环境贴图（IBL）。
   *
   * 贴图放 `Assets/HaoTS/Resources/haots/env/<名字>.hdr|png`（由 `npm run assets` 同步）。
   * C# 侧运行时把它转成 Cubemap（镜面反射）并算出半球环境光（漫反射），
   * 与 three 的 PMREM 结果**近似**而非逐像素一致。
   */
  override async setEnvironment(path: string | null, options: EnvironmentOptions = {}): Promise<boolean> {
    if (!path) {
      this.bridge.ClearEnvironment();
      return true;
    }

    return this.bridge.SetEnvironment(path, Math.max(0, options.intensity ?? 1));
  }

  /**
   * C# 侧把动画事件打回来（`name` 为空串表示非循环片段播完）。
   *
   * 事件必须由 C# 判定：JS 侧拿不到播放进度，逐帧回读会变成「每实体每帧一次跨语言调用」，
   * 代价远高于「事件发生时回调一次」。
   */
  private bindAnimationCallbacks(): void {
    const bridge = this.bridge as PuertsBridge & {
      SetAnimationEventCallback?: (
        callback: (id: number, clip: string, name: string) => void,
      ) => void;
    };
    if (typeof bridge.SetAnimationEventCallback !== 'function') return;

    bridge.SetAnimationEventCallback((id, clip, name) => {
      const animation = this.getEntity(id)?.getComponent(Animation);
      if (!animation) return;
      if (name) animation.emitEvent(name, clip);
      else animation.emitFinished(clip);
    });

    if (typeof bridge.SetHao2dEventCallback === 'function') {
      bridge.SetHao2dEventCallback((id, clip, name) => {
        const hao2d = this.getEntity(id)?.getComponent(Hao2dAnimation);
        if (!hao2d) return;
        // 事件名为空串表示「非循环动画播放结束」（与 SetAnimationEventCallback 一致）
        if (name) hao2d.emitEvent(name);
        else hao2d.emitFinished(clip);
      });
    }
  }

  // ---- 钩子 ----

  protected override handleEntityCreated(entity: Entity): void {
    this.bridge.CreateObject(entity.id, 'empty', '', 1, 1, 1);
    this.objectIds.set(entity.transform, entity.id);
    this.parentIds.set(entity.id, -1);
    this.signatures.set(entity.id, this.readTransform(entity, new Float32Array(TRANSFORM_STRIDE)));
  }

  protected override handleEntityDestroyed(entity: Entity): void {
    this.bridge.DestroyObject(entity.id);
    this.signatures.delete(entity.id);
    this.meshVersions.delete(entity.id);
    this.geometryVersions.delete(entity.id);
    this.meshVisibleVersions.delete(entity.id);
    this.cameraVersions.delete(entity.id);
    this.lightVersions.delete(entity.id);
    this.parentIds.delete(entity.id);
    this.geometryKeys.delete(entity.id);
    this.lineVersions.delete(entity.id);
    this.particleVersions.delete(entity.id);
    this.animationVersions.delete(entity.id);
    this.hao2dVersions.delete(entity.id);
  }

  protected override handleComponentAdded(entity: Entity, component: IComponent): void {
    if (component instanceof Animation) {
      this.pushAnimation(entity, component);
      return;
    }

    if (component instanceof Hao2dAnimation) {
      this.pushHao2dCreate(entity, component);
      return;
    }

    if (component instanceof MeshRenderer) {
      const desc = component.desc;
      if (desc.customGeometry) {
        // 合批网格：先建空对象，再把顶点缓冲推过去
        this.bridge.CreateObject(entity.id, 'empty', '', 1, 1, 1);
        this.pushCustomGeometry(entity.id, desc.customGeometry, desc.geometryKey ?? '');
      } else {
        const kind = toUnityKind(desc.primitive, desc.asset);
        const size = desc.size ?? { x: 1, y: 1, z: 1 };
        this.bridge.CreateObject(entity.id, kind, desc.asset ?? '', size.x, size.y, size.z);
      }
      this.pushMeshAppearance(entity, component);
      this.meshVersions.set(entity.id, component.version);
      this.geometryVersions.set(entity.id, component.geometryVersion);
      this.meshVisibleVersions.set(entity.id, component.visibleVersion);
      this.bridge.SetMeshVisible(entity.id, component.visible);
      return;
    }

    if (component instanceof LineSet) {
      this.pushLines(entity, component);
      return;
    }

    if (component instanceof ParticleSystem) {
      // 复用 MeshRenderer 的动态几何通道：quad 顶点 + 顶点色由 core 每帧生成，
      // unlit/混合在 C# 侧按对象 id 配置，不新增桥方法；billboard 不能开（原因见下）。
      const desc = component.desc;
      this.bridge.CreateObject(entity.id, 'empty', '', 1, 1, 1);
      this.pushCustomGeometry(entity.id, component.geometry, 'particles');
      this.bridge.SetMeshRenderMode(entity.id, desc.blending, true);
      this.bridge.SetMeshColor(entity.id, 0xffffff, 0, 0, 1);
      if (desc.texture) this.bridge.SetMeshTexture(entity.id, desc.texture, 1, 1);
      // 不要给粒子开 billboard：quad 顶点是按各粒子的绝对位置生成的（不是围绕实体原点），
      // TickBillboards 会把整块 Visual 转到相机朝向，顶点就会绕原点二次旋转 → 粒子整体错位。
      // 框架相机固定朝 -Z，本地 XY 平面的 quad 天然正对相机；three 端 Points 更不需要它。
      this.bridge.SetMeshVisible(entity.id, component.enabled);
      this.particleVersions.set(entity.id, component.geometryVersion);
      return;
    }

    if (component instanceof Camera) {
      this.pushCamera(entity.id, component);
      return;
    }

    if (component instanceof Light) {
      this.pushLight(entity, component);
      this.lightVersions.set(entity.id, component.version);
    }
  }

  protected override handleComponentRemoved(entity: Entity, component: IComponent): void {
    if (component instanceof MeshRenderer) {
      // 保留 GameObject，仅移除外观（简化处理：回到 empty）
      this.bridge.CreateObject(entity.id, 'empty', '', 1, 1, 1);
      this.meshVersions.delete(entity.id);
    } else if (component instanceof Camera) {
      this.cameraVersions.delete(entity.id);
    } else if (component instanceof Light) {
      this.lightVersions.delete(entity.id);
    } else if (component instanceof Animation) {
      // 组件被摘掉后 C# 侧不该继续推进这条 graph
      this.animationVersions.delete(entity.id);
      this.bridge.ClearAnimation(entity.id);
    } else if (component instanceof Hao2dAnimation) {
      this.hao2dVersions.delete(entity.id);
      this.bridge.Hao2DClear(entity.id);
    } else if (component instanceof LineSet) {
      this.lineVersions.delete(entity.id);
      this.bridge.ClearLines(entity.id);
    } else if (component instanceof ParticleSystem) {
      // 回到空对象：网格留在 C# 侧被 CreateObject 覆盖，索引在这里丢掉
      this.bridge.SetMeshBillboard(entity.id, false);
      this.bridge.CreateObject(entity.id, 'empty', '', 1, 1, 1);
      this.particleVersions.delete(entity.id);
      this.geometryKeys.delete(entity.id);
    }
  }

  protected override handleActiveChanged(entity: Entity, active: boolean): void {
    this.bridge.SetActive(entity.id, active);
  }

  /**
   * 每帧检查动画组件版本：`play()/stop()/setSpeed()` 之后才重新下发，
   * 播放进度完全由 C# 侧按 dt 推进，这里不做任何逐帧调用。
   */
  protected override handleUpdate(): void {
    for (const entity of this._entities) {
      const animation = entity.getComponent(Animation);
      if (!animation) continue;
      if (this.animationVersions.get(entity.id) === animation.version) continue;
      this.pushAnimation(entity, animation);
    }

    for (const entity of this._entities) {
      const hao2d = entity.getComponent(Hao2dAnimation);
      if (!hao2d) continue;
      if (this.hao2dVersions.get(entity.id) === hao2d.version) continue;
      this.pushHao2dOps(entity, hao2d);
    }
  }

  /** 把 Animation 组件推给 C#；模型路径来自同一个实体上的 MeshRenderer */
  private pushAnimation(entity: Entity, animation: Animation): void {
    const asset = entity.getComponent(MeshRenderer)?.desc.asset;
    if (!asset) return;

    // 层列表压成一条字符串：切一次动作只花一次跨语言调用
    const payload = encodeAnimationPayload(animation.layers, animation.speed);
    this.bridge.SetAnimation(entity.id, asset, payload, animation.fade, animation.isPlaying);
    this.animationVersions.set(entity.id, animation.version);
  }

  // ---- Hao2D（2D 骨骼动画）----

  /** 创建 Hao2D 渲染组件：初始动画 / 皮肤走创建参数，之后的命令走版本号 drain */
  private pushHao2dCreate(entity: Entity, component: Hao2dAnimation): void {
    // 防御：模拟桥（verify-unity）或旧桥程序集没有这批方法时静默跳过，别让游戏崩掉
    if (typeof this.bridge.Hao2DCreate !== 'function') return;
    const path = assertResPath(component.path);
    this.bridge.Hao2DCreate(
      entity.id,
      path,
      component.initialClip,
      component.loop,
      component.initialSkin,
      component.unitScale,
    );
    this.hao2dVersions.set(entity.id, component.version);
    this.pushHao2dOps(entity, component);
  }

  /** 把组件积压的离散命令逐条下发（每条一次跨语言调用，量级是玩家操作而非每帧） */
  private pushHao2dOps(entity: Entity, component: Hao2dAnimation): void {
    if (typeof this.bridge.Hao2DPlay !== 'function') return;
    for (const op of component.drainPending()) {
      switch (op.type) {
        case 'play':
          this.bridge.Hao2DPlay(entity.id, op.clip, op.loop);
          break;
        case 'crossFade':
          this.bridge.Hao2DCrossFade(entity.id, op.clip, op.duration, op.loop);
          break;
        case 'paused':
          this.bridge.Hao2DSetPaused(entity.id, op.value);
          break;
        case 'seek':
          this.bridge.Hao2DSeek(entity.id, op.time);
          break;
        case 'skin':
          this.bridge.Hao2DSetSkin(entity.id, op.name);
          break;
        case 'slotAttachment':
          this.bridge.Hao2DSetSlotAttachment(entity.id, op.slot, op.attachment);
          break;
        case 'slotVisible':
          this.bridge.Hao2DSetSlotVisible(entity.id, op.slot, op.visible);
          break;
        case 'slotDisplayIndex':
          this.bridge.Hao2DSetSlotDisplayIndex(entity.id, op.slot, op.displayIndex, op.force);
          break;
      }
    }
    this.hao2dVersions.set(entity.id, component.version);
  }

  protected override handleLateUpdate(): void {
    this.syncTransforms();
    this.syncComponents();
  }

  // ---- 同步 ----

  private syncTransforms(): void {
    for (const entity of this._entities) {
      // 父子关系变化
      const parentTransform = entity.transform.parent as object | null;
      const desiredParentId = parentTransform
        ? (this.objectIds.get(parentTransform) ?? -1)
        : -1;
      if (this.parentIds.get(entity.id) !== desiredParentId) {
        this.parentIds.set(entity.id, desiredParentId);
        this.bridge.SetParent(entity.id, desiredParentId);
      }

      const signature = this.signatures.get(entity.id) ?? new Float32Array(TRANSFORM_STRIDE);
      const previous = signature.slice();
      this.readTransform(entity, signature);

      let changed = false;
      for (let i = 0; i < TRANSFORM_STRIDE; i++) {
        if (previous[i] !== signature[i]) {
          changed = true;
          break;
        }
      }
      if (!changed) continue;

      const t = entity.transform;
      this.bridge.SetTransform(
        entity.id,
        t.position.x,
        t.position.y,
        t.position.z,
        t.rotation.x,
        t.rotation.y,
        t.rotation.z,
        t.rotation.w,
        t.scale.x,
        t.scale.y,
        t.scale.z,
      );
    }
  }

  private syncComponents(): void {
    for (const entity of this._entities) {
      const mesh = entity.getComponent(MeshRenderer);
      if (mesh) {
        if (this.meshVersions.get(entity.id) !== mesh.version) {
          this.pushMeshAppearance(entity, mesh);
          // 合批几何换了内容（geometryKey 变化）要重新推顶点缓冲。
          // 动态几何的逐帧顶点更新走 geometryVersion（见下），这里只处理「换了另一份几何」。
          const geometry = mesh.desc.customGeometry;
          if (geometry) {
            const key = mesh.desc.geometryKey ?? '';
            if (this.geometryKeys.get(entity.id) !== key) {
              this.pushCustomGeometry(entity.id, geometry, key);
            }
          }
          this.meshVersions.set(entity.id, mesh.version);
        }
        // 动态几何（拖尾 / 布料）：材质没变，只推一次 UpdateMeshGeometry（复用同一份 Mesh）
        if (this.geometryVersions.get(entity.id) !== mesh.geometryVersion) {
          const geometry = mesh.desc.customGeometry;
          if (geometry) this.pushCustomGeometry(entity.id, geometry, mesh.desc.geometryKey ?? '');
          this.geometryVersions.set(entity.id, mesh.geometryVersion);
        }
        if (this.meshVisibleVersions.get(entity.id) !== mesh.visibleVersion) {
          this.bridge.SetMeshVisible(entity.id, mesh.visible);
          this.meshVisibleVersions.set(entity.id, mesh.visibleVersion);
        }
      }

      const camera = entity.getComponent(Camera);
      if (camera && this.cameraVersions.get(entity.id) !== camera.version) {
        this.pushCamera(entity.id, camera);
        this.cameraVersions.set(entity.id, camera.version);
      }

      const light = entity.getComponent(Light);
      if (light && this.lightVersions.get(entity.id) !== light.version) {
        this.pushLight(entity, light);
        this.lightVersions.set(entity.id, light.version);
      }

      const line = entity.getComponent(LineSet);
      if (line && this.lineVersions.get(entity.id) !== line.version) {
        this.pushLines(entity, line);
      }

      // 粒子：每帧只推一次顶点 + 颜色（复用同一份 Mesh），不重下材质
      const particles = entity.getComponent(ParticleSystem);
      if (particles && this.particleVersions.get(entity.id) !== particles.geometryVersion) {
        this.pushCustomGeometry(entity.id, particles.geometry, 'particles');
        this.particleVersions.set(entity.id, particles.geometryVersion);
      }
    }
  }

  private pushMeshAppearance(entity: Entity, mesh: MeshRenderer): void {
    const desc = mesh.desc;
    const blending = desc.blending ?? ((desc.opacity ?? 1) < 1 ? 'alpha' : 'opaque');
    const repeat = desc.textureRepeat ?? { x: 1, y: 1 };

    // 渲染层级：整个 Visual 子树（含模型 Prefab 的子物体）一起挪
    if (desc.layer !== undefined) this.callOptional('SetObjectLayer', entity.id, desc.layer);

    // 先定材质形态（unlit / 混合），再上色，避免颜色写在即将被替换的材质上
    this.bridge.SetMeshRenderMode(entity.id, blending, desc.unlit ?? false);
    this.bridge.SetMeshColor(
      entity.id,
      desc.color ?? 0xcccccc,
      desc.metalness ?? 0,
      desc.roughness ?? 0.6,
      desc.opacity ?? 1,
    );

    // 空字符串表示清除：从有贴图的材质换成无贴图时不会残留上一张
    this.bridge.SetMeshTexture(entity.id, desc.texture ?? '', repeat.x, repeat.y);

    // 附加槽位只有 PBR 材质采样；unlit 下不采样，省三次跨语言调用
    if (!desc.unlit) {
      this.bridge.SetMeshNormalMap(entity.id, desc.normalMap ?? '', desc.normalScale ?? 1);
      this.bridge.SetMeshOrmMap(entity.id, desc.ormMap ?? '');
      this.bridge.SetMeshEmission(entity.id, desc.emissive ?? 0, desc.emissiveMap ?? '');
    }

    this.bridge.SetMeshBillboard(entity.id, desc.billboard ?? false);

    // 阴影开关必须下发：three 端是 castShadow ?? true / receiveShadow ?? true，
    // Unity 侧原先一律 On，导致 castShadow:false 的物件在 Unity 里照样投影。
    // 用 callOptional：旧桥没有该方法时静默降级，不会让整帧抛错。
    this.callOptional('SetMeshShadows', entity.id, desc.castShadow ?? true, desc.receiveShadow ?? true);

    // 实例化：矩阵只在版本变化时重传（InstancedMesh 的实例数固定，增减要重建）
    if (desc.instances) {
      const matrices = desc.instances.matrices;
      this.bridge.SetMeshInstances(entity.id, encodeInstanceMatrices(matrices), Math.floor(matrices.length / 16));
    } else {
      this.bridge.ClearMeshInstances(entity.id);
    }
  }

  /** 线段：顶点数 < 2 时直接清掉（C# 侧不建空网格） */
  private pushLines(entity: Entity, component: LineSet): void {
    const desc = component.desc;
    const encoded = encodeLines(desc);

    if (encoded.vertexCount < 2) {
      this.bridge.ClearLines(entity.id);
    } else {
      this.bridge.SetLines(entity.id, encoded.positions, encoded.colors, desc.topology, desc.color, desc.opacity);
    }

    this.lineVersions.set(entity.id, component.version);
  }

  /**
   * 推一遍合批几何（镜像 + 反绕序后 base64 编码）。
   *
   * 动态几何（布料）已经有 Mesh 时只推顶点与法线，复用同一份 Mesh；
   * 否则走全量创建。
   */
  private pushCustomGeometry(entityId: number, geometry: CustomGeometry, key: string): void {
    const alreadyPushed = this.geometryKeys.has(entityId);
    if (geometry.dynamic && alreadyPushed) {
      const update = encodeGeometryUpdate(geometry);
      this.bridge.UpdateMeshGeometry(entityId, update.positions, update.normals, update.colors);
    } else {
      const encoded = encodeCustomGeometry(geometry);
      this.bridge.SetMeshGeometry(
        entityId,
        encoded.positions,
        encoded.normals,
        encoded.uvs,
        encoded.indices,
        encoded.colors,
      );
    }
    this.geometryKeys.set(entityId, key);
  }

  private pushLight(entity: Entity, light: Light): void {
    const desc = light.desc;
    this.bridge.SetLight(
      entity.id,
      desc.type ?? 'directional',
      desc.color ?? 0xffffff,
      desc.intensity ?? 1,
      desc.range ?? 50,
      desc.castShadow ?? false,
    );
    // 光照层级：C# 侧同步 Light.cullingMask（只照这一层），模拟桥没有该方法时静默跳过
    if (desc.layer !== undefined) this.callOptional('SetObjectLayer', entity.id, desc.layer);
  }

  /**
   * 相机下发：基础参数走 SetCamera；剔除掩码与离屏渲染目标走新桥方法
   * （RawImage 以 `rt://<相机实体 id>` 引用其 RenderTexture）。
   * 旧桥 / 模拟桥没有新方法时静默降级，不影响基础渲染。
   */
  private pushCamera(entityId: number, camera: Camera): void {
    const desc = camera.desc;
    this.bridge.SetCamera(
      entityId,
      desc.fov ?? 60,
      desc.near ?? 0.1,
      desc.far ?? 1000,
      desc.orthographic ?? false,
      desc.clearColor ?? 0x0b0d12,
    );
    if (desc.cullingMask !== undefined) {
      this.callOptional('SetCameraLayerMask', entityId, desc.cullingMask);
    }
    if (desc.transparencySortMode !== undefined) {
      const sortModeIndex =
        desc.transparencySortMode === 'perspective'
          ? 1
          : desc.transparencySortMode === 'orthographic'
            ? 2
            : 0;
      this.callOptional('SetCameraTransparencySortMode', entityId, sortModeIndex);
    }
    if (desc.renderTexture) {
      this.callOptional(
        'SetCameraRenderTarget',
        entityId,
        desc.renderTexture.width,
        desc.renderTexture.height,
      );
    }
  }

  /** 桥方法是可选能力（旧桥程序集 / 模拟桥可能没有）：缺失时跳过，不抛错 */
  private callOptional(method: string, ...args: unknown[]): void {
    const bridge = this.bridge as unknown as Record<string, ((...rest: unknown[]) => void) | undefined>;
    const fn = bridge[method];
    if (typeof fn === 'function') fn.apply(this.bridge, args);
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
}

function toUnityKind(primitive: string | undefined, asset: string | undefined): UnityObjectKind {
  if (asset) return 'model';
  switch (primitive) {
    case 'sphere':
      return 'sphere';
    case 'plane':
      return 'plane';
    case 'cylinder':
      return 'cylinder';
    case 'capsule':
      return 'capsule';
    case 'cone':
      return 'cone';
    case 'box':
    default:
      return 'box';
  }
}
