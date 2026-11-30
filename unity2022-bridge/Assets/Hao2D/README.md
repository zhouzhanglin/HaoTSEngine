# Hao2D 使用说明

Hao2D 把 DragonBones / Spine 的骨骼数据（`.json` + 图集）转换成自有的 `.hao2d` 二进制资源，
在 Unity 里提供 **三条互相独立的渲染路径**：

| | 组件 | 渲染方式 | 适用场景 |
|---|---|---|---|
| 1 | `Hao2DRenderer` | `MeshRenderer` + `MeshFilter`，每帧重建 Mesh | 世界空间角色（含 2D 游戏里的大多数角色） |
| 2 | `Hao2DUGUI` | `MaskableGraphic`（UGUI），直接填顶点缓冲 | 界面里的角色立绘、卡牌、头像 |
| 3 | `Hao2DGpu` | 编辑期烘焙顶点动画 → 运行期 `DrawMeshInstanced` | 同屏大量相同角色（最大性能） |

三条路径**完全独立、互不影响**，可以同时存在于一个工程里；同一个角色对象上只挂其中一个即可。

---

## 目录

- [1. 快速上手](#1-快速上手)
- [2. 资源准备与转换](#2-资源准备与转换)
- [3. Hao2DRenderer（世界空间 Mesh）](#3-hao2drenderer世界空间-mesh)
- [4. Hao2DUGUI（UGUI）](#4-hao2duguiugui)
- [5. Hao2DGpu（GPU Instancing）](#5-hao2dgpgpu-instancing)
- [6. 动画控制与事件（通用）](#6-动画控制与事件通用)
- [7. 挂点与调试工具](#7-挂点与调试工具)
- [8. 常见问题](#8-常见问题)
- [9. 代码结构](#9-代码结构)

---

## 1. 快速上手

```
① 把骨骼 JSON（含图集）放进工程
      ↓
② Project 里选中 JSON → 右键 → Assets/Hao2D/Convert to .hao2d
      ↓
③ 选中生成的 .hao2d → 右键 → Assets/Hao2D/Create Hao2DRenderer（或 Create Hao2DUGUI）
      ↓
④ 运行；脚本里调用 Play / CrossFade，订阅 OnEvent 处理帧事件
```

要用 GPU 路径时，第 ③ 步换成：

```
③' 选中 .hao2d → 右键 → Assets/Hao2D/GPU Instancing/烘焙 GPU 资产… → 开始烘焙
      ↓
④' 选中生成的 <名称>_Gpu.asset → 右键 → Assets/Hao2D/Create Hao2DGpu
```

### 三条路径怎么选

| 需求 | 选择 |
|---|---|
| 普通角色、需要与 Sprite 正确穿插、要换皮肤 | `Hao2DRenderer` |
| 界面（Canvas）里的角色 | `Hao2DUGUI` |
| 同屏几十/几万个相同角色、CPU 吃紧 | `Hao2DGpu` |
| 需要运行期换皮肤 / 换附件 | `Hao2DRenderer` 或 `Hao2DUGUI`（GPU 路径不支持） |

---

## 2. 资源准备与转换

### 2.1 支持的源格式

| 格式 | 数据文件 | 图集 |
|---|---|---|
| DragonBones | 骨骼 `.json`（含 `"armature"`） | 同目录**全部**含 `"SubTexture"` 的 `.json` —— DB 一张图集 = 一个 `texture_N.json`，多张会自动合并 |
| Spine | 骨骼 `.json`（含 `"skeleton"`） | 同目录 `*.atlas.txt`（或 `*.atlas`） |
| Hao2D 运行时导出 | `<骨架>_ske.json`（含 `"hao2d-ske"`） | 同目录 `<项目>_atlas.json` + 图集页 `<项目>_0.png`…（Hao2DEditor「导出运行时」一起产出，**UV 已重映射好**） |

> **运行时导出**：在 Hao2DEditor 里用「导出运行时」得到 `<骨架>_ske.json` + `<项目>_atlas.json` + 若干 png，
> 把这几个文件一起拷进工程，选中 `*_ske.json` 执行同一个 `Convert to .hao2d` 即可 ——
> 输出 `<骨架>.hao2d`（去掉 `_ske` 后缀）与并列材质。这类数据与当前 `.hao2d`（`Hao2DCodec.Version = 10`）字段同构，
> 转换**不做采样烘焙、不重新打包图集**。
> ske 里的 `nested[].file` 指向的子骨架 `*_ske.json` 只要在同目录，会被**自动一起转换**（递归）；
> 子骨架缺失时父骨架照常生成，只是对应 display 不渲染，Console 会给出提示。

### 2.2 转换：`Assets/Hao2D/Convert to .hao2d`

在 Project 窗口选中骨骼 JSON → 右键 → **`Assets/Hao2D/Convert to .hao2d`**。

- 自动判别格式（按内容，不按文件名）；
- 输出到 **JSON 同目录、同名** 的 `.hao2d`（已存在则替换）；
- 有嵌套子骨架时，会把 `nested[].file` 指向的 `*_ske.json`（同目录）**一起转换**，并按「子 → 父」顺序导入；
- 同时在该目录生成 **并列材质** `<纹理名>_Hao2D.mat`（`Sprites/Default` + 对应贴图），
  已存在的材质**不会被改动**，所以你可以放心改它的 shader / 参数；
- `.hao2d` 由 `Hao2DImporter`（ScriptedImporter）导入为 `Hao2DAsset`：
  贴图按 `textureNames` 在同目录按名字查找，材质优先引用并列 `.mat`，找不到才在资源内部建一个子资产材质。

补材质菜单：选中 `.hao2d` → 右键 → **`Assets/Hao2D/生成 / 更新并列材质`**（只补缺的，不动已有）。

Spine 的动画由**官方运行库逐帧采样烘焙**（两个菜单入口分别是 30fps / 60fps），之后自动压两轮：

1. **关键帧简化** —— 删掉可用直线近似替代的中间帧（阈值取视觉无损量级：位置 `1e-4` 世界单位 ≈ 0.01 像素、旋转 `0.05°`）；
2. **冗余通道删除** —— 某骨骼在某动画里**一次都没被 K 过**、采样值恒等于 setup 时，整条轨道删掉。
   实测在官方示例上可删 **35%~87%**（`Hero`：44 骨骼 / 12 动画 → **86.7%**，其中 `fall`/`jump` 达 94%）。
   判定用运行库的 `anim.Timelines`（不解析 JSON），**原数据里确实有该通道的轨道一律保留**
   （删了会让换动画 / crossfade 时残留上一个动画的值）；物理骨骼因采样值 ≠ setup 也不会被误删。

DragonBones 走时间轴解析，不做采样烘焙，因此与采样率无关。

> **注意**：`.hao2d` 不做向后兼容（当前 `Hao2DCodec.Version = 10`）。
> 用旧版本导出的文件导入会报 `unsupported version` 并变成空资源 ——
> 在它对应的 JSON 上重新执行一次 `Convert to .hao2d` 即可。

### 2.3 一键创建对象

选中 `.hao2d` 后右键菜单：

| 菜单 | 效果 |
|---|---|
| `Assets/Hao2D/Create Hao2DRenderer` | 在当前 Scene 视图中心创建一个挂着 `Hao2DRenderer` 的对象（自带 `MeshFilter`/`MeshRenderer`），asset 已引用，并自动播放第一个动画 |
| `Assets/Hao2D/Create Hao2DUGUI` | 在场景里已有的 Canvas 下（没有就新建一个 Overlay Canvas）创建一个 `Hao2DUGUI` 对象 |
| `Assets/Hao2D/Create Hao2DGpu` | 创建 `Hao2DGpu` 对象（需要选中 **GPU 烘焙产物**，不是 `.hao2d`） |

> **多边形遮罩**：`.hao2d` 自 v7 起支持 Spine 的 `clipping` 附件。`Hao2DRenderer` / `Hao2DUGUI`
> 在 `MeshBuilder` 里做 CPU 三角形裁剪（不依赖 stencil / 额外材质），语义与 Spine 一致：
> 从遮罩插槽开始，到 `end` 插槽之前结束，`end` 为空裁到绘制顺序末尾，同时只支持一个激活遮罩。
> 遮罩支持 `deform`（FFD）轨道：`Hao2DRenderer` / `Hao2DUGUI` 的 CPU 裁剪会同时使用变形后的多边形；
> GPU Instancing 路径不支持动态遮罩。
>
> **手工验证清单（Unity 2022.3 / 新版）**
> 1. 用编辑器导出 `.hao2d`（当前 v10），确认导入后 `AttachmentType` 里能看到 `Clipping`；
> 2. `Create Hao2DRenderer` 播放披风 / 头发类遮罩动画，确认遮罩范围外没有残影、结束插槽自身完整；
> 3. 同一资源 `Create Hao2DUGUI`，确认 UGUI 下裁剪一致（CPU 裁剪与材质无关）；
> 4. 检查 `Hao2DCodec.Version == 10`，更旧的资源应报 `unsupported version`，重新导出后恢复；
> 5. GPU 烘焙带遮罩的资源时，Console 应出现「不支持动态遮罩」警告，且不产生错误几何；
> 6. 反向遮罩只支持凸多边形，确认编辑器检查器勾选「反向」时自动锁「凸多边形」。

### 2.4 物理约束（`.hao2d` v10）

物理约束 = 单根骨骼相对父骨骼的**弹簧 / 惯性**仿真（头发、尾巴、裙摆、挂饰的甩动），与 Spine 4.3 的 physics constraint 同构：

- 数据：`Hao2DAsset.physics`（`PhysicsData`）—— 5 个影响通道 `x/y/rotate/scaleX/shearX`、7 个动力学参数
  `inertia/strength/damping/mass/wind/gravity/mix`、`limit`、`step`、`scaleYMode`，以及每个参数的 `*Global` 标记；
- 求解：`PhysicsSolver` 在 FK / IK **之后**推进（它直接改骨骼世界姿态），内部以 `step`（秒）为固定子步、
  余量用 lag 线性回放，所以与渲染帧率无关；
- 可复现：`Seek` 遇到**真正的时间跳变**（后退 / 大跨度）时从动画起点按 1/60 秒重放；
  时间连续前进（拖播放头小步走、宿主按 `Seek(0)` 循环）只补算这一段，不清状态；
  `Stop / SetToSetupPose / 换皮肤` 会 `ResetPhysics()`；
- **循环 / 重播不清物理**：`Play / CrossFade` 默认保留仿真状态（与 Spine 一致），否则同一动画播完再播、
  或循环回卷时会看到「物理被瞬间拉回 setup」的抽搐；需要旧行为时把 `player.ResetPhysicsOnPlay = true`；
- 全局参数：动画里的 `physicsGlobal` 轨道（对应 Spine 的 `physics[""]`）只覆盖勾了 `*Global` 的参数；
- 编辑器侧：`Hao2DEditor` 的「约束」页可编辑全部参数，时间轴按约束分组提供 7 条物理曲线 + 「重置」帧；
- 限制：`transform` / `path` 约束仍只存在于编辑器（`.hao2d` 没有对应数据段）；GPU 烘焙时按烘焙帧累积仿真，
  烘焙更慢、产物更大。

> `.hao2d` 从 v9 升到 **v10**（不向后兼容）：旧资源会报 `unsupported version`，用新版编辑器重新导出即可。

### 2.5 Inspector 预览器

选中任意 `.hao2d` 资源，Inspector 顶部就是一个**实时渲染**的预览器（不是静态缩略图）：

| 区域 | 功能 |
|---|---|
| `Animations` | 动画列表（名字 + 时长）。每行 ▶ 播放、正在播的行变 ■ 可停止；`Setup Pose` 按钮复位姿势 |
| `Playback` | 停止 / 重播 / 循环开关 / 可拖拽的进度条 |
| `Skin` | 皮肤下拉（「默认」= 第一个皮肤），切换后立即重建 |
| `Asset Data` | 原始字段（默认收起；见下方说明） |

预览面板（Inspector 底部的 `Preview` 标题条，可折叠）的交互：

| 操作 | 效果 |
|---|---|
| 滚轮 | 以鼠标位置为锚点缩放（向前滚缩小、向后滚放大） |
| 中键拖动 | 平移（拖出面板后仍继续） |
| 双击 | 重新自动适配视野 |

实现要点：

- **不创建任何场景对象**：`Skeleton` / `MeshBuilder` / `AnimationPlayer` 都是纯数据类，直接驱动即可 ——
  `EditorApplication.update` 推进时间线 → 画进临时 `RenderTexture` → 贴到预览面板（不需要 `PreviewRenderUtility`）；
- `RenderTexture` 按**物理像素**分配（乘 `EditorGUIUtility.pixelsPerPoint`），Retina 屏下不会糊；
  像素风资源用 `FilterMode.Point` 且**不开 mipmap**，缩小后保持锐利；
- 预览**只读资源、不写资源**，所以不受「导入产物只读」限制；`Asset Data` 区仍置灰 ——
  数据源自 `.json`，直接改 `.hao2d` 会在下次转换时被覆盖。

---

## 3. Hao2DRenderer（世界空间 Mesh）

`Assets/Hao2D/Runtime/Hao2DRenderer.cs` —— `MonoBehaviour`，需要 `MeshFilter` + `MeshRenderer`（`[RequireComponent]` 自动补齐）。

### 3.1 字段

| 字段 | 类型 | 说明 | 默认 |
|---|---|---|---|
| `asset` | `Hao2DAsset` | 骨架资源 | — |
| `skinName` | `string` | 皮肤名，留空 = 默认（第一个皮肤）。指定其它皮肤时与默认皮肤**叠加**（同名附件覆盖、新附件追加） | `""` |
| `animation` | `string` | 动画名（Inspector 是下拉，含 `None`）。赋值即切换，空串 = 停止 | `""` |
| `loop` | `bool` | `Play` / `CrossFade` 的默认循环开关 | `true` |
| `color` | `Color` | 整体染色，与插槽（含动画颜色）相乘；用于染色 / 淡入淡出 | 白 |
| `unitScale` | `float` | 骨架单位 → 世界单位。骨架数据是「1 单位 ≈ 100 像素」，想让数值当像素用就设 100。只影响网格与 Gizmos，不改 `Transform.localScale` | `1` |
| `drawDebugBones` | `bool` | Scene 里画骨骼 | `false` |
| `useBurst` | `bool` | 用 Burst + `IJobParallelFor` 加速加权网格蒙皮（需 `com.unity.burst`） | `false` |
| `sortingLayerName` / `sortingOrder` | `string` / `int` | 与 `SpriteRenderer` 同规则（order 越大越靠前，同一层内再按 position 的深度排序） | `Default` / `0` |
| `useDepthSorting` / `depthStep` | `bool` / `float` | **带子骨架时的分层排序方式**：默认 `true` = 所有层共用同一个 `sortingOrder`，靠 `depthStep`（默认 0.01）的 z 微偏移分前后，多个角色之间、角色与 Sprite 之间都能按深度穿插；`false` = 旧行为（每段递增占一个 order，号段会和相邻角色重叠）。深度模式要求需要互相穿插的角色用同一个 Sorting Layer / `sortingOrder`，且各自的世界 z 不同 | `true` / `0.01` |
| `flipX` / `flipY` | `bool` | 水平 / 垂直镜像（通过对 `localScale` 取符号实现） | `false` |

Inspector 上 `useBurst` 下方会显示「实际蒙皮后端」，直接看出是否真的走了 Burst（资源没有加权网格、没装 Burst 包都会给出原因）。

### 3.2 播放 API

```csharp
public void Play(string name, bool loopAnim = true);      // 从头播放
public void CrossFade(string name, float duration);       // 与当前动画交叉淡入淡出（时长秒）；循环用组件上的 loop
public void Stop();                                       // 停止（清空动画名）
public void SetToSetupPose();                             // 立刻回到初始姿势
public void SetToPose(string animName, float normalizedTime);  // 定格到某动画的指定进度并暂停
public void SetToPose(float normalizedTime);                   // 定格当前动画的指定进度
```

属性：

| 属性 | 说明 |
|---|---|
| `time` | 当前播放时间（秒），赋值即跳转并立刻刷新 |
| `normalizedTime` | 播放进度 `0..1`，赋值即跳转（适合拖拽条 / 精确控制） |
| `paused` | 是否暂停（`SetToPose` 会置 true；`Play`/`CrossFade`/`Stop` 清零；设 `false` 继续播放） |
| `currentAnimation` / `duration` | 当前动画名 / 时长（秒） |
| `isPlaying` / `isCompleted` | 是否在播放 / 非循环动画是否已播完 |
| `color` | 整体染色（同字段，赋值立即重建网格） |
| `animation` | 切动画（同字段） |
| `player` | 底层 `AnimationPlayer`（高级用法：自定义时间推进、直接订阅事件） |
| `skeleton` | 底层 `Skeleton`（只读骨骼世界矩阵，可做挂点计算） |
| `skinBackend` | 只读，实际使用的蒙皮后端 |

编辑模式下动画也会预览（Inspector 下拉切换后立即在 Scene 里生效）。

---

## 4. Hao2DUGUI（UGUI）

`Assets/Hao2D/Runtime/Hao2DUGUI.cs` —— 继承 `MaskableGraphic`，需要 `RectTransform` + `CanvasRenderer`（自动补齐）。

与 `Hao2DRenderer` 的差别：

| | 说明 |
|---|---|
| `asset` / `skinName` / `animation` / `loop` / `drawDebugBones` / `useBurst` / `flipX` / `flipY` | 同名同义 |
| `color` | 重写了 `Graphic.color`，同时作为「整体染色」与实际显示颜色 |
| `uiScale` | **骨架单位 → UI 像素**换算，默认 `100`（不是 1；1 单位 ≈ 100 像素） |
| `multiMaterial` | **多页图集支持**，默认 `false`（见 4.1） |
| 无 `sortingLayerName` / `sortingOrder` / `unitScale` | 显示顺序由 Canvas 层级 / `Canvas.sortingOrder` 决定 |
| 播放 API | `Play` / `CrossFade` / `Stop` / `SetToSetupPose` / `SetToPose` / `time` / `normalizedTime` / `paused` / `currentAnimation` / `duration` / `isPlaying` / `isCompleted` / `player` / `skeleton` / `skinBackend` —— 与 `Hao2DRenderer` 完全一致 |

其它行为：

- 会自动把 `raycastTarget` 设为 `false`（不吃 UI 点击）；
- 可以放在 `Mask` / `RectMask2D` 下做裁剪；绘制大小由 `uiScale` 决定（与 `RectTransform.sizeDelta` 无关），
  绘制位置仍受 `RectTransform` 的 pivot / anchoredPosition 影响；
- 若对象缺少 `CanvasRenderer`（会表现为「什么都不显示且 Console 不报错」），组件会自动补上并提示一次。

### 4.1 多页图集：`multiMaterial`

UGUI 的一个 `Graphic` 只能有一个材质、一组 submesh，而 `MeshBuilder` 是按 **(材质, 混合)** 分组的，
材质 = 图集页（材质数 = `asset.textureNames.Length`）。所以资源有多个图集页时，默认的单材质路径
只能采样第 1 页 —— 第 2 页及以后的部件**贴图会错乱**（Inspector 会给出黄色告警提示）。

勾选 **Multi Material** 后（资源带嵌套 display 时也会自动走这条分层路径）：

- 主组件只负责采样（`Skeleton` / `AnimationPlayer` / `MeshBuilder`），自己不再提交几何；
- 每个 (层, 材质组) 由一个自动创建的 `Hao2DUGUILayer` 绘制，各自绑定该组的材质与图集页；
  顶点按层 remap（只提交本层用到的顶点 + 该组的三角形），不会重复提交整骨架；
- 层 / 嵌套子骨架按 `plan.items` 顺序排 sibling index，同一 Canvas 内按层级顺序绘制 →
  画家算法与 `Hao2DRenderer` 一致；
- 层是 `HideFlags.DontSave` 的派生对象（Hierarchy 里显示为 `<名字>_Layer0…N` / `nest_xxx`，
  **不写入场景文件**），由组件自动维护，不要手动改动。

代价与注意：

- **draw call 从 1 变成 Σ(层 × 材质组)**（不同图集页本来也无法合批）；
- 每层只提交自己那段顶点（按层 remap），Canvas 总顶点量 ≈ 骨架顶点数，不再是 × 层数；
- 结构变化（换 display / 显隐 / drawOrder 动画 / 换皮肤）时重排 sibling，会触发一次 Canvas 重建；
- 关掉开关（且没有嵌套）即回到原来的单材质行为（层被禁用、对象保留复用），方便对比排查。

---

## 5. Hao2DGpu（GPU Instancing）

`Assets/Hao2D/Runtime/Hao2DGpu.cs` —— 最大性能路径。与另外两条路径完全独立。

### 5.1 原理

编辑期把 `.hao2d` 的动画**逐帧烘焙**成：

- **模板 Mesh**（顶点布局 / UV / 索引跨帧固定，`uv2.x` 存顶点采样坐标）；
- **位置纹理**（`RGBAHalf`，宽 = 顶点数，高 = 总帧数，存骨架世界坐标）；
- **颜色纹理**（`RGBA32`，行与位置纹理对齐，含 slot 颜色动画）；
- 每个 `(图集, blend)` 一个材质变体（Shader：`Hao2D/GpuInstanced`）。

> 模板 Mesh 的拓扑在烘焙期固定，**不支持动态多边形遮罩（Clipping）**；
> 带遮罩的骨架请用 `Hao2DRenderer` / `Hao2DUGUI`（CPU 裁剪）。

运行期不做任何骨骼运算、不上传 Mesh，只更新每实例参数（走 `MaterialPropertyBlock`），
shader 在顶点阶段采样位置纹理得到顶点位置，并用两份动画参数做 crossfade。

### 5.2 烘焙

选中 `.hao2d` → 右键 → **`Assets/Hao2D/GPU Instancing/烘焙 GPU 资产…`**，在窗口里设置：

| 参数 | 说明 |
|---|---|
| 烘焙帧率 | 默认 30（源 `Hao2DAsset.frameRate` 无效时兜底 30），决定内存与体积 |
| 烘焙顶点色动画 | 关掉则颜色纹理只有 1 行静态 setup 颜色（更省内存，但颜色动画丢失） |
| 要烘焙的动画 | 逐个勾选，窗口里显示每个动画的时长与预估帧数 |
| 输出资产 | 默认与源同目录的 `<名称>_Gpu.asset` |

烘焙完成会在 Console 打出摘要与警告（顶点数、帧数、内存估算、材质槽；drawOrder / 纹理超限等问题也会提示）。
产物会被复用（保持 GUID，场景引用不断），重复烘焙只更新内容。

### 5.3 字段

| 字段 | 类型 | 说明 | 默认 |
|---|---|---|---|
| `asset` | `Hao2DGpuAsset` | GPU 烘焙产物 | — |
| `animation` | `string` | 动画名（下拉，含 `None`） | `""` |
| `loop` | `bool` | 循环 | `true` |
| `timeScale` | `float` | 时间缩放，`0` = 定格 | `1` |
| `interpolate` | `bool` | 顶点阶段在相邻两帧之间插值（更平滑，采样翻倍） | `false` |
| `renderMode` | `GpuRenderMode` | `Renderer`（默认，Unity 排序）/ `InstancedBatch`（手动批量） | `Renderer` |
| `unitScale` | `float` | 骨架单位 → 世界单位 | `1` |
| `color` | `Color` | 整体染色（与烘焙顶点色相乘） | 白 |
| `flipX` / `flipY` | `bool` | 镜像 | `false` |
| `sortingLayerName` / `sortingOrder` | | 排序（`Renderer` 模式下直接映射到 `MeshRenderer`） | `Default` / `0` |
| `targetCamera` | `Camera` | **仅 `InstancedBatch` 模式生效**；留空 = 所有相机 | `null` |

### 5.4 两种 `renderMode`

| | `Renderer`（默认） | `InstancedBatch` |
|---|---|---|
| 提交 | 每实例一个 `MeshRenderer` + `MaterialPropertyBlock` | `Hao2DGpuBatch` 每帧一次 `DrawMeshInstanced` |
| 排序 | 全交给 Unity：Sorting Layer → Sorting Order → 深度 | 批次内实例顺序：排序层 → order → 深度 |
| 与 Sprite 等透明物体穿插 | 正确 | 不参与 |
| 视锥剔除 / 自动 GPU Instancing | Unity 原生 | 自行处理（无剔除） |
| 跨材质 / 跨资产的层叠 | 正确 | 由 Unity 的提交顺序决定，不受排序键控制 |
| 每实例 CPU 开销 | 略高 | 最低（同屏大量实例时更省） |
| `targetCamera` | 无效（用 layer + 相机 Culling Mask） | 生效 |

`Renderer` 模式下组件会自动给对象加 `MeshFilter` + `MeshRenderer`（编辑期也生效）；
`InstancedBatch` 模式不加（若之前加过会保留但处于 `enabled = false`）。

> 一个对象上不要同时挂 `Hao2DRenderer` 和 `Hao2DGpu`：两者都要占用 `MeshFilter`/`MeshRenderer`，会互相覆盖
> （Inspector 会报错提示）。

### 5.5 播放 API

```csharp
public void Play(string name, bool loopAnim = true);
public void CrossFade(string name, float fadeDuration);   // 注意：第二个参数是淡入淡出时长；循环用组件上的 loop
public void Stop();
public void Seek(float seconds);                          // 跳转（循环动画自动 wrap，非循环 clamp）
public void SetToPose(string animName, float normalized);  // 定格并暂停
public void SetToPose(float normalized);
public void SetToSetupPose();                             // GPU 路径没有 setup pose 数据 → 等价于 Stop
```

属性与 `Hao2DRenderer` 一致：`time`、`normalizedTime`、`paused`、`currentAnimation`、`duration`、
`isPlaying`、`isCompleted`、`animation`、`color`、`EffectiveUnitScale()`。

差异：**没有** `player` / `skeleton`（运行期不存在骨架），`SetToSetupPose()` 等于 `Stop()`。
需要「初始姿势」时用 `Play(动画名); Seek(0);`。

### 5.6 限制

- **只烘焙默认皮肤**：不支持运行期换皮肤 / 换附件 / 换 display index；
- **drawOrder（层序）动画**：GPU 路径使用固定层序（烘焙时若检测到会给出警告）；
- **内存** ≈ 顶点数 × 总帧数 × (8B 位置 + 4B 颜色)，降帧率 / 减动画可线性压缩；
  顶点数上限受 `SystemInfo.maxTextureSize`（纹理宽度），总帧数上限受纹理高度 —— 超限烘焙会报错提示；
- **顶点阶段采样位置纹理**需要 Shader Model 3.0 / ES 3.0；
- `InstancedBatch` 模式每批最多 1023 个实例，超出会自动分批（分批之间不保证顺序）。

---

## 6. 动画控制与事件（通用）

### 6.1 三个组件的 API 对照

播放控制的方法名与属性名**刻意保持一致**，方便记忆与迁移；但三者类型不同，
没有一个公共接口 / 基类，脚本里请用具体类型（要统一控制可以自己写一层薄适配）。

| 成员 | Hao2DRenderer | Hao2DUGUI | Hao2DGpu |
|---|---|---|---|
| `Play(name, loopAnim = true)` | ✅ | ✅ | ✅ |
| `CrossFade(name, duration)` | ✅ | ✅ | ✅ |
| `Stop()` | ✅ | ✅ | ✅ |
| `Seek(seconds)` | 用 `time` 赋值 | 用 `time` 赋值 | ✅ |
| `SetToPose(anim, normalized)` | ✅ | ✅ | ✅ |
| `SetToSetupPose()` | ✅ 真回 setup | ✅ 真回 setup | ✅ 等价 `Stop()` |
| `time` / `normalizedTime` | ✅ | ✅ | ✅ |
| `paused` | ✅ | ✅ | ✅ |
| `currentAnimation` / `duration` | ✅ | ✅ | ✅ |
| `isPlaying` / `isCompleted` | ✅ | ✅ | ✅ |
| `animation`（切动画） | ✅ | ✅ | ✅ |
| `color` | ✅ | ✅（重写 `Graphic.color`） | ✅ |
| `player` / `skeleton` | ✅ | ✅ | ❌ |
| `OnEvent` / `OnEventData` / `OnComplete` | ✅ | ✅ | ✅ |
| `skinName`（换肤，字段） | ✅ | ✅ | ❌ |
| `SetSkin(name)`（立即换肤，返回是否成功） | ✅ | ✅ | ❌ |
| `SetSlotAttachment` / `SetSlotVisible`（换装 / 隐藏部件） | ✅ | ✅ | ❌ |
| `SetSlotDisplayIndex` / `GetSlotDisplayIndex`（按 displayIndex 改显示，支持 `-1`） | ✅ | ✅ | ❌ |
| `GetNested` / `HasNested` / `nestedCount`（访问嵌套子骨架，返回 `IHao2DView`） | ✅ | ✅ | ❌ |
| `FindBoneIndex` / `TryGetBone`（骨骼在角色本地空间的位置 / 旋转 / 缩放） | ✅ | ✅ | ✅ 按需解算（见下） |
| `FindSlotIndex` / `FindAttachmentIndex` | ✅ | ✅ | ❌ |
| `ClearSlotAttachmentOverride` / `ClearSlotVisibleOverride` | ✅ | ✅ | ❌ |
| `RefreshNow()`（立即重建一帧） | ✅ | ✅ | ❌ |

> `Hao2DRenderer` / `Hao2DUGUI` 的时间推进用 `Time.deltaTime`，所以 `Time.timeScale` 可以整体变速；
> `Hao2DGpu` 另有 `timeScale` 字段可以单独控制（`0` = 定格）。
>
> `TryGetBone` 返回 <c>BoneLocalTransform</c>（位置 / 旋转 / 缩放），是**角色本地空间**（骨架空间）的变换：
> 已含各自的单位换算（`unitScale` / `uiScale`），但**不含**组件 Transform 自身的位移 / 旋转 / 缩放 ——
> 要世界坐标再走一次 `transform.TransformPoint`。旋转是骨骼 X 轴朝向（度，逆时针为正，含父骨骼累积）。
> `Hao2DGpu` 运行期没有骨骼数据，它按需用 `Hao2DGpuAsset.source` 现场解算「当前主动画 + 当前时间」
> （crossfade 过渡期不做双动画混合），别对大量实例做每帧高频查询。

### 6.2 事件处理示例

事件来源是骨骼数据里的帧事件（时间 + 名称 + string/int/float 参数）：

- `OnEvent(string name)` —— 只要事件名；
- `OnEventData(EventKeyframe e)` —— 完整数据（`e.time` / `e.name` / `e.stringParam` / `e.intParam` / `e.floatParam`）；
- `OnComplete(string name)` —— **非循环**动画播完时触发一次（参数是动画名）。

```csharp
using UnityEngine;
using Hao2D;

public class CharacterController2D : MonoBehaviour
{
    [SerializeField] Hao2DRenderer view;    // 换成 Hao2DUGUI / Hao2DGpu 也可以，API 一致

    void OnEnable()
    {
        view.OnEvent      += HandleEvent;
        view.OnEventData  += HandleEventData;
        view.OnComplete   += HandleComplete;

        view.Play("main", true);            // 循环播放
    }

    void OnDisable()
    {
        view.OnEvent      -= HandleEvent;
        view.OnEventData  -= HandleEventData;
        view.OnComplete   -= HandleComplete;
    }

    void HandleEvent(string name) { Debug.Log("帧事件：" + name); }

    void HandleEventData(EventKeyframe e)
    {
        // 可在编辑器里约定：intParam = 特效 id，stringParam = 音效名，floatParam = 强度
        Debug.Log($"{e.name}  t={e.time:0.###}s  int={e.intParam}  float={e.floatParam}  str={e.stringParam}");
    }

    void HandleComplete(string name) { Debug.Log("动画播完：" + name); }

    // ---- 常用控制 ----
    public void Run()      => view.CrossFade("run", 0.2f);   // 0.2s 交叉淡化到 run
    public void StopAll()  => view.Stop();
    public void Freeze(float p) => view.SetToPose("main", p); // 定格到 main 的进度 p（0..1）并暂停
    public void ResumePlay()    => view.paused = false;
}
```

跳转时间：

```csharp
view.time = 0.5f;            // 跳到第 0.5 秒（立即刷新显示）
view.normalizedTime = 0.75f; // 跳到 75%
view.paused = true;          // 定住（此后时间线不再推进）
```

### 6.3 高级：直接用 `AnimationPlayer` / `Skeleton`

`Hao2DRenderer` 与 `Hao2DUGUI` 暴露了底层的 `player`（`AnimationPlayer`）与 `skeleton`（`Skeleton`）：

```csharp
var p = view.player;
p.Play("main", true);
p.CrossFade("run", 0.3f, true);
p.Seek(0.5f);
p.Time = 0.5f;            // 同 Seek
p.NormalizedTime = 0.5f;
p.Paused = true;
p.Update(Time.deltaTime); // 手动推进（组件自己也会推进）
p.OnEvent += n => { };    // 直接订阅底层事件
p.SetToSetupPose();

// 骨骼世界矩阵（只读）：矩阵第 4 列 = 骨骼世界位置（列主序 float4x4）
var wm = view.skeleton.worldMatrices;
float2 pos = wm[boneIndex].c3.xy;
```

> `Skeleton` / `AnimationPlayer` 是纯数据结构，不含任何 `GameObject`，也可以完全脱离组件使用
> （例如把骨架数据用于服务端或自定义渲染）。

---

### 6.4 换肤与换装（运行期）

**换肤**：调 `SetSkin`（推荐）或直接给 `skinName` 赋值（赋空串回到默认皮肤）：

```csharp
view.SetSkin("goblin");       // 立即生效；返回 false = 皮肤名不存在（当前皮肤保持不变）
view.skinName = "goblin";     // 直接赋值：下一帧 Update 检测到变化后自动重建
```

> `skinName` 留空 = 只用基底皮肤（`Hao2DRenderer` / `Hao2DUGUI` 一致）。
> 需要 goblins 那种「武器在 default、身体在另一个皮肤」的组合时，把那个皮肤名显式填进 `skinName`
> （叠加语义由 `MeshBuilder` 负责）；资源里的 `asset.defaultSkin` 不会在运行期自动叠加。

两者都能用，区别：

| | `SetSkin(name)` | 赋值 `skinName` |
|---|---|---|
| 生效时机 | **立即**（内部直接重建） | 下一帧 `Update` 的变化检测 |
| 组件 `enabled = false` | 仍然有效 | **不生效**（`Update` 不跑） |
| 名字写错 | 返回 `false`，**保持当前皮肤不变** + Console 警告（列出可选名） | 静默回落默认皮肤（只警告一次） |
| 典型用途 | 运行期逻辑切皮肤 | Inspector 里预设 / 序列化 |

- 语义是官方 `Skin.AddSkin`：**默认皮肤 + 1 个指定皮肤叠加**（同名附件覆盖、新附件追加）；
- 多套皮肤组合（Spine 3.8 的 skin combinations）**不支持**；
- 皮肤数据本来就在资源里，切换**不需要重新转换**。

**换装（切附件）**：把某个插槽显示的附件换成该插槽下的另一个附件。

```csharp
// 名字版本：两个参数都写资源里的名字；失败时 Console 会列出该插槽可选的附件名
view.SetSlotAttachment("weaponL", "sword_02");

// 下标版本：适合配置表里存下标
int slot = view.FindSlotIndex("weaponL");
int att  = view.FindAttachmentIndex(slot, "sword_02");
view.SetSlotAttachment(slot, att);

// 取消换装：恢复该插槽在当前皮肤下的默认附件（也有下标重载）
view.ClearSlotAttachmentOverride("weaponL");
```

要点：

- 设置写在 **setup 显示下标**上，所以动画每帧的 `SetupTo` 不会把它重置掉
  （直接改 `skeleton.slotDisplayIndex` 会在下一帧被冲掉，别用）；
- 当前动画在该插槽有 **attachment 轨道**时，动画优先（官方语义）；
- **换肤不会冲掉换装**：内部按附件名记录，重建皮肤映射后会按名字重新解析；
  如果新皮肤里暂时没有这个附件名，会先回落成 setup 附件并**保留记录**，换回有它的皮肤时自动恢复；
- 动画停止 / 暂停时也立即生效（这些 API 内部会立刻重建一帧）。

**动态改显示下标**：直接按 `displayIndex` 设置某插槽显示什么（`-1` = 不显示任何附件）。

```csharp
int slot = view.FindSlotIndex("weaponL");

view.SetSlotDisplayIndex(slot, att);                 // 等价 SetSlotAttachment，但支持 -1
view.SetSlotDisplayIndex("weaponL", -1);             // 不显示任何附件（插槽仍在）
view.SetSlotDisplayIndex(slot, att, force: true);    // 播放中也强制显示，无视动画的 attachment 轨道
view.ClearSlotDisplayOverride(slot);                 // 取消 force 覆盖
int cur = view.GetSlotDisplayIndex(slot);            // 读当前生效的下标（-1 = 无附件）
```

| | `force: false`（默认）| `force: true` |
|---|---|---|
| 写哪 | setup 显示下标（动画的 `SetupTo` 不会冲掉）| 同上 + 一份覆盖值 |
| 动画的 attachment 轨道 | **动画优先**（官方语义）| **无视轨道** —— 组件每帧在采样之后压回去 |
| 取消 | `ClearSlotAttachmentOverride` | `ClearSlotDisplayOverride` |
| 适用 | 与 `SetSlotAttachment` 同一语义，多了 `-1` | 受击换脸 / 随机部件 / 装备预览 |

`-1` 与越界下标都会让该插槽**不渲染**（`MeshBuilder` 里直接 `continue`，不会崩）。
`Hao2DGpu` 不支持（烘焙时顶点布局与层序已固定）。

**隐藏 / 显示插槽**（例如"脱下披风"）：

```csharp
view.SetSlotVisible("cape", false);   // 隐藏
view.SetSlotVisible("cape", true);    // 恢复显示
view.ClearSlotVisibleOverride(0);     // 按下标取消覆盖（等价于可见）
```

注意：动画的**可见性轨道目前不参与采样**；采样时直接采用你的覆盖值
（`AnimationPlayer.SetupTo` 调 `Skeleton.SetupVisibleAt`，组件里另有一层 `ApplySlotVisibilityOverrides` 兜底），
语义上是"运行期设置优先"。

**手动改了 `skeleton` 上的数据？** 调 `view.RefreshNow()` 立即重建一帧（动画在播时本来每帧都会重建）。

### 6.5 子骨架内部的换装 / 显隐

`Hao2DRenderer` / `Hao2DUGUI` 和它们的嵌套子骨架都实现了统一的 `IHao2DView` 接口，
所以两条渲染路径的写法完全一致：

```csharp
// 1) 拿到某个父插槽上当前显示的子骨架（没有则 null）
IHao2DView knife = view.GetNested("handL");
if (knife != null)
{
    knife.SetSlotAttachment("blade", "blade_02");   // 改子骨架内部的附件
    knife.SetSlotVisible("guard", false);           // 隐藏子骨架内部插槽
    knife.SetSkin("gold");                          // 子骨架单独换肤（父换肤时会重新同步）
}

// 2) 便捷转发（内部就是 GetNested + 对应方法）
view.SetNestedSlotAttachment("handL", "blade", "blade_02");
view.SetNestedSlotVisible("handL", "guard", false);
view.SetNestedSlotDisplayIndex("handL", "gem", 1);
```

- `GetNested` 只返回当前激活的子骨架，`nestedCount` 是激活数量；
- 子骨架皮肤默认跟随父骨架（同名皮肤优先）；单独 `SetSkin` 后不会被每帧覆盖，
  但父骨架再次换肤时会重新同步；
- 对**父插槽**用 `SetSlotAttachment` / `SetSlotDisplayIndex` / `SetSlotVisible`
  也会切换子骨架 display（旧实例停用、新实例创建）；
- 深层嵌套可以继续 `nested.GetNested(...)`。

> `Hao2DGpu` 不支持以上任何一项（烘焙时固定了默认皮肤与顶点布局）。

---

## 7. 挂点与调试工具

| 工具 | 位置 | 用途 |
|---|---|---|
| `BoneNodeSync` | `Runtime/BoneNodeSync.cs` | 按所选骨骼生成一批**跟随骨骼的节点**（Hierarchy 里的真实 `Transform`），可直接在其下挂武器 / 特效 |
| `BoneNodeGenerator` | `Editor/BoneNodeGenerator.cs` | 生成 / 更新上述节点；也提供 `ShowBones(transform)` 创建或选中 `BoneNodes` 容器 |
| `BoneProxy` | `Runtime/BoneProxy.cs` | 运行期把一个对象对齐到某根骨骼的世界矩阵（挂武器 / IK 目标 / 对接外部系统），挂在角色子物体上，填 `boneIndex` |
| `SkeletonDebugger` | `Runtime/SkeletonDebugger.cs` | 编辑期画骨骼线段与关节（零额外 `GameObject`），挂在含 `Hao2DRenderer` / `Hao2DUGUI` 的对象上 |

用法：`Hao2DRenderer` / `Hao2DUGUI` 的 Inspector 底部有 **「显示骨骼」** 按钮 →
角色节点下生成 / 选中 `BoneNodes` 容器（自带 `BoneNodeSync`，默认勾选全部骨骼）→
在该容器上点 **「生成 / 更新节点」** 即得到真实节点（旁边还有 **「清除跟随节点」**，只删由生成器创建的节点）。

`BoneNodeSync` 字段：`selectedBones`（骨骼名列表）、`hierarchyMode`（按父子层级生成）、
`followRotation`（是否跟随旋转）、`namePrefix`（节点名前缀）、`drawGizmos` / `jointSize`（Scene 显示）。
运行期可调 `Rebuild()` / `SyncNow()`。

---

## 8. 常见问题

**整只角色都不显示**
1. `asset` 字段是否为空？
2. `.hao2d` 是否导入失败（Console 有 `unsupported version` 之类）？→ 重新执行 `Convert to .hao2d`；
3. `Hao2DUGUI` 是否在 Canvas 下？`Hao2DRenderer` 是否被相机 Culling Mask 排除、或在相机背后？
4. `Hao2DGpu` 的产物是否烘焙过（`asset.IsValid`）？创建对象时若未烘焙会给出警告。

**只有部分部件显示错误 / 贴图错位**
`.hao2d` 里的 UV 与蒙皮数据在转换期写死 —— 用旧版本转换器生成的资源需要**重新转换**才能修正。

**某个零件位置偏了（被骨骼旋转"带歪"）**
典型是嘴 / 眉 / 武器这类「附件自身旋转与所在骨骼旋转差得比较大」的零件。
原因：旧版转换器把图集的**裁剪偏移**（DB 的 `frameX/frameY`、Spine atlas 的 `offset`）
并进了附件的 `position` —— 那是**骨骼空间**的量，渲染时会被**骨骼**的旋转带着转；
而裁剪偏移属于**图片坐标轴**，只该跟**附件自己**的旋转走（官方 `RegionAttachment.UpdateOffset` 就是这样）。
现在偏移独立存在 `AttachmentData.contentOffset` 里，由 `MeshBuilder.EmitRegion` 叠加在附件局部角点上。
**重新转换**即可修正（本次同时把 `.hao2d` 升到了 Version 6）。

**DragonBones 角色只有一部分部件显示（常常是少一半）**
DB 的一张图集 = 一个独立的 `texture_N.json`，而旧版转换器只取同目录的**第一个** ——
其余图集上的附件查不到 SubTexture（`size = 0`、`uvs = null`）就完全不显示。
现在会收集同目录**全部**图集（只收图集 JSON 的 `name` 与骨骼名一致的那些，避免同目录混放的其他角色被误并），
**重新转换**即可；Console 会打印「发现 N 个图集（多贴图）」。
转换结果里的 `asset.textureNames` 就是各图集的 png 名，顺序 = 材质槽顺序。

**UGUI 里第 2 页图集的部件贴图错乱**
资源有多个图集页（`asset.textureNames.Length > 1`），而 UGUI 默认是单材质、只能采样第 1 页。
在 `Hao2DUGUI` 上勾选 **Multi Material** 即可（Inspector 也会给出黄色告警）。
`Hao2DRenderer` / `Hao2DGpu` 没有这个问题：前者用 `MeshRenderer` 的多材质，后者在烘焙时按 (图集, blend) 建了多个材质槽。

**换了皮肤没反应**
1. 组件是不是 `enabled = false`？直接赋 `skinName` 靠 `Update` 里的变化检测生效，组件禁用就不跑 ——
   改用 `SetSkin()`（立即生效，不受此限）；
2. 皮肤名拼错：用 `SetSkin()` 会返回 `false` 且**不改动当前皮肤**（最好排查）；
   直接赋字段则静默回落默认皮肤，只在 Console 警告一次并列出可选皮肤名；
3. 注意指定皮肤是与**基底皮肤叠加**的（同名附件覆盖），而不是替换。

**`SetSlotAttachment` 换装没反应**
1. 返回值是不是 `false`？Console 会列出该插槽当前可选的附件名（通常是名字写错）；
2. 当前动画在该插槽有 attachment 轨道时，动画优先 —— 这是官方语义；
3. 换肤后覆盖仍然有效（按附件名重新解析）；新皮肤里暂时没有这个名字时会先回落成 setup 附件，
   但记录会保留，换回有它的皮肤后自动恢复。

**`useBurst` 勾了但没生效**
看 Inspector 的「实际蒙皮后端」：没装 `com.unity.burst` → `纯 C#（未安装 com.unity.burst）`；
资源没有加权（蒙皮）网格 → Burst 对刚体 / 纯 FFD 网格不起作用。

**GPU 路径烘焙失败**
按 Console 里的警告处理；常见原因是**顶点数超过纹理宽度上限**或**总帧数超过纹理高度上限** ——
降低烘焙帧率、少烘几个动画即可。

**GPU 路径角色之间穿插关系不对**
把 `renderMode` 改成 `Renderer`（默认值），它走 Unity 的排序体系，能和 Sprite 正确穿插；
`InstancedBatch` 只在「一堆相同角色、不需要与其它透明物体穿插」的极致性能场景才用。

---

## 9. 代码结构

```
Assets/Hao2D/
├── README.md                       本文件
├── Hao2D.Runtime.asmdef            运行时程序集
├── Runtime/
│   ├── Hao2DRenderer.cs            ① 世界空间 Mesh 渲染
│   ├── Hao2DUGUI.cs                ② UGUI 渲染
│   ├── Hao2DGpu.cs                 ③ GPU Instancing 渲染（含 Hao2DGpuBatch 批处理管理器）
│   ├── AnimationPlayer.cs          时间线采样 / 交叉淡化 / 事件（纯数据）
│   ├── Skeleton.cs                 姿态缓冲 + FK（纯数据）
│   ├── MeshBuilder.cs              蒙皮 / FFD / 颜色 → 顶点缓冲
│   ├── Hao2DMath.cs                float2/float4x4 运算与矩阵式 FK
│   ├── IkSolver.cs                 IK 解算
│   ├── PhysicsSolver.cs            物理约束求解（弹簧 / 惯性，Spine 4.3 同构）
│   ├── BurstSkinningJob.cs         Burst 蒙皮 Job
│   ├── Hao2DCodec.cs               .hao2d 二进制读写（Version = 10）
│   ├── SkeletonClipping.cs         多边形遮罩 CPU 裁剪（ClippingAttachment）
│   ├── BoneNodeSync.cs / BoneProxy.cs / BoneNodeMarker.cs   骨骼节点工具
│   ├── SkeletonDebugger.cs         编辑期骨架可视化
│   └── Data/                       Hao2DAsset / BoneData / SlotData / SkinData /
│                                   AttachmentData / AnimData / IkData / Hao2DGpuAsset
├── Shader/
│   └── Hao2DGpu.shader             "Hao2D/GpuInstanced"（VAT + Instancing，混合模式由材质参数驱动）
└── Editor/
    ├── Hao2DImporter.cs            .hao2d → Hao2DAsset（ScriptedImporter）
    ├── Hao2DAssetEditor.cs         .hao2d 的 Inspector 预览器（动画列表 / 播放 / 换肤 / 缩放平移）
    ├── Hao2DAssetMenu.cs           右键：Create Hao2DRenderer / Create Hao2DUGUI
    ├── Hao2DGpuAssetMenu.cs        右键：Create Hao2DGpu
    ├── Hao2DRendererEditor.cs      Inspector（排序层 / 动画 / 皮肤下拉、蒙皮后端、显示骨骼）
    ├── Hao2DUGUIEditor.cs          Inspector（动画 / 皮肤下拉、蒙皮后端、显示骨骼）
    ├── Hao2DGpuEditor.cs           Inspector（动画下拉、播放控制、渲染路径说明）
    ├── Hao2DGpuBaker.cs            GPU 烘焙入口 + 烘焙参数窗口
    ├── Hao2DGpuSampler.cs          GPU 烘焙核心（固定顶点布局 LUT → 逐帧烘焙）
    ├── BoneNodeGenerator.cs / BoneNodeSyncEditor.cs    骨骼节点生成与编辑
    └── Converter/
        ├── Hao2DConverterMenu.cs   「Convert to .hao2d」与「生成 / 更新并列材质」
        ├── RuntimeSkeConverter.cs  Hao2DEditor 运行时导出（*_ske.json）→ Hao2DAsset
        ├── SpineConverter.cs       Spine → Hao2DAsset
        ├── SpineBakeAnimator.cs    Spine 动画 → 逐帧采样烘焙成轨道
        ├── DragonBonesConverter.cs DragonBones → Hao2DAsset
        ├── Hao2DConvertUtil.cs     转换公共工具（贴图 / 材质路径等）
        └── Hao2DJson.cs            轻量 JSON 解析
```

## 6. 嵌套骨架（子骨架）

一个骨架的插槽可以挂另一个骨架，运行时表现为「子骨架 display」：子骨架有自己的骨骼、动画与材质，随父插槽骨骼一起移动。

### 6.1 数据与导出

- `.hao2d` **v8** 起支持：附件 `type = AttachmentType.Armature`，带 `subArmature`（被引用的骨架名）/ `subAnimation` / `subPlayTimes` / `subOffset` / `subSpeed`；插槽动画里多一条「子骨架」控制轨道（动画名 + 次数 / 偏移 / 倍速）。
- 旧版 `.hao2d`（v7 及更早）不含这些字段，需要**在 Hao2DEditor 里重新导出**，Unity 导入器遇到版本不符会直接报错提示。
- 子骨架资源要**和父骨架导出到同一目录**：`Hao2DImporter` 会按 `armatureName` 把被引用的 `.hao2d` 自动填进 `Hao2DAsset.nestedAssets`（未导入完的会登记依赖，导入后自动重导）。也可以手动把资源拖进 `nestedAssets`。
- 运行时导出（`*_ske.json`）的子骨架文件写在 `nested[].file` 里：转换父骨架时会在同目录找它并**一起转换**（递归，最多 8 层）；找不到就跳过并在 Console 提示「嵌套子骨架还没转换成 .hao2d」。

### 6.2 运行期

- `Hao2DRenderer` 会为每个**当前正在显示**的 Armature display 创建一个子 GameObject（`nest_<slot>|<displayIndex>`，`HideFlags.DontSave`），挂一个由父级驱动的 `Hao2DRenderer`：
  - 位置 / 旋转 / 缩放 = 父骨骼世界矩阵 × 附件 TRS × `unitScale`；
  - 动画由父播放器驱动：`AnimationPlayer.TryGetSubArmature(slot)` 取当前控制帧，没有关键帧时用附件 setup 值。
- 播放次数语义与编辑器一致：`0` 或负数 = **无限循环**（循环区间 `[offset, duration)`，每轮都从 offset 起播）；正数 = 播 n 次后定格。
- 循环用父播放器的**绝对时钟**（`AnimationPlayer.Elapsed`，不随 loop 回卷）：父动画 4 秒、子动画 1 秒时，父动画第二轮子骨架继续走，不会跳回起点。
- 切换 display / 隐藏插槽 / 换皮肤时子对象自动回收；嵌套层数上限 8（防数据环）。
- **资产 Inspector 的 Preview** 同样支持嵌套：为每个 Armature display 单独建 Skeleton / MeshBuilder / Mesh，
  按「父骨骼世界矩阵 × 附件 TRS」画在它在父骨架里的那一层（与运行期同一套层计划，可穿插）。

### 6.3 限制

- **分层绘制**：父骨架按 `drawOrder` 在嵌套 display 处切成若干网格段，每个网格段一个 MeshRenderer；子骨架整体插在它所在插槽的位置（A→B→C 也正确）。没有嵌套的资源仍走原来的单 Mesh 快路径，零额外开销。
- **层间前后怎么排**（`useDepthSorting`）：默认按 **z 深度** —— 所有层共用同一个 `sortingOrder`，第 i 段放在 `-i × depthStep` 的 z 上，子骨架的 nest 节点整体后移。这样多个角色之间、角色与 Sprite / 粒子之间都能按深度正确穿插；代价是需要互相穿插的角色用同一个 Sorting Layer / `sortingOrder`，且各自的世界 z 不能完全相同（相同 z 会退化成不稳定排序）。关掉则回到旧行为：每段递增占一个 `sortingOrder`，**号段会和相邻角色重叠**（两个角色都用默认 0 时必然穿插）。
- **旧方案的一个坑**：`sortingOrder` 是号段起点而不是角色整体序号。一个带子骨架的角色通常要占 3~5 个号，所以两个角色写 `0 / 1` 仍然会在 1~2 上重叠；要用旧行为就必须留出 ≥ 单角色最大段数的间隔（如 `0 / 10 / 20`）。
- **穿插粒度**：整个子骨架一层（子骨架内部按自己的绘制顺序整体绘制）；Draw call ≈ 层数 × 材质组数。
- **性能**：单遍构建（蒙皮总量不变）+ 层计划/渲染器/Mesh/缓冲全部复用，稳态播放每帧零托管分配；层计划只在结构变化（换 display / 显隐 / 绘制顺序 / 皮肤）时重建。
- **UGUI（`Hao2DUGUI`）已支持嵌套**：内部走与 `Hao2DRenderer` 相同的层计划 —— 父骨架按 `drawOrder` 在 Armature display 处切段，
  每 (层, 材质组) 一个 `Hao2DUGUILayer`（顶点按层 remap，不重复提交整骨架），嵌套子骨架用独立 nest 节点 + 递归子集合；
  层 / nest 节点按 `plan.items` 顺序排 sibling index，因此子骨架能插在父骨架两段之间。
  代价是每层一个 Graphic / draw call，且结构变化（换 display / 显隐 / 绘制顺序）时 `SetSiblingIndex` 会触发 Canvas 重建。
- **GPU（`Hao2DGpu`）仍不支持嵌套**：烘焙没有子骨架通道，Armature display 会被跳过。
- Unity 内的 DragonBones / Spine 转换器（`Hao2DConverterMenu`）只转换单个骨架，不生成嵌套数据；嵌套请在 Hao2DEditor 里搭好再导出。
- 编辑模式下子对象是临时对象（不存场景），父骨架资源重建时会自动重建。

