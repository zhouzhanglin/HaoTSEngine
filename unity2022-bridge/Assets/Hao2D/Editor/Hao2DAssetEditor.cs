using System.Collections.Generic;
using UnityEditor;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// <see cref="Hao2DAsset"/> 的 Inspector：仿 Spine 的 SkeletonDataAsset Inspector，
    /// 提供「动画列表（播放 / 停止）+ 皮肤切换 + 可缩放平移的实时预览」。
    ///
    /// 预览全程在内存里进行，不创建任何场景对象、不改动资源：
    ///   Skeleton + MeshBuilder + AnimationPlayer（都是普通类，非 MonoBehaviour）
    ///   → MeshBuilder.Build 上传到一张临时 Mesh
    ///   → 正交投影把 Mesh 画进临时 RenderTexture
    ///   → GUI.DrawTexture 贴到 Inspector 的预览区。
    ///
    /// 交互：
    ///   - 滚轮：以鼠标位置为锚点缩放（向前滚缩小、向后滚放大，与 Spine 预览一致）
    ///   - 中键拖动：平移
    ///   - 双击预览区：重新自动适配视野
    /// </summary>
    [CustomEditor(typeof(Hao2DAsset))]
    [CanEditMultipleObjects]
    public class Hao2DAssetEditor : UnityEditor.Editor
    {
        const float ListMaxHeight = 260f;
        const float RowHeight = 18f;
        const float MinZoom = 0.02f;
        const float MaxZoom = 400f;
        const double StatusInterval = 0.1;      // 非播放状态下时间状态行的刷新限流（秒）

        static readonly Color PreviewBg = new Color(0.22f, 0.22f, 0.22f, 1f);
        static readonly Color EventTrackBg = new Color(0.16f, 0.16f, 0.16f, 1f);
        static readonly Color EventFlagColor = new Color(0.65f, 0.45f, 0.95f, 1f);   // 事件小旗（紫）
        static readonly Color CurrentPosColor = new Color(0.95f, 0.30f, 0.30f, 1f);  // 当前播放位置（红）

        /// <summary>Unity 播放条「激活」时的选中蓝（pro skin #2C5D87、浅色皮肤 #3A72B0）。</summary>
        static Color PlayActiveBg
        {
            get { return EditorGUIUtility.isProSkin ? new Color32(44, 93, 135, 255) : new Color32(58, 114, 176, 255); }
        }

        // ---- 预览运行时（内存对象，OnDisable / 重建时销毁）----
        Skeleton _skel;
        MeshBuilder _builder;
        AnimationPlayer _player;
        Mesh _mesh;
        RenderTexture _rt;
        Material[] _mats;
        Hao2DAsset _builtAsset;
        string _builtSkin;
        string _error;

        /// <summary>嵌套骨架的预览子树（每个 Armature display 一份；切换资源 / 皮肤时重建）。</summary>
        readonly List<NestedPreview> _nestedRoots = new List<NestedPreview>();

        // 预览也走与运行期同一套「分层」路径：父骨架本身可能被嵌套 display 切成多段
        readonly Hao2DLayerPlan _previewPlan = new Hao2DLayerPlan();
        readonly Hao2DLayerMesher _previewMesher = new Hao2DLayerMesher();
        Mesh[] _previewLayerMeshes = System.Array.Empty<Mesh>();

        sealed class NestedPreview
        {
            public int slotIndex;
            public int displayIndex;
            public int boneIndex;
            public AttachmentData attachment;
            public Hao2DAsset asset;
            public Skeleton skeleton;
            public MeshBuilder builder;
            public AnimationPlayer player;
            public Mesh mesh;
            public Material[] mats;
            public string skinName;
            public readonly Hao2DLayerPlan plan = new Hao2DLayerPlan();
            public readonly Hao2DLayerMesher mesher = new Hao2DLayerMesher();
            public Mesh[] layerMeshes = System.Array.Empty<Mesh>();
            /// <summary>相对父骨架空间的变换（父骨骼世界矩阵 × 附件 TRS）</summary>
            public Matrix4x4 matrix;
            public readonly List<NestedPreview> children = new List<NestedPreview>();
        }

        // ---- 播放状态 ----
        string _playingAnim = "";
        bool _loop = true;
        float _pendingDt;                       // Tick 与 OnInspectorGUI 之间传递本帧 dt
        double _lastTick;
        double _lastStatusRepaint;
        bool _scrubbing;                        // 正在拖进度条（拖动期间时间线冻结）
        bool _resumeAfterScrub;                 // 松手后是否恢复播放（拖动前是播放态才恢复）

        // ---- 视图状态 ----
        string _previewSkin = "";
        float _zoom = 1f;
        Vector2 _pan;
        bool _fitPending = true;

        // ---- UI 状态 ----
        bool _foldAnimations = true;
        bool _foldAssetData;
        Vector2 _animScroll;

        static GUIContent _iconPlay, _iconPause, _iconReplay;

        // =================================================================
        // 生命周期
        // =================================================================

        void OnEnable()
        {
            EditorApplication.update += Tick;
            _fitPending = true;
        }

        void OnDisable()
        {
            EditorApplication.update -= Tick;
            DestroyPreview();
        }

        void Tick()
        {
            if (_player == null) return;
            if (!_player.IsPlaying || _player.Paused)
            {
                // 未播放 / 暂停 / 拖进度条：时间线不推进，只刷新时间状态行（进度条 / Time 显示）；
                // 拖动过程中要满帧重绘，否则预览跟不上滑杆
                double n = EditorApplication.timeSinceStartup;
                if (_scrubbing || n - _lastStatusRepaint >= StatusInterval)
                {
                    _lastStatusRepaint = n;
                    Repaint();
                }
                return;
            }
            double now = EditorApplication.timeSinceStartup;
            float dt = (float)(now - _lastTick);
            _lastTick = now;
            if (dt <= 0f) return;
            if (dt > 0.2f) dt = 1f / 15f;       // 卡顿 / 失焦回来时别一次跳太多
            _pendingDt = dt;
            Repaint();
            EditorApplication.QueuePlayerLoopUpdate();
        }

        // =================================================================
        // 预览运行时
        // =================================================================

        void BuildPreview(Hao2DAsset asset, string skin)
        {
            DestroyPreview();
            if (asset == null) return;
            try
            {
                _skel = new Skeleton();
                _skel.Init(asset);                       // 末尾自带 SetToSetupPose

                _builder = new MeshBuilder();
                _builder.Init(asset, string.IsNullOrEmpty(skin) ? null : skin);   // 皮肤叠加在默认皮肤之上
                // setup 显示下标必须用「副本」：换装会写它，不能写穿 MeshBuilder 的内部数组
                // （与 Hao2DRenderer.Init 同一套初始化）
                _skel.setupDisplayIndex = (int[])_builder.SetupDisplayIndex.Clone();
                _skel.setupDisplayBase = _builder.SetupDisplayIndex;
                _skel.slotAttIndex = _builder.SlotAttachmentIndex;
                _skel.ApplySetupDisplay();

                _player = new AnimationPlayer();
                _player.Init(_skel);

                _mesh = new Mesh { name = "Hao2DPreview", hideFlags = HideFlags.HideAndDontSave };
                _mesh.MarkDynamic();
                _mats = asset.materials;

                _builtAsset = asset;
                _builtSkin = skin;
                BuildNestedTree();
                _fitPending = true;
                _error = null;
            }
            catch (System.Exception e)
            {
                _error = e.Message;
                DestroyPreview();
            }
        }

        // =================================================================
        // 嵌套骨架预览（Armature display → 独立小 Mesh，画在父网格之后）
        // =================================================================

        /// <summary>重建整棵嵌套预览树（父资源 / 皮肤变化时）。</summary>
        void BuildNestedTree()
        {
            DestroyNestedTree();
            if (_builtAsset == null || _skel == null || _builder == null) return;
            CollectNested(_nestedRoots, _builtAsset, _skel, _builder, _builtSkin, 0);
        }

        void CollectNested(
            List<NestedPreview> outList,
            Hao2DAsset parentAsset,
            Skeleton parentSkel,
            MeshBuilder parentBuilder,
            string skin,
            int depth)
        {
            if (parentAsset == null || depth >= 8) return;   // 与运行期一致：挡掉数据环
            for (int si = 0; si < parentAsset.slots.Length; ++si)
            {
                int di = parentSkel.slotDisplayIndex[si];
                AttachmentData att;
                if (!parentBuilder.TryGetDisplayedAttachment(si, di, out att)) continue;
                if (att.type != AttachmentType.Armature || string.IsNullOrEmpty(att.subArmature)) continue;

                var childAsset = ResolveNestedAsset(parentAsset, att.subArmature);
                if (childAsset == null) continue;

                string childSkin = HasSkin(childAsset, skin) ? skin : childAsset.defaultSkin;
                var np = new NestedPreview
                {
                    slotIndex = si,
                    displayIndex = di,
                    boneIndex = parentAsset.slots[si].boneIndex,
                    attachment = att,
                    asset = childAsset,
                    mats = childAsset.materials,
                    skinName = childSkin
                };
                np.skeleton = new Skeleton();
                np.skeleton.Init(childAsset);
                np.builder = new MeshBuilder();
                np.builder.Init(childAsset, string.IsNullOrEmpty(childSkin) ? null : childSkin);
                np.skeleton.setupDisplayIndex = (int[])np.builder.SetupDisplayIndex.Clone();
                np.skeleton.setupDisplayBase = np.builder.SetupDisplayIndex;
                np.skeleton.slotAttIndex = np.builder.SlotAttachmentIndex;
                np.skeleton.ApplySetupDisplay();
                np.player = new AnimationPlayer();
                np.player.Init(np.skeleton);
                np.mesh = new Mesh { name = "Hao2DNestPreview", hideFlags = HideFlags.HideAndDontSave };
                np.mesh.MarkDynamic();

                outList.Add(np);
                CollectNested(np.children, childAsset, np.skeleton, np.builder, childSkin, depth + 1);
            }
        }

        /// <summary>
        /// 每帧推进子骨架动画并重建小网格（父播放器不动，只读它的时间）。
        /// <paramref name="parentTint"/> = 上一层的累计染色（根层为白），
        /// 与运行期 <c>Hao2DRenderer.SyncNested</c> / <c>Hao2DUGUIRenderSet</c> 的 tint 累乘规则一致。
        /// </summary>
        void UpdateNested(List<NestedPreview> list, Hao2DAsset parentAsset, Skeleton parentSkel, AnimationPlayer parentPlayer, Color parentTint)
        {
            if (list == null || list.Count == 0) return;
            for (int i = 0; i < list.Count; ++i)
            {
                var np = list[i];
                if (np.player == null || np.builder == null || np.mesh == null) continue;

                // 控制参数：优先时间轴「子骨架」通道，其次附件 setup 值
                string anim = np.attachment.subAnimation;
                int playTimes = np.attachment.subPlayTimes;
                float offset = np.attachment.subOffset;
                float speed = np.attachment.subSpeed > 0f ? np.attachment.subSpeed : 1f;
                float keyTime = 0f;
                SubArmatureState st;
                if (parentPlayer != null && parentPlayer.TryGetSubArmature(np.slotIndex, out st))
                {
                    anim = st.animation;
                    playTimes = st.playTimes;
                    offset = st.offset;
                    speed = st.speed;
                    keyTime = st.keyTime;
                }

                // 子骨架里没有这个动画（改名 / 数据对不上）：回 setup 姿态，别让 Play 报错
                if (!string.IsNullOrEmpty(anim) && !HasAnimation(np.asset, anim)) anim = "";

                if (string.IsNullOrEmpty(anim))
                {
                    np.player.Stop();
                    np.skeleton.SetToSetupPose();
                    np.skeleton.ApplySetupDisplay();
                    np.player.Update(0f);
                }
                else
                {
                    if (np.player.CurrentAnimation != anim) np.player.Play(anim, playTimes <= 0);
                    np.player.Loop = playTimes <= 0;
                    np.player.Paused = true;
                    float clock = parentPlayer != null ? (playTimes <= 0 ? parentPlayer.Elapsed : parentPlayer.Time) : 0f;
                    np.player.Time = ChildClock(clock, keyTime, offset, speed, playTimes, np.player.Duration);
                    if (playTimes <= 0) np.player.RestoreElapsed((clock - keyTime) * speed + offset);
                }

                // 变换 = 父骨骼世界矩阵 × 附件 TRS
                Matrix4x4 bone = np.boneIndex >= 0 ? ToMatrix(parentSkel.worldMatrices[np.boneIndex]) : Matrix4x4.identity;
                var att = np.attachment;
                var attM = Matrix4x4.TRS(
                    new Vector3(att.position.x, att.position.y, 0f),
                    Quaternion.Euler(0f, 0f, att.rotation),
                    new Vector3(att.scale.x, att.scale.y, 1f));
                np.matrix = bone * attM;

                // 子骨架整体染色 = 上层染色 × 锚点插槽当前颜色（含颜色动画 / 时间轴的子骨架通道）× 附件色。
                // 运行期（Hao2DRenderer.SyncNested、Hao2DUGUIRenderSet）就是这条公式：锚点插槽的颜色帧
                // 会整体作用到子骨架上（常见的淡入淡出 / 闪白），预览之前固定成白色所以看不到变化。
                Color slotCol = (parentSkel != null && parentSkel.slotColors != null &&
                                 np.slotIndex >= 0 && np.slotIndex < parentSkel.slotColors.Length)
                    ? parentSkel.slotColors[np.slotIndex]
                    : Color.white;
                Color tint = parentTint * slotCol * np.attachment.color;

                np.builder.Scale = 1f;
                np.builder.Tint = tint;
                BuildLayered(np.builder, np.skeleton, np.asset, np.skinName, np.plan, np.mesher, ref np.layerMeshes, np.mesh);

                UpdateNested(np.children, np.asset, np.skeleton, np.player, tint);
            }
        }

        /// <summary>
        /// 按层计划绘制一层：网格段依次画，遇到嵌套段递归画子骨架（各自可能还有自己的层）。
        /// 与运行期 sortingOrder 的顺序完全一致。
        /// </summary>
        void DrawPreviewLevel(
            MeshBuilder builder,
            Hao2DLayerPlan plan,
            Mesh[] layerMeshes,
            Matrix4x4 parentMatrix,
            List<NestedPreview> children,
            Mesh fallback
        )
        {
            if (!plan.hasNested)
            {
                DrawMeshNow(builder, fallback, Matrix4x4.identity, parentMatrix);
                return;
            }
            for (int i = 0; i < plan.items.Count; ++i)
            {
                var item = plan.items[i];
                if (item.kind == Hao2DLayerKind.Mesh)
                {
                    if (item.layerIndex >= 0 && item.layerIndex < layerMeshes.Length)
                    {
                        DrawMeshNow(builder, layerMeshes[item.layerIndex], Matrix4x4.identity, parentMatrix);
                    }
                }
                else
                {
                    var child = FindNested(children, item.slotIndex, item.displayIndex);
                    if (child == null) continue;
                    DrawPreviewLevel(
                        child.builder, child.plan, child.layerMeshes,
                        parentMatrix * child.matrix, child.children, child.mesh
                    );
                }
            }
        }

        static NestedPreview FindNested(List<NestedPreview> list, int slotIndex, int displayIndex)
        {
            if (list == null) return null;
            for (int i = 0; i < list.Count; ++i)
            {
                if (list[i].slotIndex == slotIndex && list[i].displayIndex == displayIndex) return list[i];
            }
            return null;
        }

        void DrawMeshNow(MeshBuilder builder, Mesh mesh, Matrix4x4 local, Matrix4x4 parentMatrix)
        {
            if (mesh == null) return;
            var mats = builder.Materials;
            int n = builder.SubmeshCount;
            for (int s = 0; s < n; ++s)
            {
                int mi = builder.SubmeshMaterialIndex(s);
                if (mats == null || mi < 0 || mi >= mats.Count) continue;
                var mat = mats[mi];
                if (mat == null) continue;
                mat.SetPass(0);
                Graphics.DrawMeshNow(mesh, parentMatrix * local, s);
            }
        }

        void DestroyNestedTree()
        {
            for (int i = 0; i < _nestedRoots.Count; ++i) DestroyNested(_nestedRoots[i]);
            _nestedRoots.Clear();
        }

        static void DestroyNested(NestedPreview np)
        {
            if (np == null) return;
            for (int i = 0; i < np.children.Count; ++i) DestroyNested(np.children[i]);
            np.children.Clear();
            if (np.player != null) { try { np.player.Stop(); } catch { /* 忽略 */ } np.player = null; }
            if (np.builder != null) { try { np.builder.Dispose(); } catch { /* 忽略 */ } np.builder = null; }
            if (np.mesh != null) { DestroyImmediate(np.mesh); np.mesh = null; }
            if (np.layerMeshes != null)
            {
                for (int i = 0; i < np.layerMeshes.Length; ++i)
                {
                    if (np.layerMeshes[i] != null) DestroyImmediate(np.layerMeshes[i]);
                }
                np.layerMeshes = System.Array.Empty<Mesh>();
            }
        }

        /// <summary>
        /// 找被引用的子骨架资源：优先用导入器填好的 `nestedAssets`；
        /// 没有（跨文件导入顺序导致引用为空）时按 armatureName 在工程里兜底找一次 ——
        /// 只用于编辑器预览，运行期仍以 `nestedAssets` 为准（不引入 Resources 依赖）。
        /// </summary>
        static Hao2DAsset ResolveNestedAsset(Hao2DAsset parent, string armatureName)
        {
            var direct = parent.FindNested(armatureName);
            if (direct != null) return direct;
            string selfPath = AssetDatabase.GetAssetPath(parent);
            var guids = AssetDatabase.FindAssets("t:Hao2DAsset");
            for (int i = 0; i < guids.Length; ++i)
            {
                string path = AssetDatabase.GUIDToAssetPath(guids[i]);
                if (string.IsNullOrEmpty(path) || path == selfPath) continue;
                var candidate = AssetDatabase.LoadAssetAtPath<Hao2DAsset>(path);
                if (candidate != null && candidate.armatureName == armatureName) return candidate;
            }
            return null;
        }

        static bool HasAnimation(Hao2DAsset asset, string name)
        {
            if (asset == null || asset.animations == null || string.IsNullOrEmpty(name)) return false;
            for (int i = 0; i < asset.animations.Length; ++i)
            {
                if (asset.animations[i].name == name) return true;
            }
            return false;
        }

        static bool HasSkin(Hao2DAsset asset, string skin)
        {
            if (asset == null || string.IsNullOrEmpty(skin) || asset.skins == null) return false;
            // SkinData 是 struct：没有 null 可判，直接比名字
            for (int i = 0; i < asset.skins.Length; ++i)
            {
                if (asset.skins[i].name == skin) return true;
            }
            return false;
        }

        static Matrix4x4 ToMatrix(Unity.Mathematics.float4x4 m)
        {
            var r = new Matrix4x4();
            r.m00 = m.c0.x; r.m10 = m.c0.y; r.m20 = m.c0.z; r.m30 = m.c0.w;
            r.m01 = m.c1.x; r.m11 = m.c1.y; r.m21 = m.c1.z; r.m31 = m.c1.w;
            r.m02 = m.c2.x; r.m12 = m.c2.y; r.m22 = m.c2.z; r.m32 = m.c2.w;
            r.m03 = m.c3.x; r.m13 = m.c3.y; r.m23 = m.c3.z; r.m33 = m.c3.w;
            return r;
        }

        /// <summary>子骨架时钟（与运行期 / 编辑器同一套语义：offset 起播的循环）。</summary>
        static float ChildClock(float parentTime, float keyTime, float offset, float speed, int playTimes, float duration)
        {
            if (!(duration > 1e-6f)) return 0f;
            float local = (parentTime - keyTime) * speed;
            if (playTimes <= 0)
            {
                float start = Mathf.Repeat(offset, duration);
                float span = duration - start;
                if (!(span > 1e-6f)) return 0f;
                return start + Mathf.Repeat(local, span);
            }
            float elapsed = local + offset;
            float limit = duration * Mathf.Max(1, playTimes);
            return Mathf.Clamp(elapsed, 0f, Mathf.Max(0f, limit - 1e-6f));
        }

        void DestroyPreview()
        {
            DestroyNestedTree();
            if (_player != null) { try { _player.Stop(); } catch { /* 忽略 */ } _player = null; }
            _skel = null;
            if (_builder != null) { try { _builder.Dispose(); } catch { /* 忽略 */ } _builder = null; }
            if (_mesh != null) { DestroyImmediate(_mesh); _mesh = null; }
            if (_previewLayerMeshes != null)
            {
                for (int i = 0; i < _previewLayerMeshes.Length; ++i)
                {
                    if (_previewLayerMeshes[i] != null) DestroyImmediate(_previewLayerMeshes[i]);
                }
                _previewLayerMeshes = System.Array.Empty<Mesh>();
            }
            _previewPlan.Clear();
            _previewPlan.hash = 0;
            if (_rt != null) { _rt.Release(); DestroyImmediate(_rt); _rt = null; }
            _mats = null;
            _builtAsset = null;
            _builtSkin = null;
            _playingAnim = "";
        }

        void EnsurePreview(Hao2DAsset asset, string skin)
        {
            if (asset == null) { DestroyPreview(); return; }
            if (_skel == null || _builtAsset != asset || _builtSkin != skin) BuildPreview(asset, skin);
        }

        /// <summary>推进时间线并重建网格。只在 Repaint 事件里调用一次，避免 Layout/Repaint 重复推进。</summary>
        void StepAndBuild(float dt)
        {
            if (_skel == null || _builder == null || _mesh == null) return;
            if (_player != null && _player.IsPlaying && dt > 0f) _player.Update(dt);
            _builder.Tint = Color.white;
            _builder.Scale = 1f;                     // 预览用骨架原始单位，缩放交给视图矩阵
            BuildLayered(
                _builder, _skel, _builtAsset, _builtSkin,
                _previewPlan, _previewMesher, ref _previewLayerMeshes, _mesh
            );
            // 子骨架：时间由父播放器给出，各自重建小网格
            UpdateNested(_nestedRoots, _builtAsset, _skel, _player, Color.white);
        }

        /// <summary>
        /// 与运行期 `Hao2DRenderer` 同一套分层：有嵌套时按层拆 Mesh，没有时复用原来的单 Mesh。
        /// 结构不变时只重建几何，不重建层计划。
        /// </summary>
        void BuildLayered(
            MeshBuilder builder,
            Skeleton skeleton,
            Hao2DAsset asset,
            string skin,
            Hao2DLayerPlan plan,
            Hao2DLayerMesher mesher,
            ref Mesh[] layerMeshes,
            Mesh fallback
        )
        {
            int hash = Hao2DLayerPlan.ComputeHash(asset, skeleton, builder, skin, Hao2DCompat.IdOf(asset));
            plan.Rebuild(asset, skeleton, builder, hash);
            if (!plan.hasNested)
            {
                builder.Build(skeleton, fallback);
                return;
            }
            builder.BuildBuffers(skeleton, false);
            if (layerMeshes.Length < plan.meshLayerCount) layerMeshes = new Mesh[plan.meshLayerCount];
            for (int i = 0; i < plan.meshLayerCount; ++i)
            {
                if (layerMeshes[i] == null)
                {
                    layerMeshes[i] = new Mesh { name = "Hao2DPreviewLayer", hideFlags = HideFlags.HideAndDontSave };
                    layerMeshes[i].MarkDynamic();
                }
            }
            mesher.Build(builder, plan, layerMeshes);
        }

        /// <summary>回到 setup pose（停止播放 + 复位显示 + 重算世界变换）。</summary>
        void ResetToSetupPose()
        {
            if (_player == null || _skel == null) return;
            _player.Stop();                          // Stop 只清状态，不复位姿态
            _skel.SetToSetupPose();
            _skel.ApplySetupDisplay();
            _player.Update(0f);                      // _curIdx&lt;0 → 内部只做 UpdateFK
        }

        // =================================================================
        // Inspector 主体
        // =================================================================

        public override void OnInspectorGUI()
        {
            var asset = target as Hao2DAsset;

            // .hao2d 是 ScriptedImporter 的导入产物（Hao2DImporter 里 ctx.SetMainObject）。
            // Unity 对这类资源会把整个 Inspector 置为 disabled（GUI.enabled = false），
            // 目的是防止改到会在 reimport 时被覆盖的数据 —— 但那样预览器的按钮也会一起变灰、点不动。
            // 预览操作只读资源、不写资源，所以这里为预览区强制恢复可用；原始数据区仍保持只读。
            bool prevEnabled = GUI.enabled;
            GUI.enabled = true;
            try
            {
                EnsurePreview(asset, _previewSkin);

                EditorGUILayout.LabelField("Preview", EditorStyles.boldLabel);

                if (asset == null)
                {
                    EditorGUILayout.HelpBox("请选中一个 Hao2DAsset。", MessageType.Info);
                    return;
                }
                if (_error != null)
                {
                    EditorGUILayout.HelpBox("预览初始化失败：" + _error, MessageType.Error);
                }

                DrawAnimationList(asset);
                EditorGUILayout.Space(4f);
                EditorGUILayout.LabelField("", GUI.skin.horizontalSlider);
                DrawPlaybackBar(asset);
                DrawSkinRow(asset);

                EditorGUILayout.Space(4f);
                EditorGUILayout.LabelField("", GUI.skin.horizontalSlider);

                // 原始数据是导入产物：保持只读（改了也会在下次 reimport 时丢失）
                GUI.enabled = false;
                DrawAssetData();
            }
            finally
            {
                GUI.enabled = prevEnabled;
            }
        }

        // =================================================================
        // 预览面板
        // 走 Unity 的 HasPreviewGUI 体系（与 Spine 的 SkeletonDataAsset Inspector 一致）：
        // Inspector 底部会由 Unity 自动生成带「Preview」标题条 + 折叠箭头的预览面板，
        // 我们只负责在给定矩形里渲染画面与处理交互。
        // =================================================================

        public override bool HasPreviewGUI()
        {
            return target != null && !serializedObject.isEditingMultipleObjects;
        }

        public override GUIContent GetPreviewTitle()
        {
            return new GUIContent("Preview");
        }

        public override void OnInteractivePreviewGUI(Rect r, GUIStyle background)
        {
            if (_skel == null || _builder == null || _mesh == null)
            {
                GUI.Label(r, "（无可预览的数据）", EditorStyles.centeredGreyMiniLabel);
                return;
            }

            // 预览面板同样可能处在导入产物的 disabled 上下文里，交互要显式恢复
            bool prevEnabled = GUI.enabled;
            GUI.enabled = true;
            try
            {
                if (Event.current.type == EventType.Repaint)
                {
                    // 先把时间线推进 / 网格重建做完再渲染，保证这一帧的画面与 UI 状态一致
                    StepAndBuild(_pendingDt);
                    _pendingDt = 0f;
                    AutoFit(r);
                    RenderToTexture(r);
                    if (_rt != null) GUI.DrawTexture(r, _rt, ScaleMode.StretchToFill, false);
                }

                HandlePreviewInput(r);
                DrawPreviewHud(r);
            }
            finally
            {
                GUI.enabled = prevEnabled;
            }
        }

        /// <summary>预览区左下角的状态叠层（当前动画与时间 / 皮肤名），仿 Spine 预览的时间条。</summary>
        void DrawPreviewHud(Rect r)
        {
            if (Event.current.type != EventType.Repaint || _player == null) return;
            string info = IsPlaying
                ? _playingAnim + "   " + _player.Time.ToString("F2") + " / " + _player.Duration.ToString("F2") + "s"
                : (string.IsNullOrEmpty(_previewSkin) ? "Setup Pose" : "Skin: " + _previewSkin);
            var style = EditorStyles.miniLabel;
            var size = style.CalcSize(new GUIContent(info));
            var box = new Rect(r.x + 4f, r.yMax - size.y - 5f, size.x + 10f, size.y + 4f);
            if (box.width < 8f || box.height < 8f) return;
            EditorGUI.DrawRect(box, new Color(0f, 0f, 0f, 0.4f));
            GUI.Label(new Rect(box.x + 5f, box.y + 2f, box.width - 10f, box.height - 4f), info, style);
        }

        // =================================================================
        // 动画列表
        // =================================================================

        void DrawAnimationList(Hao2DAsset asset)
        {
            var anims = asset.animations;
            int count = anims != null ? anims.Length : 0;

            EditorGUILayout.BeginHorizontal();
            _foldAnimations = EditorGUILayout.Foldout(_foldAnimations, "Animations [" + count + "]", true);
            EditorGUILayout.EndHorizontal();
            if (!_foldAnimations) return;

            EditorGUI.indentLevel++;

            // Setup Pose（= 停止并回到初始姿势；原来旁边的停止按钮与它完全等价，已去掉，避免和播放条上的暂停键混淆）
            EditorGUILayout.BeginHorizontal();
            if (GUILayout.Button("Setup Pose", GUILayout.Height(RowHeight)))
            {
                ResetToSetupPose();
                _fitPending = true;
            }
            EditorGUILayout.EndHorizontal();

            if (count == 0)
            {
                EditorGUILayout.LabelField("（该资源没有动画）", EditorStyles.miniLabel);
                EditorGUI.indentLevel--;
                return;
            }

            // 表头
            EditorGUILayout.BeginHorizontal();
            GUILayout.Space(30f);
            EditorGUILayout.LabelField("Name", EditorStyles.miniLabel, GUILayout.ExpandWidth(true));
            EditorGUILayout.LabelField("Duration", EditorStyles.miniLabel, GUILayout.Width(64f));
            EditorGUILayout.EndHorizontal();

            float listH = Mathf.Min(count * RowHeight + 2f, ListMaxHeight);
            _animScroll = EditorGUILayout.BeginScrollView(_animScroll, GUILayout.Height(listH));
            for (int i = 0; i < count; ++i)
            {
                var a = anims[i];
                if (a == null) continue;
                string name = a.name;

                EditorGUILayout.BeginHorizontal(GUILayout.Height(RowHeight));
                bool isCurrent = _playingAnim == name && IsPlaying;
                // 与 Unity 播放条一致：正在预览的那条给播放键上选中蓝（图标不变），再点一次 = 停止
                Rect playRect = GUILayoutUtility.GetRect(PlayIcon, EditorStyles.miniButton,
                                                         GUILayout.Width(26f), GUILayout.Height(RowHeight));
                bool playClicked = isCurrent
                    ? DrawPlayingButton(playRect)
                    : GUI.Button(playRect, PlayIcon, EditorStyles.miniButton);
                if (playClicked)
                {
                    if (isCurrent) { ResetToSetupPose(); _fitPending = true; }
                    else PlayAnimation(name);
                }
                // 当前正在播的行加粗，便于一眼看出在播哪个
                EditorGUILayout.LabelField(name, isCurrent ? EditorStyles.boldLabel : EditorStyles.label, GUILayout.ExpandWidth(true));
                int evCount = a.events != null ? a.events.Length : 0;
                if (evCount > 0)
                    EditorGUILayout.LabelField("⚡" + evCount, EditorStyles.miniLabel, GUILayout.Width(28f));
                EditorGUILayout.LabelField(a.duration.ToString("F3") + "s", EditorStyles.miniLabel, GUILayout.Width(64f));
                EditorGUILayout.EndHorizontal();
            }
            EditorGUILayout.EndScrollView();

            EditorGUI.indentLevel--;
        }

        /// <summary>
        /// 「播放中」的播放键：自己铺一层 Unity 选中蓝 + 原生播放图标，再叠一个透明按钮只做点击判定。
        /// 不走「换 GUIStyle 底图」那条路 —— 高 DPI 皮肤下底图会被 scaledBackgrounds 顶掉，表现就是没有底色。
        /// </summary>
        static bool DrawPlayingButton(Rect r)
        {
            var e = Event.current;
            bool hot = r.Contains(e.mousePosition);
            Color c = PlayActiveBg;
            if (hot && (e.type == EventType.MouseDown || e.type == EventType.MouseDrag)) c *= 0.82f;   // 按下
            else if (hot) c *= 1.15f;                                                                  // 悬停
            c.a = 1f;
            EditorGUI.DrawRect(r, c);

            if (e.type == EventType.Repaint)
            {
                var img = PlayIcon.image;
                if (img != null)
                {
                    float s = Mathf.Min(r.height - 6f, 12f);
                    GUI.DrawTexture(new Rect(r.center.x - s * 0.5f, r.center.y - s * 0.5f, s, s),
                                    img, ScaleMode.ScaleToFit, true);
                }
                else GUI.Label(r, PlayIcon.text, EditorStyles.centeredGreyMiniLabel);   // 没有内置图标时退回字符
            }
            return GUI.Button(r, GUIContent.none, GUIStyle.none);
        }

        // =================================================================
        // 播放控制条 / 皮肤
        // =================================================================

        /// <summary>按当前预览的动画名找到 AnimData（拿它的 duration / events）。</summary>
        AnimData FindCurrentAnim(Hao2DAsset asset)
        {
            if (asset == null || asset.animations == null || _playingAnim.Length == 0) return null;
            for (int i = 0; i < asset.animations.Length; ++i)
            {
                var a = asset.animations[i];
                if (a != null && a.name == _playingAnim) return a;
            }
            return null;
        }

        /// <summary>
        /// 事件轨道（仿 Spine 预览的事件小旗）：在进度条下方画出每个事件的时间点，
        /// 白线是当前播放位置，鼠标移到旗子附近显示「事件名 @ 时间」。
        /// 有事件时才显示。
        /// </summary>
        void DrawEventTrack(Hao2DAsset asset)
        {
            var anim = FindCurrentAnim(asset);
            if (anim == null || anim.events == null || anim.events.Length == 0) return;

            EditorGUILayout.BeginHorizontal();
            var rect = EditorGUILayout.GetControlRect(false, 14f, GUILayout.ExpandWidth(true));
            EditorGUI.DrawRect(rect, EventTrackBg);

            float dur = anim.duration > 1e-4f ? anim.duration : 1f;

            string hover = null;
            for (int i = 0; i < anim.events.Length; ++i)
            {
                var e = anim.events[i];
                float x = rect.x + rect.width * Mathf.Clamp01(e.time / dur);
                EditorGUI.DrawRect(new Rect(x - 3f, rect.y + 1f, 7f, 5f), EventFlagColor);   // 旗头
                EditorGUI.DrawRect(new Rect(x, rect.y + 1f, 1f, rect.height - 2f), EventFlagColor); // 旗杆
                if (rect.Contains(Event.current.mousePosition) && Mathf.Abs(Event.current.mousePosition.x - x) <= 4f)
                    hover = (string.IsNullOrEmpty(e.name) ? "(未命名)" : e.name) + "  @" + e.time.ToString("F3") + "s";
            }

            // 当前播放位置（白线）
            float nt = IsPlaying && _player != null ? _player.NormalizedTime : 0f;
            EditorGUI.DrawRect(new Rect(rect.x + rect.width * nt, rect.y, 2f, rect.height), CurrentPosColor);

            // 最近触发的事件名（当前时间之前最后一个）
            string latest = LatestEventName(anim, nt);
            EditorGUILayout.LabelField(
                hover != null ? hover : ("⚡ " + anim.events.Length + " 事件" + (latest != null ? "  最近: " + latest : "")),
                EditorStyles.miniLabel, GUILayout.Width(190f));
            EditorGUILayout.EndHorizontal();
        }

        /// <summary>当前归一化时间之前最后一个事件的名字（没有则 null）。</summary>
        static string LatestEventName(AnimData anim, float normalizedTime)
        {
            if (anim == null || anim.events == null || anim.events.Length == 0) return null;
            float dur = anim.duration > 1e-4f ? anim.duration : 1f;
            float t = normalizedTime * dur;
            string name = null;
            for (int i = 0; i < anim.events.Length; ++i)
            {
                var e = anim.events[i];
                if (e.time <= t) name = string.IsNullOrEmpty(e.name) ? "(未命名)" : e.name;
                else break;   // events 按时间升序
            }
            return name;
        }

        void DrawPlaybackBar(Hao2DAsset asset)
        {
            EditorGUILayout.BeginHorizontal();
            EditorGUILayout.LabelField("Playback", EditorStyles.miniBoldLabel, GUILayout.Width(58f));

            using (new EditorGUI.DisabledScope(!IsPlaying))
            {
                // 播放 / 暂停：与 Unity 动画窗口一致 —— 播着的时候这里就是暂停键，暂停后变回播放键
                bool paused = _player != null && _player.Paused;
                if (GUILayout.Button(paused ? PlayIcon : PauseIcon, EditorStyles.miniButton, GUILayout.Width(26f), GUILayout.Height(RowHeight)))
                {
                    if (_player != null)
                    {
                        _player.Paused = !paused;
                        _pendingDt = 0f;
                        _lastTick = EditorApplication.timeSinceStartup;   // 别把暂停的这段时间算成播放时间
                    }
                }
                if (GUILayout.Button(ReplayIcon, EditorStyles.miniButton, GUILayout.Width(26f), GUILayout.Height(RowHeight)))
                {
                    if (_player != null) { _player.Paused = false; _player.Seek(0f); }
                }
            }
            bool newLoop = GUILayout.Toggle(_loop, "循环", GUILayout.Width(46f));
            if (newLoop != _loop)
            {
                _loop = newLoop;
                // 循环模式变了要重播才生效；已停止时只记下模式，不要凭空开始播放
                if (IsPlaying && _playingAnim.Length > 0) PlayAnimation(_playingAnim);
            }

            GUILayout.FlexibleSpace();
            if (IsPlaying && _player != null)
            {
                EditorGUILayout.LabelField(
                    _player.Time.ToString("F2") + " / " + _player.Duration.ToString("F2") + "s",
                    EditorStyles.miniLabel, GUILayout.Width(96f));
            }
            EditorGUILayout.EndHorizontal();

            // 进度条（没有当前动画时 Seek 无效，整条禁用）
            bool scrubbable = IsPlaying;
            using (new EditorGUI.DisabledScope(!scrubbable))
            {
                float nt = scrubbable ? _player.NormalizedTime : 0f;
                EditorGUI.BeginChangeCheck();
                float newNt = EditorGUILayout.Slider(nt, 0f, 1f);
                bool changed = EditorGUI.EndChangeCheck();
                UpdateScrub(scrubbable ? GUILayoutUtility.GetLastRect() : new Rect(), scrubbable);
                if (changed && scrubbable)
                {
                    _pendingDt = 0f;
                    _player.NormalizedTime = newNt;
                    _lastTick = EditorApplication.timeSinceStartup;
                    Repaint();      // 暂停时 Tick 是限流刷新的，拖动要立刻出画
                }
            }

            DrawEventTrack(asset);
        }

        /// <summary>
        /// 进度条的拖动状态机：按下即冻结时间线（Paused = true 并丢弃本帧 dt），松手恢复拖动前的播放状态。
        /// 不冻结的话，播放中每帧推进时间线，滑杆值刚拖到位就被下一次 Repaint 顶回去 —— 表现出来就是「拖不动」。
        /// </summary>
        void UpdateScrub(Rect bar, bool scrubbable)
        {
            var e = Event.current;
            if (e.type == EventType.MouseDown && scrubbable && bar.Contains(e.mousePosition))
            {
                _scrubbing = true;
                _resumeAfterScrub = _player != null && !_player.Paused;
                if (_player != null) _player.Paused = true;
                _pendingDt = 0f;
            }
            else if (_scrubbing && (e.type == EventType.MouseUp || e.type == EventType.Ignore
                                    || (e.type == EventType.Repaint && GUIUtility.hotControl == 0)))
            {
                // Repaint 里 hotControl 已空，说明 MouseUp 没送到（比如拖到窗口外松手），兜底收尾
                _scrubbing = false;
                if (_resumeAfterScrub && _player != null)
                {
                    _player.Paused = false;
                    _pendingDt = 0f;
                    _lastTick = EditorApplication.timeSinceStartup;   // 拖动耗掉的时间不算进播放
                }
            }
        }

        void DrawSkinRow(Hao2DAsset asset)
        {
            var names = new List<string>();
            var options = Hao2DEditorGUI.BuildSkinOptions(asset, names);
            int idx = Hao2DEditorGUI.PopupIndex(names, _previewSkin);
            EditorGUI.BeginChangeCheck();
            int newIdx = EditorGUILayout.Popup("Skin", idx, options);
            if (EditorGUI.EndChangeCheck())
            {
                // 换皮肤必须重建 MeshBuilder（皮肤解析发生在 Init 里）；重建会清掉播放状态，
                // 所以先记下"之前在播哪个"，重建后按原样恢复。
                string wasPlaying = IsPlaying ? _playingAnim : null;
                _previewSkin = newIdx <= 0 ? "" : names[newIdx - 1];
                BuildPreview(asset, _previewSkin);
                if (wasPlaying != null) PlayAnimation(wasPlaying);
            }
        }

        bool IsPlaying { get { return _player != null && _player.IsPlaying; } }

        void PlayAnimation(string name)
        {
            if (_player == null) return;
            _player.Play(name, _loop);
            _playingAnim = name;
            _pendingDt = 0f;
            _lastTick = EditorApplication.timeSinceStartup;
        }

        // =================================================================
        // 预览交互与渲染
        // =================================================================

        void HandlePreviewInput(Rect rect)
        {
            var e = Event.current;
            bool inRect = rect.Contains(e.mousePosition);
            // 用 rect 作为 hint 取 ID：Layout / Repaint 两个 pass 里同一位置得到同一个 ID，
            // 配合 hotControl 就能在鼠标移出预览区后继续接收 MouseDrag（拖到边缘也不断）。
            int id = GUIUtility.GetControlID(FocusType.Passive, rect);

            if (e.type == EventType.ScrollWheel && inRect)
            {
                float oldZoom = _zoom;
                _zoom = Mathf.Clamp(_zoom * Mathf.Pow(0.88f, e.delta.y), MinZoom, MaxZoom);
                // 以鼠标位置为锚点：让鼠标下的世界点缩放前后保持不动
                var local = new Vector2(e.mousePosition.x - rect.center.x, rect.center.y - e.mousePosition.y);
                _pan += local * (1f / oldZoom - 1f / _zoom);
                _fitPending = false;
                e.Use();
                Repaint();
            }
            else if (e.type == EventType.MouseDown && inRect && e.button == 2)
            {
                GUIUtility.hotControl = id;      // 中键按下：抓住 hotControl 准备平移
                e.Use();
            }
            else if (e.type == EventType.MouseDrag && GUIUtility.hotControl == id)
            {
                _pan += new Vector2(-e.delta.x, e.delta.y) / _zoom;   // 画面跟手：世界坐标 y 向上，故 delta.y 取正
                _fitPending = false;
                e.Use();
                Repaint();
            }
            else if (e.type == EventType.MouseUp && GUIUtility.hotControl == id)
            {
                GUIUtility.hotControl = 0;
                e.Use();
            }
            else if (e.type == EventType.MouseDown && inRect && e.button == 0 && e.clickCount == 2)
            {
                _fitPending = true;              // 双击：重新自动适配视野
                e.Use();
                Repaint();
            }
        }

        /// <summary>首次（或双击后）按 mesh 包围盒自动适配缩放与中心。</summary>
        void AutoFit(Rect rect)
        {
            if (!_fitPending || _mesh == null || rect.width < 8f || rect.height < 8f) return;
            var b = _mesh.bounds;
            if (b.size.x < 1e-4f && b.size.y < 1e-4f) return;      // mesh 还没数据，下帧再试
            _zoom = Mathf.Min(rect.width / (b.size.x * 1.3f), rect.height / (b.size.y * 1.3f));
            if (!(_zoom > 0f) || float.IsNaN(_zoom)) _zoom = 1f;
            _zoom = Mathf.Clamp(_zoom, MinZoom, MaxZoom);
            _pan = new Vector2(b.center.x, b.center.y);
            _fitPending = false;
        }

        void RenderToTexture(Rect rect)
        {
            // RT 按「物理像素」分配。pixelsPerPoint 在 Retina 屏是 2：若只按点尺寸建 RT，画面只有实际
            // 需要的一半分辨率，GUI.DrawTexture 再拉伸回物理像素就整片发糊 —— 这是「缩小后很糊」的首要原因。
            float pp = EditorGUIUtility.pixelsPerPoint;
            int w = Mathf.Max(2, Mathf.RoundToInt(rect.width * pp));
            int h = Mathf.Max(2, Mathf.RoundToInt(rect.height * pp));
            if (_rt == null || _rt.width != w || _rt.height != h)
            {
                if (_rt != null) { _rt.Release(); DestroyImmediate(_rt); }
                _rt = new RenderTexture(w, h, 24, RenderTextureFormat.ARGB32)
                {
                    hideFlags = HideFlags.HideAndDontSave,
                    // 像素风资源：不用 mipmap（该构造本就不启用，这里显式写出，避免以后被误开），
                    // 采样用 Point —— Bilinear 会把相邻 4 个 texel 平均，缩小后细节直接被抹平、越缩越糊。
                    useMipMap = false,
                    filterMode = FilterMode.Point,
                    antiAliasing = 1,
                };
                _rt.Create();
            }

            // 正交投影：以 _pan 为中心、按 _zoom 决定视野半高。
            // _zoom 的语义是「每个世界单位占多少点」，而 RT 尺寸是物理像素 —— 这里把 RT 高度换算回点再算，
            // 保证 Retina 下视野范围不变（否则会看到视野凭空缩掉一半、角色凭空变大）。
            float halfH = (h / pp * 0.5f) / _zoom;
            float halfW = halfH * ((float)w / h);
            var proj = Matrix4x4.Ortho(_pan.x - halfW, _pan.x + halfW, _pan.y - halfH, _pan.y + halfH, -1000f, 1000f);

            var prev = RenderTexture.active;
            Graphics.SetRenderTarget(_rt);
            GL.Clear(true, true, PreviewBg);
            GL.PushMatrix();
            GL.LoadIdentity();
            GL.LoadProjectionMatrix(proj);

            DrawPreviewLevel(
                _builder, _previewPlan, _previewLayerMeshes, Matrix4x4.identity, _nestedRoots, _mesh
            );

            GL.PopMatrix();
            Graphics.SetRenderTarget(prev);
            RenderTexture.active = prev;
        }

        // =================================================================
        // 原始数据
        // =================================================================

        void DrawAssetData()
        {
            _foldAssetData = EditorGUILayout.Foldout(_foldAssetData, "Asset Data", true);
            if (!_foldAssetData) return;
            EditorGUI.indentLevel++;
            DrawDefaultInspector();
            EditorGUI.indentLevel--;
        }

        // =================================================================
        // 图标
        // =================================================================

        static GUIContent Icon(string name, string fallback)
        {
            var c = EditorGUIUtility.IconContent(name);
            if (c != null && c.image != null) return c;
            return new GUIContent(fallback, name);
        }

        static GUIContent PlayIcon
        {
            get { return _iconPlay != null ? _iconPlay : (_iconPlay = Icon("PlayButton", "▶")); }
        }
        /// <summary>暂停图标：Unity 播放条同款 PauseButton（内置没有 StopButton，会刷 "Unable to load the icon" 警告）。</summary>
        static GUIContent PauseIcon
        {
            get { return _iconPause != null ? _iconPause : (_iconPause = Icon("PauseButton", "‖")); }
        }
        static GUIContent ReplayIcon
        {
            get { return _iconReplay != null ? _iconReplay : (_iconReplay = Icon("Refresh", "⟳")); }
        }
    }
}
