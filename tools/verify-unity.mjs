/**
 * Unity 产物冒烟测试（无需 Unity 编辑器）。
 *
 * 用 Mock 桥接在 Node 的 V8 里执行各工程 `Resources/haots/*.bytes` 里的包，
 * 验证：引擎启动、Rapier WASM 加载、物理落体、UI 挂载、按钮注册。
 * 这等价于 Puerts(V8) 环境的运行路径 —— 唯一差别的只是 C# 桥接实现。
 *
 * 每个 Unity 工程单独起一个子进程跑（避免两个包在同一 VM 里互相污染全局状态）：
 *   node tools/verify-unity.mjs                          # 验证全部工程
 *   node tools/verify-unity.mjs --project unity2022-bridge
 */
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { decryptBundle } from './bundle-key.mjs';
import { resolveProjects, root } from './unity-projects.mjs';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const projects = resolveProjects(argValue('--project', 'all'));
/** 要验证的包名：默认是 demo，其它示例用 --bundle 指定 */
const bundleName = argValue('--bundle', 'haotsgame.js');

// 多个工程：逐个起子进程，任一失败则整体失败
if (projects.length > 1) {
  let failed = false;
  for (const project of projects) {
    const child = spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.url), '--project', project, '--bundle', bundleName],
      { stdio: 'inherit' },
    );
    if (child.status !== 0) failed = true;
  }
  process.exitCode = failed ? 1 : 0;
} else {
  await verifyProject(projects[0]);
}

/**
 * 读取要验证的包：优先工程里的 `Resources/haots/<名>.bytes`（先按密文解，失败当明文），
 * 最后退回 `.cache/unity-bundles/` 里的明文副本（构建时一定生成）。
 */
async function readBundle(project, name) {
  const baseName = name.replace(/\.js$/, '');
  const asset = path.join(root, project, 'Assets/HaoTS/Resources/haots', `${baseName}.bytes`);

  try {
    const raw = await readFile(asset);
    try {
      return (await decryptBundle(raw)).toString('utf8');
    } catch {
      /* --no-encrypt 构建出来的是明文 */
      return raw.toString('utf8');
    }
  } catch {
    /* 工程里没有产物，退到缓存 */
  }

  const cached = path.join(root, '.cache/unity-bundles', name);
  return readFile(cached, 'utf8');
}

async function verifyProject(project) {
  const code = await readBundle(project, bundleName);
  const tag = `[${project}]`;

  const objects = new Map();
  const uiNodes = new Map();
  /** UGUI 渲染节点（模拟 HaoTSUGUIBridge 的节点表） */
  const uguiNodes = new Map();
  /** 收到的动画请求（诊断用） */
  const animations = [];
  /** C# → JS 的动画事件回调（模拟 HaoTSBridge.SetAnimationEventCallback） */
  let animationListener = null;
  /** 样式表：styleId → 打包样式串（模拟 C# 的 _styleClasses） */
  const styleClasses = new Map();
  const stats = { create: 0, destroy: 0, transforms: 0, uiNodes: 0, clickable: 0, styles: 0 };
  /** 模拟 IBoxDB（DBHelper）：键值字符串表 */
  const storage = new Map();
  /** 模拟 PhysX 刚体（handle → 位姿） */
  const bodies = new Map();
  /** 模拟 PhysX 角色控制器（handle → 位置/贴地位） */
  const characters = new Map();

  const bridge = {
    Log: (message) => console.log(tag, message),

    CreateObject(id, kind, asset) {
      const existing = objects.get(id);
      if (existing) {
        existing.kind = kind;
        existing.asset = asset;
      } else {
        objects.set(id, { kind, asset, pos: [0, 0, 0], active: true });
      }
      stats.create++;
    },
    DestroyObject(id) {
      objects.delete(id);
      stats.destroy++;
    },
    SetActive(id, active) {
      const object = objects.get(id);
      if (object) object.active = active;
    },
    SetTransform(id, px, py, pz) {
      const object = objects.get(id);
      if (object) object.pos = [px, py, pz];
      stats.transforms++;
    },
    SetParent() {},
    SetMeshColor() {},
    SetMeshVisible() {},

    // Hao2D（2D 骨骼动画）：验收环境没有真实渲染，命令全部 no-op，
    // 只保证桥面齐全（游戏代码在 menu 相位挂 Hao2dAnimation 时不至于崩）
    Hao2DCreate() {},
    Hao2DPlay() {},
    Hao2DCrossFade() {},
    Hao2DSetPaused() {},
    Hao2DSeek() {},
    Hao2DSetSkin() {},
    Hao2DSetSlotAttachment() {},
    Hao2DSetSlotVisible() {},
    Hao2DSetSlotDisplayIndex() {},
    Hao2DClear() {},
    SetHao2dEventCallback() {},
    SetMeshTexture() {},
    SetMeshRenderMode() {},
    SetMeshBillboard() {},
    SetMeshNormalMap() {},
    SetMeshOrmMap() {},
    SetMeshEmission() {},
    SetLines() {},
    ClearLines() {},
    SetMeshInstances() {},
    ClearMeshInstances() {},
    TickInstances() {},
    InstanceGroupCount: 0,

    /** 静态合批：把 base64 长度换算回顶点/索引数，便于断言「确实走了合批」 */
    SetMeshGeometry(id, positions, _normals, _uvs, indices, colors) {
      const byteLength = (text) => {
        if (!text) return 0;
        const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
        return Math.floor((text.length * 3) / 4) - padding;
      };
      const vertexCount = byteLength(positions) / 12;
      const indexCount = byteLength(indices) / 4;
      const object = objects.get(id);
      if (object) {
        object.kind = 'custom';
        object.vertices = vertexCount;
        object.indices = indexCount;
        if (colors) object.colors = byteLength(colors) / 12;
      }
      if (colors) stats.vertexColors = (stats.vertexColors ?? 0) + 1;
      stats.merged = (stats.merged ?? 0) + 1;
      stats.mergedVertices = (stats.mergedVertices ?? 0) + vertexCount;
    },

    /** 动态几何（布料 / 粒子）：每帧只推顶点、法线与可选的顶点色 */
    UpdateMeshGeometry(id, positions, _normals, colors) {
      const byteLength = (text) => {
        const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
        return Math.floor((text.length * 3) / 4) - padding;
      };
      const object = objects.get(id);
      if (object) {
        object.vertices = byteLength(positions) / 12;
        object.updates = (object.updates ?? 0) + 1;
      }
      stats.geometryUpdates = (stats.geometryUpdates ?? 0) + 1;
      if (colors) stats.vertexColorUpdates = (stats.vertexColorUpdates ?? 0) + 1;
    },

    SetCamera() {},
    SetLight() {},

    IsKeyDown: () => false,
    IsKeyPressed: () => false,
    IsKeyReleased: () => false,
    GetMouseX: () => 0,
    GetMouseY: () => 0,
    GetMouseDeltaX: () => 0,
    GetMouseDeltaY: () => 0,
    GetMouseWheel: () => 0,
    GetMouseButtons: () => 0,

    // 指针（虚拟摇杆）：模拟成"未按下"
    PollPointer() {},
    GetPointerPressed: () => false,
    GetPointerReleased: () => false,
    GetPointerX: () => 0,
    GetPointerY: () => 0,
    GetPointerDownX: () => 0,
    GetPointerDownY: () => 0,

    // 多点触控：冒烟环境模拟「始终没有触摸」
    PollTouches() {},
    GetTouchCount: () => 0,
    GetTouchId: () => -1,
    GetTouchX: () => 0,
    GetTouchY: () => 0,
    GetTouchPressed: () => false,
    GetTouchReleased: () => false,

    // 控制台输入串（HaoTSBridge.GetInputString）
    GetInputString: () => '',

    LoadAsset(_path, callback) {
      callback(false, -1);
    },

    PlayAudio: () => 0,
    StopAudio() {},
    StopAllAudio() {},
    SetMasterVolume() {},

    UICreateNode(id, parentId, type) {
      uiNodes.set(id, { parentId, type });
      stats.uiNodes++;
    },
    UISetStyle() {
      stats.styles++;
      stats.styleCalls = (stats.styleCalls ?? 0) + 1;
    },
    UISetStyles(id, packed) {
      stats.styles += packed.split('\u001f').length;
      stats.styleCalls = (stats.styleCalls ?? 0) + 1;
      const node = uiNodes.get(id);
      if (node) node.style = packed;
    },
    UIRemoveNode(id) {
      uiNodes.delete(id);
    },
    UISetStyleClass(styleId, packed) {
      styleClasses.set(styleId, packed);
    },
    UISetStyleIds(packed) {
      // 一次调用 = 一批；styles 记「实际生效的节点数」
      stats.styleCalls = (stats.styleCalls ?? 0) + 1;
      for (const pair of packed.split('\u001f')) {
        if (!pair) continue;
        const styleId = Number(pair.split(':')[1]);
        if (!styleClasses.has(styleId)) continue;
        stats.styles++;
      }
    },
    // 骨骼动画：记录层数与参数，冒烟阶段不验证播放（真机/编辑器里另有模型自检）
    SetAnimation(id, asset, payload, fade, playing) {
      animations.push({
        id,
        asset,
        layers: payload ? payload.split('\u001e').length : 0,
        fade,
        playing,
      });
    },
    SetAnimationEventCallback(callback) {
      animationListener = callback;
    },
    ClearAnimation() {},

    // 环境贴图（IBL）：冒烟环境没有 Resources 资产，如实返回 false 让游戏走降级分支
    SetEnvironment: () => false,
    ClearEnvironment() {},
    UISetText() {},
    UISetImage() {},
    UISetVisible() {},
    UISetClickable() {
      stats.clickable++;
    },
    UIClear() {
      uiNodes.clear();
    },

    // ---- UGUI（core 的 uGUI 复刻）：模拟 C# HaoTSUGUIBridge 的节点/组件通道 ----
    // UGUI 走的是「TS 算布局 + 渲染器消费 diff」，与旧 UIToolkit 声明式通道并存。
    // 这里只记录节点树与调用规模，样式/图片/文本参数不展开校验（真机另有自检）。
    UGUICreateNode(id, parentId, type, active) {
      uguiNodes.set(id, { parentId, type, active: active !== false });
      stats.uiNodes++;
      stats.uguiNodes = (stats.uguiNodes ?? 0) + 1;
    },
    UGUIMoveNode(_id, parentId, siblingIndex) {
      const node = uguiNodes.get(_id);
      if (node) {
        node.parentId = parentId;
        node.siblingIndex = siblingIndex;
      }
    },
    UGUIRemoveNode(id) {
      uguiNodes.delete(id);
    },
    UGUISetActive(id, active) {
      const node = uguiNodes.get(id);
      if (node) node.active = active;
    },
    UGUISetGraphicVisible() {},
    UGUISetRect() {
      stats.uguiRects = (stats.uguiRects ?? 0) + 1;
    },
    UGUISetScale() {
      // localScale 下发（弹窗入场缩放/按压回弹/得分脉冲走 UGUISetScale）
      stats.uguiScales = (stats.uguiScales ?? 0) + 1;
    },
    UGUISetColor() {},
    UGUISetSprite() {},
    UGUISetMaterial() {},
    UGUISetTexture() {},
    UGUISetUVRect() {},
    UGUISetText() {
      stats.uguiTexts = (stats.uguiTexts ?? 0) + 1;
    },
    UGUISetEffects() {},
    UGUISetClipRect() {},
    UGUISetImage() {},
    UGUISetTextStyle() {},
    UGUISetTextOverflow() {},
    // 文本描边（SDF 材质）：记录调用规模，便于确认新通道被走到
    UGUISetTextOutline(_id, width) {
      if (width > 0) stats.uguiTextOutlines = (stats.uguiTextOutlines ?? 0) + 1;
    },
    UGUISetCanvas() {},
    UGUISetCanvasWorld() {},
    UGUISetCanvasCamera() {},

    // 存储（C# 侧由 DBHelper 实现，这里用 Map 模拟）
    StorageGet: (key) => storage.get(key) ?? '',
    StorageSet: (key, value) => storage.set(key, value),
    StorageHas: (key) => storage.has(key),
    StorageDelete: (key) => storage.delete(key),
    StorageClear: () => storage.clear(),

    // 物理（Unity PhysX 回退）：Node 里有 WebAssembly，正常会走 Rapier，
    // 这里保留桩，保证将来有游戏在无 WASM 环境下也能冒烟
    PhysicsConfigure: () => {},
    PhysicsCreateBody: (handle) => bodies.set(handle, { position: [0, 0, 0], rotation: [0, 0, 0, 1] }),
    PhysicsDestroy: (handle) => bodies.delete(handle),
    PhysicsSetPosition: (handle, x, y, z) => {
      const body = bodies.get(handle);
      if (body) body.position = [x, y, z];
    },
    PhysicsSetRotation: (handle, x, y, z, w) => {
      const body = bodies.get(handle);
      if (body) body.rotation = [x, y, z, w];
    },
    PhysicsGetPositionX: (handle) => bodies.get(handle)?.position[0] ?? 0,
    PhysicsGetPositionY: (handle) => bodies.get(handle)?.position[1] ?? 0,
    PhysicsGetPositionZ: (handle) => bodies.get(handle)?.position[2] ?? 0,
    PhysicsGetRotationX: (handle) => bodies.get(handle)?.rotation[0] ?? 0,
    PhysicsGetRotationY: (handle) => bodies.get(handle)?.rotation[1] ?? 0,
    PhysicsGetRotationZ: (handle) => bodies.get(handle)?.rotation[2] ?? 0,
    PhysicsGetRotationW: (handle) => bodies.get(handle)?.rotation[3] ?? 1,
    PhysicsReadPoses: () =>
      [...bodies.entries()]
        .map(([handle, body]) => [handle, ...body.position, ...body.rotation].join(','))
        .join(';'),
    PhysicsSetLinearVelocity: () => {},
    PhysicsGetLinearVelocityX: () => 0,
    PhysicsGetLinearVelocityY: () => 0,
    PhysicsGetLinearVelocityZ: () => 0,
    PhysicsSetAngularVelocity: () => {},
    PhysicsApplyImpulse: () => {},
    PhysicsRaycast: () => false,

    // 角色控制器：桩实现（位移不生效，但路径会被走到，能抓到参数个数/顺序错误）
    PhysicsCreateCharacter: (handle, _objectId, _radius, _height, _slope, _step, x, y, z) => {
      characters.set(handle, { position: [x, y, z], grounded: 0 });
    },
    PhysicsMoveCharacter: (handle, dx, dy, dz) => {
      const character = characters.get(handle);
      if (!character) return 0;
      character.position = [
        character.position[0] + dx,
        character.position[1] + dy,
        character.position[2] + dz,
      ];
      return character.grounded;
    },
    PhysicsCharacterPose: (handle) => (characters.get(handle)?.position ?? []).join(','),
    PhysicsCharacterSetPosition: (handle, x, y, z) => {
      const character = characters.get(handle);
      if (character) character.position = [x, y, z];
    },
    PhysicsCharacterSetEnabled: () => {},
    PhysicsDestroyCharacter: (handle) => characters.delete(handle),
    PhysicsCharacterCount: 0,
    PhysicsHitDistance: 0,
    PhysicsHitPointX: 0,
    PhysicsHitPointY: 0,
    PhysicsHitPointZ: 0,
    PhysicsHitNormalX: 0,
    PhysicsHitNormalY: 0,
    PhysicsHitNormalZ: 0,
    PhysicsHitBodyHandle: 0,

    GetScreenWidth: () => 1280,
    GetScreenHeight: () => 720,
    // 设备 DPI（CanvasScaler.ConstantPhysicalSize 用）：冒烟环境按标准屏 96 处理
    GetDeviceDPI: () => 96,
    // UGUI 视口（C# 侧返回屏幕像素，冒烟环境模拟一块 1280×720 的屏）
    UGUIGetScreenWidth: () => 1280,
    UGUIGetScreenHeight: () => 720,
  };

  vm.runInThisContext(code, { filename: `haotsgame.js (${project})` });

  if (typeof globalThis.HaoTSMainStart !== 'function' || typeof globalThis.HaoTSFrame !== 'function') {
    throw new Error(
      `${tag} 产物未导出 HaoTSMainStart / HaoTSFrame，检查 games/<游戏名>/src/unity/main.ts`,
    );
  }

  await globalThis.HaoTSMainStart(bridge);

  // 跑 2 秒模拟帧（120 帧 @60fps）
  for (let i = 0; i < 120; i++) {
    globalThis.HaoTSFrame(1 / 60);
  }

  const spheres = [...objects.values()].filter((o) => o.kind === 'sphere');
  const ground = [...objects.values()].find((o) => o.kind === 'box');
  const isDemoBundle = bundleName === 'haotsgame.js';

  const problems = [];
  // ---- 通用断言：任何示例都应满足 ----
  if (objects.size < 10) problems.push(`场景对象过少：${objects.size}`);
  // 只确认 transform 同步链路在工作。不要求「每个对象都同步一次」：
  // 环境光、纯数据实体没有位移，本来就不会触发同步。
  if (stats.transforms < Math.min(10, objects.size)) {
    problems.push(`transform 同步次数过少：${stats.transforms}（对象 ${objects.size}）`);
  }
  if (stats.uiNodes < 5) problems.push(`UI 节点过少：${stats.uiNodes}`);
  // UGUI 路径没有 UISetClickable 通道（点击是 TS 侧 Button 组件，渲染器不可见），
  // 只要建出了 UGUI 节点即视为 UI 挂载链路正常。
  if (stats.clickable < 1 && (stats.uguiNodes ?? 0) === 0) {
    problems.push(`按钮未注册点击：${stats.clickable}`);
  }

  // 内容定宽的按钮必须显式下发 flexGrow/flexShrink=0，
  // 否则 Unity 端会被父级平均分配宽度（HUD 上那些固定宽高的图标按钮不算）
  for (const [id, node] of uiNodes) {
    if (node.type !== 'button' || !node.style) continue;
    if (node.style.includes('width=')) continue;
    if (!node.style.includes('flexGrow=0') || !node.style.includes('flexShrink=0')) {
      problems.push(`按钮 #${id} 缺少按内容定宽样式：${node.style.replaceAll('\u001f', ' | ').slice(0, 160)}`);
      break;
    }
  }

  // ---- 带自检钩子的游戏：直接读状态（字段按约定出现才校验，框架不绑定任何具体游戏） ----
  const readState =
    typeof globalThis.HaoTSGameState === 'function' ? globalThis.HaoTSGameState : null;
  if (readState) {
    const state = readState() ?? {};
    console.log(`${tag} 游戏状态:`, JSON.stringify(state));

    // 状态字段「出现才校验」：不同示例的状态形状不同，框架不绑定任何具体游戏
    const isFps = typeof state.boxes === 'number' || typeof state.enemies === 'number';
    const isParity = Array.isArray(state.modules);

    if (isFps) {
      if (typeof state.boxes !== 'number' || state.boxes < 10) {
        problems.push(`关卡盒体过少：${state.boxes}`);
      }
      if (typeof state.enemies !== 'number' || state.enemies < 4) {
        problems.push(`机器人数异常：${state.enemies}`);
      }
      if (state.started !== false) {
        problems.push(`未点击开始时 started 应为 false，实际 ${state.started}`);
      }
      if (state.gameOver !== false) {
        problems.push(`开局不应是 gameOver，实际 ${state.gameOver}`);
      }
      if (!state.player || typeof state.player.y !== 'number') {
        problems.push('缺少玩家位置状态');
      } else if (Math.abs(state.player.y) > 1) {
        problems.push(`玩家初始高度异常：${state.player.y}（应站在地面 y≈0）`);
      }
      if (state.health !== 100) {
        problems.push(`初始生命异常：${state.health}`);
      }
    }

    if (isParity) {
      if (typeof state.module !== 'string' || !state.modules.includes(state.module)) {
        problems.push(`对照项目当前模块异常：${state.module}`);
      }
      if (!Array.isArray(state.notes) || state.notes.length === 0) {
        problems.push('对照项目没有产出任何模块说明（模块可能没构建）');
      }

      // 逐个切模块：每个模块都要能在 Unity 后端建出对象，且不抛错
      const select = globalThis.HaoTSParitySelect;
      if (typeof select !== 'function') {
        problems.push('对照项目未导出 HaoTSParitySelect，无法逐模块冒烟');
      } else {
        for (const id of state.modules) {
          if (!select(id)) {
            problems.push(`对照模块切换失败：${id}`);
            continue;
          }

          const next = readState() ?? {};
          if (next.module !== id) problems.push(`切换后模块不符：期望 ${id}，实际 ${next.module}`);
          if (objects.size === 0) problems.push(`对照模块 ${id} 没有创建任何对象`);
        }
      }
    }

    if (state.physics !== 'unity-physics') {
      problems.push(`物理实现异常：${state.physics}（Unity 端应固定 unity-physics）`);
    }
  } else if (!isDemoBundle) {
    problems.push('产物未导出 HaoTSGameState，无法校验游戏状态');
  }

  // 游戏若声明了骨骼动画（SetAnimation 有调用），至少要下发动一次
  if (animations.length === 0 && typeof readState === 'function' && readState()?.enemies > 0) {
    problems.push('游戏声明了敌人但从未下发骨骼动画（模型可能没挂 Animation 组件）');
  }

  // 层列表不能是空的：payload 解析失败时 C# 会静默不播，冒烟阶段就必须暴露
  for (const item of animations) {
    if (!item.layers) problems.push(`动画下发缺少层数据（实体 ${item.id}）`);
  }

  // 模拟 C# 侧回调片段事件：回调必须能容忍不存在的实体（销毁后仍可能在途）
  if (typeof animationListener === 'function') {
    try {
      for (const item of animations) animationListener(item.id, 'Idle', 'step');
      animationListener(-1, 'Idle', 'step');
    } catch (error) {
      problems.push(`动画事件回调抛错：${error.message}`);
    }
  }

  // ---- Demo 专属断言：落球演示的小球必须停在地面 ----
  if (isDemoBundle) {
    if (spheres.length === 0) problems.push('没有创建任何球形物体（落球逻辑未生效）');
    for (const sphere of spheres) {
      const y = sphere.pos[1];
      // 半径 0.35，静止时应落在地面顶部（y≈0.35）
      if (!(y > 0.2 && y < 0.6)) {
        problems.push(`小球未正确落地，y=${y.toFixed(3)}（期望 ≈0.35，说明物理步进异常）`);
      }
    }
  }

  console.log(
    `${tag} 包: ${bundleName} | 对象数: ${objects.size} | 球形: ${spheres.length} | UI 节点: ${stats.uiNodes}（UGUI: ${stats.uguiNodes ?? 0}，rect 下发: ${stats.uguiRects ?? 0}，scale 下发: ${stats.uguiScales ?? 0}，文本: ${stats.uguiTexts ?? 0}）`,
  );
  console.log(
    `${tag} transform 同步次数: ${stats.transforms} | 样式下发: ${stats.styles}（${stats.styleCalls ?? 0} 次调用）| 地面高度: ${ground?.pos?.[1]}`,
  );

  if (problems.length > 0) {
    console.error(`${tag} 失败:`);
    for (const problem of problems) console.error(' -', problem);
    process.exitCode = 1;
  } else {
    console.log(`${tag} 通过：Unity 路径（Puerts 等价环境）启动、物理、UI 均正常。`);
  }
}
