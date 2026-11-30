using System;
using System.Collections.Generic;
using UnityEngine;

// 对象标识类型：Unity 6.5+ 是 64 位 EntityId，2022.3 / 6.0~6.4 是 32 位 InstanceID（见 Hao2DCompat）
#if UNITY_6000_5_OR_NEWER
using Hao2DAssetId = UnityEngine.EntityId;
#else
using Hao2DAssetId = System.Int32;
#endif

namespace Hao2D
{
    /// <summary>分层渲染里的一项：一段父网格，或一个嵌套子骨架。</summary>
    public enum Hao2DLayerKind
    {
        Mesh = 0,
        Nested = 1
    }

    public sealed class Hao2DLayerItem
    {
        public Hao2DLayerKind kind;
        /// <summary>Mesh 项：层号（= 第几个网格段）</summary>
        public int layerIndex;
        /// <summary>Nested 项：锚点插槽 / 当前显示下标</summary>
        public int slotIndex;
        public int displayIndex;
        public AttachmentData attachment;
        public string armatureName;
        /// <summary>排序号（由 `Hao2DRenderer.ApplySortingRecursive` 递归分配）</summary>
        public int sortingOrder;
        /// <summary>深度排序时本层的 z 偏移（相对本渲染器原点；nest 项用它挪子骨架节点）</summary>
        public float depthZ;
    }

    /// <summary>
    /// 「父骨架 + 嵌套子骨架」的绘制顺序计划。
    ///
    /// 规则（与编辑器一致）：按 `Skeleton.drawOrder` 扫一遍，遇到 `Armature` display 就切一层 ——
    /// 之前的插槽归上一段网格，之后的插槽归下一段网格，子骨架整体插在两者之间。
    /// 只记录「哪一层画在什么位置」，不含骨骼姿态，因此姿态变化不会触发重建。
    ///
    /// 结构不变（drawOrder / 显隐 / displayIndex / 皮肤都不变）时 `Rebuild` 直接返回，零分配。
    /// </summary>
    public sealed class Hao2DLayerPlan
    {
        public readonly List<Hao2DLayerItem> items = new List<Hao2DLayerItem>(8);
        /// <summary>插槽 → 网格层号；-1 = 不产生几何（嵌套 / 遮罩 / 包围盒 / 不可见）</summary>
        public int[] slotToLayer = Array.Empty<int>();
        public int meshLayerCount;
        public bool hasNested;
        public int hash;

        // 层计划项的对象池：drawOrder 动画会在关键帧处反复重建计划，复用后稳态零托管分配
        readonly List<Hao2DLayerItem> _pool = new List<Hao2DLayerItem>(8);

        public void Clear()
        {
            _pool.AddRange(items);
            items.Clear();
            meshLayerCount = 0;
            hasNested = false;
        }

        Hao2DLayerItem Rent()
        {
            int n = _pool.Count - 1;
            if (n < 0) return new Hao2DLayerItem();
            var it = _pool[n];
            _pool.RemoveAt(n);
            return it;
        }

        /// <summary>结构哈希：只包含影响「层切分」的量（不含姿态）。</summary>
        public static int ComputeHash(Hao2DAsset asset, Skeleton skeleton, MeshBuilder builder, string skinName, Hao2DAssetId assetId)
        {
            if (asset == null || skeleton == null) return 0;
            unchecked
            {
                int h = 17;
                h = h * 31 + Hao2DCompat.HashOf(assetId);
                h = h * 31 + (skinName != null ? skinName.GetHashCode() : 0);
                var slots = asset.slots;
                if (slots == null) return h;
                var order = skeleton.drawOrder;
                int n = order != null ? order.Length : 0;
                h = h * 31 + n;
                for (int i = 0; i < n; ++i)
                {
                    int si = order[i];
                    h = h * 31 + si;
                    if (si < 0 || si >= slots.Length) continue;
                    h = h * 31 + (skeleton.slotVisible[si] ? 1 : 0);
                    h = h * 31 + skeleton.slotDisplayIndex[si];
                }
                // 皮肤里的附件类型变化（例如 region → armature）也要重算：用显示中的附件类型参与哈希
                var draw = skeleton.drawOrder;
                for (int i = 0; i < n; ++i)
                {
                    int si = draw[i];
                    if (si < 0 || si >= slots.Length || !skeleton.slotVisible[si]) continue;
                    int di = skeleton.slotDisplayIndex[si];
                    AttachmentData att;
                    if (!builder.TryGetDisplayedAttachment(si, di, out att)) continue;
                    h = h * 31 + (int)att.type;
                    h = h * 31 + (att.subArmature != null ? att.subArmature.GetHashCode() : 0);
                }
                return h;
            }
        }

        /// <summary>
        /// 重建层计划。返回是否有变化（false = 结构没变，沿用旧计划）。
        /// 只在结构变化时调用；容器复用，不产生每帧分配。
        /// </summary>
        public bool Rebuild(Hao2DAsset asset, Skeleton skeleton, MeshBuilder builder, int newHash)
        {
            if (hash == newHash) return false;
            hash = newHash;
            Clear();

            int slotCount = asset.slots != null ? asset.slots.Length : 0;
            if (slotToLayer.Length != slotCount) slotToLayer = new int[slotCount];
            for (int i = 0; i < slotToLayer.Length; ++i) slotToLayer[i] = -1;

            int layer = 0;
            bool meshAdded = false;
            var order = skeleton.drawOrder;
            int n = order != null ? order.Length : 0;
            for (int oi = 0; oi < n; ++oi)
            {
                int si = order[oi];
                if (si < 0 || si >= slotCount) continue;
                if (!skeleton.slotVisible[si]) continue;
                int di = skeleton.slotDisplayIndex[si];
                AttachmentData att;
                if (!builder.TryGetDisplayedAttachment(si, di, out att)) continue;

                if (att.type == AttachmentType.Armature)
                {
                    // 没写引用名的 armature display 不渲染，也不切层（等于不存在）
                    if (string.IsNullOrEmpty(att.subArmature)) continue;
                    var nestedItem = Rent();
                    nestedItem.kind = Hao2DLayerKind.Nested;
                    nestedItem.layerIndex = -1;
                    nestedItem.slotIndex = si;
                    nestedItem.displayIndex = di;
                    nestedItem.attachment = att;
                    nestedItem.armatureName = att.subArmature;
                    nestedItem.sortingOrder = 0;
                    items.Add(nestedItem);
                    hasNested = true;
                    layer++;
                    meshAdded = false;
                    continue;
                }

                // 遮罩 / 包围盒不产生几何，也不该独占一层
                if (att.type == AttachmentType.Clipping || att.type == AttachmentType.BoundingBox) continue;

                if (!meshAdded)
                {
                    var meshItem = Rent();
                    meshItem.kind = Hao2DLayerKind.Mesh;
                    meshItem.layerIndex = layer;
                    meshItem.slotIndex = -1;
                    meshItem.displayIndex = -1;
                    meshItem.attachment = default;
                    meshItem.armatureName = null;
                    meshItem.sortingOrder = 0;
                    items.Add(meshItem);
                    meshAdded = true;
                }
                slotToLayer[si] = layer;
            }

            meshLayerCount = layer + 1;
            return true;
        }
    }

    /// <summary>
    /// 把 `MeshBuilder` 的整帧缓冲按层拆成多个 Mesh。
    ///
    /// 算法：顶点在构建时已记录所属插槽 → 每个顶点只属于一个层；遍历一次三角形，
    /// 把三角形与它用到的顶点复制到对应层（顶点懒复制、层内紧凑重排）。
    /// 总复制量 = 顶点数 + 三角形数（**不随层数翻倍**），且不重新蒙皮。
    ///
    /// 所有缓冲按层复用：稳态每帧零托管分配（只在顶点数 / 子网格数增长时扩容）。
    /// </summary>
    public sealed class Hao2DLayerMesher
    {
        sealed class LayerBuffers
        {
            public readonly List<Vector3> verts = new List<Vector3>();
            public readonly List<Vector2> uvs = new List<Vector2>();
            public readonly List<Color> colors = new List<Color>();
            public List<int>[] tris = Array.Empty<List<int>>();
            /// <summary>旧顶点下标 → 本层新下标（-1 = 还没复制过来）；每层独立，避免跨层串味</summary>
            public int[] remap = Array.Empty<int>();
            public bool hasGeometry;
            public float minX, minY, maxX, maxY;
        }

        LayerBuffers[] _layers = Array.Empty<LayerBuffers>();

        /// <summary>按层构建；`meshes` 长度至少 `plan.meshLayerCount`（由渲染器池保证）。</summary>
        public void Build(MeshBuilder builder, Hao2DLayerPlan plan, Mesh[] meshes)
        {
            int layerCount = plan.meshLayerCount;
            EnsureLayers(layerCount);

            int vertexCount = builder.VertexCount;
            int subCount = builder.SubmeshCount;
            for (int l = 0; l < layerCount; ++l)
            {
                var buf = _layers[l];
                buf.verts.Clear();
                buf.uvs.Clear();
                buf.colors.Clear();
                buf.hasGeometry = false;
                buf.minX = buf.minY = float.MaxValue;
                buf.maxX = buf.maxY = float.MinValue;
                EnsureSubmeshes(buf, subCount);
                for (int s = 0; s < subCount; ++s) buf.tris[s].Clear();
                if (buf.remap.Length < vertexCount) buf.remap = new int[vertexCount];
                for (int i = 0; i < vertexCount; ++i) buf.remap[i] = -1;
            }

            var verts = builder.Vertices;
            var uvs = builder.UV;
            var colors = builder.Colors;
            var slotToLayer = plan.slotToLayer;

            for (int sub = 0; sub < subCount; ++sub)
            {
                var tris = builder.TrianglesOf(sub);
                for (int i = 0; i + 2 < tris.Count; i += 3)
                {
                    int ia = tris[i];
                    int ib = tris[i + 1];
                    int ic = tris[i + 2];
                    int slot = builder.SlotOfVertex(ia);
                    if (slot < 0 || slot >= slotToLayer.Length) continue;
                    int layer = slotToLayer[slot];
                    if (layer < 0 || layer >= layerCount) continue;

                    var buf = _layers[layer];
                    int na = Remap(buf, verts, uvs, colors, ia);
                    int nb = Remap(buf, verts, uvs, colors, ib);
                    int nc = Remap(buf, verts, uvs, colors, ic);
                    var outTris = buf.tris[sub];
                    outTris.Add(na);
                    outTris.Add(nb);
                    outTris.Add(nc);
                    buf.hasGeometry = true;
                }
            }

            for (int l = 0; l < layerCount; ++l)
            {
                var mesh = l < meshes.Length ? meshes[l] : null;
                if (mesh == null) continue;
                Upload(mesh, _layers[l], subCount);
            }
        }

        public bool HasGeometry(int layer)
        {
            return layer >= 0 && layer < _layers.Length && _layers[layer].hasGeometry;
        }

        int Remap(
            LayerBuffers buf,
            List<Vector3> verts,
            List<Vector2> uvs,
            List<Color> colors,
            int oldIndex)
        {
            if (oldIndex < 0 || oldIndex >= buf.remap.Length) return 0;
            if (buf.remap[oldIndex] >= 0) return buf.remap[oldIndex];
            int index = buf.verts.Count;
            buf.remap[oldIndex] = index;

            var p = verts[oldIndex];
            buf.verts.Add(p);
            buf.uvs.Add(oldIndex < uvs.Count ? uvs[oldIndex] : Vector2.zero);
            buf.colors.Add(oldIndex < colors.Count ? colors[oldIndex] : Color.white);
            if (p.x < buf.minX) buf.minX = p.x;
            if (p.x > buf.maxX) buf.maxX = p.x;
            if (p.y < buf.minY) buf.minY = p.y;
            if (p.y > buf.maxY) buf.maxY = p.y;
            return index;
        }

        static void Upload(Mesh mesh, LayerBuffers buf, int subCount)
        {
            mesh.Clear(false);
            if (buf.verts.Count == 0)
            {
                mesh.bounds = new Bounds(Vector3.zero, Vector3.zero);
                return;
            }
            mesh.SetVertices(buf.verts);
            mesh.SetUVs(0, buf.uvs);
            mesh.SetColors(buf.colors);
            if (mesh.subMeshCount != subCount) mesh.subMeshCount = subCount;
            for (int s = 0; s < subCount && s < buf.tris.Length; ++s) mesh.SetTriangles(buf.tris[s], s);
            mesh.bounds = new Bounds(
                new Vector3((buf.minX + buf.maxX) * 0.5f, (buf.minY + buf.maxY) * 0.5f, 0f),
                new Vector3(buf.maxX - buf.minX, buf.maxY - buf.minY, 0f));
        }

        void EnsureLayers(int count)
        {
            if (_layers.Length >= count) return;
            var next = new LayerBuffers[count];
            Array.Copy(_layers, next, _layers.Length);
            for (int i = _layers.Length; i < count; ++i) next[i] = new LayerBuffers();
            _layers = next;
        }

        static void EnsureSubmeshes(LayerBuffers buf, int count)
        {
            if (buf.tris.Length >= count) return;
            var next = new List<int>[count];
            Array.Copy(buf.tris, next, buf.tris.Length);
            for (int i = buf.tris.Length; i < count; ++i) next[i] = new List<int>();
            buf.tris = next;
        }
    }
}
