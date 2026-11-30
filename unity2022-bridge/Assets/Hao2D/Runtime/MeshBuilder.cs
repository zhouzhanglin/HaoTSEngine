using System.Collections.Generic;
using Unity.Mathematics;
using UnityEngine;
#if HAO2D_BURST
using Unity.Collections;
using Unity.Jobs;
#endif

namespace Hao2D
{
    /// <summary>实际使用的蒙皮后端（只读，供 Inspector 显示 / 排查是否真的走了 Burst）。</summary>
    public enum SkinBackend
    {
        NotBuilt,        // 尚未构建（组件未初始化）
        NoBurstPackage,  // 未安装 com.unity.burst（HAO2D_BURST 未定义），Burst 路径未编译
        Disabled,        // useBurst 未勾选
        NoWeightedMesh,  // 已勾选，但当前资源没有加权（蒙皮）网格，Burst 无适用对象
        Burst,           // 实际走 Burst + IJobParallelFor
    }

    /// <summary>
    /// 把 Skeleton 的可见附件合并为单个动态 Mesh，按 (material, blend) 分 sub-mesh。
    /// 蒙皮：vertex = Σ worldMatrix[bk]·(lxk,lyk)·wk；Region 走 boneWorld×attachment×quad。
    /// 缓冲复用，每帧 Clear 不重新分配，低 GC。
    /// </summary>
    public sealed class MeshBuilder
    {
        Hao2DAsset _asset;
        Dictionary<string, SkinSlotData> _slotSkin = new Dictionary<string, SkinSlotData>();
        Dictionary<string, int> _texToMat = new Dictionary<string, int>();

        List<Vector3> _verts = new List<Vector3>();
        List<Vector2> _uv = new List<Vector2>();
        List<Color> _colors = new List<Color>();
        // 每个顶点所属遮罩下标（-1 = 未遮罩），与 _verts 平行；裁剪后追加的顶点也是 -1
        readonly List<int> _vertexClip = new List<int>();
        /// <summary>每个顶点来自哪个插槽（分层渲染用；裁剪新增的顶点继承源三角形所在插槽）</summary>
        readonly List<int> _vertexSlot = new List<int>();
        readonly List<ClipPolygon> _clipPolygons = new List<ClipPolygon>();
        readonly SkeletonClipping _clipper = new SkeletonClipping();
        int _activeClip = -1;
        Dictionary<string, int> _slotIndexByName = new Dictionary<string, int>();
        readonly List<int> _clipScratch = new List<int>();
        readonly List<int> _clipAppended = new List<int>();
        List<List<int>> _tris = new List<List<int>>();
        List<Material> _mats = new List<Material>();
        // 每 sub-mesh 的 key，用于分组
        List<int> _groupKey = new List<int>();
        int _subCount;                 // 本帧实际用到的子网格数（_tris/_mats/_groupKey 是复用池，可能更长）
        static bool _warnedDeformBase;

        // 顶点边界：在写出顶点时就地累积，省掉每帧 mesh.RecalculateBounds()
        float _minX, _minY, _maxX, _maxY;

        // 预解析（避免每帧按字符串查字典）：slot 下标 -> skinSlot 下标(-1 无)，以及各 display 的材料下标
        SkinSlotData[] _skinArr = System.Array.Empty<SkinSlotData>();
        int[] _skinOfSlot = System.Array.Empty<int>();
        int[] _setupDisplayIndex = System.Array.Empty<int>();   // 每插槽 setup 显示下标（按 setup 附件名 + 当前合并皮肤解析）
        Dictionary<string, int>[] _slotAttIndex = System.Array.Empty<Dictionary<string, int>>();   // 每插槽「附件名 → 合并皮肤里的下标」
        int[][] _attMat = System.Array.Empty<int[]>();
        AttachmentData[][] _attResolved = System.Array.Empty<AttachmentData[]>();   // linkedmesh 合并结果（null = 无需覆盖）

        bool _useBurst;
        Color _tint = Color.white;      // 整体染色，与每个顶点颜色相乘
        float _scale = 1f;              // 骨架单位 → 目标空间的换算（世界空间默认 1）
#if !HAO2D_BURST
        static bool _warnedNoBurst;
#else
        static bool _loggedBurstUsed;
#endif

        /// <summary>本程序集是否带 HAO2D_BURST（= 工程安装了 com.unity.burst）。</summary>
        public static bool BurstCompiled
        {
            get
            {
#if HAO2D_BURST
                return true;
#else
                return false;
#endif
            }
        }

        /// <summary>上一次构建是否出现过加权（蒙皮）网格。</summary>
        public bool LastBuildHadWeightedMesh { get; private set; }

        /// <summary>上一次构建是否真的走了 Burst + IJobParallelFor 路径。</summary>
        public bool LastBuildUsedBurst { get; private set; }

#if HAO2D_BURST
        // Burst 路径的静态数据（骨索引 / 局部坐标 / 权重）对同一 asset 的所有实例完全一致，
        // 因此全局共享一份（引用计数管理生命周期）；每个实例只保留每帧变化的 FFD 偏移与输出顶点。
        // 这样 N 个相同角色的静态数据只占一份，而不是 N 份。
        sealed class SkinArrays
        {
            public int id;                       // 该 asset 内的稠密下标（每实例数组用它索引）
            public int vertexCount;
            public NativeArray<int> b0, b1, b2, b3;
            public NativeArray<float2> l0, l1, l2, l3;
            public NativeArray<float4> wts;
            /// <summary>setup 顶点（全零权重顶点回退刚体时用，Burst 路径读它）。</summary>
            public NativeArray<float2> verts;
        }

        sealed class SharedSkin
        {
            public Hao2DAsset asset;
            public int refCount;
            public int nextId;
            public NativeArray<float4x4> bind;                                            // asset.bindposes 的只读副本
            public readonly Dictionary<int, SkinArrays> byKey = new Dictionary<int, SkinArrays>();
        }

        static readonly Dictionary<Hao2DAsset, SharedSkin> _sharedSkins = new Dictionary<Hao2DAsset, SharedSkin>();

        /// <summary>本帧登记的蒙皮任务：先全部 Schedule，最后只 Complete 一次。</summary>
        struct PendingBurst
        {
            public int baseVertex;
            public int vertexCount;
            public BurstSkinningJob job;
        }

        SharedSkin _shared;                       // 本实例持有的共享数据（Init 获取 / Dispose 释放）
        NativeArray<float2>[] _ffd;               // 按 SkinArrays.id 索引（每实例，每帧变化）
        NativeArray<float2>[] _outV;              // 按 SkinArrays.id 索引（每实例）
        NativeArray<float4x4> _burstWorld;        // 每实例（各实例姿态不同）
        bool _burstPrepared;
        readonly List<PendingBurst> _pendingBurst = new List<PendingBurst>();

        static MeshBuilder()
        {
            Application.quitting += DisposeAllShared;   // 退出 / 退出播放模式时释放共享 NativeArray
#if UNITY_EDITOR
            // 编辑器里脚本重编译会重置静态字段（Application.quitting 不会触发），补一个钩子避免 NativeArray 泄漏告警
            UnityEditor.AssemblyReloadEvents.beforeAssemblyReload += DisposeAllShared;
#endif
        }
#endif

        /// <summary>
        /// 装配骨骼 / 插槽 / 皮肤映射。
        /// <paramref name="skinName"/> 留空 = 只用第一个皮肤（默认）；指定其它皮肤时按官方 Skin.AddSkin 的语义
        /// **与默认皮肤叠加**（同名附件覆盖、新附件追加到末尾）—— 这也是"默认皮肤始终生效"的原因。
        /// 皮肤数据本就在资源里，切换皮肤不需要重新转换。
        /// </summary>
        public void Init(Hao2DAsset asset, string skinName = null)
        {
            _asset = asset;
            _slotSkin.Clear();
            // SkinData 是 struct，不能为 null；用 skins[0] 建字典即可，之后只读 _slotSkin
            var skins = asset.skins;
            if (skins != null && skins.Length > 0)
            {
                // 默认皮肤：转换器算好的下标（不再按来源猜名字）。
                int def = asset.defaultSkinIndex;
                if (def < 0 || def >= skins.Length) def = 0;

                AddSkinToSlotMap(skins[def], false);                // 默认皮肤：永远生效
                if (!string.IsNullOrEmpty(skinName))
                {
                    int s = FindSkinIndex(skins, skinName);
                    if (s >= 0 && s != def) AddSkinToSlotMap(skins[s], true);   // 选中皮肤：叠加在默认皮肤之上
                }
            }
            _texToMat.Clear();
            if (asset.materials != null)
                for (int i = 0; i < asset.materials.Length; ++i)
                    if (asset.materials[i] != null) _texToMat[asset.textureNames != null && i < asset.textureNames.Length ? asset.textureNames[i] : asset.materials[i].name] = i;

            // 一次解析好 slot -> skinSlot 与 attachment -> 材质下标，运行期不再做字符串查找
            int slotCount = asset.slots != null ? asset.slots.Length : 0;
            _slotIndexByName.Clear();
            for (int i = 0; i < slotCount; ++i)
                if (asset.slots[i].name != null) _slotIndexByName[asset.slots[i].name] = i;
            _skinOfSlot = new int[slotCount];
            var skinArr = new List<SkinSlotData>(slotCount);
            for (int i = 0; i < slotCount; ++i)
            {
                _skinOfSlot[i] = -1;
                if (_slotSkin.TryGetValue(asset.slots[i].name, out var ss))
                {
                    _skinOfSlot[i] = skinArr.Count;
                    skinArr.Add(ss);
                }
            }
            _skinArr = skinArr.ToArray();

            // 每插槽 setup 显示下标：按 setup 附件名在合并后的皮肤里重新解析。默认皮肤的附件永远排在最前
            // （下标不变），所以「按名查到」与「按名查不到退回旧下标」两种结果都不会打乱动画的附件下标空间。
            _setupDisplayIndex = new int[slotCount];
            _slotAttIndex = new Dictionary<string, int>[slotCount];
            for (int i = 0; i < slotCount; ++i)
            {
                int k = _skinOfSlot[i];
                if (k < 0) continue;
                var atts = _skinArr[k].attachments;
                int cnt = atts != null ? atts.Length : 0;
                if (cnt == 0) continue;

                // 附件名 → 下标（供 attachment 时间线按名解析）
                var map = new Dictionary<string, int>(cnt);
                for (int a = 0; a < cnt; ++a)
                    if (!string.IsNullOrEmpty(atts[a].name)) map[atts[a].name] = a;
                _slotAttIndex[i] = map;

                int di = asset.slots[i].defaultDisplayIndex;
                string want = asset.slots[i].setupAttachment;
                if (!string.IsNullOrEmpty(want) && map.TryGetValue(want, out var byName)) di = byName;

                // di < 0 是「setup 时不显示任何附件」的合法值（Spine 里大量特效槽如此：悬浮板 / 传送门 /
                // 尘土 / 尾气 …，附件只挂在皮肤里供动画按需切出），必须原样保留 —— 旧写法把它退化成 0，
                // 等于把这些部件在 setup pose 全画出来。
                // 只有「下标越界」（附件表变过 / 名字没解析出来）才退化到第一个附件。
                if (di >= cnt) di = 0;
                _setupDisplayIndex[i] = di;
            }

            // 预解析：材料下标 + linkedmesh 的「合并结果」（几何取自父附件，可被 BuildBuffers 直接绘制）
            _attResolved = new AttachmentData[slotCount][];
            _attMat = new int[slotCount][];
            for (int i = 0; i < slotCount; ++i)
            {
                int k = _skinOfSlot[i];
                if (k < 0) continue;
                var atts = _skinArr[k].attachments;
                if (atts == null || atts.Length == 0) continue;
                var mm = new int[atts.Length];
                AttachmentData[] ov = null;
                for (int d = 0; d < atts.Length; ++d)
                {
                    var a = atts[d];
                    if (a.type == AttachmentType.LinkedMesh)
                    {
                        var merged = ResolveLinkedMesh(a, _skinArr[k].slotName);
                        if (!string.IsNullOrEmpty(merged.name))
                        {
                            if (ov == null) ov = new AttachmentData[atts.Length];
                            ov[d] = merged;
                            a = merged;
                        }
                    }
                    mm[d] = ResolveMaterial(a.textureName);
                }
                _attMat[i] = mm;
                _attResolved[i] = ov;
            }

#if HAO2D_BURST
            DisposeBurst();
            int boneCount = asset.bones != null ? asset.bones.Length : 0;
            _burstWorld = new NativeArray<float4x4>(boneCount > 0 ? boneCount : 1, Allocator.Persistent);
            _shared = AcquireShared(asset);      // 静态蒙皮数据（骨索引/局部坐标/权重/bindposes）按 asset 共享
#endif
        }

        /// <summary>按 sub-mesh 顺序的材料（直接引用内部缓冲，不分配）。</summary>
        public List<Material> Materials => _mats;

        /// <summary>注意：会分配新数组，仅适合初始化等一次性场景；每帧请用 <see cref="Materials"/>。</summary>
        public Material[] GetMaterials() { return _mats.ToArray(); }

        // UGUI 直接读取已构建缓冲，避免 Mesh 分配
        public List<Vector3> Vertices => _verts;
        public List<Vector2> UV => _uv;
        public List<Color> Colors => _colors;
        /// <summary>子网格三角形缓冲（复用池，长度可能大于 <see cref="SubmeshCount"/>）。</summary>
        public List<List<int>> Triangles => _tris;

        /// <summary>本帧实际子网格数（遍历 <see cref="Triangles"/> 时请用它，而不是 Count）。</summary>
        public int SubmeshCount => _subCount;

        /// <summary>
        /// 第 sub 个子网格使用的材质下标（指向 <c>asset.materials</c>）；越界返回 -1。
        /// 多材质 UGUI 拆分时用它找到该组对应的图集页。
        /// </summary>
        public int SubmeshMaterialIndex(int sub)
        {
            return (sub >= 0 && sub < _subCount) ? _groupKey[sub] / 16 : -1;
        }

        /// <summary>第 sub 个子网格的混合模式（<c>(int)BlendMode</c>）；越界返回 0（Normal）。</summary>
        public int SubmeshBlend(int sub)
        {
            return (sub >= 0 && sub < _subCount) ? _groupKey[sub] % 16 : 0;
        }

        /// <summary>
        /// 整体颜色（默认白 = 不变色）：与每个插槽（含动画）的颜色相乘后写入顶点色。
        /// 请在 <see cref="Build"/> / <see cref="BuildBuffers"/> 之前设置，常用于整体染色 / 淡入淡出。
        /// </summary>
        public Color Tint { get { return _tint; } set { _tint = value; } }

        /// <summary>
        /// 每插槽 setup 时的默认显示下标：按「setup 附件名 + 当前合并皮肤」解析
        /// （名字对不上时退回转换期烘焙的 <see cref="SlotData.defaultDisplayIndex"/>）。
        /// 组件把它赋给 <see cref="Skeleton.setupDisplayIndex"/>，皮肤切换后槽位的默认附件才是对的。
        /// </summary>
        public int[] SetupDisplayIndex { get { return _setupDisplayIndex; } }

        /// <summary>
        /// 每插槽的「附件名 → 下标」表（下标指向当前合并皮肤里的附件数组）。
        /// 组件把它交给 <see cref="Skeleton.slotAttIndex"/>，供 attachment 时间线按名解析（换皮肤后时间线切的附件才是对的）。
        /// </summary>
        public Dictionary<string, int>[] SlotAttachmentIndex { get { return _slotAttIndex; } }

        /// <summary>
        /// 当前皮肤里某插槽正在显示的附件（含 linkedmesh 合并结果）。
        /// 嵌套骨架用它拿 `type == Armature` 的附件与 subArmature 字段；不产生几何。
        /// </summary>
        public bool TryGetDisplayedAttachment(int slotIndex, int displayIndex, out AttachmentData attachment)
        {
            attachment = default;
            if (_skinOfSlot == null || slotIndex < 0 || slotIndex >= _skinOfSlot.Length) return false;
            int sk = _skinOfSlot[slotIndex];
            if (sk < 0 || sk >= _skinArr.Length) return false;
            var ss = _skinArr[sk];
            if (ss.attachments == null || displayIndex < 0 || displayIndex >= ss.attachments.Length) return false;
            var ovr = slotIndex < _attResolved.Length ? _attResolved[slotIndex] : null;
            attachment = (ovr != null && !string.IsNullOrEmpty(ovr[displayIndex].name))
                ? ovr[displayIndex]
                : ss.attachments[displayIndex];
            return true;
        }

        /// <summary>
        /// 骨架单位 → 目标空间的换算（默认 1 = 1:1）：顶点与包围盒按它等比缩放，旋转 / UV / 颜色不变。
        /// 世界空间（Hao2DRenderer）用 <see cref="Hao2DRenderer.unitScale"/>；UGUI 的 uiScale 在 OnPopulateMesh 里换算。
        /// </summary>
        public float Scale { get { return _scale; } set { _scale = value; } }

        /// <summary>只填充顶点/UV/颜色/三角形缓冲，不做 Mesh 上传（UGUI 路径使用）。</summary>
        public void BuildBuffers(Skeleton skel, bool useBurst = false)
        {
            _useBurst = useBurst;
            LastBuildHadWeightedMesh = false;
            LastBuildUsedBurst = false;
#if HAO2D_BURST
            _burstPrepared = false;
            PrepareBurst(skel);
#else
            if (useBurst && !_warnedNoBurst)
            {
                _warnedNoBurst = true;
                Debug.LogWarning("[Hao2D] 未安装 com.unity.burst（HAO2D_BURST 未定义），useBurst 已回退为纯 C# 路径。");
            }
#endif
            _verts.Clear(); _uv.Clear(); _colors.Clear(); _vertexClip.Clear(); _vertexSlot.Clear();
            _clipPolygons.Clear();
            _activeClip = -1;
            for (int i = 0; i < _subCount; ++i) _tris[i].Clear();   // 内层三角形列表复用，不重新分配
            _mats.Clear(); _groupKey.Clear();
            _subCount = 0;
            _minX = _minY = float.MaxValue; _maxX = _maxY = float.MinValue;
#if HAO2D_BURST
            _pendingBurst.Clear();
#endif

            var slots = skel.asset.slots;
            int[] order = skel.drawOrder;
            int n = order != null ? order.Length : 0;
            for (int oi = 0; oi < n; ++oi)
            {
                int si = order[oi];
                if (si < 0 || si >= slots.Length) continue;

                // 结束插槽判断必须在可见性之前：结束插槽即使隐藏，也要结束当前裁剪
                if (_activeClip >= 0 && _clipPolygons[_activeClip].EndSlotIndex == si) _activeClip = -1;

                if (!skel.slotVisible[si]) continue;
                int sk = si < _skinOfSlot.Length ? _skinOfSlot[si] : -1;
                if (sk < 0) continue;
                var ss = _skinArr[sk];
                if (ss.attachments == null || ss.attachments.Length == 0) continue;
                int di = skel.slotDisplayIndex[si];
                if (di < 0 || di >= ss.attachments.Length) continue;
                var att = ss.attachments[di];
                var ovr = si < _attResolved.Length ? _attResolved[si] : null;   // linkedmesh 的合并结果
                if (ovr != null && !string.IsNullOrEmpty(ovr[di].name)) att = ovr[di];

                // 嵌套骨架自身不产生几何：由 Hao2DRenderer 作为独立子 GameObject 渲染
                if (att.type == AttachmentType.Armature) continue;

                // 遮罩附件自身不渲染：登记多边形，后续附件统一走 CPU 裁剪
                if (att.type == AttachmentType.Clipping)
                {
                    if (_activeClip < 0)
                    {
                        var clip = MakeClipPolygon(skel, si, att);
                        if (clip != null)
                        {
                            _clipPolygons.Add(clip);
                            _activeClip = _clipPolygons.Count - 1;
                        }
                    }
                    continue;
                }

                Color col = skel.slotColors[si] * att.color * _tint;   // 插槽色（含动画）× 附件色 × 整体染色
                var mm = si < _attMat.Length ? _attMat[si] : null;
                int matIdx = (mm != null && di < mm.Length) ? mm[di] : ResolveMaterial(att.textureName);
                int gk = GroupKey(matIdx, (int)slots[si].blendMode);
                int sub = SubmeshFor(gk, matIdx);
                var tris = _tris[sub];
                int baseV = _verts.Count;

                if (att.type == AttachmentType.Mesh && att.vertices != null && att.vertices.Length > 0)
                {
                    EmitMesh(skel, si, si * 1000 + di, att, col, _verts, _uv, _colors);
                    if (att.triangles != null)
                    {
                        for (int t = 0; t < att.triangles.Length; ++t) tris.Add(baseV + att.triangles[t]);
                    }
                }
                else if (att.type == AttachmentType.Region || (att.type == AttachmentType.Mesh))
                {
                    EmitRegion(skel, si, att, col, _verts, _uv, _colors);
                    tris.Add(baseV + 0); tris.Add(baseV + 1); tris.Add(baseV + 2);
                    tris.Add(baseV + 0); tris.Add(baseV + 2); tris.Add(baseV + 3);
                }

                // 本附件新增的顶点打上当前遮罩下标（裁剪后处理按三角形读取）与所属插槽（分层用）
                while (_vertexClip.Count < _verts.Count) _vertexClip.Add(_activeClip);
                while (_vertexSlot.Count < _verts.Count) _vertexSlot.Add(si);
            }
#if HAO2D_BURST
            FlushBurst(_verts);     // 本帧所有蒙皮任务一起 Schedule，最后只 Complete 一次
#endif
            ApplyClipping();
            ApplyScale();
        }

        /// <summary>把本帧顶点与已累积的包围盒按 <see cref="Scale"/> 等比缩放（1 = 不做任何事）。</summary>
        void ApplyScale()
        {
            float s = _scale;
            if (s == 1f || _verts.Count == 0) return;
            for (int i = 0; i < _verts.Count; ++i) _verts[i] *= s;
            _minX *= s; _maxX *= s; _minY *= s; _maxY *= s;
            if (_minX > _maxX) { float t = _minX; _minX = _maxX; _maxX = t; }   // s 为负时交换
            if (_minY > _maxY) { float t = _minY; _minY = _maxY; _maxY = t; }
        }

        // ---------------- 分层渲染读取口（不产生新分配） ----------------
        // 顶点/UV/颜色/子网格/材质已有公开成员（Vertices / UV / Colors / SubmeshCount / Materials），
        // 这里只补分层需要、原本没有的两个。

        /// <summary>当前帧顶点数（`BuildBuffers` 之后有效）</summary>
        public int VertexCount { get { return _verts.Count; } }
        /// <summary>第 sub 个子网格的三角形下标列表（复用池；取值前用 <see cref="SubmeshCount"/> 判断有效范围）</summary>
        public List<int> TrianglesOf(int sub) { return _tris[sub]; }
        /// <summary>第 index 个顶点来自哪个插槽；越界返回 -1</summary>
        public int SlotOfVertex(int index)
        {
            return (index >= 0 && index < _vertexSlot.Count) ? _vertexSlot[index] : -1;
        }

        public void Build(Skeleton skel, Mesh mesh, bool useBurst = false)
        {
            BuildBuffers(skel, useBurst);
            if (mesh == null) return;

            mesh.Clear(false);
            mesh.SetVertices(_verts);
            mesh.SetUVs(0, _uv);
            mesh.SetColors(_colors);
            // subMeshCount 不变时不重复设置（避免内部数组重分配）
            if (mesh.subMeshCount != _subCount) mesh.subMeshCount = _subCount;
            for (int i = 0; i < _subCount; ++i) mesh.SetTriangles(_tris[i], i);
            // 顶点边界在写出时已就地累积，直接赋值即可（省掉每帧 RecalculateBounds 的原生遍历）
            if (_verts.Count > 0)
                mesh.bounds = new Bounds(
                    new Vector3((_minX + _maxX) * 0.5f, (_minY + _maxY) * 0.5f, 0f),
                    new Vector3(_maxX - _minX, _maxY - _minY, 0f));
            else
                mesh.bounds = new Bounds(Vector3.zero, Vector3.zero);
            // 2D 均为无光照材质（Sprites/Default），法线用不到：省掉每帧 RecalculateNormals
        }

        /// <summary>顶点写出时就地累积包围盒，供 Build 直接赋 mesh.bounds。</summary>
        void TrackBounds(float x, float y)
        {
            if (x < _minX) _minX = x;
            if (x > _maxX) _maxX = x;
            if (y < _minY) _minY = y;
            if (y > _maxY) _maxY = y;
        }

        /// <summary>
        /// 解析 Spine 的 linkedmesh：**几何**（顶点/权重/UV/三角形/尺寸）取自父附件，
        /// **变换 / 颜色 / 贴图 / 名字** 用 linkedmesh 自己的。
        /// 查找规则与官方一致：在 <c>linkedMeshSkin</c> 指定的皮肤里、**同一个槽位**下按名字找父附件
        /// （皮肤名为空或找不到时退回第一个皮肤，即运行期默认使用的那份）。
        /// 找不到、或父附件本身也是 linkedmesh 时返回 default，调用方按原附件处理（= 该帧不绘制）。
        /// </summary>
        AttachmentData ResolveLinkedMesh(AttachmentData lm, string slotName)
        {
            if (_asset == null || _asset.skins == null || _asset.skins.Length == 0) return default;
            if (string.IsNullOrEmpty(lm.linkedMeshAttachment)) return default;

            var parentAtts = FindSkinAttachments(lm.linkedMeshSkin, slotName);
            if (parentAtts == null) return default;

            for (int i = 0; i < parentAtts.Length; ++i)
            {
                var p = parentAtts[i];
                if (p.name != lm.linkedMeshAttachment) continue;
                if (p.type == AttachmentType.LinkedMesh) return default;   // 不递归解析

                var m = lm;                                                // 先拿自己的变换 / 颜色 / 贴图 / 名字
                m.type = p.type == AttachmentType.Mesh ? AttachmentType.Mesh : AttachmentType.Region;
                m.vertices = p.vertices;
                m.weights = p.weights;
                m.triangles = p.triangles;
                m.edges = p.edges;
                m.hull = p.hull;
                m.size = p.size;
                // UV 正常继承父附件；个别导出会给 linkedmesh 单独的 uvs（此时优先用它）
                m.uvs = (lm.uvs != null && lm.uvs.Length > 0) ? lm.uvs : p.uvs;
                if (string.IsNullOrEmpty(m.textureName)) m.textureName = p.textureName;
                return m;
            }
            return default;
        }

        /// <summary>按名字找皮肤下标（空名 → 0 = 默认皮肤）；找不到返回 -1。</summary>
        static int FindSkinIndex(SkinData[] skins, string name)
        {
            if (skins == null || skins.Length == 0) return -1;
            if (string.IsNullOrEmpty(name)) return 0;
            for (int i = 0; i < skins.Length; ++i)
                if (skins[i].name == name) return i;
            return -1;
        }

        /// <summary>骨架里所有皮肤名（逗号分隔），供组件在皮肤名写错时提示可选项。</summary>
        public static string SkinNames(Hao2DAsset asset)
        {
            if (asset == null || asset.skins == null || asset.skins.Length == 0) return "(无)";
            var sb = new System.Text.StringBuilder();
            for (int i = 0; i < asset.skins.Length; ++i)
            {
                if (i > 0) sb.Append(", ");
                sb.Append(asset.skins[i].name);
            }
            return sb.ToString();
        }

        /// <summary>
        /// 把一张皮肤的附件写进 _slotSkin。<paramref name="merge"/> 为 false 时直接记录（默认皮肤）；
        /// 为 true 时按「同名附件覆盖原下标、新附件追加到末尾」合并 —— 追加在末尾可保证默认皮肤的附件
        /// 下标不变（slotDisplayIndex 是转换期按默认皮肤烘焙的）。
        /// </summary>
        void AddSkinToSlotMap(SkinData skin, bool merge)
        {
            if (skin.slots == null) return;
            for (int i = 0; i < skin.slots.Length; ++i)
            {
                var src = skin.slots[i];
                if (src.attachments == null || src.attachments.Length == 0) continue;
                if (!merge) { _slotSkin[src.slotName] = src; continue; }

                _slotSkin.TryGetValue(src.slotName, out var dst);
                var list = new List<AttachmentData>((dst.attachments != null ? dst.attachments.Length : 0) + src.attachments.Length);
                if (dst.attachments != null) list.AddRange(dst.attachments);
                for (int a = 0; a < src.attachments.Length; ++a)
                {
                    var na = src.attachments[a];
                    int at = -1;
                    for (int k = 0; k < list.Count; ++k) if (list[k].name == na.name) { at = k; break; }
                    if (at >= 0) list[at] = na;      // 同名：覆盖（下标不变，烘焙好的 displayIndex 继续有效）
                    else list.Add(na);               // 新附件：追加
                }
                dst.slotName = src.slotName;
                dst.attachments = list.ToArray();
                _slotSkin[src.slotName] = dst;
            }
        }

        /// <summary>取「指定皮肤（为空则第一个皮肤）里某个槽位」的附件数组。</summary>
        AttachmentData[] FindSkinAttachments(string skinName, string slotName)
        {
            var skins = _asset.skins;
            SkinData skin = default;
            if (!string.IsNullOrEmpty(skinName))
                for (int i = 0; i < skins.Length; ++i)
                    if (skins[i].name == skinName) { skin = skins[i]; break; }
            if (skin.name == null) skin = skins[0];
            if (skin.slots == null) return null;

            for (int i = 0; i < skin.slots.Length; ++i)
                if (skin.slots[i].slotName == slotName) return skin.slots[i].attachments;
            return null;
        }

        int ResolveMaterial(string texName)
        {
            if (string.IsNullOrEmpty(texName)) return 0;
            if (_texToMat.TryGetValue(texName, out var idx)) return idx;
            return 0;
        }

        static int GroupKey(int matIdx, int blend) { return matIdx * 16 + blend; }

        int SubmeshFor(int gk, int matIdx)
        {
            // 只与「紧邻的上一组」合并：绘制顺序必须严格保序（画家算法）。
            // 若与更早的同材质组合并，夹在中间的其他材质会被整体画到它前面，层级就错了
            // （例如材质 A/B/A 交替，或 zOrder/drawOrder 把同材质槽位重新穿插开时）。
            int last = _subCount - 1;
            if (last >= 0 && _groupKey[last] == gk) return last;

            Material m = (_asset.materials != null && matIdx >= 0 && matIdx < _asset.materials.Length) ? _asset.materials[matIdx] : null;
            if (_subCount < _tris.Count && _subCount < _mats.Count)
            {
                // 复用上一帧的列表/材质槽，避免每帧 new List<int>()
                _tris[_subCount].Clear();
                _mats[_subCount] = m;
                _groupKey[_subCount] = gk;
            }
            else
            {
                _tris.Add(new List<int>());
                _mats.Add(m);
                _groupKey.Add(gk);
            }
            return _subCount++;
        }

        // ---------------- 遮罩（CPU 裁剪） ----------------

        ClipPolygon MakeClipPolygon(Skeleton skel, int si, AttachmentData att)
        {
            float[] points = ComputeClipPoints(skel, si, att);
            if (points == null) return null;
            int endSlot = -1;
            if (!string.IsNullOrEmpty(att.clipEndSlot))
                _slotIndexByName.TryGetValue(att.clipEndSlot, out endSlot);
            return SkeletonClipping.Build(points, endSlot, att.clipInverse, att.clipConvex);
        }

        /// <summary>遮罩多边形的世界顶点；与 <see cref="EmitMesh"/> 共用同一套蒙皮 / FFD 数学。</summary>
        float[] ComputeClipPoints(Skeleton skel, int si, AttachmentData att)
        {
            int count = att.vertices != null ? att.vertices.Length : 0;
            if (count < 3) return null;

            var frame = MakeSkinFrame(skel, si, att);
            var result = new float[count * 2];
            for (int i = 0; i < count; ++i)
            {
                float2 wv = SkinVertex(skel, att, frame, i, DeformAt(skel, si, i));
                result[i * 2] = wv.x;
                result[i * 2 + 1] = wv.y;
            }
            return result;
        }

        /// <summary>
        /// 逐 sub-mesh 做裁剪后处理：未与遮罩相交的三角形原样保留，相交的替换成裁剪后的三角形。
        /// 没有遮罩时直接返回，保持原来的零开销路径。
        /// </summary>
        void ApplyClipping()
        {
            if (_clipPolygons.Count == 0 || _vertexClip.Count == 0) return;
            bool any = false;
            for (int i = 0; i < _vertexClip.Count; ++i)
            {
                if (_vertexClip[i] >= 0)
                {
                    any = true;
                    break;
                }
            }
            if (!any) return;

            for (int sub = 0; sub < _subCount; ++sub)
            {
                var tris = _tris[sub];
                if (tris.Count < 3) continue;
                _clipScratch.Clear();
                _clipScratch.AddRange(tris);
                tris.Clear();

                for (int i = 0; i + 2 < _clipScratch.Count; i += 3)
                {
                    int ia = _clipScratch[i];
                    int ib = _clipScratch[i + 1];
                    int ic = _clipScratch[i + 2];
                    int clipId = ia < _vertexClip.Count ? _vertexClip[ia] : -1;
                    if (clipId < 0 || clipId >= _clipPolygons.Count)
                    {
                        tris.Add(ia); tris.Add(ib); tris.Add(ic);
                        continue;
                    }
                    int slot = ia < _vertexSlot.Count ? _vertexSlot[ia] : -1;
                    ClipTriangles(sub, ia, ib, ic, _clipPolygons[clipId], slot);
                }
            }
        }

        void ClipTriangles(int sub, int ia, int ib, int ic, ClipPolygon clip, int slot)
        {
            Vector3 a = _verts[ia], b = _verts[ib], c = _verts[ic];
            Vector2 ua = _uv[ia], ub = _uv[ib], uc = _uv[ic];
            Color ca = _colors[ia], cb = _colors[ib], cc = _colors[ic];
            var tris = _tris[sub];

            _clipper.ClipTriangle(a.x, a.y, b.x, b.y, c.x, c.y, clip, (points, count) =>
            {
                _clipAppended.Clear();
                for (int i = 0; i < count; i += 2)
                {
                    float x = points[i];
                    float y = points[i + 1];
                    float wa, wb, wc;
                    Barycentric(x, y, a.x, a.y, b.x, b.y, c.x, c.y, out wa, out wb, out wc);
                    var uv = new Vector2(ua.x * wa + ub.x * wb + uc.x * wc, ua.y * wa + ub.y * wb + uc.y * wc);
                    var color = new Color(
                        ca.r * wa + cb.r * wb + cc.r * wc,
                        ca.g * wa + cb.g * wb + cc.g * wc,
                        ca.b * wa + cb.b * wb + cc.b * wc,
                        ca.a * wa + cb.a * wb + cc.a * wc);
                    int index = _verts.Count;
                    _verts.Add(new Vector3(x, y, 0f));
                    _uv.Add(uv);
                    _colors.Add(color);
                    _vertexClip.Add(-1);
                    // 裁剪新增的顶点属于同一个插槽 → 分层时跟着源三角形走
                    _vertexSlot.Add(slot);
                    TrackBounds(x, y);
                    _clipAppended.Add(index);
                }
                for (int i = 1; i + 1 < _clipAppended.Count; ++i)
                {
                    tris.Add(_clipAppended[0]);
                    tris.Add(_clipAppended[i]);
                    tris.Add(_clipAppended[i + 1]);
                }
            });
        }

        static void Barycentric(
            float px, float py,
            float ax, float ay, float bx, float by, float cx, float cy,
            out float wa, out float wb, out float wc)
        {
            float denominator = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
            if (Mathf.Abs(denominator) < 1e-9f)
            {
                wa = 1f; wb = 0f; wc = 0f;
                return;
            }
            wa = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / denominator;
            wb = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / denominator;
            wc = 1f - wa - wb;
        }

        void EmitRegion(Skeleton skel, int si, AttachmentData att, Color col,
            List<Vector3> verts, List<Vector2> uv, List<Color> colors)
        {
            int bone = skel.asset.slots[si].boneIndex;
            float4x4 boneWorld = bone >= 0 ? skel.worldMatrices[bone] : float4x4.identity;
            float4x4 attM = Hao2DMath.Trs(att.position, att.rotation, att.scale);
            float4x4 m = math.mul(boneWorld, attM);
            float hw = att.size.x * 0.5f, hh = att.size.y * 0.5f;
            // 四角顺序：(-hw,-hh) (hw,-hh) (hw,hh) (-hw,hh)；直接算，避免每帧 new 数组
            for (int i = 0; i < 4; ++i)
            {
                float sx = (i == 1 || i == 2) ? hw : -hw;
                float sy = i >= 2 ? hh : -hh;
                // 裁剪偏移在**附件局部轴**里叠加（在 attM 的旋转/缩放之内）：
                // 它只该跟附件自己的旋转走，不能并进 att.position（骨骼空间，会被骨骼旋转带偏）。
                float2 w = Hao2DMath.MulPoint(m, new float2(sx, sy) + att.contentOffset);
                TrackBounds(w.x, w.y);
                verts.Add(new Vector3(w.x, w.y, 0f));
                uv.Add(att.uvs != null && i < att.uvs.Length ? new Vector2(att.uvs[i].x, att.uvs[i].y) : Vector2.zero);
                colors.Add(col);
            }
        }

        void EmitMesh(Skeleton skel, int si, int key, AttachmentData att, Color col,
            List<Vector3> verts, List<Vector2> uv, List<Color> colors)
        {
            var frame = MakeSkinFrame(skel, si, att);
            if (frame.weighted) LastBuildHadWeightedMesh = true;

            int deformBase = (skel.deformOffsetBase != null && si < skel.deformOffsetBase.Length) ? skel.deformOffsetBase[si] : -1;
            if (deformBase > 0 && !_warnedDeformBase)
            {
                _warnedDeformBase = true;
                Debug.LogWarning("[Hao2D] 检测到 FFD 基址非 0（多为旧版 .hao2d 资源），会导致网格顶点错位，请重新转换该资源。");
            }

#if HAO2D_BURST
            // 加权网格 + useBurst：登记到本帧的 Burst 批次（顶点先占位，结果在 BuildBuffers 末尾统一回填）
            if (frame.weighted && _useBurst && att.vertices.Length > 0
                && EmitMeshBurst(skel, si, key, att, frame, col, verts, uv, colors))
                return;
#endif

            int vc = att.vertices.Length;
            for (int i = 0; i < vc; ++i)
            {
                float2 wv = SkinVertex(skel, att, frame, i, DeformAt(skel, si, i));

                TrackBounds(wv.x, wv.y);
                verts.Add(new Vector3(wv.x, wv.y, 0f));
                uv.Add(att.uvs != null && i < att.uvs.Length ? new Vector2(att.uvs[i].x, att.uvs[i].y) : Vector2.zero);
                colors.Add(col);
            }
        }

        /// <summary>权重和判定阈值（与编辑器 core/skin/meshBuilder.ts 的 1e-6 一致）。</summary>
        const float WeightEpsilon = 1e-6f;

        /// <summary>单个附件的蒙皮上下文：一次算好，逐顶点复用（刚体矩阵 / 权重表 / bindposes）。</summary>
        struct SkinFrame
        {
            /// <summary>插槽骨骼世界矩阵 × 附件 TRS：未加权网格与「四骨权重全 0」的顶点用它回退。</summary>
            public float4x4 rigid;
            /// <summary>逐顶点权重完整（长度 == 顶点数）。</summary>
            public bool weighted;
            /// <summary>bindposes 可用（显示空间偏移 → 骨内坐标的方向变换）。</summary>
            public bool hasBind;
            public float4x4[] bindposes;
        }

        SkinFrame MakeSkinFrame(Skeleton skel, int si, in AttachmentData att)
        {
            int slotBone = skel.asset.slots[si].boneIndex;
            float4x4 slotWorld = slotBone >= 0 && slotBone < skel.worldMatrices.Length
                ? skel.worldMatrices[slotBone]
                : float4x4.identity;
            var bindposes = _asset != null ? _asset.bindposes : null;
            int vc = att.vertices != null ? att.vertices.Length : 0;

            return new SkinFrame
            {
                rigid = math.mul(slotWorld, Hao2DMath.Trs(att.position, att.rotation, att.scale)),
                weighted = att.weights != null && vc > 0 && att.weights.Length == vc,
                hasBind = bindposes != null && bindposes.Length > 0,
                bindposes = bindposes
            };
        }

        /// <summary>逐顶点 FFD 偏移（显示空间）；本插槽没有 FFD 轨道 / 越界时返回 0。</summary>
        static float2 DeformAt(Skeleton skel, int si, int vertexIndex)
        {
            var offsets = skel.deformOffsets;
            if (offsets == null || si < 0 || si >= offsets.Length) return float2.zero;
            var deform = offsets[si];
            if (deform == null) return float2.zero;

            int baseIdx = (skel.deformOffsetBase != null && si < skel.deformOffsetBase.Length) ? skel.deformOffsetBase[si] : -1;
            if (baseIdx < 0) return float2.zero;

            int li = vertexIndex - baseIdx;
            int idx = li * 2;
            if (li < 0 || idx < 0 || idx + 1 >= deform.Length) return float2.zero;
            return new float2(deform[idx], deform[idx + 1]);
        }

        /// <summary>
        /// 顶点（+ FFD）→ 世界坐标。逐条对齐编辑器 `core/skin/meshBuilder.ts` 的 `emitMesh`：
        /// - 未加权：刚体（插槽骨骼 × 附件 TRS）× (顶点 + FFD)；
        /// - 加权：FFD **先于**蒙皮叠加 —— `ffdInBoneSpace` 时偏移已是骨内坐标，直接加到该骨骼局部坐标；
        ///   否则经该骨骼 bindpose 做方向变换（只要线性部分，不含平移）；
        /// - 四骨权重全 0：退回刚体（不受任何骨骼影响 → 留在绑定位置，不能塌到原点）；
        /// - 权重和 ≠ 1：按相对比例归一化（否则顶点会被朝原点拽过去）。
        /// </summary>
        static float2 SkinVertex(Skeleton skel, in AttachmentData att, in SkinFrame frame, int i, float2 ffd)
        {
            float2 v = att.vertices[i];
            if (!frame.weighted) return Hao2DMath.MulPoint(frame.rigid, v + ffd);

            var vw = att.weights[i];
            float total = vw.w0 + vw.w1 + vw.w2 + vw.w3;
            if (total <= WeightEpsilon) return Hao2DMath.MulPoint(frame.rigid, v + ffd);

            float2 acc = float2.zero;
            acc += Skinned(skel, frame, att.ffdInBoneSpace, ffd, vw.b0, vw.w0, vw.lx0, vw.ly0);
            acc += Skinned(skel, frame, att.ffdInBoneSpace, ffd, vw.b1, vw.w1, vw.lx1, vw.ly1);
            acc += Skinned(skel, frame, att.ffdInBoneSpace, ffd, vw.b2, vw.w2, vw.lx2, vw.ly2);
            acc += Skinned(skel, frame, att.ffdInBoneSpace, ffd, vw.b3, vw.w3, vw.lx3, vw.ly3);

            if (Mathf.Abs(total - 1f) > WeightEpsilon) acc *= 1f / total;
            return acc;
        }

        // 单骨骼贡献：先在该骨骼局部加 FFD，再乘骨骼世界矩阵（FFD 先于蒙皮）
        static float2 Skinned(Skeleton skel, in SkinFrame frame, bool ffdInBoneSpace, float2 ffd,
            int bone, float weight, float lx, float ly)
        {
            if (weight == 0f) return float2.zero;

            float2 local = new float2(lx, ly);
            if (ffd.x != 0f || ffd.y != 0f)
            {
                if (ffdInBoneSpace)
                {
                    // Spine 语义：偏移已经是骨内坐标，直接叠加（老实现会整段跳过，等于丢掉 FFD）
                    local += ffd;
                }
                else if (frame.hasBind)
                {
                    int bb = Mathf.Clamp(bone, 0, frame.bindposes.Length - 1);
                    local += Hao2DMath.MulVector(frame.bindposes[bb], ffd);   // 方向变换，不含平移
                }
            }

            int b = Mathf.Clamp(bone, 0, skel.worldMatrices.Length - 1);
            return weight * Hao2DMath.MulPoint(skel.worldMatrices[b], local);
        }

#if HAO2D_BURST
        // ---- Burst / IJobParallelFor 路径 ----
        void PrepareBurst(Skeleton skel)
        {
            if (_burstPrepared) return;
            _burstPrepared = true;
            if (_burstWorld.IsCreated && skel.worldMatrices != null && skel.worldMatrices.Length == _burstWorld.Length)
                _burstWorld.CopyFrom(skel.worldMatrices);
        }

        /// <summary>
        /// 登记一个加权网格的蒙皮任务：只填输入 + 顶点占位，不立刻 Schedule。
        /// 本帧所有任务在 BuildBuffers 末尾由 <see cref="FlushBurst"/> 一起提交，只 Complete 一次。
        /// 返回 false 表示该附件不能走 Burst（调用方回退纯 C# 路径）。
        /// </summary>
        bool EmitMeshBurst(Skeleton skel, int si, int key, AttachmentData att, in SkinFrame frame, Color col,
            List<Vector3> verts, List<Vector2> uv, List<Color> colors)
        {
            int vc = att.vertices.Length;
            var sa = GetSkinArrays(key, att, vc);
            if (sa == null) return false;

            LastBuildUsedBurst = true;
            if (!_loggedBurstUsed)
            {
                _loggedBurstUsed = true;
                Debug.Log("[Hao2D] 已启用 Burst 蒙皮路径（IJobParallelFor + BurstCompile）。");
            }
            PrepareBurst(skel);

            EnsureInstanceBuffers(sa.id, vc);
            var ffd = _ffd[sa.id];
            var outV = _outV[sa.id];

            // 每帧输入：逐顶点 FFD 偏移
            bool hasFfd = false;
            for (int i = 0; i < vc; ++i)
            {
                float2 d = DeformAt(skel, si, i);
                if (d.x != 0f || d.y != 0f) hasFfd = true;
                ffd[i] = d;
            }

            // 顶点先占位（顺序必须与其他附件一致），UV / 颜色立即写入
            int baseV = verts.Count;
            for (int i = 0; i < vc; ++i)
            {
                verts.Add(default);
                uv.Add(att.uvs != null && i < att.uvs.Length ? new Vector2(att.uvs[i].x, att.uvs[i].y) : Vector2.zero);
                colors.Add(col);
            }

            _pendingBurst.Add(new PendingBurst
            {
                baseVertex = baseV,
                vertexCount = vc,
                job = new BurstSkinningJob
                {
                    worldMatrices = _burstWorld,
                    bindposes = _shared != null ? _shared.bind : default,
                    bone0 = sa.b0, bone1 = sa.b1, bone2 = sa.b2, bone3 = sa.b3,
                    local0 = sa.l0, local1 = sa.l1, local2 = sa.l2, local3 = sa.l3,
                    weights = sa.wts,
                    vertices = sa.verts,
                    rigid = frame.rigid,
                    ffd = ffd,
                    hasBind = _shared != null && _shared.bind.IsCreated,
                    hasFfd = hasFfd,
                    ffdInBoneSpace = att.ffdInBoneSpace,
                    outVertices = outV,
                },
            });
            return true;
        }

        /// <summary>本帧所有登记的蒙皮任务一起 Schedule，最后只 Complete 一次，再把结果填回占位顶点。</summary>
        void FlushBurst(List<Vector3> verts)
        {
            int n = _pendingBurst.Count;
            if (n == 0) return;

            JobHandle handle = default;
            bool any = false;
            for (int i = 0; i < n; ++i)
            {
                var p = _pendingBurst[i];
                var h = p.job.Schedule(p.vertexCount, 64);
                handle = any ? JobHandle.CombineDependencies(handle, h) : h;
                any = true;
            }
            if (any) handle.Complete();

            for (int i = 0; i < n; ++i)
            {
                var p = _pendingBurst[i];
                var outV = p.job.outVertices;
                for (int v = 0; v < p.vertexCount; ++v)
                {
                    float2 q = outV[v];
                    TrackBounds(q.x, q.y);
                    verts[p.baseVertex + v] = new Vector3(q.x, q.y, 0f);
                }
            }
            _pendingBurst.Clear();
        }

        // ---- 共享静态数据（同一 asset 的所有实例共用一份）----
        static SharedSkin AcquireShared(Hao2DAsset asset)
        {
            if (asset == null) return null;
            if (_sharedSkins.TryGetValue(asset, out var s)) { s.refCount++; return s; }
            s = new SharedSkin { asset = asset, refCount = 1 };
            if (asset.bindposes != null && asset.bindposes.Length > 0)
            {
                s.bind = new NativeArray<float4x4>(asset.bindposes.Length, Allocator.Persistent);
                s.bind.CopyFrom(asset.bindposes);
            }
            _sharedSkins[asset] = s;
            return s;
        }

        static void ReleaseShared(SharedSkin s)
        {
            if (s == null || s.refCount <= 0) return;   // 已在 Application.quitting / 域重载里整体释放过
            if (--s.refCount > 0) return;
            DisposeShared(s);
        }

        static void DisposeShared(SharedSkin s)
        {
            if (s.bind.IsCreated) s.bind.Dispose();
            foreach (var kv in s.byKey) DisposeSkinArrays(kv.Value);
            s.byKey.Clear();
            s.refCount = 0;
            if (s.asset != null) _sharedSkins.Remove(s.asset);
            s.asset = null;
        }

        static void DisposeAllShared()
        {
            var all = new List<SharedSkin>(_sharedSkins.Values);
            _sharedSkins.Clear();
            for (int i = 0; i < all.Count; ++i) DisposeShared(all[i]);
        }

        static void DisposeSkinArrays(SkinArrays sa)
        {
            if (sa.b0.IsCreated) sa.b0.Dispose();
            if (sa.b1.IsCreated) sa.b1.Dispose();
            if (sa.b2.IsCreated) sa.b2.Dispose();
            if (sa.b3.IsCreated) sa.b3.Dispose();
            if (sa.l0.IsCreated) sa.l0.Dispose();
            if (sa.l1.IsCreated) sa.l1.Dispose();
            if (sa.l2.IsCreated) sa.l2.Dispose();
            if (sa.l3.IsCreated) sa.l3.Dispose();
            if (sa.wts.IsCreated) sa.wts.Dispose();
            if (sa.verts.IsCreated) sa.verts.Dispose();
        }

        /// <summary>取（或首次建立）该附件的共享静态数据；顶点数变化时重建（id 不变，每实例缓冲可复用）。</summary>
        SkinArrays GetSkinArrays(int key, AttachmentData att, int vc)
        {
            if (_shared == null || att.weights == null || att.weights.Length != vc || vc <= 0) return null;
            if (_shared.byKey.TryGetValue(key, out var sa) && sa.vertexCount == vc) return sa;
            if (sa != null) DisposeSkinArrays(sa);
            else sa = new SkinArrays { id = _shared.nextId++ };

            sa.vertexCount = vc;
            sa.b0 = new NativeArray<int>(vc, Allocator.Persistent);
            sa.b1 = new NativeArray<int>(vc, Allocator.Persistent);
            sa.b2 = new NativeArray<int>(vc, Allocator.Persistent);
            sa.b3 = new NativeArray<int>(vc, Allocator.Persistent);
            sa.l0 = new NativeArray<float2>(vc, Allocator.Persistent);
            sa.l1 = new NativeArray<float2>(vc, Allocator.Persistent);
            sa.l2 = new NativeArray<float2>(vc, Allocator.Persistent);
            sa.l3 = new NativeArray<float2>(vc, Allocator.Persistent);
            sa.wts = new NativeArray<float4>(vc, Allocator.Persistent);
            sa.verts = new NativeArray<float2>(vc, Allocator.Persistent);
            for (int i = 0; i < vc; ++i)
            {
                var w = att.weights[i];
                sa.b0[i] = w.b0; sa.b1[i] = w.b1; sa.b2[i] = w.b2; sa.b3[i] = w.b3;
                sa.l0[i] = new float2(w.lx0, w.ly0);
                sa.l1[i] = new float2(w.lx1, w.ly1);
                sa.l2[i] = new float2(w.lx2, w.ly2);
                sa.l3[i] = new float2(w.lx3, w.ly3);
                sa.wts[i] = new float4(w.w0, w.w1, w.w2, w.w3);
                sa.verts[i] = att.vertices[i];
            }
            _shared.byKey[key] = sa;
            return sa;
        }

        /// <summary>确保本实例在 id 处的 FFD / 输出缓冲存在且长度匹配（只有这两份是每实例的）。</summary>
        void EnsureInstanceBuffers(int id, int vc)
        {
            int need = id + 1;
            if (_ffd == null || _ffd.Length < need)
            {
                var ffd = new NativeArray<float2>[need];
                var outv = new NativeArray<float2>[need];
                if (_ffd != null) System.Array.Copy(_ffd, ffd, _ffd.Length);
                if (_outV != null) System.Array.Copy(_outV, outv, _outV.Length);
                _ffd = ffd; _outV = outv;
            }
            if (!_ffd[id].IsCreated || _ffd[id].Length != vc)
            {
                if (_ffd[id].IsCreated) _ffd[id].Dispose();
                _ffd[id] = new NativeArray<float2>(vc, Allocator.Persistent);
            }
            if (!_outV[id].IsCreated || _outV[id].Length != vc)
            {
                if (_outV[id].IsCreated) _outV[id].Dispose();
                _outV[id] = new NativeArray<float2>(vc, Allocator.Persistent);
            }
        }

        void DisposeBurst()
        {
            _pendingBurst.Clear();
            if (_ffd != null) for (int i = 0; i < _ffd.Length; ++i) if (_ffd[i].IsCreated) _ffd[i].Dispose();
            if (_outV != null) for (int i = 0; i < _outV.Length; ++i) if (_outV[i].IsCreated) _outV[i].Dispose();
            _ffd = null; _outV = null;
            if (_burstWorld.IsCreated) _burstWorld.Dispose();
            ReleaseShared(_shared);
            _shared = null;
        }
#endif

        /// <summary>释放 Burst 路径占用的 NativeArray（组件 OnDisable 时调用）。</summary>
        public void Dispose()
        {
#if HAO2D_BURST
            DisposeBurst();
#endif
        }
    }
}
