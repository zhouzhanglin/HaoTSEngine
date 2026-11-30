using System.Collections.Generic;
using System.Globalization;
using System.IO;
using Unity.Mathematics;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// Spine 骨骼数据 JSON + 图集文本 → Hao2DAsset。
    /// 按 Spine 3.x 导出结构直接解析。动画时长已是秒；位置量按 PPU(100) 换算成世界单位。
    /// Spine 的骨骼时间线在 JSON 里是「相对 setup 的增量」，这里烘焙成绝对值（运行期是替换式采样）。
    /// 加权网格的每骨骼局部坐标由 weights 直接给出（已含 bindpose），运行期无需 bindpose。
    /// </summary>
    public static class SpineConverter
    {
        static bool _warnedWeightedDeform;

        // Spine 坐标单位同样是像素。与 DragonBones 保持一致：所有「位置量」统一除以 PPU 存成世界单位
        // （旧版 Bone2D 的 unit = 0.01f 就是这个约定），UGUI 下再用 uiScale = 100 乘回像素。
        // 旋转 / 缩放 / 剪切是相对量，不参与换算。
        const float Ppu = 100f;
        const float InvPpu = 1f / Ppu;

        /// <summary>displayIndex 的「隐藏」约定：&lt; 0 时运行期不绘制该插槽。</summary>
        const int HiddenDisplayIndex = -1;
        struct AtlasPage { public string pngName; public float texW, texH; public List<AtlasRegion> regions; }
        // x/y = 该区域在图集里的左上角像素；w/h = 图集里实际存储的尺寸（被裁剪后）；
        // origW/origH = 未裁剪的原始尺寸（atlas 的 orig，缺省 0 = 未写，按 w/h 处理）；
        // offX/offY = 裁剪偏移（atlas 的 offset，缺省 0 = 未裁剪）。后三者用于把「被裁剪的区域」摆回附件矩形。
        // degrees = 图集打包时的旋转角（0/90/180/270，Spine 4.3 会输出 180/270）；
        // rotate = degrees 是 90/270（宽高交换，图片横躺存储），供需要判断方向的场合用。
        struct AtlasRegion { public string name; public int page; public float x, y, w, h; public bool rotate; public int degrees; public float origW, origH, offX, offY; }

        /// <summary>
        /// 加权网格 / 加权遮罩的 deform 折叠信息。
        ///
        /// Spine 的 deform 数组逐**影响点**排布（每根影响一份骨内偏移，长度 = 影响点数 × 2），
        /// 而运行期每个顶点只存一份显示空间位移。要支持加权 FFD，必须先把
        /// 「逐影响点骨内偏移」折叠成「逐顶点显示空间偏移」——算法与编辑器
        /// `importers/spineAnims.collapseInfluenceOffsets` 完全一致：
        ///     D = Σ w_k · W_k_setup · d_k
        /// （W_k_setup = 该骨骼 setup 世界矩阵的线性部分，运行期再按 bindpose 变回骨内）。
        /// </summary>
        sealed class WeightedDeformBase
        {
            public int vertexCount;
            public int influenceCount;      // Σ counts：deform 数组里的「影响点数」
            public int[] counts;            // 每顶点原始影响数
            public int[] slots;             // 每顶点 4 个运行时槽 → 原始影响下标（-1 = 无）
            public VertexWeight[] weights;  // 与附件里烘焙的权重逐项一致
        }

        /// <param name="bakeSampleFps">采样烘焙帧率（仅影响 Spine 的动画烘焙：越高越平滑、.hao2d 越大）。
        /// 30fps ≈ 60fps 的一半体积；关键帧简化（Simplify）会自动压掉冗余帧。</param>
        public static Hao2DAsset Convert(string skeletonJsonText, string atlasText, string folderPath, float bakeSampleFps = 30f)
        {
            JNode root = JNode.Parse(skeletonJsonText);

            var asset = ScriptableObject.CreateInstance<Hao2DAsset>();
            asset.dataType = AnimType.Spine;      // 运行期据此分流 Spine 专属算法（详见 Hao2DAsset.dataType 注释）
            // fps 只是 dopesheet 的帧率（Spine 的动画时间单位是秒，不参与任何换算，运行期也不读取），
            // 官方规范说省略时按 30 处理。
            asset.frameRate = root["skeleton"] != null ? root["skeleton"]["fps"].AsFloat(30f) : 30f;
            asset.armatureName = root["skeleton"] != null ? root["skeleton"]["name"].AsString("spine") : "spine";

            // ---- 图集 ----
            var pages = ParseAtlas(atlasText, folderPath);
            asset.textureNames = new string[pages.Count];
            for (int i = 0; i < pages.Count; ++i) asset.textureNames[i] = pages[i].pngName;
            var regionByName = new Dictionary<string, AtlasRegion>();
            foreach (var p in pages) foreach (var r in p.regions) if (!regionByName.ContainsKey(r.name)) regionByName[r.name] = r;

            // ---- 骨骼 ----
            var boneList = root["bones"];
            int boneCount = boneList != null ? boneList.Count : 0;
            var origName = new string[boneCount];
            var parentOrig = new int[boneCount];
            var setupPos = new float2[boneCount];
            var setupRot = new float[boneCount];
            var setupScale = new float2[boneCount];
            var setupShear = new float2[boneCount];
            var inheritRot = new bool[boneCount];
            var inheritScale = new bool[boneCount];
            var length = new float[boneCount];
            for (int i = 0; i < boneCount; ++i)
            {
                var b = boneList[i];
                origName[i] = b["name"].AsString("bone" + i);
                string pn = b["parent"].AsString();
                int pi = -1;
                if (!string.IsNullOrEmpty(pn)) for (int j = 0; j < i; ++j) if (origName[j] == pn) { pi = j; break; }
                parentOrig[i] = pi;
                setupPos[i] = new float2(b["x"].AsFloat(), b["y"].AsFloat()) * InvPpu;
                setupRot[i] = b["rotation"].AsFloat();
                setupScale[i] = new float2(b["scaleX"].AsFloat(1f), b["scaleY"].AsFloat(1f));
                setupShear[i] = new float2(b["shearX"].AsFloat(), b["shearY"].AsFloat());   // setup 也可能带 shear（不再是恒 0）
                // 兼容三种写法：
                //   3.3/3.4：inheritRotation / inheritScale 两个 bool；
                //   3.8    ：inherit 枚举；
                //   4.x    ：改名成 transform（枚举值同上）。
                // 枚举值大小写也要兼容（4.x "OnlyTranslation" / 3.8 "onlyTranslation"），否则会静默取默认 true。
                string inh = b["transform"].AsString(null);                          // 4.x
                if (string.IsNullOrEmpty(inh)) inh = b["inherit"].AsString(null);    // 3.8
                if (!string.IsNullOrEmpty(inh))
                {
                    string iv = inh.ToLowerInvariant();
                    inheritRot[i] = iv != "onlytranslation" && iv != "norotationorreflection";
                    inheritScale[i] = iv != "onlytranslation" && iv != "noscale" && iv != "noscaleorreflection";
                }
                else
                {
                    inheritRot[i] = b["inheritRotation"].AsBool(true);
                    inheritScale[i] = b["inheritScale"].AsBool(true);
                }
                length[i] = b["length"].AsFloat() * InvPpu;
            }
            var origToNew = new int[boneCount];
            var sorted = Hao2DConvertUtil.TopoSort(parentOrig, origToNew);
            var bones = new BoneData[boneCount];
            for (int ni = 0; ni < boneCount; ++ni)
            {
                int oi = sorted[ni];
                int pNew = parentOrig[oi] >= 0 ? origToNew[parentOrig[oi]] : -1;
                bones[ni] = new BoneData
                {
                    name = origName[oi],
                    parentIndex = pNew,
                    localPosition = setupPos[oi],
                    rotation = setupRot[oi],
                    localScale = setupScale[oi],
                    localShear = setupShear[oi],
                    inheritRotation = inheritRot[oi],
                    inheritScale = inheritScale[oi],
                    length = length[oi],
                };
            }
            asset.bones = bones;
            var nameToNew = new Dictionary<string, int>();
            for (int i = 0; i < boneCount; ++i) nameToNew[bones[i].name] = i;

            // bindpose（供调试画骨架；运行期网格用预烘焙局部坐标，不依赖）
            var wpos = new float2[boneCount]; var wrot = new float[boneCount]; var wsc = new float2[boneCount]; var wsh = new float2[boneCount];
            for (int ni = 0; ni < boneCount; ++ni) { int oi = sorted[ni]; wpos[ni] = setupPos[oi]; wrot[ni] = setupRot[oi]; wsc[ni] = setupScale[oi]; wsh[ni] = setupShear[oi]; }
            // 父级非均匀缩放 / setup shear 的组合方式与 TRS 版不同 → 必须用矩阵式 FK，
            // 否则烘焙出的 bindpose 会与运行期骨架对不上
            var worldBind = Hao2DConvertUtil.ComputeWorldMatrices(bones, wpos, wrot, wsc, true, wsh);
            var bindposes = new float4x4[boneCount];
            for (int i = 0; i < boneCount; ++i) bindposes[i] = Hao2DConvertUtil.Invert(worldBind[i]);
            asset.bindposes = bindposes;

            // ---- 插槽 ----
            var slotList = root["slots"];
            int slotCount = slotList != null ? slotList.Count : 0;
            var slots = new SlotData[slotCount];
            var slotNameToIndex = new Dictionary<string, int>();
            for (int i = 0; i < slotCount; ++i)
            {
                var s = slotList[i];
                string nm = s["name"].AsString("slot" + i);
                string bn = s["bone"].AsString();
                int bi = nameToNew.TryGetValue(bn, out var v) ? v : -1;
                slots[i] = new SlotData
                {
                    name = nm,
                    boneIndex = bi,
                    color = ParseHex(s["color"].AsString("FFFFFFFF")),
                    blendMode = Hao2DConvertUtil.ToBlend(s["blend"].AsString("normal")),
                    // -1 = 隐藏。Spine 里大量槽位 setup 时不挂附件（attachment 字段为空），
                    // 附件只挂在皮肤里供动画按需切换显示（特效 / 悬浮板 / 准星 / 尘土 / 传送门 等）。
                    // 这里必须以"隐藏"为默认；否则这些部件一开播就全冒出来
                    //（spineboy-pro 有 20+ 个这样的槽位）。下面「设 defaultDisplayIndex」段会按
                    // slot.attachment 解析出真正要显示的附件下标。
                    defaultDisplayIndex = -1,
                    defaultZOrder = i,
                    z = 0,
                    setupAttachment = s["attachment"].AsString(),   // setup 里该槽位显示的附件名（运行期按它解析默认附件）
                };
                slotNameToIndex[nm] = i;
            }
            asset.slots = slots;

            // ---- IK ----
            var ikList = root["ik"];
            var iks = new List<IkData>();
            if (ikList != null) for (int i = 0; i < ikList.Count; ++i)
                {
                    var k = ikList[i];
                    var bns = k["bones"];
                    var bl = new List<int>();
                    if (bns != null) for (int j = 0; j < bns.Count; ++j)
                            if (nameToNew.TryGetValue(bns[j].AsString(), out var bv)) bl.Add(bv);
                    int tgt = nameToNew.TryGetValue(k["target"].AsString(), out var tv) ? tv : -1;
                    iks.Add(new IkData
                    {
                        name = k["name"].AsString("ik" + i),
                        boneIndices = bl.ToArray(),
                        targetBoneIndex = tgt,
                        mix = k["mix"].AsFloat(1f),
                        bendSign = (sbyte)(k["bendPositive"].AsBool(true) ? -1 : 1),
                        useBoneLength = false,
                    });
                }
            asset.iks = iks.ToArray();

            // ---- 皮肤 ----
            var attVertexCount = new Dictionary<string, int>();   // mesh 附件名 -> 顶点数（来自 uvs）
            var attWeighted = new HashSet<string>();              // 加权网格附件名
            // 「皮肤 \0 插槽 \0 附件」→ 图集区域 / 网格的**区域相对** UV（linkedmesh 重算 UV 时要用）
            var attRegions = new Dictionary<string, AtlasRegion>();
            var relMeshUvs = new Dictionary<string, float2[]>();
            // 「插槽 \0 附件」→ deform 折叠信息（加权网格 / 加权遮罩的逐影响点 → 逐顶点换算）
            var weightedDeformBase = new Dictionary<string, WeightedDeformBase>();
            var skinsNode = root["skins"];
            var skins = new List<SkinData>();
            // 皮肤数据有两种导出格式，先统一成 (皮肤名, 插槽节点) 列表再走同一套解析：
            //   3.3 / 3.4：{ "default": { 插槽: { 附件: {...} } } }            —— 对象，键是皮肤名
            //   3.8+     ：[ { "name": "default", "attachments": { … } } ]   —— 数组，元素里带 name
            // 只认前者的写法会让 3.8+ 的资源一个附件都读不到，表现为角色**完全不显示**。
            var skinSources = new List<KeyValuePair<string, JNode>>();
            if (skinsNode != null)
            {
                if (skinsNode.obj != null)
                {
                    foreach (var kv in skinsNode.obj) skinSources.Add(new KeyValuePair<string, JNode>(kv.Key, kv.Value));
                }
                else if (skinsNode.arr != null)
                {
                    for (int i = 0; i < skinsNode.Count; ++i)
                        skinSources.Add(new KeyValuePair<string, JNode>(
                            skinsNode[i]["name"].AsString("skin" + i), skinsNode[i]["attachments"]));
                }
            }
            foreach (var skinSrc in skinSources)
            {
                string skinName = skinSrc.Key;
                var skinSlots = new List<SkinSlotData>();
                if (skinSrc.Value != null && skinSrc.Value.obj != null)
                {
                    foreach (var slotKv in skinSrc.Value.obj)
                    {
                        string slotName = slotKv.Key;
                        var atts = new List<AttachmentData>();
                        if (slotKv.Value.obj != null)
                        {
                            foreach (var attKv in slotKv.Value.obj)
                            {
                                var a = ParseSpineAttachment(attKv.Key, skinName, attKv.Value, regionByName, pages, slotName, slotNameToIndex, slots, origToNew, relMeshUvs, out var attRegion);
                                atts.Add(a);
                                if (!string.IsNullOrEmpty(attRegion.name))
                                    attRegions[SkinKey(skinName, slotName, attKv.Key)] = attRegion;
                                var an = attKv.Value;
                                int vc = (an["uvs"] != null && an["uvs"].arr != null) ? an["uvs"].arr.Count / 2 : 0;
                                // 遮罩没有 uvs，顶点数在 vertexCount / vertices 里
                                if (vc <= 0 && a.type == AttachmentType.Clipping)
                                {
                                    vc = an["vertexCount"].AsInt();
                                    if (vc <= 0 && an["vertices"] != null && an["vertices"].arr != null)
                                        vc = an["vertices"].arr.Count / 2;
                                }
                                if (vc > 0)
                                {
                                    attVertexCount[attKv.Key] = vc;
                                    if (IsWeightedMesh(an, vc, out var weightNode))
                                    {
                                        attWeighted.Add(attKv.Key);
                                        var wb = BuildWeightedDeformBase(weightNode, vc, origToNew);
                                        if (wb != null) weightedDeformBase[slotName + "\0" + attKv.Key] = wb;
                                    }
                                }
                            }
                        }
                        skinSlots.Add(new SkinSlotData { slotName = slotName, attachments = atts.ToArray() });
                    }
                }
                skins.Add(new SkinData { name = skinName, slots = skinSlots.ToArray() });
            }
            // linkedmesh 的 UV 要按「自己那块图集区域」重算（源网格只提供形状），见 RemapLinkedMeshUvs
            RemapLinkedMeshUvs(skins, attRegions, relMeshUvs, pages);
            // 设 defaultDisplayIndex = slot.attachment 在 default 皮肤该 slot 里的下标
            if (root["slots"] != null)
            {
                for (int si = 0; si < slotCount; ++si)
                {
                    string attName = slots[si].setupAttachment;
                    // 空 = setup 不挂附件 → 保持 -1（隐藏）。附件仍留在皮肤里，动画可随时切出来。
                    if (string.IsNullOrEmpty(attName)) continue;
                    foreach (var sk in skins) if (sk.name == "default")
                        {
                            foreach (var ssl in sk.slots) if (ssl.slotName == slots[si].name)
                                {
                                    for (int a = 0; a < ssl.attachments.Length; ++a)
                                        if (ssl.attachments[a].name == attName) { slots[si].defaultDisplayIndex = a; break; }
                                    break;
                                }
                        }
                }
            }
            asset.skins = skins.ToArray();
            // 默认皮肤下标（运行期不再按来源猜名字）
            asset.defaultSkinIndex = 0;
            for (int i = 0; i < skins.Count; ++i) if (skins[i].name == "default") { asset.defaultSkinIndex = i; break; }

            // 运行期取的是 skins[0]（见 MeshBuilder.Init），所以附件下标空间也用 skins[0]：
            // 「插槽名 → 附件名 → 下标」，供 attachment 时间线（给的是附件名）翻译成 displayIndex。
            var attIndexOf = new Dictionary<string, Dictionary<string, int>>();
            if (skins.Count > 0 && skins[0].slots != null)
                for (int i = 0; i < skins[0].slots.Length; ++i)
                {
                    var ssl = skins[0].slots[i];
                    if (string.IsNullOrEmpty(ssl.slotName) || ssl.attachments == null || ssl.attachments.Length == 0) continue;
                    var map = new Dictionary<string, int>(ssl.attachments.Length);
                    for (int a = 0; a < ssl.attachments.Length; ++a)
                    {
                        var an = ssl.attachments[a].name;
                        if (!string.IsNullOrEmpty(an) && !map.ContainsKey(an)) map[an] = a;
                    }
                    if (map.Count > 0) attIndexOf[ssl.slotName] = map;
                }

            // ---- 动画 ----
            var animsNode = root["animations"];
            var anims = new List<AnimData>();
            if (animsNode != null && animsNode.obj != null)
            {
                foreach (var kv in animsNode.obj)
                    anims.Add(ParseSpineAnimation(kv.Key, kv.Value, nameToNew, slotNameToIndex, slotCount, attVertexCount, attWeighted, bones, slots, attIndexOf, asset.iks, weightedDeformBase, worldBind));
            }
            asset.animations = anims.ToArray();

            // 优先用 spine-csharp 官方运行库采样烘焙动画，覆盖上面的自解析结果。
            // 自解析踩过 4.x 的 curve 语义陷阱（绝对值 y 被当归一化因子 → 角度放大 9 倍），
            // 官方运行库已正确处理所有版本差异。采样只烘焙骨骼变换（含 IK 反算到 localPose）；
            // slot/deform/drawOrder 仍用上面自解析的（从 anims 继承）。
            // 失败则回退到自解析（不破坏现有资源）。
            var baked = SpineBakeAnimator.Bake(skeletonJsonText, atlasText, folderPath, nameToNew, bakeSampleFps, asset.bones);
            if (baked != null)
            {
                // 把自解析的 slot/deform/drawOrder/events 合并回烘焙结果（骨骼轨道用采样版）
                var byName = new System.Collections.Generic.Dictionary<string, AnimData>();
                foreach (var a in anims) byName[a.name] = a;
                foreach (var b in baked)
                {
                    if (byName.TryGetValue(b.name, out var self))
                    {
                        b.slots = self.slots;
                        b.deforms = self.deforms;
                        b.drawOrder = self.drawOrder;
                        b.events = self.events;
                        b.iks = self.iks;
                    }
                }
                asset.animations = baked;
                asset.runtimeIK = false;   // IK/约束已烘焙进 localRot（读 AppliedPose），运行期不再跑 Hao2D 的 IkSolver
            }

            return asset;
        }

        static List<AtlasPage> ParseAtlas(string text, string folderPath)
        {
            var pages = new List<AtlasPage>();
            if (string.IsNullOrEmpty(text)) return pages;
            var lines = text.Split('\n');
            AtlasPage cur = default;
            AtlasRegion reg = default;
            bool inRegion = false;
            for (int i = 0; i < lines.Length; ++i)
            {
                string trimmed = lines[i].Trim();
                if (string.IsNullOrEmpty(trimmed)) continue;
                if (trimmed.EndsWith(".png") || trimmed.EndsWith(".PNG"))
                {
                    if (inRegion && !string.IsNullOrEmpty(reg.name)) { cur.regions.Add(reg); reg = default; }
                    inRegion = false;
                    cur = new AtlasPage { pngName = trimmed, regions = new List<AtlasRegion>() };
                    var size = Hao2DConvertUtil.GetPngSize(Path.Combine(folderPath, trimmed));
                    cur.texW = size.x; cur.texH = size.y;
                    pages.Add(cur);
                    continue;
                }
                int colon = trimmed.IndexOf(':');
                if (colon < 0)
                {
                    if (inRegion && !string.IsNullOrEmpty(reg.name)) { cur.regions.Add(reg); reg = default; }
                    reg = new AtlasRegion { name = trimmed, page = pages.Count - 1 };
                    inRegion = true;
                }
                else
                {
                    string key = trimmed.Substring(0, colon).Trim();
                    string value = trimmed.Substring(colon + 1).Trim();
                    if (!inRegion && key == "size" && pages.Count > 0)
                    {
                        var xy = value.Split(',');
                        if (xy.Length >= 2)
                        {
                            var page = pages[pages.Count - 1];
                            float.TryParse(xy[0].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out page.texW);
                            float.TryParse(xy[1].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out page.texH);
                            pages[pages.Count - 1] = page;
                        }
                    }
                    else if (inRegion)
                    {
                        switch (key)
                        {
                            // 旧格式写 rotate: true；Spine 3.6+ 写角度。
                            // Spine 4.3 的打包器可输出 0/90/180/270 四种（旧版只有 true/90）——
                            // 旧写法把 180/270 都当"不旋转"，这些区域的 UV 全错
                            //（celestial-circus 的头发 hair-back-1=270 / hair-back-6=180、翅膀 wing-front=180）。
                            case "rotate":
                                {
                                    int deg = 0;
                                    if (value == "true") deg = 90;
                                    else if (value != "false")
                                        int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out deg);
                                    deg = ((deg % 360) + 360) % 360;
                                    reg.degrees = deg;
                                    reg.rotate = deg == 90 || deg == 270;   // 宽高交换
                                    break;
                                }
                            // Spine 3.6+ 用一行 bounds: x, y, w, h 取代旧的 xy: + size: 两行。
                            // 填的是「图集里实际存储的区域」（rotate 时是横躺的），与旧格式的 xy/size 语义完全一致。
                            case "bounds":
                                {
                                    var b = value.Split(',');
                                    if (b.Length >= 4)
                                    {
                                        float.TryParse(b[0].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.x);
                                        float.TryParse(b[1].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.y);
                                        float.TryParse(b[2].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.w);
                                        float.TryParse(b[3].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.h);
                                    }
                                    break;
                                }
                            case "xy":
                                {
                                    var xy = value.Split(',');
                                    if (xy.Length >= 2) { float.TryParse(xy[0].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.x); float.TryParse(xy[1].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.y); }
                                    break;
                                }
                            case "size":
                                {
                                    var xy = value.Split(',');
                                    if (xy.Length >= 2) { float.TryParse(xy[0].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.w); float.TryParse(xy[1].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.h); }
                                    break;
                                }
                            case "orig":
                                {
                                    var xy = value.Split(',');
                                    if (xy.Length >= 2) { float.TryParse(xy[0].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.origW); float.TryParse(xy[1].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.origH); }
                                    break;
                                }
                            case "offset":
                                {
                                    var xy = value.Split(',');
                                    if (xy.Length >= 2) { float.TryParse(xy[0].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.offX); float.TryParse(xy[1].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.offY); }
                                    break;
                                }
                            // Spine 4.x 把裁剪信息并成一行：offsets: offsetX, offsetY, originalWidth, originalHeight
                            case "offsets":
                                {
                                    var b = value.Split(',');
                                    if (b.Length >= 4)
                                    {
                                        float.TryParse(b[0].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.offX);
                                        float.TryParse(b[1].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.offY);
                                        float.TryParse(b[2].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.origW);
                                        float.TryParse(b[3].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out reg.origH);
                                    }
                                    break;
                                }
                        }
                    }
                }
            }
            if (inRegion && !string.IsNullOrEmpty(reg.name) && pages.Count > 0) pages[pages.Count - 1].regions.Add(reg);
            return pages;
        }

        static AtlasPage PageOf(List<AtlasPage> pages, int idx)
        {
            if (idx >= 0 && idx < pages.Count) return pages[idx];
            return default;
        }

        /// <summary>
        /// 判断网格附件是否为「加权网格」，并给出权重数组所在的节点。
        /// Spine ≤3.5 把权重数组写在 <c>vertices</c> 里（3.6+ 才改名为 <c>weights</c>），
        /// 两者都用「数组长度 != 顶点数 * 2」来判别 —— 权重数组每顶点的项数随骨骼影响数变化，不可能等于 2。
        /// 若把权重数据误当成顶点坐标用，网格会整体散成乱码（老版本资源静止姿势就是乱的）。
        /// </summary>
        static bool IsWeightedMesh(JNode att, int vertexCount, out JNode weightsNode)
        {
            weightsNode = null;
            if (vertexCount <= 0) return false;

            var w = att["weights"];
            if (w != null && w.arr != null)
            {
                // 3.6+：weights 存在时仍按旧判断 —— vertices 若是「完整顶点坐标」则视为普通网格
                var v = att["vertices"];
                if (v == null || v.arr == null || v.arr.Count != vertexCount * 2) { weightsNode = w; return true; }
                return false;
            }

            var ov = att["vertices"];
            if (ov != null && ov.arr != null && ov.arr.Count != vertexCount * 2) { weightsNode = ov; return true; }
            return false;
        }

        static AttachmentData ParseSpineAttachment(string name, string skinName, JNode a, Dictionary<string, AtlasRegion> regionByName,
            List<AtlasPage> pages, string slotName, Dictionary<string, int> slotNameToIndex, SlotData[] slots, int[] origToNew,
            Dictionary<string, float2[]> relMeshUvs, out AtlasRegion regionOut)
        {
            string type = a["type"].AsString("region");
            float2 pos = new float2(a["x"].AsFloat(), a["y"].AsFloat()) * InvPpu;
            float rot = a["rotation"].AsFloat();
            float2 scl = new float2(a["scaleX"].AsFloat(1f), a["scaleY"].AsFloat(1f));
            Color col = ParseHex(a["color"].AsString("FFFFFFFF"));

            // 查区域所在页。Spine 4.x 的皮肤化附件在 atlas 里是「带皮肤前缀」的区域名
            //（例如附件 key = left-shoulder，而图集区域是 goblin/left-shoulder），只按 key 查会全部落空，
            // 表现为切到该皮肤后部件消失。依次尝试：
            //   附件 key → 附件定义里的 name（4.x 往往直接写着 goblin/right-hand 这种全名）
            //   → 皮肤名/附件名（拼前缀）→ path（linkedmesh 等共享区域）
            regionByName.TryGetValue(name, out var reg);
            if (string.IsNullOrEmpty(reg.name))
            {
                string attName = a["name"].AsString();
                if (!string.IsNullOrEmpty(attName)) regionByName.TryGetValue(attName, out reg);
            }
            if (string.IsNullOrEmpty(reg.name) && !string.IsNullOrEmpty(skinName) && skinName != "default")
                regionByName.TryGetValue(skinName + "/" + name, out reg);
            if (string.IsNullOrEmpty(reg.name))
            {
                string path = a["path"].AsString();
                if (!string.IsNullOrEmpty(path)) regionByName.TryGetValue(path, out reg);
            }
            // 调用方按「皮肤 / 插槽 / 附件」记下区域：linkedmesh 重算 UV 时要按自己的区域再映射一次
            regionOut = reg;
            var page = PageOf(pages, reg.page);
            string texName = !string.IsNullOrEmpty(page.pngName) ? page.pngName : name;
            float texW = page.texW > 0 ? page.texW : 1f;
            float texH = page.texH > 0 ? page.texH : 1f;

            // 注意先排除 linkedmesh：它理论上不带 uvs / triangles，但万一带了也不能被当成普通网格，
            // 否则 skin/source 两个链接字段会整段丢掉。
            if (type != "linkedmesh" && (type == "mesh" || (a["uvs"].t == JNode.T.Arr && a["triangles"].t == JNode.T.Arr)))
            {
                // 顶点数以 uvs 为准（加权网格的坐标来自权重数组，见 IsWeightedMesh）
                int vertexCount = (a["uvs"] != null && a["uvs"].arr != null) ? a["uvs"].arr.Count / 2 : 0;
                bool weighted = IsWeightedMesh(a, vertexCount, out var weightNode);
                float2[] meshVerts = weighted ? new float2[vertexCount] : ToFloat2Array(a["vertices"]);
                if (meshVerts == null) meshVerts = new float2[vertexCount];
                else if (!weighted)
                {
                    // 顶点是插槽局部的像素坐标（加权网格的顶点来自 weights，另行换算）
                    var fv = new float2[meshVerts.Length];
                    for (int v = 0; v < meshVerts.Length; ++v) fv[v] = meshVerts[v] * InvPpu;
                    meshVerts = fv;
                }

                // Spine 导出的 mesh uvs 是「区域相对(0~1，左上原点)」，需按图集区域映射为图集 UV
                float2[] meshUvs = ToFloat2Array(a["uvs"]);
                // 记下映射**之前**的区域相对 UV：linkedmesh 重算自己的 UV 时直接拿它再乘自己的区域
                if (meshUvs != null) relMeshUvs[SkinKey(skinName, slotName, name)] = meshUvs;
                if (meshUvs != null && !string.IsNullOrEmpty(reg.name)) meshUvs = MapRegionUVs(meshUvs, reg, texW, texH);

                var att = new AttachmentData
                {
                    name = name,
                    type = AttachmentType.Mesh,
                    position = pos,
                    rotation = rot,
                    scale = scl,
                    color = col,
                    textureName = texName,
                    uvs = meshUvs,
                    vertices = meshVerts,
                    triangles = ToIntArray(a["triangles"]),
                    edges = ToIntArray(a["edges"]),
                    hull = a["hull"].AsInt(),
                    // Spine 的 deform 是「逐影响点骨内偏移」，转换时已折叠成**逐顶点显示空间**位移
                    //（见 BuildWeightedDeformBase / CollapseInfluenceOffsets），运行期要经 bindpose
                    // 转回骨内，所以这里必须是 false；非加权网格的运行期路径不读这个标记。
                    ffdInBoneSpace = false,
                };
                att.weights = BakeSpineWeights(weighted ? weightNode : null, meshVerts, vertexCount, slotName, slotNameToIndex, slots, origToNew);
                return att;
            }

            if (type == "linkedmesh")
            {
                /*
                 * 源网格名：**4.2+ 用 `source`，3.8 用 `parent`**。只读 `parent` 会让 4.x 资源
                 * （mix-and-match-pro / Goblins 都是）转换后 `linkedMeshAttachment` 为空，
                 * 运行期 `ResolveLinkedMesh` 判定「没有父网格」，整块附件不绘制。
                 * 两者都缺时按「自身同名」兜底（与编辑器导入器、运行期同一口径）。
                 * UV 不在这里算：源网格可能还没解析完，统一交给 RemapLinkedMeshUvs 后处理。
                 */
                string srcName = a["source"].AsString();
                if (string.IsNullOrEmpty(srcName)) srcName = a["parent"].AsString();
                if (string.IsNullOrEmpty(srcName)) srcName = name;
                return new AttachmentData
                {
                    name = name,
                    type = AttachmentType.LinkedMesh,
                    position = pos, rotation = rot, scale = scl, color = col,
                    linkedMeshSkin = a["skin"].AsString(),
                    linkedMeshAttachment = srcName,
                    textureName = texName,
                };
            }

            // clipping：多边形遮罩。自身不渲染，只裁剪绘制顺序中它之后、end 之前的附件。
            // 顶点与 Spine 一致是**插槽骨骼局部坐标**，不叠加附件 TRS。
            if (type == "clipping")
            {
                int vc = a["vertexCount"].AsInt();
                if (vc <= 0 && a["vertices"] != null && a["vertices"].arr != null) vc = a["vertices"].arr.Count / 2;
                bool weighted = IsWeightedMesh(a, vc, out var weightNode);
                float2[] clipVerts = weighted ? new float2[vc] : ToFloat2Array(a["vertices"]);
                if (clipVerts == null) clipVerts = new float2[vc];
                else if (!weighted)
                {
                    var scaled = new float2[clipVerts.Length];
                    for (int v = 0; v < clipVerts.Length; ++v) scaled[v] = clipVerts[v] * InvPpu;
                    clipVerts = scaled;
                }

                return new AttachmentData
                {
                    name = name,
                    type = AttachmentType.Clipping,
                    position = float2.zero,
                    rotation = 0f,
                    scale = new float2(1f, 1f),
                    color = col,
                    vertices = clipVerts,
                    weights = BakeSpineWeights(weighted ? weightNode : null, clipVerts, vc, slotName, slotNameToIndex, slots, origToNew),
                    hull = vc,
                    clipEndSlot = a["end"].AsString(),
                    clipInverse = a["inverse"].AsBool(),
                    clipConvex = a["convex"].AsBool(),
                    // 同网格：加权遮罩的 deform 也折叠成逐顶点显示空间位移
                    ffdInBoneSpace = false
                };
            }

            // path / boundingbox / point（4.x 的挂点）都不参与绘制。
            // 特别注意 point 与 clipping **没有 width/height**，漏掉的话会掉进下面的 region 分支，
            // 被当成一个尺寸错误的图片画出来。
            if (type == "path" || type == "boundingbox" || type == "point")
            {
                return new AttachmentData { name = name, type = AttachmentType.BoundingBox, textureName = texName };
            }

            // region
            // 图集里的 region 常被裁掉透明边（atlas 的 orig > size、offset ≠ 0）。这里采用 Bone2D
            // （本工程原插件）的 frameOffset 约定：贴图按「裁剪后的图集区域」1:1 显示，再用 frameOffset
            // 把这块图摆回它在「原始矩形」里的位置（等价于把附加件的 pivot 从「裁剪后中心」挪回「原始中心」）：
            //     frameOffset.x = (size.w - orig.w) * 0.5 - offset.x
            //     frameOffset.y = (orig.h - size.h) * 0.5 + offset.y
            // 几何（尺寸 + 位置）照 Spine 官方 RegionAttachment.UpdateOffset。
            // 为什么不用 Bone2D 的 frameOffset：atlas 可能是**缩放导出**的（例如 raptor 用 0.5 倍：
            // json width=72 而 atlas size=36），官方用 regionScale = width / origWidth 把这个比例还原，
            // 而 Bone2D 直接拿 atlas size 当顶点尺寸，遇到缩放导出的资源会小一圈。
            //   regionScaleX = width / origWidth
            //   localX  = -width/2 + offsetX * regionScaleX ;  localX2 = localX + regionW * regionScaleX
            // 未裁剪、未缩放时（orig == size、offset == 0 且 width == orig）regionScale == 1，
            // 中心偏移恒为 0、尺寸恒为 width/height —— 与旧行为逐字一致。
            float aw = a["width"].AsFloat(reg.w);
            float ah = a["height"].AsFloat(reg.h);
            float ow = reg.origW > 0f ? reg.origW : (reg.w > 0f ? reg.w : 1f);
            float oh = reg.origH > 0f ? reg.origH : (reg.h > 0f ? reg.h : 1f);
            float kx = aw / ow, ky = ah / oh;
            float lx = -aw * 0.5f + reg.offX * kx;
            float ly = -ah * 0.5f + reg.offY * ky;
            float lx2 = lx + reg.w * kx;
            float ly2 = ly + reg.h * ky;
            // ⚠ 裁剪/缩放偏移不能写成 `pos += …`：position 是**骨骼空间**的量，会被**骨骼**的旋转带着转，
            //   而它只该跟**附件自己**的旋转走（同 DragonBonesConverter 的修法，见那里的长注释）。
            //   与官方 RegionAttachment.UpdateOffset 对照：
            //     官方 localX = scaleX * (-width/2 + offsetX*kx)，最终顶点 = Rot(rotation)·(localX, localY) + (x, y)
            //     —— 注意 scaleX 是**乘在 localX 里**的，旋转之后不再另外乘。
            //   本转换器把 scale 交给 AttachmentData.scale（由 Trs 统一应用），局部项则是 ±size/2 + contentOffset；
            //   令 scaleX*(∓size/2 + co) ≡ scaleX*(localX 或 localX2)，即得 co = (lx + lx2)/2 —— 正是下面这行。
            //   未裁剪（offX/offY == 0）且未缩放（aw == ow）时 co 恒为 0，与旧行为逐字一致。
            float2 contentOffset = new float2((lx + lx2) * 0.5f, (ly + ly2) * 0.5f) * InvPpu;
            float2 size = new float2(lx2 - lx, ly2 - ly) * InvPpu;
            float2[] uvs = Hao2DConvertUtil.RegionUV(reg.x, reg.y, reg.w, reg.h, texW, texH, reg.degrees);
            return new AttachmentData
            {
                name = name,
                type = AttachmentType.Region,
                position = pos, rotation = rot, scale = scl,
                size = size, contentOffset = contentOffset, color = col, uvs = uvs,
                textureName = texName,
            };
        }

        // Spine 导出的 mesh uvs 为「区域相对(0~1，区域左上为原点)」；映射到图集 UV（Unity 左下原点，v 翻转）。
        // 若 uvs 已超出 0~1（说明是图集绝对坐标的标准导出），则原样保留，避免二次映射。
        static float2[] MapRegionUVs(float2[] uvs, AtlasRegion reg, float texW, float texH)
        {
            if (uvs == null) return null;
            for (int i = 0; i < uvs.Length; ++i)
                if (uvs[i].x < -1e-4f || uvs[i].x > 1f + 1e-4f || uvs[i].y < -1e-4f || uvs[i].y > 1f + 1e-4f)
                    return uvs;
            var f = new float2[uvs.Length];
            // 与官方 MeshAttachment.ComputeUVs 对齐（(u,v) 区域相对坐标 → 图集像素，v 向下）：
            //   0°  : px = X + u*w        , py = Y + v*h
            //   90° : px = X + v*h        , py = Y + (1-u)*w
            //   180°: px = X + (1-u)*w    , py = Y + (1-v)*h
            //   270°: px = X + (1-v)*h    , py = Y + u*w
            // 旧实现只有"90°"和"不旋转"两个分支 → 180/270 区域（celestial-circus 的头发 / 翅膀）全错。
            int deg = ((reg.degrees % 360) + 360) % 360;
            for (int i = 0; i < uvs.Length; ++i)
            {
                float u = uvs[i].x, v = uvs[i].y;
                float ax, ay;
                switch (deg)
                {
                    case 90: ax = reg.x + v * reg.h; ay = reg.y + (1f - u) * reg.w; break;
                    case 180: ax = reg.x + (1f - u) * reg.w; ay = reg.y + (1f - v) * reg.h; break;
                    case 270: ax = reg.x + (1f - v) * reg.h; ay = reg.y + u * reg.w; break;
                    default: ax = reg.x + u * reg.w; ay = reg.y + v * reg.h; break;
                }
                f[i] = new float2(ax / texW, 1f - ay / texH);
            }
            return f;
        }

        // ---------------- linkedmesh：按「自己那块区域」重算 UV ----------------

        /// <summary>「皮肤 \0 插槽 \0 附件」→ 同一附件名可能出现在多套皮肤里，必须带皮肤前缀做键。</summary>
        static string SkinKey(string skinName, string slotName, string attachmentName)
        {
            return skinName + "\0" + slotName + "\0" + attachmentName;
        }

        /// <summary>
        /// 给 linkedmesh 补上「按自己区域」的 UV。
        ///
        /// Spine 的 linkedmesh **自己不存 uvs**：几何取自源网格，UV 取源网格的「区域相对」UV、
        /// 再乘**它自己**的区域矩形（官方 MeshAttachment.ComputeUVs）。转换器把网格 UV 映射成
        /// 图集页 UV 之后这份相对值就还原不回来了，所以解析时额外存了一份（relMeshUvs）。
        ///
        /// 不做这一步时运行期会退回父网格的 UV：换装皮肤（Goblins 的脚 / 袖子）画出来是
        /// **源皮肤那块贴图** —— 位置对、贴图错。
        ///
        /// 只在「拿得到父相对 UV + 自己的区域」时写入；否则保持空 UV（运行期退回父 UV，能画但内容不对）。
        /// </summary>
        static void RemapLinkedMeshUvs(List<SkinData> skins, Dictionary<string, AtlasRegion> attRegions,
            Dictionary<string, float2[]> relMeshUvs, List<AtlasPage> pages)
        {
            if (skins == null || skins.Count == 0) return;

            // 源皮肤缺省 = 名为 default 的那套，否则第一套（与编辑器 / 运行期同一口径）
            SkinData def = skins[0];
            for (int i = 0; i < skins.Count; ++i)
                if (skins[i].name == "default") { def = skins[i]; break; }

            for (int si = 0; si < skins.Count; ++si)
            {
                var skin = skins[si];
                if (skin.slots == null) continue;
                for (int p = 0; p < skin.slots.Length; ++p)
                {
                    var slot = skin.slots[p];
                    if (slot.attachments == null) continue;
                    for (int k = 0; k < slot.attachments.Length; ++k)
                    {
                        var lm = slot.attachments[k];
                        if (lm.type != AttachmentType.LinkedMesh) continue;

                        string sourceName = string.IsNullOrEmpty(lm.linkedMeshAttachment) ? lm.name : lm.linkedMeshAttachment;
                        var srcSkin = def;
                        if (!string.IsNullOrEmpty(lm.linkedMeshSkin))
                        {
                            bool foundSkin = false;
                            for (int i = 0; i < skins.Count; ++i)
                                if (skins[i].name == lm.linkedMeshSkin) { srcSkin = skins[i]; foundSkin = true; break; }
                            if (!foundSkin) continue;
                        }

                        // 只在**同一个插槽**里找父附件（与运行期一致），父本身不能再是 linkedmesh
                        int srcSlotIndex = -1;
                        if (srcSkin.slots != null)
                            for (int i = 0; i < srcSkin.slots.Length; ++i)
                                if (srcSkin.slots[i].slotName == slot.slotName) { srcSlotIndex = i; break; }
                        if (srcSlotIndex < 0) continue;
                        var srcSlot = srcSkin.slots[srcSlotIndex];
                        if (srcSlot.attachments == null) continue;

                        bool foundParent = false;
                        AttachmentData parent = default(AttachmentData);
                        for (int i = 0; i < srcSlot.attachments.Length; ++i)
                        {
                            var candidate = srcSlot.attachments[i];
                            if (candidate.type == AttachmentType.LinkedMesh) continue;
                            if (candidate.name != sourceName) continue;
                            parent = candidate;
                            foundParent = true;
                            break;
                        }
                        if (!foundParent) continue;

                        // 已经带等长 UV 的数据（编辑器导出的）不要覆盖
                        if (lm.uvs != null && parent.uvs != null && lm.uvs.Length == parent.uvs.Length) continue;

                        if (!attRegions.TryGetValue(SkinKey(skin.name, slot.slotName, lm.name), out var own)) continue;
                        if (string.IsNullOrEmpty(own.name)) continue;
                        if (!relMeshUvs.TryGetValue(SkinKey(srcSkin.name, srcSlot.slotName, parent.name), out var rel)) continue;
                        if (rel == null) continue;

                        var page = PageOf(pages, own.page);
                        float texW = page.texW > 0f ? page.texW : 1f;
                        float texH = page.texH > 0f ? page.texH : 1f;
                        var mapped = MapRegionUVs(rel, own, texW, texH);
                        if (mapped == null) continue;
                        lm.uvs = mapped;
                        slot.attachments[k] = lm;   // AttachmentData 是 struct：必须写回数组才生效
                    }
                }
            }
        }

        // Spine weights 格式：每顶点 [boneCount, (boneIndex, vx, vy, weight)...]
        // 无 weights（vertices 直接坐标）时按插槽骨骼刚体烘焙单骨骼权重。
        // 顶点数必须来自 uvs（加权网格的 vertices 是权重数组，长度不等于顶点数*2）。
        // Spine weights 的 boneIdx 为原始骨骼序号，拓扑排序后须用 origToNew 重映射到新序。
        static VertexWeight[] BakeSpineWeights(JNode weightsNode, float2[] verts, int vertexCount, string slotName,
            Dictionary<string, int> slotNameToIndex, SlotData[] slots, int[] origToNew)
        {
            if (vertexCount <= 0) return null;

            int slotBone = -1;
            if (slotNameToIndex.TryGetValue(slotName, out var si)) slotBone = slots[si].boneIndex;

            if (weightsNode == null || weightsNode.arr == null)
            {
                var res = new VertexWeight[vertexCount];
                for (int v = 0; v < vertexCount; ++v)
                    res[v] = new VertexWeight { b0 = slotBone, lx0 = verts[v].x, ly0 = verts[v].y, w0 = 1f };
                return res;
            }

            var raw = weightsNode.arr;
            var result = new VertexWeight[vertexCount];
            int idx = 0;
            for (int v = 0; v < vertexCount; ++v)
            {
                int count = (int)raw[idx++].AsDouble();
                var bs = new List<int>(); var ls = new List<float2>(); var ws = new List<float>();
                for (int k = 0; k < count; ++k)
                {
                    int boneIdx = (int)raw[idx++].AsDouble();
                    float lx = (float)raw[idx++].AsDouble() * InvPpu;   // 骨内局部坐标，同样是像素
                    float ly = (float)raw[idx++].AsDouble() * InvPpu;
                    float w = (float)raw[idx++].AsDouble();
                    int nb = (origToNew != null && boneIdx >= 0 && boneIdx < origToNew.Length) ? origToNew[boneIdx] : boneIdx;
                    bs.Add(nb); ls.Add(new float2(lx, ly)); ws.Add(w);
                }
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
                if (max != i) { (bs[i], bs[max]) = (bs[max], bs[i]); (ls[i], ls[max]) = (ls[max], ls[i]); (ws[i], ws[max]) = (ws[max], ws[i]); }
            }
            while (bs.Count > 4) { bs.RemoveAt(bs.Count - 1); ls.RemoveAt(ls.Count - 1); ws.RemoveAt(ws.Count - 1); }
        }
        static void Normalize(ref VertexWeight vw)
        {
            float sum = vw.w0 + vw.w1 + vw.w2 + vw.w3;
            if (sum > 0f) { float inv = 1f / sum; vw.w0 *= inv; vw.w1 *= inv; vw.w2 *= inv; vw.w3 *= inv; }
        }

        /// <summary>
        /// 解析加权网格的影响点映射：每顶点原始影响数 + 运行时 4 个权重槽各自对应的原始影响下标。
        /// 筛选 / 排序 / top-4 截断必须与 <see cref="BakeSpineWeights"/> 完全一致，否则槽位与下标
        /// 会错开，FFD 会落到别的骨骼上。
        /// </summary>
        static WeightedDeformBase BuildWeightedDeformBase(JNode weightsNode, int vertexCount, int[] origToNew)
        {
            if (weightsNode == null || weightsNode.arr == null || vertexCount <= 0) return null;

            var raw = weightsNode.arr;
            var wb = new WeightedDeformBase
            {
                vertexCount = vertexCount,
                counts = new int[vertexCount],
                slots = new int[vertexCount * 4],
                weights = new VertexWeight[vertexCount],
            };
            for (int i = 0; i < wb.slots.Length; ++i) wb.slots[i] = -1;

            int idx = 0, influenceCount = 0;
            for (int v = 0; v < vertexCount; ++v)
            {
                if (idx >= raw.Count) break;
                int count = Mathf.Max(0, (int)raw[idx++].AsDouble());
                wb.counts[v] = count;
                influenceCount += count;

                var bs = new List<int>(); var ls = new List<float2>(); var ws = new List<float>(); var orig = new List<int>();
                for (int k = 0; k < count && idx + 3 < raw.Count; ++k)
                {
                    int boneIdx = (int)raw[idx++].AsDouble();
                    float lx = (float)raw[idx++].AsDouble() * InvPpu;
                    float ly = (float)raw[idx++].AsDouble() * InvPpu;
                    float w = (float)raw[idx++].AsDouble();
                    int nb = (origToNew != null && boneIdx >= 0 && boneIdx < origToNew.Length) ? origToNew[boneIdx] : boneIdx;
                    bs.Add(nb); ls.Add(new float2(lx, ly)); ws.Add(w); orig.Add(k);
                }
                SortTop4KeepOrig(bs, ls, ws, orig);

                var vw = new VertexWeight();
                if (bs.Count > 0) { vw.b0 = bs[0]; vw.lx0 = ls[0].x; vw.ly0 = ls[0].y; vw.w0 = ws[0]; }
                if (bs.Count > 1) { vw.b1 = bs[1]; vw.lx1 = ls[1].x; vw.ly1 = ls[1].y; vw.w1 = ws[1]; }
                if (bs.Count > 2) { vw.b2 = bs[2]; vw.lx2 = ls[2].x; vw.ly2 = ls[2].y; vw.w2 = ws[2]; }
                if (bs.Count > 3) { vw.b3 = bs[3]; vw.lx3 = ls[3].x; vw.ly3 = ls[3].y; vw.w3 = ws[3]; }
                Normalize(ref vw);
                wb.weights[v] = vw;
                for (int k = 0; k < 4 && k < orig.Count; ++k) wb.slots[v * 4 + k] = orig[k];
            }
            wb.influenceCount = influenceCount;
            return wb;
        }

        /// <summary><see cref="SortTop4"/> 的带原始下标版本（影响点映射要与排序后的槽位同步移动）。</summary>
        static void SortTop4KeepOrig(List<int> bs, List<float2> ls, List<float> ws, List<int> orig)
        {
            for (int i = 0; i < bs.Count; ++i)
            {
                int max = i;
                for (int j = i + 1; j < bs.Count; ++j) if (ws[j] > ws[max]) max = j;
                if (max != i)
                {
                    (bs[i], bs[max]) = (bs[max], bs[i]);
                    (ls[i], ls[max]) = (ls[max], ls[i]);
                    (ws[i], ws[max]) = (ws[max], ws[i]);
                    (orig[i], orig[max]) = (orig[max], orig[i]);
                }
            }
            while (bs.Count > 4)
            {
                bs.RemoveAt(bs.Count - 1); ls.RemoveAt(ls.Count - 1);
                ws.RemoveAt(ws.Count - 1); orig.RemoveAt(orig.Count - 1);
            }
        }

        /// <summary>
        /// 「逐影响点的骨内偏移」→「逐顶点的显示空间偏移」。
        ///
        /// 加权顶点位置 = Σ w_k · W_k · (l_k + d_k)。运行期 FFD 每个顶点只存一份**显示空间**位移 D，
        /// 由它给每根影响加 inv(W_k_setup)·D（MeshBuilder.Skinned 的 !ffdInBoneSpace 分支）。
        /// 取 D = Σ w_k · W_k_setup · d_k（W_k_setup 只用线性部分），setup 姿态下两者逐顶点等价。
        /// 与编辑器 spineAnims.collapseInfluenceOffsets 逐行一致。
        /// </summary>
        static float[] CollapseInfluenceOffsets(float[] raw, WeightedDeformBase wb, float4x4[] setupWorld)
        {
            var outOffsets = new float[wb.vertexCount * 2];
            if (wb.weights == null || wb.weights.Length < wb.vertexCount) return outOffsets;

            int at = 0;
            for (int v = 0; v < wb.vertexCount; ++v)
            {
                int count = wb.counts[v];
                if (count > 0)
                {
                    var w = wb.weights[v];
                    float dx = 0f, dy = 0f;
                    AddInfluence(ref dx, ref dy, w.w0, w.b0, wb.slots[v * 4 + 0], count, at, raw, setupWorld);
                    AddInfluence(ref dx, ref dy, w.w1, w.b1, wb.slots[v * 4 + 1], count, at, raw, setupWorld);
                    AddInfluence(ref dx, ref dy, w.w2, w.b2, wb.slots[v * 4 + 2], count, at, raw, setupWorld);
                    AddInfluence(ref dx, ref dy, w.w3, w.b3, wb.slots[v * 4 + 3], count, at, raw, setupWorld);
                    outOffsets[v * 2] = dx;
                    outOffsets[v * 2 + 1] = dy;
                }
                at += count;
            }
            return outOffsets;
        }

        static void AddInfluence(ref float dx, ref float dy, float weight, int bone, int orig, int count, int at,
            float[] raw, float4x4[] setupWorld)
        {
            if (weight <= 0f) return;
            if (orig < 0 || orig >= count) return;
            int idx = (at + orig) * 2;
            if (idx + 1 >= raw.Length) return;

            float dxi = raw[idx];
            float dyi = raw[idx + 1];
            if (dxi == 0f && dyi == 0f) return;
            if (setupWorld == null || bone < 0 || bone >= setupWorld.Length) return;

            // 列主序：c0.x = m00, c0.y = m10, c1.x = m01, c1.y = m11
            var m = setupWorld[bone];
            dx += weight * (m.c0.x * dxi + m.c1.x * dyi);
            dy += weight * (m.c0.y * dxi + m.c1.y * dyi);
        }

        static AnimData ParseSpineAnimation(string name, JNode anim, Dictionary<string, int> nameToNew, Dictionary<string, int> slotNameToIndex, int slotCount,
            Dictionary<string, int> attVertexCount, HashSet<string> attWeighted, BoneData[] bones,
            SlotData[] slots, Dictionary<string, Dictionary<string, int>> attIndexOf, IkData[] setupIks,
            Dictionary<string, WeightedDeformBase> weightedDeformBase, float4x4[] setupWorld)
        {
            var ad = new AnimData { name = name, duration = 0f };
            var boneAnims = new List<BoneAnim>();
            var bonesNode = anim["bones"];
            if (bonesNode != null && bonesNode.obj != null) foreach (var kv in bonesNode.obj)
                {
                    if (!nameToNew.TryGetValue(kv.Key, out var bi)) continue;
                    if (bones == null || bi < 0 || bi >= bones.Length) continue;

                    // Spine 的关键帧是「相对 setup pose 的增量」，而运行期是替换式采样（见 AnimationPlayer.SampleInto），
                    // 因此这里叠加 setup 烘焙成绝对值 —— 与 DragonBonesConverter 同一语义。
                    // translate 是像素，先按 PPU 换算成世界单位再叠加。
                    var setup = bones[bi];
                    var ba = new BoneAnim { boneIndex = bi };
                    ba.rotate = BakeAdd(ParseFloatKeyframes(kv.Value["rotate"], "angle"), setup.rotation);
                    ba.translate = BakeAdd(ParseFloat2Keyframes(kv.Value["translate"], InvPpu), setup.localPosition);
                    ba.scale = BakeMul(ParseFloat2Keyframes(kv.Value["scale"]), setup.localScale);
                    ba.shear = ParseFloat2Keyframes(kv.Value["shear"]);   // setup 里没有 shear，且运行期不采样它，原样保留
                    UpdateDuration(ref ad.duration, ba.rotate, ba.translate, ba.scale, ba.shear);
                    boneAnims.Add(ba);
                }
            ad.bones = boneAnims.ToArray();

            var slotAnims = new List<SlotAnim>();
            var slotsNode = anim["slots"];
            if (slotsNode != null && slotsNode.obj != null) foreach (var kv in slotsNode.obj)
                {
                    if (!slotNameToIndex.TryGetValue(kv.Key, out var si)) continue;
                    var sa = new SlotAnim { slotIndex = si };
                    sa.color = ParseColorKeyframes(kv.Value["color"]);
                    var dispNames = new List<string>();
                    sa.displayIndex = ParseAttachmentKeyframes(kv.Value["attachment"],
                        (attIndexOf != null && attIndexOf.TryGetValue(kv.Key, out var am)) ? am : null,
                        (slots != null && si >= 0 && si < slots.Length) ? slots[si].defaultDisplayIndex : 0,
                        dispNames);
                    sa.displayAttachment = sa.displayIndex != null && dispNames.Count == sa.displayIndex.Length
                        ? dispNames.ToArray() : null;
                    // 时长：官方 Animation.duration = 所有 timeline 末帧时间的最大值，插槽颜色 / 附件轨道也要计入
                    if (sa.color != null && sa.color.Length > 0) ad.duration = Mathf.Max(ad.duration, sa.color[sa.color.Length - 1].time);
                    if (sa.displayIndex != null && sa.displayIndex.Length > 0) ad.duration = Mathf.Max(ad.duration, sa.displayIndex[sa.displayIndex.Length - 1].time);
                    if (sa.visible != null && sa.visible.Length > 0) ad.duration = Mathf.Max(ad.duration, sa.visible[sa.visible.Length - 1].time);
                    slotAnims.Add(sa);
                }
            ad.slots = slotAnims.ToArray();

            var deforms = new List<DeformAnim>();
            var defNode = anim["deform"];
            if (defNode != null && defNode.obj != null)
            {
                // deform 的层级随版本不同：
                //   3.x：{ 插槽: { 附件: [关键帧] } }
                //   4.x：{ 皮肤: { 插槽: { 附件: [关键帧] } } }
                // 判据：第一层的键能在插槽表里找到 → 3.x；否则当作皮肤层，只取第一个皮肤（运行期使用的默认皮肤）。
                // 原实现固定按「3.x 且第一层是插槽」处理 —— 3.x 时其实把**附件名**当成了插槽名
                // （只有插槽名与附件名相同时才碰巧生效），4.x 则完全取不到。
                bool hasSkinLevel = true;
                foreach (var kv in defNode.obj)
                    if (slotNameToIndex.ContainsKey(kv.Key)) { hasSkinLevel = false; break; }

                var deformSlots = new List<KeyValuePair<string, JNode>>();
                foreach (var kv in defNode.obj)
                {
                    if (!hasSkinLevel) { deformSlots.Add(kv); }          // 3.x：键就是插槽名
                    else if (kv.Value.obj != null)                        // 4.x：键是皮肤名，展开其插槽
                    {
                        foreach (var sk in kv.Value.obj) deformSlots.Add(sk);
                        break;                                           // 只取第一个皮肤
                    }
                }

                foreach (var slotKv in deformSlots)
                    {
                        if (!slotNameToIndex.TryGetValue(slotKv.Key, out var si)) continue;
                        if (slotKv.Value.obj == null) continue;
                        foreach (var attKv in slotKv.Value.obj)
                        {
                            /*
                             * 加权网格 / 加权遮罩：Spine 的 deform 数组逐**影响点**排布（每根影响一份骨内
                             * 偏移，长度 = 影响点数 × 2），而运行期按**顶点**取偏移。这里先把关键帧展开成
                             * 影响点数组，再折叠成逐顶点的显示空间位移 —— 与编辑器导入
                             * （importers/spineAnims.collapseInfluenceOffsets）同一算法，两边画面一致。
                             * 拿不到影响点映射（老资源 / 解析失败）时才退回跳过并提示。
                             */
                            WeightedDeformBase wb = null;
                            if (weightedDeformBase != null)
                                weightedDeformBase.TryGetValue(slotKv.Key + "\0" + attKv.Key, out wb);
                            if (wb == null && attWeighted != null && attWeighted.Contains(attKv.Key))
                            {
                                if (!_warnedWeightedDeform)
                                {
                                    _warnedWeightedDeform = true;
                                    Debug.LogWarning("[Hao2D] Spine 加权网格的 FFD(deform) 缺少影响点映射，已跳过：" + attKv.Key);
                                }
                                continue;
                            }
                            int vc = wb != null ? wb.vertexCount
                                : (attVertexCount != null && attVertexCount.TryGetValue(attKv.Key, out var c)) ? c : 0;
                            var kfs = new List<DeformKeyframe>();
                            var arr = attKv.Value;
                            if (arr != null && arr.arr != null) for (int f = 0; f < arr.Count; ++f)
                                {
                                    var fr = arr[f];
                                    var verts = fr["vertices"];
                                    var offs = new List<float>();
                                    if (verts != null && verts.arr != null) foreach (var x in verts.arr) offs.Add((float)x.AsDouble() * InvPpu);   // deform 偏移是像素
                                    var e = SpineEasing(fr);
                                    // Spine 的 deform offset 同样是「float 下标」：加权网格是影响点下标，
                                    // 非加权网格是顶点下标；都先按偶数对齐再落进数组。
                                    int rawOffset = fr["offset"].AsInt();
                                    int start = Mathf.Max(0, rawOffset / 2 * 2);
                                    float[] baked;
                                    if (wb != null)
                                    {
                                        int need = Mathf.Max(wb.influenceCount * 2, start + offs.Count);
                                        var rawInfl = new float[need];
                                        for (int k = 0; k < offs.Count; ++k) rawInfl[start + k] = offs[k];
                                        baked = CollapseInfluenceOffsets(rawInfl, wb, setupWorld);
                                    }
                                    else if (vc > 0)
                                    {
                                        baked = new float[vc * 2];
                                        for (int k = 0; k < offs.Count; ++k)
                                        {
                                            int dst = start + k;
                                            if (dst >= baked.Length) break;
                                            baked[dst] = offs[k];
                                        }
                                        if (start + offs.Count != baked.Length)
                                            Debug.LogWarning("[Hao2D] Spine deform 覆盖与网格顶点数不一致：" + attKv.Key +
                                                " offset=" + rawOffset + " count=" + offs.Count + " verts=" + vc);
                                    }
                                    else baked = offs.ToArray();
                                    kfs.Add(new DeformKeyframe { time = fr["time"].AsFloat(), offsets = baked, vertexOffset = 0, easing = e.easing, curve = e.curve });
                                    if (fr["time"].AsFloat() > ad.duration) ad.duration = fr["time"].AsFloat();
                                }
                            deforms.Add(new DeformAnim { slotIndex = si, attachmentName = attKv.Key, frames = kfs.ToArray() });
                        }
                    }
                }
            ad.deforms = deforms.ToArray();

            // 官方键名是**全小写**的 "draworder"（文档明确）；原来读的 "drawOrder" 永远取不到，
            // 等于 drawOrder 时间线一直没生效。这里优先小写，并保留大写写法做兜底。
            var doNode = anim["draworder"];
            if (doNode == null || doNode.arr == null) doNode = anim["drawOrder"];
            if (doNode != null && doNode.arr != null)
            {
                var list = new List<DrawOrderKeyframe>();
                for (int i = 0; i < doNode.Count; ++i)
                {
                    var fr = doNode[i];
                    float time = fr["time"].AsFloat();
                    list.Add(new DrawOrderKeyframe { time = time, order = ResolveDrawOrder(fr["offsets"], slotCount, slotNameToIndex) });
                    if (time > ad.duration) ad.duration = time;
                }
                ad.drawOrder = list.ToArray();
            }
            else ad.drawOrder = System.Array.Empty<DrawOrderKeyframe>();

            var evNode = anim["events"];
            if (evNode != null && evNode.arr != null)
            {
                var list = new List<EventKeyframe>();
                for (int i = 0; i < evNode.Count; ++i)
                {
                    var fr = evNode[i];
                    list.Add(new EventKeyframe { time = fr["time"].AsFloat(), name = fr["name"].AsString(), stringParam = fr["string"].AsString(), intParam = fr["int"].AsInt(), floatParam = fr["float"].AsFloat() });
                    if (fr["time"].AsFloat() > ad.duration) ad.duration = fr["time"].AsFloat();
                }
                ad.events = list.ToArray();
            }
            else ad.events = System.Array.Empty<EventKeyframe>();

            var ikNode = anim["ik"];
            var ikAnims = new List<IkAnim>();
            if (ikNode != null && ikNode.obj != null)
            {
                foreach (var kv in ikNode.obj)
                {
                    // 必须按**约束名**匹配 setup 里的 ik 数组：动画里 ik 的书写顺序与 setup 未必一致，
                    // 原来按枚举顺序自增会把 mix 打到别的约束上。
                    int ikIdx = -1;
                    if (setupIks != null)
                        for (int q = 0; q < setupIks.Length; ++q)
                            if (setupIks[q].name == kv.Key) { ikIdx = q; break; }
                    if (ikIdx < 0) ikIdx = Mathf.Min(ikAnims.Count, setupIks != null ? setupIks.Length - 1 : 0);

                    var mixKf = ParseFloatKeyframes(kv.Value["mix"], "mix");
                    ikAnims.Add(new IkAnim { ikIndex = ikIdx, mix = mixKf });
                    UpdateDuration(ref ad.duration, mixKf, null, null, null);
                }
            }
            ad.iks = ikAnims.ToArray();
            return ad;
        }

        /// <summary>
        /// 展开 Spine 的 drawOrder 关键帧。offsets 为 [{"slot":"head","offset":-9}, ...]
        /// （也兼容旧的 [下标, 偏移] 数组形式）：语义 = 该槽位移动到「原下标 + offset」这个位次，
        /// 未提及的槽位按原相对顺序补空位；offsets 为 null 表示该帧恢复默认顺序。
        /// 展开规则见 Hao2DConvertUtil.ExpandDrawOrder（与 DB zOrder 共用）。
        /// </summary>
        static int[] ResolveDrawOrder(JNode offsets, int slotCount, Dictionary<string, int> slotNameToIndex)
        {
            if (offsets == null || offsets.arr == null)
            {
                var identity = new int[slotCount];
                for (int i = 0; i < slotCount; ++i) identity[i] = i;
                return identity;
            }

            var indices = new List<int>();
            var amounts = new List<int>();
            for (int i = 0; i < offsets.Count; ++i)
            {
                var off = offsets[i];
                var slotNode = off["slot"];
                int slotIndex, amount;
                if (slotNode != null && !slotNode.IsNull())
                {
                    string nm = slotNode.AsString();
                    if (string.IsNullOrEmpty(nm) || !slotNameToIndex.TryGetValue(nm, out slotIndex)) continue;
                    amount = off["offset"].AsInt();
                }
                else
                {
                    slotIndex = off[0].AsInt();
                    amount = off[1].AsInt();
                }
                indices.Add(slotIndex);
                amounts.Add(amount);
            }
            return Hao2DConvertUtil.ExpandDrawOrder(indices, amounts, slotCount);
        }

        static void UpdateDuration(ref float dur, FloatKeyframe[] r, Float2Keyframe[] t, Float2Keyframe[] s, Float2Keyframe[] sh)
        {
            float m = dur;
            if (r != null) for (int i = 0; i < r.Length; ++i) if (r[i].time > m) m = r[i].time;
            if (t != null) for (int i = 0; i < t.Length; ++i) if (t[i].time > m) m = t[i].time;
            if (s != null) for (int i = 0; i < s.Length; ++i) if (s[i].time > m) m = s[i].time;
            if (sh != null) for (int i = 0; i < sh.Length; ++i) if (sh[i].time > m) m = sh[i].time;
            dur = m;
        }

        static FloatKeyframe[] ParseFloatKeyframes(JNode node, string valueKey)
        {
            if (node == null || node.arr == null) return null;
            var list = new List<FloatKeyframe>();
            for (int i = 0; i < node.Count; ++i)
            {
                var fr = node[i];
                var e = SpineEasing(fr);
                list.Add(new FloatKeyframe { time = fr["time"].AsFloat(), value = fr[valueKey].AsFloat(), easing = e.easing, curve = e.curve });
            }
            return list.ToArray();
        }

        // 把「相对 setup 的增量」烘焙成绝对值（运行期为替换式采样，见 AnimationPlayer.SampleInto）
        static FloatKeyframe[] BakeAdd(FloatKeyframe[] kf, float setup)
        {
            if (kf == null) return null;
            for (int i = 0; i < kf.Length; ++i) kf[i].value += setup;
            return kf;
        }

        static Float2Keyframe[] BakeAdd(Float2Keyframe[] kf, float2 setup)
        {
            if (kf == null) return null;
            for (int i = 0; i < kf.Length; ++i) kf[i].value = kf[i].value + setup;
            return kf;
        }

        static Float2Keyframe[] BakeMul(Float2Keyframe[] kf, float2 setup)
        {
            if (kf == null) return null;
            for (int i = 0; i < kf.Length; ++i) kf[i].value = kf[i].value * setup;
            return kf;
        }

        static Float2Keyframe[] ParseFloat2Keyframes(JNode node, float scale = 1f)
        {
            if (node == null || node.arr == null) return null;
            var list = new List<Float2Keyframe>();
            for (int i = 0; i < node.Count; ++i)
            {
                var fr = node[i];
                var e = SpineEasing(fr);
                list.Add(new Float2Keyframe { time = fr["time"].AsFloat(), value = new float2(fr["x"].AsFloat(), fr["y"].AsFloat()) * scale, easing = e.easing, curve = e.curve });
            }
            return list.ToArray();
        }

        static ColorKeyframe[] ParseColorKeyframes(JNode node)
        {
            if (node == null || node.arr == null) return null;
            var list = new List<ColorKeyframe>();
            for (int i = 0; i < node.Count; ++i)
            {
                var fr = node[i];
                var e = SpineEasing(fr);
                list.Add(new ColorKeyframe { time = fr["time"].AsFloat(), value = ParseHex(fr["color"].AsString("FFFFFFFF")), easing = e.easing, curve = e.curve });
            }
            return list.ToArray();
        }

        static IntKeyframe[] ParseAttachmentKeyframes(JNode node, Dictionary<string, int> nameToIndex, int defaultIndex, List<string> names)
        {
            if (names != null) names.Clear();
            if (node == null || node.arr == null) return null;
            var list = new List<IntKeyframe>();
            for (int i = 0; i < node.Count; ++i)
            {
                var fr = node[i];
                string attName = fr["name"].AsString();
                int idx;
                if (string.IsNullOrEmpty(attName)) idx = HiddenDisplayIndex;                       // 不挂附件 = 隐藏
                else if (nameToIndex != null && nameToIndex.TryGetValue(attName, out var v)) idx = v;
                // 名字不在默认皮肤里（只存在于其它皮肤，例如 goblins 的 goblin / goblingirl）：
                // 不能丢帧，否则运行期无从解析；这里保留该帧并记下名字，运行期按当前皮肤解析，
                // 解析不到时用 defaultIndex 兜底（≈ 保持 setup 显示），不改变原有表现。
                else idx = defaultIndex;
                // 显示下标是阶跃量（SampleInt 本身不插值），easing 固定 Stepped
                list.Add(new IntKeyframe { time = fr["time"].AsFloat(), value = idx, easing = Easing.Stepped });
                // 同时留一份附件名：运行期按它 + 当前皮肤重新解析下标（换皮肤后时间线切的附件才是对的）
                if (names != null) names.Add(string.IsNullOrEmpty(attName) ? "" : attName);
            }
            if (list.Count == 0) return null;
            // 首帧晚于 0 时补一个默认值，避免 0 时刻就套用了首个关键帧
            if (list[0].time > 0f)
            {
                list.Insert(0, new IntKeyframe { time = 0f, value = defaultIndex, easing = Easing.Stepped });
                if (names != null) names.Insert(0, "");                                           // 空名 = 用下标兜底
            }
            return list.ToArray();
        }

        static (Easing easing, float[] curve) SpineEasing(JNode fr)
        {
            var c = fr["curve"];
            // 形式一（3.3 / 4.x）：curve 是数组 [cx1, cy1, cx2, cy2]
            var curve = ToFloatArray(c);
            if (curve != null && curve.Length >= 4) return (Easing.Bezier, curve);
            // 形式二（3.8 的紧凑写法）：curve = cx1（数字），其余拆到 c2 / c3 / c4；
            //   cy1 缺省 0、cx2 / cy2 缺省 1（见官方 JSON 格式说明）。
            // 原来的实现只认数组，3.8 的曲线会被当成 Linear（缓动不对，但不影响显示）。
            if (c != null && c.t == JNode.T.Num)
                return (Easing.Bezier, new[]
                {
                    c.AsFloat(0f), fr["c2"].AsFloat(0f), fr["c3"].AsFloat(1f), fr["c4"].AsFloat(1f)
                });
            if (c != null && c.t == JNode.T.Str && c.AsString(null) == "stepped") return (Easing.Stepped, null);
            return (Easing.Linear, null);
        }

        static Color ParseHex(string hex)
        {
            if (string.IsNullOrEmpty(hex)) return Color.white;
            hex = hex.TrimStart('#');
            if (hex.Length == 6) hex = hex + "FF";
            if (hex.Length < 8) return Color.white;
            float r = Hex(hex.Substring(0, 2)) / 255f;
            float g = Hex(hex.Substring(2, 2)) / 255f;
            float b = Hex(hex.Substring(4, 2)) / 255f;
            float a = Hex(hex.Substring(6, 2)) / 255f;
            return new Color(r, g, b, a);
        }

        static int Hex(string s)
        {
            int v = 0;
            for (int i = 0; i < s.Length; ++i) { v <<= 4; char c = s[i]; v += (c >= '0' && c <= '9') ? c - '0' : (c >= 'a' && c <= 'f') ? c - 'a' + 10 : (c >= 'A' && c <= 'F') ? c - 'A' + 10 : 0; }
            return v;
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
