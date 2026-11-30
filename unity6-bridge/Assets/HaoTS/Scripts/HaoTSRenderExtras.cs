using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;

namespace HaoTS
{
    /// <summary>
    /// 线段与实例化绘制（partial HaoTSBridge）。
    ///
    /// 两者都不走「一个实体一个 MeshRenderer」：
    /// - 线段用 `MeshTopology.Lines/LineStrip` 建一个专用子节点（"Lines"），
    ///   与视觉节点分开，避免和 MeshRenderer 抢 MeshFilter；
    /// - 实例化用 `Graphics.DrawMeshInstanced`，必须**每帧**调用，所以由
    ///   `HaoTSDriver.Update` 驱动 `TickInstances()`，同时把原 Renderer 关掉，
    ///   否则会在原点多画一份本体。
    ///
    /// 坐标：与其它几何一致，顶点/矩阵的 X 已在 TS 侧镜像，这里直接用。
    /// </summary>
    public partial class HaoTSBridge
    {
        /// <summary>Unity 单次 DrawMeshInstanced 的实例数上限</summary>
        private const int InstanceBatchSize = 1023;

        // ---------------------------------------------------------------- 线段

        private readonly Dictionary<int, GameObject> _lineObjects = new Dictionary<int, GameObject>();

        /// <summary>
        /// 设置线段。`topology` 为 `segments`（每两点一段）或 `strip`（首尾相连）。
        /// 顶点数少于 2 时等价于清除。
        /// </summary>
        public void SetLines(
            int id,
            string positions,
            string colors,
            string topology,
            int color,
            float opacity)
        {
            if (!_objects.TryGetValue(id, out var go) || go == null) return;

            var vertices = DecodeVectors(positions);
            if (vertices.Length < 2)
            {
                ClearLines(id);
                return;
            }

            var lineGo = EnsureLineObject(go, id);
            var filter = lineGo.GetComponent<MeshFilter>();
            var renderer = lineGo.GetComponent<MeshRenderer>();

            // 顶点色：没给就填白。不能留空 —— 没有 COLOR 通道时各平台取值不一致。
            // 解码复用 HaoTSBridge.cs 里的 DecodeColors（Color32，与合批几何同一条链路）
            var decodedColors = DecodeColors(colors);
            var hasVertexColors = decodedColors.Length == vertices.Length;
            if (!hasVertexColors)
            {
                decodedColors = new Color32[vertices.Length];
                for (var i = 0; i < decodedColors.Length; i++) decodedColors[i] = new Color32(255, 255, 255, 255);
            }

            var mesh = BuildLineMesh(id, vertices, decodedColors, topology == "strip");

            var previous = filter.sharedMesh;
            filter.sharedMesh = mesh;
            if (previous != null) UnityEngine.Object.Destroy(previous);

            var shader = GetUnlitShader();
            var material = renderer.sharedMaterial;
            if (material == null || (shader != null && material.shader != shader))
            {
                // 所有 shader 都找不到时宁可保留现有材质，也不要 new Material(null)（洋红）
                var resolved = shader ?? GetStandardShader()
                    ?? (_baseMaterial != null ? _baseMaterial.shader : null)
                    ?? (material != null ? material.shader : null);
                if (resolved == null) return;

                material = new Material(resolved);
                renderer.sharedMaterial = material;
            }

            // 有顶点色时基色给白，颜色完全由顶点色决定；否则用统一色
            var baseColor = hasVertexColors ? Color.white : ToSrgbColor(color, Mathf.Clamp01(opacity));
            if (hasVertexColors) baseColor.a = Mathf.Clamp01(opacity);
            if (material.HasProperty("_BaseColor")) material.SetColor("_BaseColor", baseColor);
            if (material.HasProperty("_Color")) material.SetColor("_Color", baseColor);

            var transparent = opacity < 1f;
            if (material.HasProperty("_ZWrite")) material.SetFloat("_ZWrite", transparent ? 0f : 1f);
            // 线段是细带（三角形）。关掉背面剔除：顶点数据已做过 X 镜像，绕序不可依赖；
            // 何况线本来就该双面可见。
            if (material.HasProperty("_Cull")) material.SetFloat("_Cull", 0f);

            renderer.shadowCastingMode = ShadowCastingMode.Off;
            renderer.receiveShadows = false;
            renderer.enabled = true;
        }

        /// <summary>细带宽度（世界单位）：当前机位下约等于 1px，与 Web 端的 GPU 画线观感接近</summary>
        private const float LineRibbonWidth = 0.01f;

        /// <summary>
        /// 构造线段网格。
        ///
        /// 实测：Unity + Metal 上 `MeshTopology.Lines` **不会渲染**（同一批顶点换成 `LineStrip` 就正常），
        /// 而 WebGL 端用的是 `LineSegments`，所以只有 Unity 端会「整片格子消失」。
        /// 因此 `segments` 不走 Lines 拓扑，改成展开成局部 XY 平面上的细带：
        /// 图表、网格、HUD 连线这类共面线条视觉上等价，而且跨平台一致。
        /// </summary>
        private static Mesh BuildLineMesh(int id, Vector3[] vertices, Color32[] colors, bool strip)
        {
            var mesh = new Mesh { name = "HaotsLines_" + id };
            // 合批 / 轨迹很容易超过 65535 个点
            if (vertices.Length > 65000) mesh.indexFormat = IndexFormat.UInt32;

            if (strip)
            {
                var indices = new int[vertices.Length];
                for (var i = 0; i < indices.Length; i++) indices[i] = i;

                mesh.SetVertices(vertices);
                mesh.colors32 = colors;
                mesh.SetIndices(indices, MeshTopology.LineStrip, 0);
                mesh.RecalculateBounds();
                return mesh;
            }

            var segments = vertices.Length / 2;
            var ribbon = new Vector3[segments * 4];
            var ribbonColors = new Color32[segments * 4];
            var triangles = new int[segments * 6];
            var half = LineRibbonWidth * 0.5f;

            for (var i = 0; i < segments; i++)
            {
                var a = vertices[i * 2];
                var b = vertices[i * 2 + 1];

                // 局部 XY 平面内的法向；线段沿 Z 时退化，退回 X 轴，仍然可见
                var direction = b - a;
                var offset = new Vector3(-direction.y, direction.x, 0f);
                if (offset.sqrMagnitude < 1e-8f)
                {
                    offset = new Vector3(half, 0f, 0f);
                }
                else
                {
                    offset = offset.normalized * half;
                }

                var v = i * 4;
                ribbon[v + 0] = a - offset;
                ribbon[v + 1] = a + offset;
                ribbon[v + 2] = b - offset;
                ribbon[v + 3] = b + offset;

                // 两端各用自己的顶点色，段内线性插值（与 Web 的顶点色一致）
                ribbonColors[v + 0] = colors[i * 2];
                ribbonColors[v + 1] = colors[i * 2];
                ribbonColors[v + 2] = colors[i * 2 + 1];
                ribbonColors[v + 3] = colors[i * 2 + 1];

                var t = i * 6;
                triangles[t + 0] = v + 0;
                triangles[t + 1] = v + 2;
                triangles[t + 2] = v + 1;
                triangles[t + 3] = v + 1;
                triangles[t + 4] = v + 2;
                triangles[t + 5] = v + 3;
            }

            mesh.SetVertices(ribbon);
            mesh.colors32 = ribbonColors;
            mesh.SetTriangles(triangles, 0);
            mesh.RecalculateBounds();
            return mesh;
        }

        /// <summary>移除线段（实体销毁时会随父节点一起销毁，这里只清索引）</summary>
        public void ClearLines(int id)
        {
            if (!_lineObjects.TryGetValue(id, out var lineGo)) return;
            _lineObjects.Remove(id);
            if (lineGo != null) UnityEngine.Object.Destroy(lineGo);
        }

        private GameObject EnsureLineObject(GameObject parent, int id)
        {
            if (_lineObjects.TryGetValue(id, out var existing) && existing != null) return existing;

            var lineGo = new GameObject("Lines");
            lineGo.transform.SetParent(parent.transform, false);
            lineGo.AddComponent<MeshFilter>();

            var renderer = lineGo.AddComponent<MeshRenderer>();
            renderer.shadowCastingMode = ShadowCastingMode.Off;
            renderer.receiveShadows = false;

            _lineObjects[id] = lineGo;
            return lineGo;
        }



        // ---------------------------------------------------------------- 实例化

        private sealed class InstanceEntry
        {
            public Mesh Mesh;
            public Material Material;
            /// <summary>实例矩阵的宿主：绘制时要乘它的世界矩阵</summary>
            public Transform Transform;
            /// <summary>相对实体变换的实例矩阵（TS 下发的原值）</summary>
            public Matrix4x4[] Matrices;
            /// <summary>乘过 localToWorld 之后的缓冲，复用避免每帧分配</summary>
            public Matrix4x4[] World;
            public bool Visible;
            public ShadowCastingMode Shadows;
            public bool ReceiveShadows;
        }

        private readonly Dictionary<int, InstanceEntry> _instances = new Dictionary<int, InstanceEntry>();

        /// <summary>分批绘制时的复用缓冲，避免每帧 new</summary>
        private readonly Matrix4x4[] _instanceBatch = new Matrix4x4[InstanceBatchSize];

        /// <summary>存活的实例化集合数量（诊断用）</summary>
        public int InstanceGroupCount => _instances.Count;

        /// <summary>
        /// 设置实例化：同一份网格按 `count` 个矩阵各画一遍。
        ///
        /// 矩阵是**行主序** 16 个 float（TS 侧已从列主序转过来并做了 X 镜像），
        /// 语义与 three 的 `InstancedMesh.setMatrixAt` 一致：**相对实体变换**，
        /// 绘制时再乘 `localToWorldMatrix`（实体移动/旋转时实例跟着走）。
        /// </summary>
        public void SetMeshInstances(int id, string matrices, int count)
        {
            if (!_objects.TryGetValue(id, out var go) || go == null) return;

            var renderer = GetRenderer(id);
            if (renderer == null) return;

            var filter = renderer.GetComponent<MeshFilter>();
            if (filter == null || filter.sharedMesh == null)
            {
                Debug.LogWarning("[HaoTS] SetMeshInstances 时还没有网格（先设 primitive / customGeometry）: " + id);
                return;
            }

            var decoded = DecodeMatrices(matrices, count);
            if (decoded.Length == 0)
            {
                ClearMeshInstances(id);
                return;
            }

            var material = renderer.material;
            // DrawMeshInstanced 的硬性前提：材质必须开 GPU Instancing，
            // 否则运行期直接抛 InvalidOperationException（2022.3 起不再自动回退）。
            if (!material.enableInstancing) material.enableInstancing = true;

            _instances[id] = new InstanceEntry
            {
                Mesh = filter.sharedMesh,
                Material = material,
                Transform = go.transform,
                Matrices = decoded,
                World = new Matrix4x4[decoded.Length],
                Visible = true,
                Shadows = renderer.shadowCastingMode,
                ReceiveShadows = renderer.receiveShadows,
            };

            // 本体由 TickInstances 画；不关掉会在原点多画一份
            renderer.enabled = false;
        }

        /// <summary>取消实例化，恢复普通渲染</summary>
        public void ClearMeshInstances(int id)
        {
            if (!_instances.Remove(id)) return;

            var renderer = GetRenderer(id);
            if (renderer != null) renderer.enabled = true;
        }

        /// <summary>
        /// 由 `HaoTSDriver.Update` 每帧调用。
        ///
        /// `Graphics.DrawMeshInstanced` 是即时绘制，不调用就不显示；
        /// 一批最多 1023 个，超过则分批（官方硬性限制）。
        /// </summary>
        public void TickInstances()
        {
            if (_instances.Count == 0) return;

            foreach (var entry in _instances.Values)
            {
                if (!entry.Visible || entry.Mesh == null || entry.Material == null || entry.Transform == null) continue;

                var total = entry.Matrices.Length;
                if (total == 0) continue;

                // 实例矩阵是相对实体的：乘一次 localToWorld，实体移动/旋转时实例跟着走
                if (entry.World == null || entry.World.Length < total) entry.World = new Matrix4x4[total];
                var toWorld = entry.Transform.localToWorldMatrix;
                var world = entry.World;
                for (var i = 0; i < total; i++) world[i] = toWorld * entry.Matrices[i];

                if (total <= InstanceBatchSize)
                {
                    Graphics.DrawMeshInstanced(
                        entry.Mesh, 0, entry.Material, world, total,
                        null, entry.Shadows, entry.ReceiveShadows);
                    continue;
                }

                for (var offset = 0; offset < total; offset += InstanceBatchSize)
                {
                    var batch = Mathf.Min(InstanceBatchSize, total - offset);
                    Array.Copy(world, offset, _instanceBatch, 0, batch);
                    Graphics.DrawMeshInstanced(
                        entry.Mesh, 0, entry.Material, _instanceBatch, batch,
                        null, entry.Shadows, entry.ReceiveShadows);
                }
            }
        }

        /// <summary>行主序 16 float → Matrix4x4（TS 侧已完成镜像与转置）</summary>
        private static Matrix4x4[] DecodeMatrices(string base64, int count)
        {
            if (string.IsNullOrEmpty(base64) || count <= 0) return Array.Empty<Matrix4x4>();

            var bytes = Convert.FromBase64String(base64);
            var available = bytes.Length / 64; // 16 个 float × 4 字节
            var actual = Mathf.Min(count, available);
            if (actual <= 0) return Array.Empty<Matrix4x4>();

            var result = new Matrix4x4[actual];
            for (var i = 0; i < actual; i++)
            {
                var b = i * 64;
                // Unity 的 Matrix4x4 没有 16 个 float 的构造函数（那是 System.Numerics），
                // 逐行写最直白，也正好与 TS 侧输出的行主序对齐
                var matrix = new Matrix4x4();
                matrix.SetRow(0, Row(bytes, b));
                matrix.SetRow(1, Row(bytes, b + 16));
                matrix.SetRow(2, Row(bytes, b + 32));
                matrix.SetRow(3, Row(bytes, b + 48));
                result[i] = matrix;
            }

            return result;
        }

        private static Vector4 Row(byte[] bytes, int offset)
        {
            return new Vector4(
                BitConverter.ToSingle(bytes, offset),
                BitConverter.ToSingle(bytes, offset + 4),
                BitConverter.ToSingle(bytes, offset + 8),
                BitConverter.ToSingle(bytes, offset + 12));
        }
    }
}
