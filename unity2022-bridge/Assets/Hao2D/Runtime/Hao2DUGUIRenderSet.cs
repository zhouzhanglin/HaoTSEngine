using System;
using System.Collections.Generic;
using Unity.Mathematics;
using UnityEngine;
using UnityEngine.UI;

namespace Hao2D
{
    /// <summary>UGUI 分层渲染的一层缓冲：按 slotToLayer 重排后的顶点 + 每 submesh 的三角形。</summary>
    internal sealed class Hao2DUGUILayerBuffer
    {
        public readonly List<Vector3> verts = new List<Vector3>();
        public readonly List<Vector2> uvs = new List<Vector2>();
        public readonly List<Color> colors = new List<Color>();
        /// <summary>全局顶点下标 → 本层下标（-1 = 未用到）</summary>
        public int[] remap = Array.Empty<int>();
        /// <summary>每 submesh 的三角形（已重映射到本层顶点）</summary>
        public List<int>[] tris = Array.Empty<List<int>>();
        public bool hasGeometry;
    }

    /// <summary>
    /// 一个骨架在 UGUI 下的分层渲染集合，与 <see cref="Hao2DRenderer"/> 的层计划同构：
    ///
    ///   · 一次 <c>BuildBuffers</c> → <see cref="Hao2DLayerPlan"/> 按 drawOrder 在 Armature display 处切层；
    ///   · 每 (层, 材质组) 一个 <see cref="Hao2DUGUILayer"/>，只提交自己那一段几何（顶点按层 remap）；
    ///   · 嵌套 display 生成一个 nest 节点（RectTransform = 父骨骼世界矩阵 × 附件 TRS）+ 递归的子集合；
    ///   · 层 / nest 节点都是同一父节点的子对象，按 <see cref="Hao2DLayerPlan.items"/> 的顺序排 sibling index
    ///     → 子骨架整体插在父骨架两段之间，等价于 Renderer 的 sortingOrder 递归分配。
    /// </summary>
    internal sealed class Hao2DUGUIRenderSet : IHao2DView
    {
        public Hao2DUGUI owner;                 // 根组件（子骨架也指向根，便于复用材质转换）
        public Hao2DUGUIRenderSet parent;       // 子骨架的父集合（根为 null）
        public RectTransform root;              // 层节点的父（根 = Hao2DUGUI.transform；子 = nest 节点）
        public Hao2DAsset asset;
        public Skeleton skel;
        public MeshBuilder builder;
        public AnimationPlayer player;          // 子骨架自己的播放器；根为 null（用 owner.player）
        public string skinName = "";
        public Color tint = Color.white;
        public float uiScale = 100f;
        public bool useBurst;
        /// <summary>是否在 Hierarchy 中显示派生节点（层 Graphic / nest）。仅调试用，跟随根组件的 showChildNodes。</summary>
        public bool showChildNodes;
        /// <summary>创建派生节点时的登记回调：组件用它保存引用，Init 时精确清理（域未重置时尤其重要）。</summary>
        public Action<GameObject> onDerivedCreated;
        public int depth;
        public int slotIndex = -1;              // 子骨架锚点插槽（根 = -1）
        public int displayIndex = -1;
        public string armatureName = "";

        /// <summary>当前是否处于分层模式（true = 主 Graphic 不应再提交几何）。</summary>
        public bool Layered { get; private set; }

        /// <summary>启用中的层 Graphic 数量（供 Inspector 显示）。</summary>
        public int GroupCount
        {
            get
            {
                int n = 0;
                for (int i = 0; i < _groups.Count; ++i)
                    if (_groups[i] != null && _groups[i].gameObject.activeSelf) ++n;
                return n;
            }
        }

        public readonly Hao2DLayerPlan plan = new Hao2DLayerPlan();

        const int MaxGroups = 64;
        const int MaxNestedDepth = 8;

        readonly List<Hao2DUGUILayerBuffer> _bufs = new List<Hao2DUGUILayerBuffer>();
        readonly List<Hao2DUGUILayer> _groups = new List<Hao2DUGUILayer>();
        readonly List<RectTransform> _order = new List<RectTransform>();
        readonly Dictionary<long, Hao2DUGUIRenderSet> _children = new Dictionary<long, Hao2DUGUIRenderSet>();
        readonly List<long> _activeKeys = new List<long>();
        readonly List<long> _deadKeys = new List<long>();
        readonly HashSet<long> _warnedNested = new HashSet<long>();
        readonly HashSet<string> _warnedClips = new HashSet<string>();

        bool _active = true;
        bool _warnedGroupLimit;
        bool _disposed;
        string _lastAnim = "";
        string _lastParentSkin;

        // ============================== 构建 ==============================

        /// <summary>
        /// 用当前 pose 重建。返回 true = 已启用分层（主 Graphic 不应再提交几何）。
        ///
        /// <paramref name="buffersReady"/> = true 表示调用方（根 <see cref="Hao2DUGUI"/>）已经
        /// <c>BuildBuffers</c> 过；子骨架传 false，这里自己蒙皮一次。
        /// 每帧可调用：层计划只在结构变化时重建，几何每帧重填。
        /// </summary>
        public bool Build(bool buffersReady)
        {
            if (_disposed || asset == null || skel == null || builder == null)
            {
                Layered = false;
                SetLayersEnabled(false);
                ClearChildren();
                return false;
            }

            if (!buffersReady)
            {
                builder.Tint = tint;
                builder.Scale = 1f;
                builder.BuildBuffers(skel, useBurst);
            }

            int hash = Hao2DLayerPlan.ComputeHash(asset, skel, builder, skinName, Hao2DCompat.IdOf(asset));
            plan.Rebuild(asset, skel, builder, hash);

            // 有嵌套必须分层（子骨架要独立节点）；多材质也必须分层（一个 Graphic 只能一个材质）
            bool mm = parent == null ? (owner != null && owner.multiMaterial) : true;
            if (!(plan.hasNested || mm))
            {
                Layered = false;
                SetLayersEnabled(false);
                ClearChildren();       // 换肤 / 换资源后不再需要嵌套：旧 nest 节点必须销毁
                return false;
            }

            Layered = true;
            BuildLayerBuffers();
            SyncChildren();       // 先建子骨架节点（它们也参与排序）
            SyncGroups();         // 再建 / 更新层，并按 plan.items 重排 sibling
            return true;
        }

        /// <summary>组件禁用 / 启用：只切换层的 enabled，数据全部保留（对象池友好）。</summary>
        public void SetActive(bool on)
        {
            _active = on;
            // 禁用时立刻隐藏；启用时交给下一次 Build 的 SyncGroups 按需打开（多余的层保持隐藏）
            if (!on) SetLayersEnabled(false);
            foreach (var kv in _children)
                if (kv.Value != null) kv.Value.SetActive(on);
        }

        /// <summary>销毁所有嵌套子骨架实例（换肤 / 换资源 / 关闭分层时用）。</summary>
        public void ClearChildren()
        {
            foreach (var kv in _children)
                if (kv.Value != null) kv.Value.Dispose();
            _children.Clear();
            _activeKeys.Clear();
            _deadKeys.Clear();
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;

            ClearChildren();

            for (int i = 0; i < _groups.Count; ++i)
                if (_groups[i] != null) DestroyObj(_groups[i].gameObject);
            _groups.Clear();
            _bufs.Clear();

            // 子骨架自己的 nest 节点 / MeshBuilder：根的不在这里释放（由 Hao2DUGUI 负责）
            if (parent != null)
            {
                if (root != null) DestroyObj(root.gameObject);
                if (builder != null) { builder.Dispose(); builder = null; }
            }
        }

        // ============================== 层缓冲 ==============================

        void BuildLayerBuffers()
        {
            int layerCount = Mathf.Max(1, plan.meshLayerCount);
            int subCount = builder.SubmeshCount;
            EnsureBufs(layerCount, subCount);

            var verts = builder.Vertices;
            var uvs = builder.UV;
            var colors = builder.Colors;
            var slotToLayer = plan.slotToLayer;
            int vc = verts.Count;

            for (int l = 0; l < layerCount; ++l)
            {
                var b = _bufs[l];
                b.verts.Clear();
                b.uvs.Clear();
                b.colors.Clear();
                b.hasGeometry = false;
                if (b.remap.Length < vc) b.remap = new int[vc];
                for (int i = 0; i < vc; ++i) b.remap[i] = -1;
                for (int s = 0; s < subCount; ++s) b.tris[s].Clear();
            }

            for (int s = 0; s < subCount; ++s)
            {
                var tris = builder.TrianglesOf(s);
                for (int i = 0; i + 2 < tris.Count; i += 3)
                {
                    int slot = builder.SlotOfVertex(tris[i]);
                    if (slot < 0 || slot >= slotToLayer.Length) continue;
                    int layer = slotToLayer[slot];
                    if (layer < 0 || layer >= layerCount) continue;

                    var b = _bufs[layer];
                    b.tris[s].Add(Remap(b, verts, uvs, colors, tris[i]));
                    b.tris[s].Add(Remap(b, verts, uvs, colors, tris[i + 1]));
                    b.tris[s].Add(Remap(b, verts, uvs, colors, tris[i + 2]));
                    b.hasGeometry = true;
                }
            }
        }

        static int Remap(Hao2DUGUILayerBuffer b, List<Vector3> verts, List<Vector2> uvs, List<Color> colors, int oldIndex)
        {
            if (oldIndex < 0 || oldIndex >= b.remap.Length) return 0;
            if (b.remap[oldIndex] >= 0) return b.remap[oldIndex];

            int index = b.verts.Count;
            b.remap[oldIndex] = index;
            b.verts.Add(verts[oldIndex]);
            b.uvs.Add(oldIndex < uvs.Count ? uvs[oldIndex] : Vector2.zero);
            b.colors.Add(oldIndex < colors.Count ? colors[oldIndex] : Color.white);
            return index;
        }

        void EnsureBufs(int layerCount, int subCount)
        {
            while (_bufs.Count < layerCount) _bufs.Add(new Hao2DUGUILayerBuffer());
            for (int i = 0; i < layerCount; ++i)
            {
                var b = _bufs[i];
                if (b.tris.Length >= subCount) continue;
                var next = new List<int>[subCount];
                Array.Copy(b.tris, next, b.tris.Length);
                for (int s = b.tris.Length; s < subCount; ++s) next[s] = new List<int>();
                b.tris = next;
            }
        }

        // ============================== 层 Graphic ==============================

        void SyncGroups()
        {
            _order.Clear();
            int gi = 0;
            int subCount = builder.SubmeshCount;
            bool full = false;

            for (int ii = 0; ii < plan.items.Count && !full; ++ii)
            {
                var item = plan.items[ii];

                if (item.kind == Hao2DLayerKind.Nested)
                {
                    Hao2DUGUIRenderSet child;
                    if (_children.TryGetValue(NestKey(item.slotIndex, item.displayIndex), out child) &&
                        child != null && child.root != null)
                    {
                        _order.Add(child.root);
                    }
                    continue;
                }

                int layer = item.layerIndex;
                if (layer < 0 || layer >= _bufs.Count) continue;

                for (int s = 0; s < subCount; ++s)
                {
                    if (_bufs[layer].tris[s].Count == 0) continue;
                    if (gi >= MaxGroups)
                    {
                        if (!_warnedGroupLimit)
                        {
                            _warnedGroupLimit = true;
                            Debug.LogWarning("[Hao2D] 「" + (owner != null ? owner.name : armatureName) +
                                "」的 UGUI 分层数超过上限 " + MaxGroups + "，多余部分不会绘制；请检查材质 / 嵌套层数。", owner);
                        }
                        full = true;
                        break;
                    }

                    var g = EnsureGroup(gi);
                    g.source = this;
                    g.groupIndex = PackGroup(layer, s);

                    var mat = owner != null ? owner.ToUIMaterial(MaterialOf(s)) : MaterialOf(s);
                    if (g.material != mat) g.material = mat;

                    ApplyLayerTransform(g.rectTransform, root.pivot);
                    // 组件本身禁用时（例如禁用状态下 SetSkin 也会 Refresh）不能把层重新打开
                    if (_active && !g.gameObject.activeSelf) g.gameObject.SetActive(true);
                    if (!g.enabled) g.enabled = true;
                    g.SetVerticesDirty();
                    _order.Add(g.rectTransform);
                    ++gi;
                }
            }

            // 多余的层：禁用 + 隐藏（不销毁，下次层数变多时直接复用）
            for (int i = gi; i < _groups.Count; ++i)
                if (_groups[i] != null && _groups[i].gameObject.activeSelf) _groups[i].gameObject.SetActive(false);

            ApplyOrder();
        }

        HideFlags DerivedHideFlags()
        {
            return HideFlags.DontSave | (showChildNodes ? HideFlags.None : HideFlags.HideInHierarchy);
        }

        /// <summary>
        /// 递归刷新层 / nest 节点的 Hierarchy 显隐（Inspector 改 showChildNodes 后立即生效）。
        ///
        /// ⚠ 必须遍历 <see cref="root"/> 下的**所有** DontSave 派生节点，而不是只遍历 _groups / _children：
        /// 脚本编译（Recompile And Continue Playing）可能留下上一轮的残留节点，它们已经不在当前集合里，
        /// 只按引用遍历的话取消勾选后这些残留仍然可见。
        /// </summary>
        public void ApplyShowFlags()
        {
            if (root == null) return;
            ApplyShowFlagsRecursive(root, DerivedHideFlags());
        }

        static void ApplyShowFlagsRecursive(Transform t, HideFlags f)
        {
            for (int i = 0; i < t.childCount; ++i)
            {
                var child = t.GetChild(i);
                var go = child.gameObject;
                if ((go.hideFlags & HideFlags.DontSave) != 0 &&
                    (go.name.Contains("_Layer") || go.name.StartsWith("nest_")))
                {
                    if (go.hideFlags != f) go.hideFlags = f;
                }
                ApplyShowFlagsRecursive(child, f);
            }
        }

        Hao2DUGUILayer EnsureGroup(int index)
        {
            while (_groups.Count <= index) _groups.Add(null);
            var g = _groups[index];
            if (g == null)
            {
                var go = new GameObject(root.name + "_Layer" + index, typeof(RectTransform));
                // 派生对象：不写入场景；默认不在 Hierarchy 里显示，可用 showChildNodes 打开
                go.hideFlags = DerivedHideFlags();
                if (onDerivedCreated != null) onDerivedCreated(go);
                var rt = (RectTransform)go.transform;
                rt.SetParent(root, false);
                rt.SetAsLastSibling();              // 与旧的多材质行为一致：托管节点默认排在用户子对象之后
                g = go.AddComponent<Hao2DUGUILayer>();
                g.source = this;
                g.raycastTarget = false;
                _groups[index] = g;
            }
            return g;
        }

        /// <summary>层 / nest 节点按 plan.items 的顺序排 sibling（保留它们相对用户自有子对象的位置）。</summary>
        void ApplyOrder()
        {
            if (_order.Count == 0) return;

            int baseIndex = int.MaxValue;
            for (int i = 0; i < _order.Count; ++i)
            {
                var rt = _order[i];
                if (rt == null || rt.parent != root) continue;
                int si = rt.GetSiblingIndex();
                if (si < baseIndex) baseIndex = si;
            }
            if (baseIndex == int.MaxValue) return;

            for (int i = 0; i < _order.Count; ++i)
            {
                var rt = _order[i];
                if (rt == null || rt.parent != root) continue;
                int want = baseIndex + i;
                if (rt.GetSiblingIndex() != want) rt.SetSiblingIndex(want);
            }
        }

        void SetLayersEnabled(bool on)
        {
            for (int i = 0; i < _groups.Count; ++i)
            {
                var g = _groups[i];
                if (g == null) continue;
                if (on && !g.enabled) g.enabled = true;
                if (g.gameObject.activeSelf != on) g.gameObject.SetActive(on);
            }
        }

        Material MaterialOf(int sub)
        {
            var mats = builder.Materials;
            return (mats != null && sub >= 0 && sub < mats.Count) ? mats[sub] : null;
        }

        static int PackGroup(int layer, int sub) { return (layer << 16) | (sub & 0xFFFF); }

        // ============================== IHao2DView（子骨架内部操作）==============================

        public Skeleton skeleton { get { return skel; } }

        public bool SetSkin(string skinName)
        {
            if (asset == null || builder == null || skel == null) return false;
            if (!string.IsNullOrEmpty(skinName) && !HasSkin(asset, skinName)) return false;
            this.skinName = skinName ?? "";
            builder.Init(asset, this.skinName);
            skel.setupDisplayIndex = (int[])builder.SetupDisplayIndex.Clone();
            skel.setupDisplayBase = builder.SetupDisplayIndex;
            skel.slotAttIndex = builder.SlotAttachmentIndex;
            skel.ApplySetupDisplay();
            Build(false);
            return true;
        }

        public bool SetSlotAttachment(string slotName, string attachmentName)
        {
            if (skel == null || !skel.SetSlotAttachment(slotName, attachmentName)) return false;
            Build(false);
            return true;
        }

        public bool SetSlotAttachment(int slotIndex, int attachmentIndex)
        {
            if (skel == null || !skel.SetSlotAttachment(slotIndex, attachmentIndex)) return false;
            Build(false);
            return true;
        }

        public bool SetSlotVisible(string slotName, bool visible)
        {
            if (skel == null || !skel.SetSlotVisible(slotName, visible)) return false;
            Build(false);
            return true;
        }

        public bool SetSlotVisible(int slotIndex, bool visible)
        {
            if (skel == null || !skel.SetSlotVisible(slotIndex, visible)) return false;
            Build(false);
            return true;
        }

        public bool SetSlotDisplayIndex(string slotName, int displayIndex, bool force = false)
        {
            if (skel == null || !skel.SetSlotDisplayIndex(slotName, displayIndex, force)) return false;
            Build(false);
            return true;
        }

        public bool SetSlotDisplayIndex(int slotIndex, int displayIndex, bool force = false)
        {
            if (skel == null || !skel.SetSlotDisplayIndex(slotIndex, displayIndex, force)) return false;
            Build(false);
            return true;
        }

        public int GetSlotDisplayIndex(string slotName) { return skel != null ? skel.GetSlotDisplayIndex(slotName) : -1; }
        public int GetSlotDisplayIndex(int slotIndex) { return skel != null ? skel.GetSlotDisplayIndex(slotIndex) : -1; }
        public int FindSlotIndex(string slotName) { return skel != null ? skel.FindSlotIndex(slotName) : -1; }
        public int FindAttachmentIndex(int slotIndex, string attachmentName) { return skel != null ? skel.FindAttachmentIndex(slotIndex, attachmentName) : -1; }

        public IHao2DView GetNested(string slotName) { return GetNested(FindSlotIndex(slotName)); }

        public IHao2DView GetNested(int slotIndex)
        {
            if (skel == null || skel.slotDisplayIndex == null || slotIndex < 0 || slotIndex >= skel.slotDisplayIndex.Length) return null;
            Hao2DUGUIRenderSet child;
            if (_children.TryGetValue(NestKey(slotIndex, skel.slotDisplayIndex[slotIndex]), out child) && child != null && child.root != null)
                return child;
            return null;
        }

        public bool HasNested(string slotName) { return GetNested(slotName) != null; }

        public int nestedCount { get { return _activeKeys.Count; } }

        // ============================== 几何 / 贴图（供 Hao2DUGUILayer 调用）==============================

        /// <summary>把某个 (层, 材质组) 的几何填进 VertexHelper（顶点按层 remap，不重复提交整骨架）。</summary>
        public void Fill(VertexHelper vh, int packed)
        {
            int layer = packed >> 16;
            int sub = packed & 0xFFFF;
            if (layer < 0 || layer >= _bufs.Count) return;

            var b = _bufs[layer];
            if (sub < 0 || sub >= b.tris.Length) return;

            float s = uiScale > 0f ? uiScale : 1f;
            for (int i = 0; i < b.verts.Count; ++i)
            {
                var p = b.verts[i];
                vh.AddVert(new Vector3(p.x * s, p.y * s, p.z), b.colors[i], b.uvs[i]);
            }

            var t = b.tris[sub];
            for (int i = 0; i + 2 < t.Count; i += 3) vh.AddTriangle(t[i], t[i + 1], t[i + 2]);
        }

        /// <summary>该分组的贴图：材质自带贴图优先，否则按材质下标取 asset.textures 的图集页。</summary>
        public Texture TextureOf(int packed)
        {
            int sub = packed & 0xFFFF;
            var mats = builder.Materials;
            if (mats != null && sub >= 0 && sub < mats.Count && mats[sub] != null && mats[sub].mainTexture != null)
                return mats[sub].mainTexture;

            int mi = builder.SubmeshMaterialIndex(sub);
            if (asset != null && asset.textures != null && mi >= 0 && mi < asset.textures.Length)
                return asset.textures[mi];
            return null;
        }

        // ============================== 嵌套子骨架 ==============================

        void SyncChildren()
        {
            // 深度超限（数据环）/ 资源丢失：不能保留旧节点，否则会在 Hierarchy 里残留
            if (depth >= MaxNestedDepth || asset == null || skel == null) { ClearChildren(); return; }

            // 父皮肤变化时才同步子骨架皮肤（避免每帧覆盖用户对子骨架单独 SetSkin 的结果）
            bool skinChanged = _lastParentSkin != skinName;
            if (skinChanged) _lastParentSkin = skinName;

            _activeKeys.Clear();

            for (int i = 0; i < plan.items.Count; ++i)
            {
                var item = plan.items[i];
                if (item.kind != Hao2DLayerKind.Nested) continue;

                var childAsset = asset.FindNested(item.armatureName);
                if (childAsset == null)
                {
                    long k = NestKey(item.slotIndex, item.displayIndex);
                    if (_warnedNested.Add(k))
                    {
                        Debug.LogWarning("[Hao2D] 「" + (owner != null ? owner.name : armatureName) +
                            "」找不到嵌套骨架资源「" + item.armatureName +
                            "」：把对应的 .hao2d 一起导入（导入器会自动填 nestedAssets），或手动拖进 nestedAssets。", owner);
                    }
                    continue;
                }

                long key = NestKey(item.slotIndex, item.displayIndex);
                _activeKeys.Add(key);

                Hao2DUGUIRenderSet child;
                if (!_children.TryGetValue(key, out child) || child == null || child.root == null || child.asset != childAsset)
                {
                    if (child != null) child.Dispose();
                    child = CreateChild(item, childAsset);
                    _children[key] = child;
                }

                UpdateChild(child, item, skinChanged);
            }

            // 回收不再显示的（换 display / 隐藏插槽 / 断开引用）：不能只比数量，key 可能整体换掉
            _deadKeys.Clear();
            foreach (var kv in _children)
                if (!_activeKeys.Contains(kv.Key)) _deadKeys.Add(kv.Key);
            for (int i = 0; i < _deadKeys.Count; ++i)
            {
                var c = _children[_deadKeys[i]];
                if (c != null) c.Dispose();
                _children.Remove(_deadKeys[i]);
            }
        }

        Hao2DUGUIRenderSet CreateChild(Hao2DLayerItem item, Hao2DAsset childAsset)
        {
            // 名字带插槽 / display：同一骨架可能被多个插槽引用，名字必须唯一
            string nodeName = "nest_" + item.armatureName + "_s" + item.slotIndex + "_d" + item.displayIndex;
            var go = new GameObject(nodeName, typeof(RectTransform));
            go.hideFlags = DerivedHideFlags();
            if (onDerivedCreated != null) onDerivedCreated(go);
            var rt = (RectTransform)go.transform;
            rt.SetParent(root, false);
            rt.SetAsLastSibling();
            ApplyNestTransform(rt, root.pivot);

            string childSkin = PickChildSkin(childAsset);
            var set = new Hao2DUGUIRenderSet
            {
                owner = owner,
                parent = this,
                root = rt,
                depth = depth + 1,
                slotIndex = item.slotIndex,
                displayIndex = item.displayIndex,
                armatureName = item.armatureName,
                asset = childAsset,
                skinName = childSkin,
                uiScale = uiScale,
                useBurst = useBurst,
                showChildNodes = showChildNodes,
                onDerivedCreated = onDerivedCreated,
                tint = Color.white,
                skel = new Skeleton(),
                player = new AnimationPlayer(),
                builder = new MeshBuilder(),
            };

            set.skel.Init(childAsset);
            set.player.Init(set.skel);
            set.builder.Init(childAsset, childSkin);
            set.skel.setupDisplayIndex = (int[])set.builder.SetupDisplayIndex.Clone();
            set.skel.setupDisplayBase = set.builder.SetupDisplayIndex;
            set.skel.slotAttIndex = set.builder.SlotAttachmentIndex;
            set.skel.ApplySetupDisplay();
            return set;
        }

        void UpdateChild(Hao2DUGUIRenderSet child, Hao2DLayerItem item, bool skinChanged)
        {
            if (child == null || child.root == null || skel == null) return;
            var slots = asset.slots;
            if (slots == null || item.slotIndex < 0 || item.slotIndex >= slots.Length) return;

            if (skinChanged) EnsureChildSkin(child);   // 父换肤后子骨架跟着换（同名优先）

            int boneIndex = slots[item.slotIndex].boneIndex;
            float4x4 bone = (boneIndex >= 0 && skel.worldMatrices != null && boneIndex < skel.worldMatrices.Length)
                ? skel.worldMatrices[boneIndex] : float4x4.identity;
            float4x4 m = math.mul(bone, AttachmentMatrix(item.attachment));

            // 位置乘 uiScale（顶点也会乘），缩放只含骨骼矩阵的线性部分，避免二次缩放
            var rt = child.root;
            float s = uiScale > 0f ? uiScale : 1f;
            rt.localPosition = new Vector3(m.c3.x * s, m.c3.y * s, 0f);
            // 旋转取矩阵第一列（X 轴）方向：Atan2(c0.y, c0.x)。
            // 与 Hao2DRenderer.SyncNested 保持一致；之前用 Atan2(c1.x, c0.x) 得到 -θ，旋转会反向。
            rt.localRotation = Quaternion.Euler(0f, 0f, Mathf.Atan2(m.c0.y, m.c0.x) * Mathf.Rad2Deg);

            float sx = math.length(new float2(m.c0.x, m.c0.y));
            float sy = math.length(new float2(m.c1.x, m.c1.y));
            // 镜像时把 Y 取负（X 保持正、旋转角不变），避免额外偏 180°
            if (m.c0.x * m.c1.y - m.c0.y * m.c1.x < 0f) sy = -sy;
            rt.localScale = new Vector3(sx, sy, 1f);

            Color c = skel.slotColors[item.slotIndex] * item.attachment.color * tint;
            child.tint = c;
            child.uiScale = uiScale;

            // 控制参数：时间轴「子骨架」通道优先，没有关键帧时用附件 setup 值
            string anim = item.attachment.subAnimation;
            int playTimes = item.attachment.subPlayTimes;
            float offset = item.attachment.subOffset;
            float speed = item.attachment.subSpeed > 0f ? item.attachment.subSpeed : 1f;
            float keyTime = 0f;

            var pp = player != null ? player : (owner != null ? owner.player : null);
            SubArmatureState st;
            if (pp != null && pp.TryGetSubArmature(item.slotIndex, out st))
            {
                anim = st.animation;
                playTimes = st.playTimes;
                offset = st.offset;
                speed = st.speed;
                keyTime = st.keyTime;
            }

            float parentClock = 0f;
            if (pp != null) parentClock = playTimes <= 0 ? pp.Elapsed : pp.Time;
            child.DriveNested(anim, playTimes <= 0, parentClock, keyTime, offset, speed, playTimes);
            child.Build(false);
        }

        /// <summary>子骨架时钟：与 <see cref="Hao2DRenderer"/> 的 DriveNested / ChildClock 同一套语义。</summary>
        public void DriveNested(string animName, bool loopAnim, float parentClock, float keyTime, float offset, float speed, int playTimes)
        {
            if (player == null) return;

            if (string.IsNullOrEmpty(animName))
            {
                if (player.IsPlaying || !string.IsNullOrEmpty(_lastAnim))
                {
                    _lastAnim = "";
                    player.Stop();
                }
                return;
            }

            if (player.CurrentAnimation != animName)
            {
                _lastAnim = animName;
                player.Play(animName, loopAnim);
                if (player.CurrentAnimation != animName)
                {
                    if (_warnedClips.Add(animName))
                    {
                        Debug.LogWarning("[Hao2D] 嵌套骨架「" + armatureName + "」里没有动画「" + animName +
                            "」：这个子骨架 display 会停在 setup 姿态。", owner);
                    }
                    player.Stop();
                    return;
                }
            }

            if (player.Loop != loopAnim) player.Loop = loopAnim;
            player.Paused = true;
            player.Time = ChildClock(parentClock, keyTime, offset, speed, playTimes, player.Duration);
            // 递归嵌套：把「未回卷的绝对子时间」也给下一层
            if (playTimes <= 0) player.RestoreElapsed((parentClock - keyTime) * speed + offset);
        }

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

        static float4x4 AttachmentMatrix(AttachmentData att)
        {
            return float4x4.TRS(
                new float3(att.position.x, att.position.y, 0f),
                quaternion.RotateZ(math.radians(att.rotation)),
                new float3(att.scale.x, att.scale.y, 1f));
        }

        string PickChildSkin(Hao2DAsset childAsset)
        {
            if (childAsset == null) return "";
            // 跟随直接父集合的皮肤（不是根），留空 = 子骨架自己的基底皮肤
            if (!string.IsNullOrEmpty(skinName) && HasSkin(childAsset, skinName)) return skinName;
            return "";
        }

        /// <summary>根组件换肤后，子骨架同步到同名皮肤（不存在则用它自己的默认皮肤）。</summary>
        void EnsureChildSkin(Hao2DUGUIRenderSet child)
        {
            if (child.asset == null) return;
            string want = PickChildSkin(child.asset);
            if (child.skinName == want) return;

            child.skinName = want;
            child.builder.Init(child.asset, want);
            child.skel.setupDisplayIndex = (int[])child.builder.SetupDisplayIndex.Clone();
            child.skel.setupDisplayBase = child.builder.SetupDisplayIndex;
            child.skel.slotAttIndex = child.builder.SlotAttachmentIndex;
            child.skel.ApplySetupDisplay();
        }

        static bool HasSkin(Hao2DAsset a, string n)
        {
            if (string.IsNullOrEmpty(n) || a == null || a.skins == null) return true;
            for (int i = 0; i < a.skins.Length; ++i)
                if (a.skins[i].name == n) return true;
            return false;
        }

        static long NestKey(int slot, int display) { return ((long)slot << 32) | (uint)display; }

        // ============================== 变换 / 销毁 ==============================

        /// <summary>层 Graphic：锚在父 pivot 上、pivot 归零、尺寸归零 → 顶点原点与父重合。</summary>
        static void ApplyLayerTransform(RectTransform rt, Vector2 anchor)
        {
            if (rt.anchorMin != anchor) rt.anchorMin = anchor;
            if (rt.anchorMax != anchor) rt.anchorMax = anchor;
            if (rt.pivot != Vector2.zero) rt.pivot = Vector2.zero;
            if (rt.sizeDelta != Vector2.zero) rt.sizeDelta = Vector2.zero;
            if (rt.anchoredPosition != Vector2.zero) rt.anchoredPosition = Vector2.zero;
            if (rt.localRotation != Quaternion.identity) rt.localRotation = Quaternion.identity;
            if (rt.localScale != Vector3.one) rt.localScale = Vector3.one;
        }

        /// <summary>nest 节点：只对齐锚点 / pivot / 尺寸，位置 / 旋转 / 缩放由 <see cref="UpdateChild"/> 每帧写。</summary>
        static void ApplyNestTransform(RectTransform rt, Vector2 anchor)
        {
            if (rt.anchorMin != anchor) rt.anchorMin = anchor;
            if (rt.anchorMax != anchor) rt.anchorMax = anchor;
            if (rt.pivot != Vector2.zero) rt.pivot = Vector2.zero;
            if (rt.sizeDelta != Vector2.zero) rt.sizeDelta = Vector2.zero;
        }

        static void DestroyObj(GameObject go)
        {
            if (go == null) return;
            if (Application.isPlaying) UnityEngine.Object.Destroy(go);
            else UnityEngine.Object.DestroyImmediate(go);
        }
    }
}
