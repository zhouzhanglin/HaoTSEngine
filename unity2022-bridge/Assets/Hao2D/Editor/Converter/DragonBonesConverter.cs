using System.Collections.Generic;
using System.IO;
using Unity.Mathematics;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// DragonBones 骨骼数据 JSON + 图集 JSON → Hao2DAsset。
    /// 按 DragonBones 4.5 导出结构直接解析；动画时长按 frameRate 由帧转秒；
    /// 骨骼动画变换为 delta，转换器叠加 setup 烘焙成绝对值（运行期统一替换式采样）。
    /// </summary>
    public static class DragonBonesConverter
    {
        // DB 坐标单位为像素；Unity 默认 100 px = 1 单位。所有位置类数值统一除以 PPU。
        const float Ppu = 100f;
        const float InvPpu = 1f / Ppu;

        // 两轴 skew（skY − skX）差异超过这个角度（度）就警告。取值远大于 DB Pro 的导出精度
        //（实测全部资源 ≤ 0.0002°），所以正常资源不会触发，真有斜切才会报。
        const float SkewWarnThreshold = 0.01f;

        /// <summary>
        /// 多图集的合并视图。DragonBones 里 **一张图集 = 一个独立的 texture_N.json**（各自的 png + SubTexture 列表），
        /// 骨骼 JSON 本身不含任何纹理信息。这里把多份图集并成一张「SubTexture 名 → 所在页」表，
        /// 并记下每页的 png 名与像素尺寸 —— 附件的 UV 必须按**它自己那张图**的尺寸归一化，
        /// <c>textureName</c> 也必须指向那一张，否则第二个图集起的部件会算错 UV、采到别的图上。
        /// </summary>
        sealed class DbAtlases
        {
            readonly List<string> _imagePaths = new List<string>();
            readonly List<float> _widths = new List<float>();
            readonly List<float> _heights = new List<float>();
            readonly Dictionary<string, int> _pageOf = new Dictionary<string, int>();   // SubTexture 名 → 页下标
            readonly Dictionary<string, JNode> _nodes = new Dictionary<string, JNode>();

            /// <summary>各页的 png 名（顺序 = 加入顺序，同时也是材质槽顺序）。</summary>
            public string[] ImagePaths
            {
                get { return _imagePaths.Count > 0 ? _imagePaths.ToArray() : new[] { "texture.png" }; }
            }

            /// <summary>第 page 页的 png 名；越界（附件不属于任何页时传 -1）回退到第 0 页。</summary>
            public string ImageOf(int page)
            {
                if (_imagePaths.Count == 0) return "texture.png";
                return _imagePaths[page >= 0 && page < _imagePaths.Count ? page : 0];
            }

            /// <summary>第 page 页的像素宽（UV 归一化用）；越界回退第 0 页。</summary>
            public float WidthOf(int page) { return At(_widths, page); }

            /// <summary>第 page 页的像素高（UV 归一化用）；越界回退第 0 页。</summary>
            public float HeightOf(int page) { return At(_heights, page); }

            static float At(List<float> list, int page)
            {
                if (list.Count == 0) return 0f;
                return list[page >= 0 && page < list.Count ? page : 0];
            }

            /// <summary>按 SubTexture 名查它所在的图集页；找不到时 <paramref name="page"/> 为 -1。</summary>
            public bool TryFind(string subTexName, out JNode node, out int page)
            {
                if (!string.IsNullOrEmpty(subTexName) && _nodes.TryGetValue(subTexName, out node))
                {
                    page = _pageOf[subTexName];
                    return true;
                }
                node = null;
                page = -1;
                return false;
            }

            /// <summary>并入一份图集 JSON。同名 SubTexture **先到先得**（正常导出不会跨页重名）。</summary>
            public void Add(string atlasJsonText, string folderPath)
            {
                JNode atlas = JNode.Parse(atlasJsonText);
                string imagePath = atlas["imagePath"].AsString("texture.png");
                int2 size = Hao2DConvertUtil.GetPngSize(Path.Combine(folderPath, imagePath));
                int page = _imagePaths.Count;
                _imagePaths.Add(imagePath);
                _widths.Add(size.x);
                _heights.Add(size.y);

                if (atlas["SubTexture"] == null) return;
                for (int i = 0; i < atlas["SubTexture"].Count; ++i)
                {
                    var st = atlas["SubTexture"][i];
                    string nm = st["name"].AsString();
                    if (string.IsNullOrEmpty(nm) || _nodes.ContainsKey(nm)) continue;
                    _nodes[nm] = st;
                    _pageOf[nm] = page;
                }
            }
        }

        /// <summary>单个图集（兼容旧调用）：等价于只传一份图集文本。</summary>
        public static Hao2DAsset Convert(string skeletonJsonText, string atlasJsonText, string folderPath)
        {
            return Convert(skeletonJsonText,
                string.IsNullOrEmpty(atlasJsonText) ? System.Array.Empty<string>() : new[] { atlasJsonText },
                folderPath);
        }

        /// <summary>
        /// 多个图集：把同目录收集到的全部图集 JSON 一起传进来（菜单按文件名排序，保证 texture_0 → texture_1 …）。
        /// 附件的 UV 按「它自己那张图」的尺寸归一化、<c>textureName</c> 指向那一张，
        /// 运行期即可按贴图分组成多个子网格 / 材质（与 Spine 多页图集走的是同一条路）。
        /// </summary>
        public static Hao2DAsset Convert(string skeletonJsonText, string[] atlasJsonTexts, string folderPath)
        {
            return Convert(skeletonJsonText, atlasJsonTexts, folderPath, 0);
        }

        /// <summary>
        /// 转成第 <paramref name="armatureIndex"/> 个 armature。
        /// 一份 DB 骨骼 JSON 可以含多个 armature —— 骨架嵌套的子骨架就是同一文件里的另一个 armature
        /// （父骨架的 slot display 写成 <c>{"type":"armature","name":"Sword"}</c>）。
        /// 每个 armature 单独产出一个 .hao2d，父子之间靠 armatureName 在同目录互相解析。
        /// </summary>
        public static Hao2DAsset Convert(string skeletonJsonText, string[] atlasJsonTexts, string folderPath, int armatureIndex)
        {
            // '/'→'_' 以对齐图集区域名（部分 DB 数据用 '/' 作分隔）
            string skelText = skeletonJsonText.Replace('/', '_');

            JNode root = JNode.Parse(skelText);
            var armatureList = root["armature"];
            if (armatureList == null || armatureList.Count == 0) return null;
            int ai = Mathf.Clamp(armatureIndex, 0, armatureList.Count - 1);
            JNode armt = armatureList[ai];
            if (armt == null || armt.IsNull()) return null;

            float frameRate = (armt.Has("frameRate") ? armt["frameRate"].AsFloat() : root.Has("frameRate") ? root["frameRate"].AsFloat() : 24f);
            if (frameRate <= 0f) frameRate = 24f;

            var asset = ScriptableObject.CreateInstance<Hao2DAsset>();
            asset.dataType = AnimType.DragonBone; // 显式写明来源：Spine 专属算法不会作用到 DB 资源上
            asset.frameRate = frameRate;
            asset.armatureName = armt["name"].AsString(root["name"].AsString("armature"));

            // ---- 图集（可能是多张）----
            var atlases = new DbAtlases();
            if (atlasJsonTexts != null)
                for (int i = 0; i < atlasJsonTexts.Length; ++i)
                    if (!string.IsNullOrEmpty(atlasJsonTexts[i])) atlases.Add(atlasJsonTexts[i].Replace('/', '_'), folderPath);
            // 材质槽顺序 = 图集的加入顺序（textureNames[i] 与 materials[i] 一一对应）
            asset.textureNames = atlases.ImagePaths;

            // ---- 两轴 skew 检测（只警告，不改数据）----
            WarnAboutSkew(armt);

            // ---- 骨骼（原序） ----
            var boneList = armt["bone"];
            int boneCount = boneList != null ? boneList.Count : 0;
            var origName = new string[boneCount];
            var origParentName = new string[boneCount];
            var setupPos = new float2[boneCount];
            var setupRot = new float[boneCount];
            var setupScale = new float2[boneCount];
            var inheritRot = new bool[boneCount];
            var inheritScale = new bool[boneCount];
            var length = new float[boneCount];
            var origParentIdx = new int[boneCount];
            for (int i = 0; i < boneCount; ++i)
            {
                var b = boneList[i];
                origName[i] = b["name"].AsString("bone" + i);
                origParentName[i] = b["parent"].AsString(null);
                var tr = b["transform"];
                // DB 为 y-down，翻成 Unity y-up：pos.y 取反、旋转取反；位置再按 PPU 缩放
                setupPos[i] = tr != null ? new float2(tr["x"].AsFloat(), -tr["y"].AsFloat()) * InvPpu : float2.zero;
                setupRot[i] = tr != null ? -tr["skX"].AsFloat() : 0f;
                setupScale[i] = tr != null ? new float2(tr["scX"].AsFloat(1f), tr["scY"].AsFloat(1f)) : new float2(1f, 1f);
                inheritRot[i] = b["inheritRotation"].AsBool(true);
                inheritScale[i] = b["inheritScale"].AsBool(true);
                length[i] = b["length"].AsFloat() * InvPpu;
            }
            var origToNew = new int[boneCount];
            var parentOrig = new int[boneCount];
            for (int i = 0; i < boneCount; ++i)
            {
                string pn = origParentName[i];
                int pi = -1;
                if (!string.IsNullOrEmpty(pn)) for (int j = 0; j < boneCount; ++j) if (origName[j] == pn) { pi = j; break; }
                parentOrig[i] = pi;
            }
            var sorted = Hao2DConvertUtil.TopoSort(parentOrig, origToNew);

            var bones = new BoneData[boneCount];
            for (int ni = 0; ni < boneCount; ++ni)
            {
                int oi = sorted[ni];
                int pOrig = parentOrig[oi];
                int pNew = pOrig >= 0 ? origToNew[pOrig] : -1;
                bones[ni] = new BoneData
                {
                    name = origName[oi],
                    parentIndex = pNew,
                    localPosition = setupPos[oi],
                    rotation = setupRot[oi],
                    localScale = setupScale[oi],
                    inheritRotation = inheritRot[oi],
                    inheritScale = inheritScale[oi],
                    length = length[oi],
                };
            }
            asset.bones = bones;
            var nameToNew = new Dictionary<string, int>();
            for (int i = 0; i < boneCount; ++i) nameToNew[bones[i].name] = i;

            // ---- bindpose（FK 世界矩阵求逆） ----
            var wpos = new float2[boneCount]; var wrot = new float[boneCount]; var wsc = new float2[boneCount];
            for (int ni = 0; ni < boneCount; ++ni) { int oi = sorted[ni]; wpos[ni] = setupPos[oi]; wrot[ni] = setupRot[oi]; wsc[ni] = setupScale[oi]; }
            var worldBind = Hao2DConvertUtil.ComputeWorldMatrices(bones, wpos, wrot, wsc);
            var bindposes = new float4x4[boneCount];
            for (int i = 0; i < boneCount; ++i) bindposes[i] = Hao2DConvertUtil.Invert(worldBind[i]);
            asset.bindposes = bindposes;

            // ---- 插槽 ----
            var slotList = armt["slot"];
            int slotCount = slotList != null ? slotList.Count : 0;
            var slots = new SlotData[slotCount];
            var slotNameToIndex = new Dictionary<string, int>();
            for (int i = 0; i < slotCount; ++i)
            {
                var s = slotList[i];
                string nm = s["name"].AsString("slot" + i);
                string pn = s["parent"].AsString();
                int bi = -1;
                if (!string.IsNullOrEmpty(pn) && nameToNew.TryGetValue(pn, out var v)) bi = v;
                slots[i] = new SlotData
                {
                    name = nm,
                    boneIndex = bi,
                    color = ParseDbColor(s["color"]),
                    blendMode = Hao2DConvertUtil.ToBlend(s["blendMode"].AsString("normal")),
                    defaultDisplayIndex = s["displayIndex"].AsInt(0),
                    defaultZOrder = s["z"].AsInt(i),
                    z = s["z"].AsFloat(),
                };
                slotNameToIndex[nm] = i;
            }
            asset.slots = slots;

            // ---- IK ----
            var ikList = armt["ik"];
            var iks = new List<IkData>();
            if (ikList != null) for (int i = 0; i < ikList.Count; ++i)
            {
                var k = ikList[i];
                string boneName = k["bone"].AsString();
                int tipIdx = nameToNew.TryGetValue(boneName, out var v0) ? v0 : -1;
                int chain = k["chain"].AsInt(1);
                // DB 的 chain = 末端骨骼之外还要向上追溯的骨骼数（chain:1 即「父+末端」两骨链）。
                // boneIndices 约定为「根 → … → 末端」，末端必须在最后（IkSolver 用最后一个当 tip）。
                var bl = new List<int>();
                if (tipIdx >= 0)
                {
                    var up = new List<int>();
                    int cur = tipIdx;
                    for (int c = 0; c < chain; ++c)
                    {
                        int parent = bones[cur].parentIndex;
                        if (parent < 0) break;
                        up.Add(parent);
                        cur = parent;
                    }
                    for (int c = up.Count - 1; c >= 0; --c) bl.Add(up[c]);
                    bl.Add(tipIdx);
                }
                string tgtName = k["target"].AsString();
                int tgt = nameToNew.TryGetValue(tgtName, out var v1) ? v1 : -1;
                iks.Add(new IkData
                {
                    name = k["name"].AsString("ik" + i),
                    boneIndices = bl.ToArray(),
                    targetBoneIndex = tgt,
                    mix = k["weight"].AsFloat(1f),
                    bendSign = (sbyte)(k["bendPositive"].AsBool(true) ? 1 : -1),
                    useBoneLength = true,
                });
            }
            asset.iks = iks.ToArray();

            // ---- 皮肤 ----
            var skinList = armt["skin"];
            var skins = new List<SkinData>();
            if (skinList != null) for (int i = 0; i < skinList.Count; ++i)
            {
                var sk = skinList[i];
                var skinSlots = new List<SkinSlotData>();
                var slArr = sk["slot"];
                if (slArr != null) for (int j = 0; j < slArr.Count; ++j)
                {
                    var sl = slArr[j];
                    string slotName = sl["name"].AsString();
                    var dispArr = sl["display"];
                    var slotActions = sl["actions"];     // 槽位的 setup 动作（嵌套骨架的 gotoAndPlay 也会出现在这里）
                    var atts = new List<AttachmentData>();
                    if (dispArr != null) for (int d = 0; d < dispArr.Count; ++d)
                    {
                        var att = ParseDbAttachment(dispArr[d], slotName, slotNameToIndex, atlases, worldBind, bindposes, origToNew, slotActions);
                        if (att.HasValue) atts.Add(att.Value);
                    }
                    skinSlots.Add(new SkinSlotData { slotName = slotName, attachments = atts.ToArray() });
                }
                skins.Add(new SkinData { name = sk["name"].AsString(""), slots = skinSlots.ToArray() });
            }
            asset.skins = skins.ToArray();

            // 嵌套骨架自检：被引用的 armature 必须在同一份 JSON 里（否则要额外导入它的 .hao2d）
            WarnMissingNestedArmatures(asset.skins, root);

            // ---- 动画 ----
            var animList = armt["animation"];
            var anims = new List<AnimData>();
            if (animList != null) for (int i = 0; i < animList.Count; ++i)
                anims.Add(ParseDbAnimation(animList[i], frameRate, nameToNew, slotNameToIndex, bones, setupPos, setupRot, setupScale, sorted, origToNew, asset.skins, asset.slots));
            asset.animations = anims.ToArray();

            return asset;
        }

        // DB 颜色：乘数 aM/rM/gM/bM 取值为 0~100（百分比），偏移 aO/rO/gO/bO 取值为 -255~255
        static Color ParseDbColor(JNode c)
        {
            if (c == null || c.IsNull()) return Color.white;
            float aM = Mul(c, "aM"), rM = Mul(c, "rM"), gM = Mul(c, "gM"), bM = Mul(c, "bM");
            float a0 = Offset(c, "aO", "a0") / 255f, r0 = Offset(c, "rO", "r0") / 255f;
            float g0 = Offset(c, "gO", "g0") / 255f, b0 = Offset(c, "bO", "b0") / 255f;
            return new Color(Mathf.Clamp01(rM + r0), Mathf.Clamp01(gM + g0), Mathf.Clamp01(bM + b0), Mathf.Clamp01(aM + a0));
        }

        static float Mul(JNode c, string key) { return c[key].AsFloat(100f) * 0.01f; }

        // 偏移键在 DB 里写作 aO/rO/gO/bO（字母 O），旧数据有写成 a0/r0/… 的，两种都兼容
        static float Offset(JNode c, string key, string altKey)
        {
            var n = c[key];
            if (n == null || n.IsNull()) n = c[altKey];
            return (n == null || n.IsNull()) ? 0f : n.AsFloat();
        }

        static AttachmentData? ParseDbAttachment(JNode disp, string slotName, Dictionary<string, int> slotNameToIndex,
            DbAtlases atlases, float4x4[] worldBind, float4x4[] bindposes, int[] origToNew, JNode slotActions = null)
        {
            string type = disp["type"].AsString("image");
            string nm = disp["name"].AsString();

            // 这个附件挂在哪张图集上？找到就用**它那张**的 png 名与像素尺寸 —— UV 归一化与 textureName 都要用它。
            // 找不到归属时（boundingBox、或名字对不上）page = -1，回退第 0 页，与旧行为一致。
            atlases.TryFind(nm, out var st, out int page);
            string texName = atlases.ImageOf(page);
            float texW = atlases.WidthOf(page);
            float texH = atlases.HeightOf(page);

            var tr = disp["transform"];
            // y-down→y-up：pos.y 取反、旋转取反；位置按 PPU 缩放
            float2 pos = tr != null ? new float2(tr["x"].AsFloat(), -tr["y"].AsFloat()) * InvPpu : float2.zero;
            float rot = tr != null ? -tr["skX"].AsFloat() : 0f;
            float2 scl = tr != null ? new float2(tr["scX"].AsFloat(1f), tr["scY"].AsFloat(1f)) : new float2(1f, 1f);

            if (type == "mesh")
            {
                // 顶点为插槽局部 y-down，翻成 y-up（y 取反）；并按 PPU 缩放
                float2[] meshVerts = ToFloat2Array(disp["vertices"]);
                if (meshVerts != null) { var f = new float2[meshVerts.Length]; for (int i = 0; i < meshVerts.Length; ++i) f[i] = new float2(meshVerts[i].x, -meshVerts[i].y) * InvPpu; meshVerts = f; }
                // DB mesh uvs 是 SubTexture 区域相对坐标(0~1)；映射到图集并转 Unity 底层原点
                float2[] meshUvs = ToFloat2Array(disp["uvs"]);
                if (meshUvs != null && st != null)
                {
                    float rx = st["x"].AsFloat(), ry = st["y"].AsFloat(), rw = st["width"].AsFloat(), rh = st["height"].AsFloat();
                    var f = new float2[meshUvs.Length];
                    for (int i = 0; i < meshUvs.Length; ++i)
                    {
                        float u = meshUvs[i].x, v = meshUvs[i].y;
                        // 与官方 UnitySlot 一致：局部 v=0 → 区域顶(高 v)；u/v 都按 region 归一化并翻转 v
                        f[i] = new float2((rx + u * rw) / texW, 1f - (ry + v * rh) / texH);
                    }
                    meshUvs = f;
                }
                var att = new AttachmentData
                {
                    name = nm,
                    type = AttachmentType.Mesh,
                    position = pos,
                    rotation = rot,
                    scale = scl,
                    size = float2.zero,
                    color = Color.white,
                    textureName = texName,
                    uvs = meshUvs,
                    vertices = meshVerts,
                    triangles = ToIntArray(disp["triangles"]),
                    edges = ToIntArray(disp["edges"]),
                    hull = disp["hull"].AsInt(),
                };
                float4x4 slotMatrix = ParseSlotPose(disp["slotPose"]);
                att.weights = BakeWeights(disp["weights"], meshVerts, slotMatrix, worldBind, bindposes, origToNew);
                return att;
            }

            if (type == "boundingBox") return new AttachmentData { name = nm, type = AttachmentType.BoundingBox, textureName = texName };

            // 嵌套骨架：DB 的 armature display，name 就是被引用的 armature 名（同文件里的另一个 armature，
            // 转换后是同目录的另一个 .hao2d）。本身不产生几何，由渲染器生成子骨架实例。
            // 位置/旋转/缩放与 Region 同一套骨骼空间约定，直接复用上面的 transform 解析。
            if (type == "armature" || type == "Armature")
            {
                if (string.IsNullOrEmpty(nm))
                {
                    Debug.LogWarning("[Hao2D] 插槽「" + slotName + "」的 armature display 没有引用骨架名，已跳过。");
                    return null;
                }
                return new AttachmentData
                {
                    name = nm,
                    type = AttachmentType.Armature,
                    position = pos,
                    rotation = rot,
                    scale = scl,
                    color = Color.white,
                    subArmature = nm,                                                  // 按名字在同目录 .hao2d 里解析
                    subAnimation = FirstGotoAndPlay(slotActions, disp["actions"]),      // setup 动作（多数资源没有）
                    subPlayTimes = 0,                                                  // 0 = 无限循环
                    subOffset = 0f,
                    subSpeed = 1f,
                };
            }

            // image：region
            // 裁剪处理：DB 的 frameX/frameY 与 Spine atlas 的 offset 同号同值
            // （对照过同一份美术资源：DB frameX=-24/frameW=281 ↔ Spine offset=-24/orig=281）。
            //
            // ⚠ 裁剪偏移**不能并进 position**（旧实现写的就是 `pos += ...`）：
            //   position 属于**骨骼空间**，渲染时会被**骨骼**的旋转带着转；而裁剪偏移只该跟
            //   **附件自己**的旋转走。并进去的后果是零件被骨骼转偏 —— 实测 Rooster 的下嘴
            //   （beak_lower，骨骼旋转与附件旋转差了一大截）落点偏约 0.3 世界单位，直接画到了上嘴上方。
            //   正确做法：单独存进 contentOffset（附件局部轴），由 MeshBuilder.EmitRegion 叠加在局部角点上。
            //
            // 数值与 Bone2D TextureFrame.frameOffset 一致（内容中心 = frameOffset，尺寸 = 图集区域）：
            //     contentOffset.x = (width - frameWidth) * 0.5 - frameX
            //     contentOffset.y = (frameHeight - height) * 0.5 + frameY
            // 未裁剪时（frameX/Y == 0、frameWidth == width）偏移恒为 0、尺寸恒为 width/height —— 与旧行为逐字一致。
            float2 size = float2.zero;
            float2 contentOffset = float2.zero;
            float2[] uvs = null;
            if (st != null)
            {
                float rx = st["x"].AsFloat(), ry = st["y"].AsFloat();
                float rw = st["width"].AsFloat(), rh = st["height"].AsFloat();
                float fw = st["frameWidth"].AsFloat(rw);
                float fh = st["frameHeight"].AsFloat(rh);
                float fx = st["frameX"].AsFloat(0f);
                float fy = st["frameY"].AsFloat(0f);
                if (fw > 0f || fh > 0f || fx != 0f || fy != 0f)
                    contentOffset = new float2((rw - fw) * 0.5f - fx, (fh - rh) * 0.5f + fy) * InvPpu;
                size = new float2(rw, rh) * InvPpu;
                uvs = Hao2DConvertUtil.RegionUV(rx, ry, rw, rh, texW, texH);
            }
            return new AttachmentData
            {
                name = nm,
                type = AttachmentType.Region,
                position = pos,
                rotation = rot,
                scale = scl,
                size = size,
                contentOffset = contentOffset,
                color = Color.white,
                textureName = texName,
                uvs = uvs,
            };
        }

        /// <summary>
        /// 嵌套骨架自检：所有 armature display 引用的骨架名都应能在本 JSON 的 armature 列表里找到。
        /// 找不到说明子骨架来自别的文件 / 名字对不上 —— 运行期会静默不渲染，这里提前在转换阶段提示。
        /// </summary>
        static void WarnMissingNestedArmatures(SkinData[] skins, JNode root)
        {
            if (skins == null) return;
            var names = new HashSet<string>();
            var arms = root["armature"];
            if (arms != null) for (int i = 0; i < arms.Count; ++i)
                {
                    string n = arms[i]["name"].AsString();
                    if (!string.IsNullOrEmpty(n)) names.Add(n);
                }

            var warned = new HashSet<string>();
            for (int s = 0; s < skins.Length; ++s)
            {
                var skinSlots = skins[s].slots;
                if (skinSlots == null) continue;
                for (int j = 0; j < skinSlots.Length; ++j)
                {
                    var atts = skinSlots[j].attachments;
                    if (atts == null) continue;
                    for (int k = 0; k < atts.Length; ++k)
                    {
                        var a = atts[k];
                        if (a.type != AttachmentType.Armature || string.IsNullOrEmpty(a.subArmature)) continue;
                        if (names.Contains(a.subArmature) || !warned.Add(a.subArmature)) continue;
                        Debug.LogWarning("[Hao2D] 插槽「" + skinSlots[j].slotName + "」引用的嵌套骨架「" + a.subArmature +
                            "」不在本 JSON 内：请把该骨架的 .hao2d 一并转换到同目录，否则运行期不会渲染这个子骨架。");
                    }
                }
            }
        }

        /// <summary>
        /// 从 DB 的动作列表里取第一条 gotoAndPlay / gotoAndStop 的动画名（没有则空串）。
        /// 参数可变：调用方按优先级传入多个动作节点（槽位 setup 动作 → display 自身动作）。
        /// </summary>
        static string FirstGotoAndPlay(params JNode[] actionLists)
        {
            if (actionLists == null) return "";
            for (int l = 0; l < actionLists.Length; ++l)
            {
                var list = actionLists[l];
                if (list == null || list.arr == null) continue;
                for (int i = 0; i < list.Count; ++i)
                {
                    string p = list[i]["gotoAndPlay"].AsString();
                    if (string.IsNullOrEmpty(p)) p = list[i]["gotoAndStop"].AsString();
                    if (!string.IsNullOrEmpty(p)) return p;
                }
            }
            return "";
        }

        // 找到该插槽第一个 mesh 附件的顶点数，用于把 FFD 偏移烘焙成满顶点长度数组
        static int MeshVertexCountForSlot(SkinData[] skins, string slotName)
        {
            if (skins == null) return 0;
            for (int s = 0; s < skins.Length; ++s)
            {
                var sslots = skins[s].slots;
                if (sslots == null) continue;
                for (int j = 0; j < sslots.Length; ++j)
                {
                    if (sslots[j].slotName != slotName) continue;
                    var atts = sslots[j].attachments;
                    if (atts == null) continue;
                    for (int k = 0; k < atts.Length; ++k)
                        if (atts[k].type == AttachmentType.Mesh && atts[k].vertices != null && atts[k].vertices.Length > 0)
                            return atts[k].vertices.Length;
                }
            }
            return 0;
        }

        static float4x4 ParseSlotPose(JNode node)
        {
            if (node == null || node.IsNull() || node.arr == null || node.arr.Count < 6) return float4x4.identity;
            float a = (float)node[0].AsDouble(), b = (float)node[1].AsDouble(), c = (float)node[2].AsDouble(), d = (float)node[3].AsDouble();
            float tx = (float)node[4].AsDouble(), ty = (float)node[5].AsDouble();
            // y-down→y-up 反射：M'=R*M*R, R=diag(1,-1) → (a, -b, -c, d, tx, -ty)；平移再按 PPU 缩放
            return Hao2DConvertUtil.DbAffine(a, -b, -c, d, tx * InvPpu, -ty * InvPpu);
        }

        // DB mesh 顶点为插槽局部坐标；先用 slotPose 变换到世界，再 local = bindpose[newBone] * worldVertex；
        // weights=[count,(boneIdx,weight)...] 每顶点，boneIdx 为原始骨骼序号，须用 origToNew 重映射；取前 4 归一化。
        static VertexWeight[] BakeWeights(JNode weightsNode, float2[] verts, float4x4 slotMatrix, float4x4[] worldBind, float4x4[] bindposes, int[] origToNew)
        {
            if (verts == null || verts.Length == 0 || weightsNode == null) return null;
            var raw = weightsNode.arr;
            if (raw == null) return null;
            var result = new VertexWeight[verts.Length];
            int idx = 0;
            for (int v = 0; v < verts.Length; ++v)
            {
                float2 vWorld = Hao2DConvertUtil.MulPoint(slotMatrix, verts[v]);
                int count = (int)raw[idx++].AsDouble();
                var bs = new List<int>(); var ls = new List<float2>(); var ws = new List<float>();
                for (int k = 0; k < count; ++k)
                {
                    int boneIdx = (int)raw[idx++].AsDouble();
                    float w = (float)raw[idx++].AsDouble();
                    int nb = (origToNew != null && boneIdx >= 0 && boneIdx < origToNew.Length) ? origToNew[boneIdx] : boneIdx;
                    if (nb < 0 || nb >= bindposes.Length) continue;
                    float2 local = Hao2DConvertUtil.MulPoint(bindposes[nb], vWorld);
                    bs.Add(nb); ls.Add(local); ws.Add(w);
                }
                // 取权重最大的前 4，归一化
                SortTop4(bs, ls, ws);
                var vw = new VertexWeight();
                if (bs.Count > 0) { vw.b0 = bs[0]; vw.lx0 = ls[0].x; vw.ly0 = ls[0].y; vw.w0 = ws[0]; }
                if (bs.Count > 1) { vw.b1 = bs[1]; vw.lx1 = ls[1].x; vw.ly1 = ls[1].y; vw.w1 = ws[1]; }
                if (bs.Count > 2) { vw.b2 = bs[2]; vw.lx2 = ls[2].x; vw.ly2 = ls[2].y; vw.w2 = ws[2]; }
                if (bs.Count > 3) { vw.b3 = bs[3]; vw.lx3 = ls[3].x; vw.ly3 = ls[3].y; vw.w3 = ws[3]; }
                Normalize(ref vw);
                result[v] = vw;
            }
            return result;
        }

        static void SortTop4(List<int> bs, List<float2> ls, List<float> ws)
        {
            for (int i = 0; i < bs.Count; ++i)
            {
                int max = i;
                for (int j = i + 1; j < bs.Count; ++j) if (ws[j] > ws[max]) max = j;
                if (max != i)
                {
                    var tb = bs[i]; bs[i] = bs[max]; bs[max] = tb;
                    var tl = ls[i]; ls[i] = ls[max]; ls[max] = tl;
                    var tw = ws[i]; ws[i] = ws[max]; ws[max] = tw;
                }
            }
            while (bs.Count > 4) { bs.RemoveAt(bs.Count - 1); ls.RemoveAt(ls.Count - 1); ws.RemoveAt(ws.Count - 1); }
        }

        static void Normalize(ref VertexWeight vw)
        {
            float sum = vw.w0 + vw.w1 + vw.w2 + vw.w3;
            if (sum > 0f) { float inv = 1f / sum; vw.w0 *= inv; vw.w1 *= inv; vw.w2 *= inv; vw.w3 *= inv; }
        }

        static AnimData ParseDbAnimation(JNode anim, float frameRate,
            Dictionary<string, int> nameToNew, Dictionary<string, int> slotNameToIndex,
            BoneData[] bones, float2[] setupPos, float[] setupRot, float2[] setupScale,
            int[] sorted, int[] origToNew, SkinData[] skins, SlotData[] slots)
        {
            var ad = new AnimData
            {
                name = anim["name"].AsString("anim"),
                duration = anim["duration"].AsInt(1) / frameRate,
            };
            // DB 的 playTimes：0 = 无限循环。只有循环动画才需要"首尾闭合"（见 CloseLoop 注释）。
            bool looping = anim["playTimes"].AsInt(0) == 0;
            var boneAnims = new List<BoneAnim>();
            var boneArr = anim["bone"];
            if (boneArr != null) for (int i = 0; i < boneArr.Count; ++i)
            {
                var ba = boneArr[i];
                string bname = ba["name"].AsString();
                if (!nameToNew.TryGetValue(bname, out var ni)) continue;
                int oi = sorted[ni];
                float2 sp = oi >= 0 ? setupPos[oi] : float2.zero;
                float sr = oi >= 0 ? setupRot[oi] : 0f;
                float2 ss = oi >= 0 ? setupScale[oi] : new float2(1f, 1f);
                var tr = new List<Float2Keyframe>();
                var rt = new List<FloatKeyframe>();
                var sc = new List<Float2Keyframe>();

                var frames = ba["frame"];
                if (frames != null && frames.Count > 0)
                {
                    // 4.5~5.4：单一 frame 列表，每帧 transform{x,y,skX,scX,scY}（值 = 相对 setup 的增量）
                    float t = 0f;
                    for (int f = 0; f < frames.Count; ++f)
                    {
                        var fr = frames[f];
                        var ftr = fr["transform"];
                        // y-down→y-up：delta 的 y 取反、旋转取反；位置按 PPU 缩放
                        float2 dPos = ftr != null ? new float2(ftr["x"].AsFloat(), -ftr["y"].AsFloat()) * InvPpu : float2.zero;
                        float dRot = ftr != null ? -ftr["skX"].AsFloat() : 0f;
                        float2 dSc = ftr != null ? new float2(ftr["scX"].AsFloat(1f), ftr["scY"].AsFloat(1f)) : new float2(1f, 1f);
                        float time = t / frameRate;
                        var easing = FrameEasing(fr);
                        tr.Add(new Float2Keyframe { time = time, value = sp + dPos, easing = easing.easing, curve = easing.curve });
                        rt.Add(new FloatKeyframe { time = time, value = sr + dRot, easing = easing.easing, curve = easing.curve });
                        sc.Add(new Float2Keyframe { time = time, value = ss * dSc, easing = easing.easing, curve = easing.curve });
                        t += fr["duration"].AsFloat(1f);
                    }
                }
                else
                {
                    // 5.5：位移/旋转/缩放拆成三条独立时间轴（值同样是「相对 setup 的增量」）。
                    // 见 AddDbTranslateFrames / AddDbRotateFrames / AddDbScaleFrames。
                    AddDbTranslateFrames(ba["translateFrame"], tr, sp, frameRate);
                    AddDbRotateFrames(ba["rotateFrame"], rt, sr, frameRate);
                    AddDbScaleFrames(ba["scaleFrame"], sc, ss, frameRate);
                }

                if (tr.Count == 0 && rt.Count == 0 && sc.Count == 0) continue;
                if (looping)
                {
                    CloseLoop(tr, ad.duration);
                    CloseLoop(rt, ad.duration);
                    CloseLoop(sc, ad.duration);
                }
                boneAnims.Add(new BoneAnim { boneIndex = ni, translate = tr.ToArray(), rotate = rt.ToArray(), scale = sc.ToArray() });
            }
            ad.bones = boneAnims.ToArray();

            // FFD：官方语义 = 帧 offset（float 数组下标，起始顶点 = offset/2）、区间外补 0、值为偏移量。
            // 这里在转换期直接烘焙成「满顶点长度」的数组（vertexOffset 恒为 0），运行期无需再做基址换算，彻底避免错位。
            var deforms = new List<DeformAnim>();
            var ffd = anim["ffd"];
            if (ffd != null) for (int i = 0; i < ffd.Count; ++i)
            {
                var fd = ffd[i];
                string slotName = fd["slot"].AsString() ?? fd["name"].AsString();
                if (!slotNameToIndex.TryGetValue(slotName, out var si)) continue;
                int meshVerts = MeshVertexCountForSlot(skins, slotName);
                var frames = fd["frame"];
                var kfs = new List<DeformKeyframe>();
                float t = 0f;
                if (frames != null) for (int f = 0; f < frames.Count; ++f)
                {
                    var fr = frames[f];
                    var verts = fr["vertices"];
                    int rawOffset = fr["offset"].AsInt();
                    int baseVertex = rawOffset / 2;
                    float[] offsets;
                    if (meshVerts > 0)
                    {
                        offsets = new float[meshVerts * 2];
                        if (verts != null && verts.arr != null)
                        {
                            int n = verts.arr.Count;
                            int start = baseVertex * 2;
                            for (int k = 0; k < n; ++k)
                            {
                                int dst = start + k;
                                if (dst >= offsets.Length) break;
                                float val = (float)verts.arr[k].AsDouble() * InvPpu;
                                if ((k & 1) == 1) val = -val;   // y-down→y-up：y 分量取反
                                offsets[dst] = val;
                            }
                            // if (start + n != offsets.Length)
                            //     Debug.LogWarning("[Hao2D] FFD 覆盖与网格顶点数不一致：slot=" + slotName +
                            //         " offset=" + rawOffset + " count=" + n + " meshVerts=" + meshVerts);
                        }
                    }
                    else
                    {
                        var offs = new List<float>();
                        if (verts != null && verts.arr != null)
                            for (int k = 0; k < verts.arr.Count; ++k)
                            {
                                float val = (float)verts.arr[k].AsDouble() * InvPpu;
                                if ((k & 1) == 1) val = -val;
                                offs.Add(val);
                            }
                        offsets = offs.ToArray();
                    }
                    var easing = FrameEasing(fr);
                    kfs.Add(new DeformKeyframe { time = t / frameRate, offsets = offsets, vertexOffset = 0, easing = easing.easing, curve = easing.curve });
                    t += fr["duration"].AsFloat(1f);
                }
                if (looping) CloseLoop(kfs, ad.duration);
                deforms.Add(new DeformAnim { slotIndex = si, attachmentName = slotName, frames = kfs.ToArray() });
            }
            ad.deforms = deforms.ToArray();

            // ---- 插槽动画：displayIndex（附件切换，-1 = 隐藏）与颜色/透明度 ----
            // DB 的 slot 帧 color 是「乘数」（aM/rM/gM/bM 为 0~100），与插槽基础色相乘后写入时间轴；
            // 某帧没有 color 键时不写关键帧（由采样器在相邻关键帧之间插值）。
            var slotAnims = new List<SlotAnim>();
            var slotAnimNode = anim["slot"];
            if (slotAnimNode != null) for (int i = 0; i < slotAnimNode.Count; ++i)
            {
                var sa = slotAnimNode[i];
                string sname = sa["name"].AsString();
                if (string.IsNullOrEmpty(sname) || !slotNameToIndex.TryGetValue(sname, out var si)) continue;
                var frames = sa["frame"];
                if (frames == null || frames.Count == 0)
                {
                    // DB 5.5 把插槽时间轴拆成了 displayFrame / colorFrame，本转换器尚未支持
                    if (sa["displayFrame"] != null || sa["colorFrame"] != null)
                        Debug.LogWarning("[Hao2D] 暂不支持 DB 5.5 的插槽时间轴（displayFrame/colorFrame）：slot=" + sname +
                            "（该槽位的附件切换 / 颜色动画会被忽略）");
                    continue;
                }

                Color baseCol = (slots != null && si >= 0 && si < slots.Length) ? slots[si].color : Color.white;
                int baseDisp = (slots != null && si >= 0 && si < slots.Length) ? slots[si].defaultDisplayIndex : 0;
                var cols = new List<ColorKeyframe>();
                var disps = new List<IntKeyframe>();
                var subs = new List<SubArmatureKeyframe>();
                float t = 0f;
                for (int f = 0; f < frames.Count; ++f)
                {
                    var fr = frames[f];
                    float time = t / frameRate;

                    var cnode = fr["color"];
                    if (cnode != null && !cnode.IsNull())
                    {
                        var e = FrameEasing(fr);
                        cols.Add(new ColorKeyframe { time = time, value = baseCol * ParseDbColor(cnode), easing = e.easing, curve = e.curve });
                    }

                    // DB 语义：帧里**省略 displayIndex = 「显示默认附件（下标 0）」**，既不是"跳过这一帧"，
                    // 也不是"沿用上一帧"。旧写法只在显式写了 displayIndex 时才加关键帧，于是省略段在运行期
                    // 会被当成"第一个关键帧的值"：
                    //   Ubbie 的 turn face 里 hand_l1 前 26 帧省略（应显示）、后 33 帧显式 -1（隐藏），
                    //   结果 disps[0] 变成 -1 → 整段被隐藏，表现为"播放时右边手臂缺失"。
                    // 所以这里每帧都写关键帧，省略时取 0（显示默认附件）。
                    var dnode = fr["displayIndex"];
                    disps.Add(new IntKeyframe
                    {
                        time = time,
                        value = (dnode != null && !dnode.IsNull()) ? dnode.AsInt(0) : 0,
                        easing = Easing.Stepped,
                    });

                    // 嵌套骨架：DB 的骨架嵌套靠槽位动作帧驱动子骨架 —— frame.actions = [{gotoAndPlay:"walk"}]
                    // 表示「此刻让这个槽位里挂的子骨架播 walk」。转成「子骨架」通道的阶跃关键帧。
                    var acts = fr["actions"];
                    if (acts != null && acts.arr != null)
                        for (int a = 0; a < acts.Count; ++a)
                        {
                            string p = acts[a]["gotoAndPlay"].AsString();
                            if (string.IsNullOrEmpty(p)) p = acts[a]["gotoAndStop"].AsString();
                            if (string.IsNullOrEmpty(p)) continue;
                            subs.Add(new SubArmatureKeyframe
                            {
                                time = time,
                                animation = p,
                                playTimes = 0,     // 跟随父骨架无限循环
                                offset = 0f,
                                speed = 1f,
                            });
                        }

                    t += fr["duration"].AsFloat(1f);
                }
                // 首个关键帧晚于 0 时补一个起点值，保证 0 时刻起采样正确
                if (cols.Count > 0 && cols[0].time > 0f) cols.Insert(0, new ColorKeyframe { time = 0f, value = baseCol, easing = Easing.Stepped });
                if (disps.Count > 0 && disps[0].time > 0f) disps.Insert(0, new IntKeyframe { time = 0f, value = baseDisp, easing = Easing.Stepped });

                // DB 的 slot 帧几乎每帧都带 color:{}（= 基础色、无变化）、displayIndex（多与基础值相同）。
                // 整条轨道都是「无变化」时直接丢掉：大型骨架能省掉上万条冗余关键帧（内存 + 读取/采样开销）。
                bool colorChanged = false;
                for (int k = 0; k < cols.Count && !colorChanged; ++k)
                {
                    var v = cols[k].value;
                    colorChanged = Mathf.Abs(v.r - baseCol.r) > 1e-4f || Mathf.Abs(v.g - baseCol.g) > 1e-4f ||
                                   Mathf.Abs(v.b - baseCol.b) > 1e-4f || Mathf.Abs(v.a - baseCol.a) > 1e-4f;
                }
                if (!colorChanged) cols.Clear();

                bool dispChanged = false;
                for (int k = 0; k < disps.Count && !dispChanged; ++k) dispChanged = disps[k].value != baseDisp;
                if (!dispChanged) disps.Clear();

                if (cols.Count > 0 || disps.Count > 0 || subs.Count > 0)
                    slotAnims.Add(new SlotAnim
                    {
                        slotIndex = si,
                        color = cols.ToArray(),
                        displayIndex = disps.ToArray(),
                        subArmature = subs.ToArray(),
                    });
            }
            ad.slots = slotAnims.ToArray();
            if (ad.bones.Length == 0 && ad.deforms.Length == 0 && ad.slots.Length == 0 &&
                ad.drawOrder.Length == 0 && ad.events.Length == 0)
                Debug.LogWarning("[Hao2D] 动画「" + ad.name + "」没有解析出任何轨道（可能是未支持的 JSON 格式），播放时会一直停留在绑定姿势。");
            // 展开规则与 Spine drawOrder 一致（见 Hao2DConvertUtil.ExpandDrawOrder）：
            // 目标位次 = 原下标 + 偏移，未提及的槽位按原顺序补空位。
            var drawOrders = new List<DrawOrderKeyframe>();
            var zOrderNode = anim["zOrder"];
            var zFrames = zOrderNode == null ? null : (zOrderNode.arr != null ? zOrderNode : zOrderNode["frame"]);
            if (zFrames != null && zFrames.Count > 0)
            {
                int slotCount = slots != null ? slots.Length : 0;
                float t = 0f;
                for (int f = 0; f < zFrames.Count; ++f)
                {
                    var fr = zFrames[f];
                    var pairs = fr["zOrder"];
                    var indices = new List<int>();
                    var offsets = new List<int>();
                    if (pairs != null && pairs.arr != null)
                        for (int k = 0; k + 1 < pairs.Count; k += 2)
                        {
                            indices.Add(pairs[k].AsInt());
                            offsets.Add(pairs[k + 1].AsInt());
                        }
                    drawOrders.Add(new DrawOrderKeyframe { time = t / frameRate, order = Hao2DConvertUtil.ExpandDrawOrder(indices, offsets, slotCount) });
                    t += fr["duration"].AsFloat(1f);
                }
            }
            ad.drawOrder = drawOrders.ToArray();

            // 事件：DB 把事件挂在「动画级动作帧」frame 上（每帧 duration 以帧计，逐帧累积成时间）。
            // 帧内 event = 事件名，action = 动作/音效名（放到 stringParam）。
            var events = new List<EventKeyframe>();
            var actionFrames = anim["frame"];
            if (actionFrames != null && actionFrames.Count > 0)
            {
                float et = 0f;
                for (int f = 0; f < actionFrames.Count; ++f)
                {
                    var fr = actionFrames[f];
                    string evName = fr["event"].AsString();
                    string actName = fr["action"].AsString();
                    if (!string.IsNullOrEmpty(evName) || !string.IsNullOrEmpty(actName))
                    {
                        events.Add(new EventKeyframe { time = et, name = evName, stringParam = actName });
                        if (et > ad.duration) ad.duration = et;   // 事件晚于声明时长时补足
                    }
                    et += fr["duration"].AsFloat(1f) / frameRate;
                }
            }
            ad.events = events.ToArray();

            ad.iks = System.Array.Empty<IkAnim>();
            return ad;
        }

        // 与官方 _ParseTweenFrame 对齐：有 curve → Curve；tweenEasing 缺省/null → None(阶跃)；
        // tweenEasing == 0 → Line(线性)；其余（QuadIn/Out/InOut 等）本运行时按线性近似。
        // ---- DB 5.5 的拆分骨骼时间轴（translateFrame / rotateFrame / scaleFrame） ----
        // 与 5.0~5.4 的 transform 同语义：值都是「相对 setup 的增量」，省缺的分量视为不变。
        static void AddDbTranslateFrames(JNode frames, List<Float2Keyframe> dst, float2 setup, float frameRate)
        {
            if (frames == null) return;
            float t = 0f;
            for (int f = 0; f < frames.Count; ++f)
            {
                var fr = frames[f];
                var e = FrameEasing(fr);
                // y-down→y-up：y 取反；位置再按 PPU 缩放
                float2 d = new float2(fr["x"].AsFloat(), -fr["y"].AsFloat()) * InvPpu;
                dst.Add(new Float2Keyframe { time = t / frameRate, value = setup + d, easing = e.easing, curve = e.curve });
                t += fr["duration"].AsFloat(1f);
            }
        }

        static void AddDbRotateFrames(JNode frames, List<FloatKeyframe> dst, float setup, float frameRate)
        {
            if (frames == null) return;
            float t = 0f;
            for (int f = 0; f < frames.Count; ++f)
            {
                var fr = frames[f];
                var e = FrameEasing(fr);
                dst.Add(new FloatKeyframe { time = t / frameRate, value = setup - fr["rotate"].AsFloat(), easing = e.easing, curve = e.curve });
                t += fr["duration"].AsFloat(1f);
            }
        }

        static void AddDbScaleFrames(JNode frames, List<Float2Keyframe> dst, float2 setup, float frameRate)
        {
            if (frames == null) return;
            float t = 0f;
            for (int f = 0; f < frames.Count; ++f)
            {
                var fr = frames[f];
                var e = FrameEasing(fr);
                dst.Add(new Float2Keyframe { time = t / frameRate, value = setup * new float2(fr["x"].AsFloat(1f), fr["y"].AsFloat(1f)), easing = e.easing, curve = e.curve });
                t += fr["duration"].AsFloat(1f);
            }
        }

        // ---- 循环闭合（首尾衔接） ----
        // DB 数据经常「末帧值 ≠ 首帧值」（美术没做闭合），循环播放时在「末帧 → 回绕到首帧」的瞬间会跳变一次
        //（用户反馈的 Ubbie walk 披风抖动；DB 官方同样会跳，只是不容易察觉）。
        // 做法：在 t = duration 处补一个「等于首帧值」的关键帧，让末帧到回绕点之间线性过渡过去 —— 回绕即连续。
        // 只对无限循环的动画（playTimes == 0）调用；非循环动画的末帧就是最终姿势，不能改。
        // 末帧已在 duration 处、或本来就已闭合时跳过（省体积）。
        static void CloseLoop(List<Float2Keyframe> kf, float dur)
        {
            if (kf == null || kf.Count == 0) return;
            var last = kf[kf.Count - 1];
            var first = kf[0];
            if (last.time >= dur - 1e-6f) return;
            float dx = last.value.x - first.value.x, dy = last.value.y - first.value.y;
            if (dx * dx + dy * dy < 1e-10f) return;               // 已闭合
            kf.Add(new Float2Keyframe { time = dur, value = first.value, easing = Easing.Linear });
        }

        static void CloseLoop(List<FloatKeyframe> kf, float dur)
        {
            if (kf == null || kf.Count == 0) return;
            var last = kf[kf.Count - 1];
            var first = kf[0];
            if (last.time >= dur - 1e-6f) return;
            // 角度按最短弧比较：末帧 350° 与首帧 -10° 其实是同一个朝向（已闭合）
            if (Mathf.Abs(Mathf.DeltaAngle(last.value, first.value)) < 0.05f) return;
            kf.Add(new FloatKeyframe { time = dur, value = first.value, easing = Easing.Linear });
        }

        static void CloseLoop(List<DeformKeyframe> kf, float dur)
        {
            if (kf == null || kf.Count == 0) return;
            var last = kf[kf.Count - 1];
            var first = kf[0];
            if (last.time >= dur - 1e-6f) return;
            if (SameOffsets(last.offsets, first.offsets)) return;   // 已闭合
            // offsets 是数组、运行期只读 → 直接共享首帧的引用，不复制
            kf.Add(new DeformKeyframe { time = dur, offsets = first.offsets, vertexOffset = 0, easing = Easing.Linear });
        }

        static bool SameOffsets(float[] a, float[] b)
        {
            if (ReferenceEquals(a, b)) return true;
            if (a == null || b == null || a.Length != b.Length) return false;
            for (int i = 0; i < a.Length; ++i)
                if (Mathf.Abs(a[i] - b[i]) > 1e-5f) return false;
            return true;
        }

        /// <summary>
        /// 检测 DB 数据里的**两轴 skew**（<c>skY − skX</c>）并警告 —— 只报警，不改数据、不动格式。
        ///
        /// 背景：DB 的骨骼与附件都带 skX / skY 两个轴，而 Hao2D 只把 skX 当旋转：
        /// 附件侧 <c>AttachmentData</c> 根本没有 shear 字段（旋转由 TRS 表达）；
        /// 骨骼侧 <c>BoneData.localShear</c> 虽然有字段（Spine 侧在用），但本转换器不填。
        /// 也就是说**两轴之差会被丢掉**。
        ///
        /// 实测工程里全部 DB 资源（355 根骨骼 + 401 个附件）的 |skY − skX| ≤ 0.0002°（DB Pro 导出时两者恒等），
        /// 所以当前"丢掉 skY"是**精确正确**的、不需要改数据结构；但若有美术用了斜切，
        /// 这些零件会按 skX 旋转 → 看起来歪掉。与其让人去排查"零件为什么歪了"，
        /// 不如在这里把问题显式暴露出来。（扩展方式：骨骼填 localShear、附件加 shear 字段。）
        /// </summary>
        static void WarnAboutSkew(JNode armt)
        {
            int boneHit = 0, attHit = 0;
            float boneMax = 0f, attMax = 0f;
            string boneWorst = null, attWorst = null;

            var boneList = armt["bone"];
            if (boneList != null) for (int i = 0; i < boneList.Count; ++i)
            {
                var tr = boneList[i]["transform"];
                if (tr == null) continue;
                float skx = tr["skX"].AsFloat(0f);
                float skew = Mathf.Abs(tr["skY"].AsFloat(skx) - skx);   // 缺 skY 时视为与 skX 相同（= 无斜切）
                if (skew <= SkewWarnThreshold) continue;
                ++boneHit;
                if (skew > boneMax) { boneMax = skew; boneWorst = boneList[i]["name"].AsString("?"); }
            }

            var skins = armt["skin"];
            if (skins != null) for (int i = 0; i < skins.Count; ++i)
            {
                var slots = skins[i]["slot"];
                if (slots == null) continue;
                for (int j = 0; j < slots.Count; ++j)
                {
                    var dispArr = slots[j]["display"];
                    if (dispArr == null) continue;
                    for (int d = 0; d < dispArr.Count; ++d)
                    {
                        var tr = dispArr[d]["transform"];
                        if (tr == null) continue;
                        float skx = tr["skX"].AsFloat(0f);
                        float skew = Mathf.Abs(tr["skY"].AsFloat(skx) - skx);
                        if (skew <= SkewWarnThreshold) continue;
                        ++attHit;
                        if (skew > attMax) { attMax = skew; attWorst = dispArr[d]["name"].AsString("?"); }
                    }
                }
            }

            if (boneHit > 0)
                Debug.LogWarning("[Hao2D] 骨骼带两轴 skew：" + boneHit + " 根（最大 " + boneMax.ToString("F3") +
                    "°，例如 \"" + boneWorst + "\"）。转换器只取 skX 当旋转、忽略 skY（等价于 shear = skY − skX = 0），" +
                    "这些骨骼少了斜切，会有形变偏差。");
            if (attHit > 0)
                Debug.LogWarning("[Hao2D] 附件带两轴 skew：" + attHit + " 个（最大 " + attMax.ToString("F3") +
                    "°，例如 \"" + attWorst + "\"）。AttachmentData 没有 shear 字段，这些零件会按 skX 旋转 → 看起来会歪。" +
                    "需要支持的话得给 AttachmentData 加 shear 并让渲染端改用完整 2×2 矩阵（见 WarnAboutSkew 注释）。");
        }

        static (Easing easing, float[] curve) FrameEasing(JNode fr)
        {
            var curve = ToFloatArray(fr["curve"]);
            if (curve != null && curve.Length >= 4) return (Easing.Bezier, curve);
            // DB 的 tweenEasing：**缺省 / null = 线性补间**（DB 导出时"线性"通常直接省略该字段，
            // 首帧 / 末帧 / 单帧轨道尤其常见为 null），数字 = 缓动类型（这里统一按线性处理，保持既有行为）。
            // 旧写法把 null 当成 Stepped 是反的：会让动画每一段都瞬间跳变，最明显的表现就是
            // 循环动画在「末帧 ↔ 首帧」处抖动一次（Ubbie 的 walk 披风 pifeng）。
            // 注：displayIndex 这类"阶跃量"在各自的解析处已强制 Easing.Stepped，不依赖这里。
            return (Easing.Linear, null);
        }

        static float2[] ToFloat2Array(JNode node)
        {
            if (node == null || node.arr == null) return null;
            var a = node.arr;
            int n = a.Count / 2;
            var r = new float2[n];
            for (int i = 0; i < n; ++i) r[i] = new float2((float)a[i * 2].AsDouble(), (float)a[i * 2 + 1].AsDouble());
            return r;
        }

        static int[] ToIntArray(JNode node)
        {
            if (node == null || node.arr == null) return null;
            var a = node.arr;
            var r = new int[a.Count];
            for (int i = 0; i < a.Count; ++i) r[i] = (int)a[i].AsDouble();
            return r;
        }

        static float[] ToFloatArray(JNode node)
        {
            if (node == null || node.arr == null) return null;
            var a = node.arr;
            var r = new float[a.Count];
            for (int i = 0; i < a.Count; ++i) r[i] = (float)a[i].AsDouble();
            return r;
        }
    }
}
