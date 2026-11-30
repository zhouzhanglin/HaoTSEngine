using System.Collections.Generic;
using Unity.Mathematics;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// .hao2d（Hao2DAsset）→ GPU Instancing 烘焙数据的 Sampler（纯逻辑，不做 AssetDatabase 写入）。
    ///
    /// 三步：
    ///  1) **固定顶点布局 LUT**：为每个 (插槽, 附件) 分配一段固定顶点与固定索引。
    ///     模板 Mesh 与动画无关，因此一个 Mesh 能服务所有实例、所有动画（Instancing 的前提）。
    ///     当前帧未显示的段写「退化值」（位置重合 + 颜色 alpha=0），三角形面积为零、不产生像素。
    ///  2) **逐帧取 pose**：AnimationPlayer.Play + Seek（内部 SetupTo → SampleInto → ApplyDeform →
    ///     UpdateFK → IkSolver.Solve），与 Hao2DRenderer 完全同一条链路，保证外观一致。
    ///  3) **自实现 emit**：蒙皮 / FFD / Region 四边形 / linkedmesh / 颜色公式逐行对齐
    ///     MeshBuilder.EmitMesh / EmitRegion（不能直接调用 MeshBuilder，因为它的顶点顺序随
    ///     drawOrder 变化、顶点数随附件切换变化，无法作为固定模板）。
    ///
    /// 产物：模板 Mesh + 位置纹理(RGBAHalf) + 颜色纹理(RGBA32) + 动画表 + 子网格表 + 材质槽表。
    /// </summary>
    public static class Hao2DGpuSampler
    {
        public struct Options
        {
            /// <summary>烘焙采样帧率；&lt;= 0 时用 Hao2DAsset.frameRate（其也无效时兜底 30）。</summary>
            public float bakeFps;
            /// <summary>要烘焙的动画名；null / 空 = 全部。</summary>
            public string[] animations;
            /// <summary>是否逐帧烘焙顶点色（slot 颜色动画）。false 时颜色纹理只有 1 行静态 setup 颜色。</summary>
            public bool bakeColors;
        }

        /// <summary>一个材质槽：同一 (图集, blend) 共用一个材质变体。</summary>
        public struct MatSlot
        {
            public string textureName;
            public int textureIndex;        // 指向 Hao2DAsset.textureNames / textures，-1 = 未匹配
            public BlendMode blend;
        }

        public sealed class Result
        {
            public Mesh mesh;
            public Texture2D animTex;       // 位置（RGBAHalf，宽 = 顶点数，高 = 总帧数）
            public Texture2D colorTex;      // 顶点色（RGBA32，行与 animTex 对齐；colorsBaked=false 时高 1）
            public GpuAnimInfo[] animations;
            public GpuSubMeshInfo[] subMeshes;
            public MatSlot[] matSlots;
            public int vertexCount;
            public int totalFrames;
            public Bounds bounds;
            public bool colorsBaked;
            public float bakeFps;
            public readonly List<string> warnings = new List<string>();

            public bool ok { get { return mesh != null && animTex != null && animTex.width > 0 && animTex.height > 0; } }
        }

        /// <summary>一段固定顶点：某插槽的某个附件。</summary>
        sealed class Segment
        {
            public int slot;
            public int displayIndex;
            public int vertexStart;
            public int vertexCount;
            public int matSlot;
            public BlendMode blend;
            public AttachmentData att;      // 已解析（linkedmesh 已合并父几何）
            public bool asQuad;             // true = 走 Region 四边形路径（Region / 无顶点的 Mesh）
        }

        sealed class Layout
        {
            public readonly List<Segment> segments = new List<Segment>();
            public readonly List<MatSlot> matSlots = new List<MatSlot>();
            public readonly List<int> indices = new List<int>();
            public readonly List<GpuSubMeshInfo> subMeshes = new List<GpuSubMeshInfo>();
            public int vertexCount;
        }

        // 退化顶点：位置重合到原点 + 颜色 alpha = 0（零面积三角形理论上不产生像素，这里是双保险）
        static readonly Color DegenerateCol = new Color(0f, 0f, 0f, 0f);
        static readonly Color DegeneratePos = new Color(0f, 0f, 0f, 1f);

        public static Result Bake(Hao2DAsset asset, Options opt)
        {
            var res = new Result();
            if (asset == null) { res.warnings.Add("asset 为空。"); return res; }
            if (asset.bones == null || asset.bones.Length == 0) { res.warnings.Add("资源没有骨骼。"); return res; }
            if (asset.slots == null || asset.slots.Length == 0) { res.warnings.Add("资源没有插槽。"); return res; }
            if (asset.physics != null && asset.physics.Length > 0)
            {
                res.warnings.Add("含 " + asset.physics.Length + " 个物理约束：烘焙时按烘焙帧逐帧累积仿真，" +
                                 "会更慢、产物更大，且与实时播放的结果可能有细微差异（拖拽播放头时是重放，不受影响）。");
            }

            // ---- 骨架 / 播放器 / 皮肤映射（与 Hao2DRenderer.Init 同一套初始化）----
            var skel = new Skeleton();
            skel.Init(asset);
            var builder = new MeshBuilder();
            builder.Init(asset, null);                       // 只烘焙默认皮肤
            skel.setupDisplayIndex = builder.SetupDisplayIndex;
            skel.slotAttIndex = builder.SlotAttachmentIndex;
            skel.ApplySetupDisplay();
            var player = new AnimationPlayer();
            player.Init(skel);

            // ---- 动画筛选 ----
            var anims = SelectAnimations(asset, opt, res.warnings);
            if (anims.Count == 0) { res.warnings.Add("没有可烘焙的动画。"); return res; }

            // ---- 固定顶点布局 LUT + 索引 + 子网格 ----
            var layout = BuildLayout(asset, res.warnings);
            if (layout.segments.Count == 0) { res.warnings.Add("没有任何可渲染的附件。"); return res; }
            if (layout.indices.Count == 0) { res.warnings.Add("没有可渲染的三角形。"); return res; }

            int vertexCount = layout.vertexCount;

            // ---- 帧布局 ----
            float fps = ResolveFps(asset, opt);
            int totalFrames = 0;
            var infos = new GpuAnimInfo[anims.Count];
            for (int i = 0; i < anims.Count; ++i)
            {
                var a = anims[i];
                float dur = DurOf(a);
                int fc = Mathf.Max(2, Mathf.RoundToInt(dur * fps) + 1);
                infos[i] = new GpuAnimInfo
                {
                    name = a.name,
                    startFrame = totalFrames,
                    frameCount = fc,
                    duration = dur,
                    loop = true,
                    events = a.events,
                };
                totalFrames += fc;
            }

            // ---- 规模校验（纹理宽 = 顶点数，高 = 总帧数）----
            int maxTex = Mathf.Max(64, SystemInfo.maxTextureSize);
            if (vertexCount > maxTex)
            {
                res.warnings.Add("模板顶点数 " + vertexCount + " 超过平台纹理宽度上限 " + maxTex +
                    "，请减少插槽/附件数量或拆分资源。");
                return res;
            }
            if (totalFrames > maxTex)
            {
                res.warnings.Add("总帧数 " + totalFrames + " 超过平台纹理高度上限 " + maxTex +
                    "（当前烘焙帧率 " + fps + "fps）。请降低烘焙帧率，或只烘焙部分动画。");
                return res;
            }

            // ---- 纹理 ----
            var animTex = new Texture2D(vertexCount, totalFrames, TextureFormat.RGBAHalf, false, true)
            {
                name = "Hao2DGpu_Anim",
                filterMode = FilterMode.Point,
                wrapMode = TextureWrapMode.Clamp,
                anisoLevel = 0,
            };
            var colorTex = new Texture2D(vertexCount, opt.bakeColors ? totalFrames : 1, TextureFormat.RGBA32, false)
            {
                name = "Hao2DGpu_Color",
                filterMode = FilterMode.Point,
                wrapMode = TextureWrapMode.Clamp,
                anisoLevel = 0,
            };

            // ---- 逐帧烘焙 ----
            var posRow = new Color[vertexCount];
            var colRow = new Color[vertexCount];
            var min = new float2(float.MaxValue, float.MaxValue);
            var max = new float2(float.MinValue, float.MinValue);

            int row = 0;
            for (int ai = 0; ai < anims.Count; ++ai)
            {
                var anim = anims[ai];
                var info = infos[ai];
                player.Play(anim.name, true);
                for (int f = 0; f < info.frameCount; ++f)
                {
                    player.Seek(Mathf.Min(f / fps, info.duration));
                    EmitRow(skel, asset, layout.segments, posRow, colRow, ref min, ref max);
                    animTex.SetPixels(0, row, vertexCount, 1, posRow);
                    if (opt.bakeColors) colorTex.SetPixels(0, row, vertexCount, 1, colRow);
                    ++row;
                }
            }
            animTex.Apply(false, false);

            if (opt.bakeColors)
            {
                colorTex.Apply(false, false);
            }
            else
            {
                // 静态色：所有段都写自己的 setup 颜色（不看 setup 是否正在显示，
                // 否则动画里才切出来的附件会没有颜色）。位置行不写出。
                skel.SetToSetupPose();
                WriteStaticColors(skel, asset, layout.segments, colRow);
                colorTex.SetPixels(0, 0, vertexCount, 1, colRow);
                colorTex.Apply(false, false);
            }

            // ---- 包围盒（所有帧所有激活顶点的并集，骨架单位）----
            float2 bmin = min.x <= max.x ? min : float2.zero;
            float2 bmax = min.x <= max.x ? max : float2.zero;
            var bounds = new Bounds(
                new Vector3((bmin.x + bmax.x) * 0.5f, (bmin.y + bmax.y) * 0.5f, 0f),
                new Vector3(Mathf.Max(bmax.x - bmin.x, 0.001f), Mathf.Max(bmax.y - bmin.y, 0.001f), 1f));

            res.mesh = BuildTemplateMesh(layout, bounds);
            res.animTex = animTex;
            res.colorTex = colorTex;
            res.animations = infos;
            res.subMeshes = layout.subMeshes.ToArray();
            res.matSlots = layout.matSlots.ToArray();
            res.vertexCount = vertexCount;
            res.totalFrames = totalFrames;
            res.bounds = bounds;
            res.colorsBaked = opt.bakeColors;
            res.bakeFps = fps;

            WarnIfDrawOrderDiffers(anims, res.warnings);
            for (int i = 0; i < res.matSlots.Length; ++i)
                if (res.matSlots[i].textureIndex < 0)
                    res.warnings.Add("材质槽 " + i + "（" + res.matSlots[i].textureName +
                        "）在资源的 textureNames 里找不到对应图集，运行时可能显示为空白。");

            return res;
        }

        // ============================== 布局 LUT ==============================

        /// <summary>
        /// 为每个 (插槽, 附件) 分配固定顶点段并生成索引 / 子网格。
        /// 段顺序 = 插槽升序 + 附件下标升序（固定层序）；子网格只与紧邻的同材质槽合并，保持画家算法顺序。
        /// </summary>
        static Layout BuildLayout(Hao2DAsset asset, List<string> warnings)
        {
            var lay = new Layout();
            var slotAtts = BuildSlotAttachments(asset);
            var matKeys = new Dictionary<string, int>();

            bool warnedClipping = false;
            for (int si = 0; si < slotAtts.Length; ++si)
            {
                var atts = slotAtts[si];
                if (atts == null) continue;
                string slotName = asset.slots[si].name;
                var blend = asset.slots[si].blendMode;

                for (int di = 0; di < atts.Length; ++di)
                {
                    var raw = atts[di];
                    if (raw.type == AttachmentType.BoundingBox) continue;
                    // GPU 烘焙不支持嵌套骨架（子骨架有自己的骨骼 / 材质），跳过并保持其余插槽下标
                    if (raw.type == AttachmentType.Armature) continue;
                    if (raw.type == AttachmentType.Clipping)
                    {
                        // GPU Instancing 的顶点布局/拓扑在烘焙期固定，无法表达逐帧变化的多边形裁剪
                        if (!warnedClipping)
                        {
                            warnedClipping = true;
                            warnings.Add("Hao2D GPU 实例化路径不支持动态遮罩（Clipping），相关遮罩已跳过；请改用 Hao2DRenderer / Hao2DUGUI。");
                        }
                        continue;
                    }

                    var att = raw;
                    if (raw.type == AttachmentType.LinkedMesh)
                    {
                        att = ResolveLinkedMesh(asset, raw, slotName);
                        if (string.IsNullOrEmpty(att.name))
                        {
                            warnings.Add("linkedmesh 解析失败（找不到父附件），已跳过：" + slotName + "/" + raw.name);
                            continue;
                        }
                    }

                    int vc = VertexCountOf(att);
                    if (vc <= 0) continue;

                    bool asQuad = att.type == AttachmentType.Region || att.vertices == null || att.vertices.Length == 0;
                    int ms = GetOrAddMatSlot(asset, att, blend, matKeys, lay.matSlots);

                    lay.segments.Add(new Segment
                    {
                        slot = si,
                        displayIndex = di,
                        vertexStart = lay.vertexCount,
                        vertexCount = vc,
                        matSlot = ms,
                        blend = blend,
                        att = att,
                        asQuad = asQuad,
                    });
                    lay.vertexCount += vc;
                }
            }

            BuildIndices(lay, warnings);
            return lay;
        }

        static void BuildIndices(Layout lay, List<string> warnings)
        {
            for (int s = 0; s < lay.segments.Count; ++s)
            {
                var seg = lay.segments[s];
                int before = lay.indices.Count;
                int v0 = seg.vertexStart;

                if (seg.asQuad)
                {
                    lay.indices.Add(v0 + 0); lay.indices.Add(v0 + 1); lay.indices.Add(v0 + 2);
                    lay.indices.Add(v0 + 0); lay.indices.Add(v0 + 2); lay.indices.Add(v0 + 3);
                }
                else
                {
                    var tris = seg.att.triangles;
                    if (tris == null || tris.Length < 3)
                    {
                        warnings.Add("网格附件没有三角形数据，已跳过：" + seg.att.name);
                        continue;
                    }
                    for (int t = 0; t + 2 < tris.Length; t += 3)
                    {
                        lay.indices.Add(v0 + tris[t]);
                        lay.indices.Add(v0 + tris[t + 1]);
                        lay.indices.Add(v0 + tris[t + 2]);
                    }
                }

                int added = lay.indices.Count - before;
                if (added == 0) continue;

                int last = lay.subMeshes.Count - 1;
                if (last < 0 || lay.subMeshes[last].materialIndex != seg.matSlot)
                {
                    lay.subMeshes.Add(new GpuSubMeshInfo
                    {
                        materialIndex = seg.matSlot,
                        blend = seg.blend,
                        indexStart = before,
                        indexCount = added,
                    });
                }
                else
                {
                    var sm = lay.subMeshes[last];
                    sm.indexCount += added;
                    lay.subMeshes[last] = sm;
                }
            }
        }

        static int GetOrAddMatSlot(Hao2DAsset asset, AttachmentData att, BlendMode blend,
            Dictionary<string, int> keys, List<MatSlot> slots)
        {
            string tex = att.textureName ?? string.Empty;
            string key = tex + "|" + (int)blend;
            if (keys.TryGetValue(key, out var idx)) return idx;

            idx = slots.Count;
            slots.Add(new MatSlot { textureName = tex, textureIndex = TextureIndexOf(asset, tex), blend = blend });
            keys[key] = idx;
            return idx;
        }

        static int TextureIndexOf(Hao2DAsset asset, string texName)
        {
            if (asset.textureNames == null || string.IsNullOrEmpty(texName)) return -1;
            for (int i = 0; i < asset.textureNames.Length; ++i)
                if (asset.textureNames[i] == texName) return i;
            return -1;
        }

        // ============================== 逐帧 emit ==============================

        /// <summary>
        /// 写出当前帧的一行顶点：先整行填退化值，再把「当前显示的附件」的顶点写进各自的固定段。
        /// 蒙皮公式与 MeshBuilder.EmitMesh/EmitRegion 逐行对齐（含 FFD 与颜色）。
        /// </summary>
        static void EmitRow(Skeleton skel, Hao2DAsset asset, List<Segment> segments,
            Color[] posRow, Color[] colRow, ref float2 min, ref float2 max)
        {
            for (int i = 0; i < posRow.Length; ++i) { posRow[i] = DegeneratePos; colRow[i] = DegenerateCol; }

            for (int s = 0; s < segments.Count; ++s)
            {
                var seg = segments[s];
                if (!skel.slotVisible[seg.slot]) continue;
                if (skel.slotDisplayIndex[seg.slot] != seg.displayIndex) continue;

                Color col = skel.slotColors[seg.slot] * seg.att.color;

                if (seg.asQuad) EmitQuad(skel, asset, seg, col, posRow, colRow, ref min, ref max);
                else EmitMesh(skel, asset, seg, col, posRow, colRow, ref min, ref max);
            }
        }

        /// <summary>Region / 无顶点 Mesh：4 顶点四边形（对齐 MeshBuilder.EmitRegion）。</summary>
        static void EmitQuad(Skeleton skel, Hao2DAsset asset, Segment seg, Color col,
            Color[] posRow, Color[] colRow, ref float2 min, ref float2 max)
        {
            int bone = asset.slots[seg.slot].boneIndex;
            float4x4 boneWorld = bone >= 0 ? skel.worldMatrices[bone] : float4x4.identity;
            float4x4 m = math.mul(boneWorld, Hao2DMath.Trs(seg.att.position, seg.att.rotation, seg.att.scale));
            float hw = seg.att.size.x * 0.5f, hh = seg.att.size.y * 0.5f;

            for (int i = 0; i < 4; ++i)
            {
                float sx = (i == 1 || i == 2) ? hw : -hw;
                float sy = i >= 2 ? hh : -hh;
                float2 w = Hao2DMath.MulPoint(m, new float2(sx, sy));
                WriteVertex(posRow, colRow, seg.vertexStart + i, w, col, ref min, ref max);
            }
        }

        /// <summary>Mesh：加权走 LBS、非加权走骨骼刚体（对齐 MeshBuilder.EmitMesh / Skinned）。</summary>
        static void EmitMesh(Skeleton skel, Hao2DAsset asset, Segment seg, Color col,
            Color[] posRow, Color[] colRow, ref float2 min, ref float2 max)
        {
            var att = seg.att;
            int vc = seg.vertexCount;
            var bindposes = asset.bindposes;
            bool hasBind = bindposes != null && bindposes.Length > 0;
            bool weighted = att.weights != null && att.weights.Length == vc;

            float[] deform = skel.deformOffsets != null && seg.slot < skel.deformOffsets.Length ? skel.deformOffsets[seg.slot] : null;
            int deformBase = skel.deformOffsetBase != null && seg.slot < skel.deformOffsetBase.Length ? skel.deformOffsetBase[seg.slot] : -1;

            // 刚体矩阵：未加权网格整块用它；加权网格里「四骨权重全 0」的顶点也要用它
            int slotBone = asset.slots[seg.slot].boneIndex;
            float4x4 slotWorld = slotBone >= 0 ? skel.worldMatrices[slotBone] : float4x4.identity;
            float4x4 rigidM = math.mul(slotWorld, Hao2DMath.Trs(att.position, att.rotation, att.scale));

            for (int i = 0; i < vc; ++i)
            {
                float2 ffd = GetFfd(deform, deformBase, i);
                bool hasFfd = ffd.x != 0f || ffd.y != 0f;

                float2 wv;
                if (weighted)
                {
                    var vw = att.weights[i];
                    float total = vw.w0 + vw.w1 + vw.w2 + vw.w3;
                    if (total <= 1e-6f)
                    {
                        // 不受任何骨骼影响 → 留在绑定位置（不能塌到原点）
                        wv = Hao2DMath.MulPoint(rigidM, att.vertices[i] + ffd);
                    }
                    else
                    {
                        wv = float2.zero;
                        wv += Skinned(skel, bindposes, hasBind, hasFfd, ffd, att.ffdInBoneSpace, vw.b0, vw.w0, vw.lx0, vw.ly0);
                        wv += Skinned(skel, bindposes, hasBind, hasFfd, ffd, att.ffdInBoneSpace, vw.b1, vw.w1, vw.lx1, vw.ly1);
                        wv += Skinned(skel, bindposes, hasBind, hasFfd, ffd, att.ffdInBoneSpace, vw.b2, vw.w2, vw.lx2, vw.ly2);
                        wv += Skinned(skel, bindposes, hasBind, hasFfd, ffd, att.ffdInBoneSpace, vw.b3, vw.w3, vw.lx3, vw.ly3);
                        // 权重和 ≠ 1：按相对比例归一化（与 MeshBuilder / 编辑器一致）
                        if (Mathf.Abs(total - 1f) > 1e-6f) wv *= 1f / total;
                    }
                }
                else
                {
                    wv = Hao2DMath.MulPoint(rigidM, att.vertices[i] + ffd);
                }

                WriteVertex(posRow, colRow, seg.vertexStart + i, wv, col, ref min, ref max);
            }
        }

        static void WriteVertex(Color[] posRow, Color[] colRow, int idx, float2 p, Color col,
            ref float2 min, ref float2 max)
        {
            if (idx < 0 || idx >= posRow.Length) return;
            posRow[idx] = new Color(p.x, p.y, 0f, 1f);
            colRow[idx] = col;
            if (p.x < min.x) min.x = p.x;
            if (p.y < min.y) min.y = p.y;
            if (p.x > max.x) max.x = p.x;
            if (p.y > max.y) max.y = p.y;
        }

        /// <summary>静态颜色行：所有段都写（不判可见），保证动画中才切出来的附件也有颜色。</summary>
        static void WriteStaticColors(Skeleton skel, Hao2DAsset asset, List<Segment> segments, Color[] colRow)
        {
            for (int i = 0; i < colRow.Length; ++i) colRow[i] = Color.white;
            for (int s = 0; s < segments.Count; ++s)
            {
                var seg = segments[s];
                if (seg.slot < 0 || seg.slot >= skel.slotColors.Length) continue;
                Color col = skel.slotColors[seg.slot] * seg.att.color;
                for (int i = 0; i < seg.vertexCount; ++i)
                {
                    int dst = seg.vertexStart + i;
                    if (dst >= 0 && dst < colRow.Length) colRow[dst] = col;
                }
            }
        }

        static float2 GetFfd(float[] deform, int baseIdx, int vertexIndex)
        {
            if (deform == null || baseIdx < 0) return float2.zero;
            int li = vertexIndex - baseIdx;
            int idx = li * 2;
            if (li < 0 || idx + 1 >= deform.Length) return float2.zero;
            return new float2(deform[idx], deform[idx + 1]);
        }

        /// <summary>与 MeshBuilder.Skinned 等价（单骨骼贡献；FFD 先于蒙皮）。</summary>
        static float2 Skinned(Skeleton skel, float4x4[] bindposes, bool hasBind, bool hasFfd, float2 ffd,
            bool ffdInBoneSpace, int bone, float weight, float lx, float ly)
        {
            if (weight == 0f) return float2.zero;
            float2 local = new float2(lx, ly);
            if (hasFfd)
            {
                if (ffdInBoneSpace) local += ffd;                 // 已是骨内坐标
                else if (hasBind) local += Hao2DMath.MulVector(bindposes[Mathf.Clamp(bone, 0, bindposes.Length - 1)], ffd);
            }
            return weight * Hao2DMath.MulPoint(skel.worldMatrices[Mathf.Clamp(bone, 0, skel.worldMatrices.Length - 1)], local);
        }

        // ============================== 模板 Mesh ==============================

        static Mesh BuildTemplateMesh(Layout lay, Bounds bounds)
        {
            int vertexCount = lay.vertexCount;
            var verts = new Vector3[vertexCount];       // 占位：真实位置来自位置纹理
            var uv = new Vector2[vertexCount];
            var uv2 = new Vector2[vertexCount];

            for (int s = 0; s < lay.segments.Count; ++s)
            {
                var seg = lay.segments[s];
                var src = seg.att.uvs;
                for (int i = 0; i < seg.vertexCount; ++i)
                {
                    int dst = seg.vertexStart + i;
                    uv[dst] = (src != null && i < src.Length) ? new Vector2(src[i].x, src[i].y) : Vector2.zero;
                }
            }
            for (int i = 0; i < vertexCount; ++i)
                uv2[i] = new Vector2((i + 0.5f) / vertexCount, 0f);

            var mesh = new Mesh { name = "Hao2DGpuMesh" };
            if (vertexCount > 65000) mesh.indexFormat = UnityEngine.Rendering.IndexFormat.UInt32;

            mesh.vertices = verts;
            mesh.uv = uv;
            mesh.uv2 = uv2;
            mesh.subMeshCount = lay.subMeshes.Count;
            for (int i = 0; i < lay.subMeshes.Count; ++i)
            {
                var sm = lay.subMeshes[i];
                var part = new int[sm.indexCount];
                lay.indices.CopyTo(sm.indexStart, part, 0, sm.indexCount);
                mesh.SetTriangles(part, i, false);
            }
            mesh.bounds = bounds;
            return mesh;
        }

        // ============================== 皮肤 / linkedmesh（对齐 MeshBuilder 规则） ==============================

        /// <summary>插槽下标 → 默认皮肤的附件数组（与 MeshBuilder.AddSkinToSlotMap 的默认皮肤分支同语义）。</summary>
        static AttachmentData[][] BuildSlotAttachments(Hao2DAsset asset)
        {
            int sc = asset.slots.Length;
            var map = new AttachmentData[sc][];
            var nameToIndex = new Dictionary<string, int>(sc);
            for (int i = 0; i < sc; ++i) nameToIndex[asset.slots[i].name] = i;

            var skins = asset.skins;
            if (skins == null || skins.Length == 0) return map;
            int def = asset.defaultSkinIndex;
            if (def < 0 || def >= skins.Length) def = 0;

            var skin = skins[def];
            if (skin.slots == null) return map;
            for (int i = 0; i < skin.slots.Length; ++i)
            {
                var src = skin.slots[i];
                if (src.attachments == null || src.attachments.Length == 0) continue;
                if (nameToIndex.TryGetValue(src.slotName, out var si)) map[si] = src.attachments;
            }
            return map;
        }

        static AttachmentData[] FindSkinAttachments(Hao2DAsset asset, string skinName, string slotName)
        {
            var skins = asset.skins;
            if (skins == null || skins.Length == 0) return null;
            SkinData skin = default;
            bool found = false;
            if (!string.IsNullOrEmpty(skinName))
                for (int i = 0; i < skins.Length; ++i)
                    if (skins[i].name == skinName) { skin = skins[i]; found = true; break; }
            if (!found) skin = skins[0];
            if (skin.slots == null) return null;
            for (int i = 0; i < skin.slots.Length; ++i)
                if (skin.slots[i].slotName == slotName) return skin.slots[i].attachments;
            return null;
        }

        /// <summary>与 MeshBuilder.ResolveLinkedMesh 同规则：几何取自父附件，变换/颜色/贴图/名字用自己的。</summary>
        static AttachmentData ResolveLinkedMesh(Hao2DAsset asset, AttachmentData lm, string slotName)
        {
            if (string.IsNullOrEmpty(lm.linkedMeshAttachment)) return default;
            var parentAtts = FindSkinAttachments(asset, lm.linkedMeshSkin, slotName);
            if (parentAtts == null) return default;

            for (int i = 0; i < parentAtts.Length; ++i)
            {
                var p = parentAtts[i];
                if (p.name != lm.linkedMeshAttachment) continue;
                if (p.type == AttachmentType.LinkedMesh) return default;   // 不递归解析

                var m = lm;
                m.type = p.type == AttachmentType.Mesh ? AttachmentType.Mesh : AttachmentType.Region;
                m.vertices = p.vertices;
                m.weights = p.weights;
                m.triangles = p.triangles;
                m.edges = p.edges;
                m.hull = p.hull;
                m.size = p.size;
                m.uvs = (lm.uvs != null && lm.uvs.Length > 0) ? lm.uvs : p.uvs;
                if (string.IsNullOrEmpty(m.textureName)) m.textureName = p.textureName;
                return m;
            }
            return default;
        }

        /// <summary>顶点数：Region = 4；Mesh 用其 vertices 长度；Mesh 无顶点时退化为 Region 四边形。</summary>
        static int VertexCountOf(AttachmentData a)
        {
            if (a.type == AttachmentType.Region) return 4;
            if (a.vertices != null && a.vertices.Length > 0) return a.vertices.Length;
            return 4;
        }

        // ============================== 杂项 ==============================

        static List<AnimData> SelectAnimations(Hao2DAsset asset, Options opt, List<string> warnings)
        {
            var list = new List<AnimData>();
            if (asset.animations == null) return list;
            if (opt.animations == null || opt.animations.Length == 0)
            {
                for (int i = 0; i < asset.animations.Length; ++i)
                    if (asset.animations[i] != null) list.Add(asset.animations[i]);
                return list;
            }
            for (int i = 0; i < opt.animations.Length; ++i)
            {
                string name = opt.animations[i];
                bool found = false;
                for (int j = 0; j < asset.animations.Length; ++j)
                    if (asset.animations[j] != null && asset.animations[j].name == name) { list.Add(asset.animations[j]); found = true; break; }
                if (!found) warnings.Add("找不到要烘焙的动画：" + name);
            }
            return list;
        }

        static float ResolveFps(Hao2DAsset asset, Options opt)
        {
            float fps = opt.bakeFps > 0f ? opt.bakeFps : asset.frameRate;
            if (fps <= 0f) fps = 30f;
            return Mathf.Clamp(fps, 1f, 240f);
        }

        // 与 AnimationPlayer.DurOf 一致（内部为 private，这里复制一份）
        static float DurOf(AnimData a) { return a != null && a.duration > 0f ? a.duration : 1f; }

        /// <summary>drawOrder 动画在固定 LUT 下无法表达层序变化 → 检出时提示。</summary>
        static void WarnIfDrawOrderDiffers(List<AnimData> anims, List<string> warnings)
        {
            for (int ai = 0; ai < anims.Count; ++ai)
            {
                var anim = anims[ai];
                if (anim.drawOrder == null || anim.drawOrder.Length == 0) continue;
                for (int k = 0; k < anim.drawOrder.Length; ++k)
                {
                    var order = anim.drawOrder[k].order;
                    if (order == null) continue;
                    for (int i = 0; i < order.Length; ++i)
                        if (order[i] != i)
                        {
                            warnings.Add("动画「" + anim.name + "」有 drawOrder（层序）变化，而 GPU 路径使用固定层序，" +
                                "该动画的层叠顺序可能与 Hao2DRenderer 不一致。");
                            return;
                        }
                }
            }
        }
    }
}
