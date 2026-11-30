using System;
using System.Collections.Generic;
using System.IO;
using Unity.Mathematics;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// Hao2DEditor「导出运行时」产物（<c>*_ske.json</c>，<c>format = "hao2d-ske"</c>）→ <see cref="Hao2DAsset"/>。
    ///
    /// 与 DragonBones / Spine 转换器的区别：这份 JSON 就是编辑器内部 RuntimeAsset 的直接序列化，
    /// 字段与 <c>.hao2d</c> v9 一一对应 —— 骨骼已拓扑排序、位置已是世界单位（**不再 /100**）、
    /// UV 已重映射到本次导出的图集页。所以这里是「同构直填」，不做几何 / 单位 / UV 换算，
    /// 只把 JSON 形态转成 C# 结构，注意三处形态差异：
    /// <list type="bullet">
    /// <item><c>uvs</c> / <c>vertices</c> / <c>bindposes</c> 是扁平数组，要按 2 / 16 个一组还原；</item>
    /// <item><c>frameSize</c> 只用于编辑器显示，**不进二进制**（写进去会让后续段整体错位）；</item>
    /// <item><c>constraints</c> 里只有 IK 能落盘（<c>iks</c> 段），动画的 IK 轨道直接读 <c>animations[].iks</c>。</item>
    /// </list>
    /// 不写盘、不碰资源导入（由 <see cref="Hao2DConverterMenu"/> 负责）。
    /// </summary>
    public static class RuntimeSkeConverter
    {
        /// <summary>运行时骨骼数据的格式标识（与 Hao2DEditor 的 runtimeSkeJson.ts 一致）。</summary>
        public const string FormatTag = "hao2d-ske";

        /// <summary>运行时导出的骨骼文件名后缀：<c>Foo_ske.json</c> → 输出 <c>Foo.hao2d</c>。</summary>
        public const string SkeletonFileSuffix = "_ske";

        public struct ConvertResult
        {
            /// <summary>填好的资源。调用方负责 <see cref="Hao2DCodec.Write"/> 后销毁。</summary>
            public Hao2DAsset asset;
            /// <summary>能力差异 / 数据缺失提示（不中断转换）。</summary>
            public List<string> warnings;
        }

        /// <summary>内容判别：选中 JSON 是否是「导出运行时」的骨骼数据。与菜单里的 DB/Spine 判别同一风格。</summary>
        public static bool IsRuntimeSke(string jsonText)
        {
            return !string.IsNullOrEmpty(jsonText) && jsonText.Contains("\"" + FormatTag + "\"");
        }

        /// <summary>
        /// <c>&lt;骨架&gt;_ske.json</c> → <c>&lt;骨架&gt;.hao2d</c>（同名会覆盖，保住原 GUID）。
        /// 后缀为空时退回骨架名（清洗成合法文件名）。
        /// </summary>
        public static string OutputNameFor(string skeFileName, string armatureName)
        {
            string stem = Path.GetFileNameWithoutExtension(skeFileName ?? string.Empty);
            if (stem.EndsWith(SkeletonFileSuffix, StringComparison.OrdinalIgnoreCase))
                stem = stem.Substring(0, stem.Length - SkeletonFileSuffix.Length);
            if (string.IsNullOrEmpty(stem)) stem = SanitizeFileName(armatureName);
            if (string.IsNullOrEmpty(stem)) stem = "armature";
            return stem;
        }

        /// <summary>
        /// 解析 <c>*_ske.json</c>。格式 / 版本不符直接抛 <see cref="InvalidDataException"/>（与运行时加载端一致），
        /// 其余数据问题记入 <see cref="ConvertResult.warnings"/> 并尽量继续。
        /// </summary>
        /// <param name="skeJsonText">骨骼数据文本。</param>
        /// <param name="folderPath">工程内同目录（用于嵌套骨架 / 图集页存在性检查，可为空）。</param>
        public static ConvertResult Convert(string skeJsonText, string folderPath)
        {
            var warnings = new List<string>();
            var asset = ScriptableObject.CreateInstance<Hao2DAsset>();
            bool done = false;
            try
            {
                FillAsset(asset, skeJsonText, folderPath, warnings);
                done = true;
            }
            finally
            {
                // 解析中途抛错时不要留下孤儿 ScriptableObject
                if (!done) UnityEngine.Object.DestroyImmediate(asset, false);
            }
            return new ConvertResult { asset = asset, warnings = warnings };
        }

        /// <summary>
        /// 把 <c>*_ske.json</c> 填进已有资源（不创建 / 不销毁对象）。
        /// 供 <see cref="Convert"/> 与自动化校验复用；纯数据操作，不碰 AssetDatabase。
        /// </summary>
        public static void FillAsset(Hao2DAsset asset, string skeJsonText, string folderPath, List<string> warnings)
        {
            // 用 ReferenceEquals 而不是 ==：UnityEngine.Object 重载了 ==，对「没有 native 实例」的
            // 对象会返回 true（离线校验时会用 GetUninitializedObject 造对象，那种比较会误判为 null）
            if (ReferenceEquals(asset, null)) throw new ArgumentNullException(nameof(asset));
            if (warnings == null) throw new ArgumentNullException(nameof(warnings));
            if (string.IsNullOrEmpty(skeJsonText)) throw new InvalidDataException("Hao2D: 骨骼数据为空");

            var root = JNode.Parse(skeJsonText);
            string format = root["format"].AsString(string.Empty);
            if (format != FormatTag)
                throw new InvalidDataException("Hao2D: 不是 " + FormatTag + " 格式的骨骼数据（format = \"" + format + "\"）");

            int version = root["version"].AsInt(0);
            // v3 新增 runtimeIK / runtimePhysics / 骨架级风向重力；v1 / v2 仍然能读（字段缺省按 true / 默认方向）
            if (version < 1 || version > 3)
                throw new InvalidDataException("Hao2D: 不支持的 hao2d-ske 版本 " + version + "（仅支持 1 / 2 / 3）");

            Fill(asset, root, folderPath, warnings);
        }

        // ============================== 顶层 ==============================

        static void Fill(Hao2DAsset asset, JNode root, string folderPath, List<string> warnings)
        {
            asset.armatureName = root["armatureName"].AsString(string.Empty);
            if (string.IsNullOrEmpty(asset.armatureName)) asset.armatureName = "armature";

            float fps = root["frameRate"].AsFloat(60f);
            if (!(fps > 0f))
            {
                fps = 60f;
                warnings.Add("frameRate 缺失或非法，已按 60 处理");
            }
            asset.frameRate = fps;

            int dataType = root["dataType"].AsInt((int)AnimType.DragonBone);
            if (dataType != (int)AnimType.DragonBone && dataType != (int)AnimType.Spine)
            {
                warnings.Add("未知的 dataType（" + dataType + "），已按 DragonBone 处理");
                dataType = (int)AnimType.DragonBone;
            }
            asset.dataType = (AnimType)dataType;

            // v3：运行期开关必须带过来。Spine 烘焙资源是 false（约束效果已在骨骼轨道里），
            // 漏读会让 AnimationPlayer 再跑一遍 IkSolver，姿势和编辑器 / 预览对不上。
            asset.runtimeIK = root["runtimeIK"].AsBool(true);
            asset.runtimePhysics = root["runtimePhysics"].AsBool(true);

            asset.textureNames = ReadStrings(root["textureNames"]);
            asset.bones = ReadBones(root["bones"], warnings);
            int boneCount = asset.bones.Length;

            asset.slots = ReadSlots(root["slots"], boneCount, warnings);
            int slotCount = asset.slots.Length;

            asset.skins = ReadSkins(root["skins"], warnings);
            asset.iks = ReadIks(root["constraints"], boneCount, warnings, out PhysicsData[] physicsData);
            asset.physics = physicsData;
            asset.windX = root["windX"].AsFloat(1f);
            asset.windY = root["windY"].AsFloat(0f);
            asset.gravityX = root["gravityX"].AsFloat(0f);
            asset.gravityY = root["gravityY"].AsFloat(1f);
            asset.animations = ReadAnimations(
                root["animations"], boneCount, slotCount, asset.iks.Length, asset.physics.Length, warnings);
            asset.bindposes = ReadMatrices(root["bindposes"]);
            if (asset.bindposes.Length != boneCount)
            {
                warnings.Add("bindposes 数量（" + asset.bindposes.Length + "）与骨骼数（" + boneCount +
                             "）不一致：加权网格的蒙皮可能错位");
            }

            // 默认皮肤：下标夹取到合法范围（编辑器导出时可能指向已被删掉的皮肤）
            int skinIndex = root["defaultSkinIndex"].AsInt(0);
            if (asset.skins.Length == 0) skinIndex = 0;
            else if (skinIndex < 0 || skinIndex >= asset.skins.Length)
            {
                warnings.Add("defaultSkinIndex（" + skinIndex + "）越界，已改用 0");
                skinIndex = 0;
            }
            asset.defaultSkinIndex = skinIndex;
            asset.defaultSkin = root["defaultSkin"].AsString(string.Empty);

            if (asset.textureNames.Length == 0) warnings.Add("图集页清单为空：角色会以纯色块渲染");
            CheckNested(root["nested"], folderPath, warnings);
        }

        // ============================== 骨骼 / 插槽 ==============================

        static BoneData[] ReadBones(JNode node, List<string> warnings)
        {
            int n = node.Count;
            var bones = new BoneData[n];
            int badParent = 0;
            for (int i = 0; i < n; ++i)
            {
                var b = node[i];
                int parent = b["parentIndex"].AsInt(-1);
                // 数据里已按拓扑序排好；父下标必须小于自身，否则按根骨骼处理（防运行期 FK 死循环 / 越界）
                if (parent >= i)
                {
                    parent = -1;
                    ++badParent;
                }
                bones[i] = new BoneData
                {
                    name = b["name"].AsString("bone" + i),
                    parentIndex = parent,
                    localPosition = ReadVec2(b["localPosition"], float2.zero),
                    rotation = b["rotation"].AsFloat(),
                    localScale = ReadVec2(b["localScale"], new float2(1f, 1f)),
                    localShear = ReadVec2(b["localShear"], float2.zero),
                    inheritRotation = b["inheritRotation"].AsBool(true),
                    inheritScale = b["inheritScale"].AsBool(true),
                    length = b["length"].AsFloat(),
                };
            }
            if (badParent > 0) warnings.Add(badParent + " 根骨骼的 parentIndex 非法（父下标不早于自身），已按根骨骼处理");
            if (n == 0) warnings.Add("骨骼数据为空");
            return bones;
        }

        static SlotData[] ReadSlots(JNode node, int boneCount, List<string> warnings)
        {
            int n = node.Count;
            var slots = new SlotData[n];
            int badBone = 0;
            int badBlend = 0;
            var hidden = new List<string>();
            for (int i = 0; i < n; ++i)
            {
                var s = node[i];
                int boneIndex = s["boneIndex"].AsInt(-1);
                if (boneIndex < 0 || boneIndex >= boneCount)
                {
                    boneIndex = 0;
                    ++badBone;
                }
                int blend = s["blendMode"].AsInt((int)BlendMode.Normal);
                if (blend < (int)BlendMode.Normal || blend > (int)BlendMode.None)
                {
                    blend = (int)BlendMode.Normal;
                    ++badBlend;
                }
                // setup 可见性（编辑器层级树的眼睛）不在 .hao2d 二进制里 —— SlotData 没有该字段，
                // 这里只收集起来给告警：Unity 侧这些插槽仍会显示
                if (!s["visible"].AsBool(true)) hidden.Add(s["name"].AsString("slot" + i));
                slots[i] = new SlotData
                {
                    name = s["name"].AsString("slot" + i),
                    boneIndex = boneIndex,
                    color = ReadColor(s["color"], Color.white),
                    blendMode = (BlendMode)blend,
                    defaultDisplayIndex = s["defaultDisplayIndex"].AsInt(-1),
                    defaultZOrder = s["defaultZOrder"].AsInt(i),
                    z = s["z"].AsFloat(),
                    setupAttachment = s["setupAttachment"].AsString(string.Empty),
                };
            }
            if (badBone > 0) warnings.Add(badBone + " 个插槽的 boneIndex 越界，已指到根骨骼");
            if (badBlend > 0) warnings.Add(badBlend + " 个插槽的 blendMode 未知，已按 Normal 处理");
            if (hidden.Count > 0)
                warnings.Add(hidden.Count + " 个插槽在编辑器里被隐藏（" + string.Join("、", hidden) +
                             "）：.hao2d 不携带该状态，Unity 侧仍会显示");
            return slots;
        }

        // ============================== 皮肤 / 附件 ==============================

        static SkinData[] ReadSkins(JNode node, List<string> warnings)
        {
            int n = node.Count;
            var skins = new SkinData[n];
            int badType = 0;
            for (int i = 0; i < n; ++i)
            {
                var s = node[i];
                var slotNodes = s["slots"];
                int slotCount = slotNodes.Count;
                var skinSlots = new SkinSlotData[slotCount];
                for (int j = 0; j < slotCount; ++j)
                {
                    var ss = slotNodes[j];
                    var attNodes = ss["attachments"];
                    int attCount = attNodes.Count;
                    var attachments = new AttachmentData[attCount];
                    for (int k = 0; k < attCount; ++k)
                        attachments[k] = ReadAttachment(attNodes[k], ref badType);
                    skinSlots[j] = new SkinSlotData
                    {
                        slotName = ss["slotName"].AsString(string.Empty),
                        attachments = attachments,
                    };
                }
                skins[i] = new SkinData
                {
                    name = s["name"].AsString("skin" + i),
                    slots = skinSlots,
                };
            }
            if (badType > 0) warnings.Add(badType + " 个附件的 type 未知，已按 Region 处理");
            if (n == 0) warnings.Add("皮肤数据为空：角色不会显示任何部件");
            return skins;
        }

        static AttachmentData ReadAttachment(JNode n, ref int badType)
        {
            int type = n["type"].AsInt((int)AttachmentType.Region);
            if (type < (int)AttachmentType.Region || type > (int)AttachmentType.Armature)
            {
                type = (int)AttachmentType.Region;
                ++badType;
            }
            return new AttachmentData
            {
                name = n["name"].AsString(string.Empty),
                type = (AttachmentType)type,
                position = ReadVec2(n["position"], float2.zero),
                rotation = n["rotation"].AsFloat(),
                scale = ReadVec2(n["scale"], new float2(1f, 1f)),
                size = ReadVec2(n["size"], float2.zero),
                // 注意：JSON 里还有 frameSize（未裁剪原图尺寸），只给编辑器画框用，Hao2DCodec 没有这个字段
                contentOffset = ReadVec2(n["contentOffset"], float2.zero),
                color = ReadColor(n["color"], Color.white),
                textureName = n["textureName"].AsString(string.Empty),
                uvs = ReadVec2Array(n["uvs"]),
                vertices = ReadVec2Array(n["vertices"]),
                triangles = ReadInts(n["triangles"]),
                edges = ReadInts(n["edges"]),
                hull = n["hull"].AsInt(0),
                weights = ReadWeights(n["weights"]),
                ffdInBoneSpace = n["ffdInBoneSpace"].AsBool(false),
                linkedMeshSkin = n["linkedMeshSkin"].AsString(string.Empty),
                linkedMeshAttachment = n["linkedMeshAttachment"].AsString(string.Empty),
                clipEndSlot = n["clipEndSlot"].AsString(string.Empty),
                clipInverse = n["clipInverse"].AsBool(false),
                clipConvex = n["clipConvex"].AsBool(false),
                subArmature = n["subArmature"].AsString(string.Empty),
                subAnimation = n["subAnimation"].AsString(string.Empty),
                subPlayTimes = n["subPlayTimes"].AsInt(0),
                subOffset = n["subOffset"].AsFloat(),
                subSpeed = n["subSpeed"].AsFloat(1f),
            };
        }

        static VertexWeight[] ReadWeights(JNode node)
        {
            int n = node.Count;
            var arr = new VertexWeight[n];
            for (int i = 0; i < n; ++i)
            {
                var w = node[i];
                arr[i] = new VertexWeight
                {
                    b0 = w["b0"].AsInt(0),
                    b1 = w["b1"].AsInt(0),
                    b2 = w["b2"].AsInt(0),
                    b3 = w["b3"].AsInt(0),
                    lx0 = w["lx0"].AsFloat(), ly0 = w["ly0"].AsFloat(),
                    lx1 = w["lx1"].AsFloat(), ly1 = w["ly1"].AsFloat(),
                    lx2 = w["lx2"].AsFloat(), ly2 = w["ly2"].AsFloat(),
                    lx3 = w["lx3"].AsFloat(), ly3 = w["ly3"].AsFloat(),
                    w0 = w["w0"].AsFloat(), w1 = w["w1"].AsFloat(),
                    w2 = w["w2"].AsFloat(), w3 = w["w3"].AsFloat(),
                };
            }
            return arr;
        }

        // ============================== 约束 ==============================

        static IkData[] ReadIks(JNode node, int boneCount, List<string> warnings, out PhysicsData[] physics)
        {
            int n = node.Count;
            var iks = new List<IkData>(n);
            var phys = new List<PhysicsData>();
            var dropped = new List<string>();
            for (int i = 0; i < n; ++i)
            {
                var c = node[i];
                string type = c["type"].AsString(string.Empty);
                if (type == "physics")
                {
                    var bonesRaw = ReadInts(c["boneIndices"]);
                    int bone = bonesRaw.Length > 0 ? bonesRaw[0] : -1;
                    if (bone < 0 || bone >= boneCount)
                    {
                        dropped.Add(c["name"].AsString("physics" + i) + "(骨骼不存在)");
                        continue;
                    }
                    int scaleYMode = Mathf.Clamp(c["scaleYMode"].AsInt(1), 0, 2);
                    phys.Add(new PhysicsData
                    {
                        name = c["name"].AsString("physics" + i),
                        boneIndex = bone,
                        x = c["x"].AsFloat(),
                        y = c["y"].AsFloat(),
                        rotate = c["rotate"].AsFloat(),
                        scaleX = c["scaleX"].AsFloat(),
                        shearX = c["shearX"].AsFloat(),
                        limit = c["limit"].AsFloat(0.1f),
                        step = c["step"].AsFloat(1f / 60f),
                        scaleYMode = scaleYMode,
                        inertiaGlobal = c["inertiaGlobal"].AsBool(false),
                        strengthGlobal = c["strengthGlobal"].AsBool(false),
                        dampingGlobal = c["dampingGlobal"].AsBool(false),
                        massGlobal = c["massGlobal"].AsBool(false),
                        windGlobal = c["windGlobal"].AsBool(false),
                        gravityGlobal = c["gravityGlobal"].AsBool(false),
                        mixGlobal = c["mixGlobal"].AsBool(false),
                        inertia = c["inertia"].AsFloat(0.5f),
                        strength = c["strength"].AsFloat(100f),
                        damping = c["damping"].AsFloat(0.85f),
                        mass = c["mass"].AsFloat(1f),
                        wind = c["wind"].AsFloat(),
                        gravity = c["gravity"].AsFloat(),
                        mix = c["mix"].AsFloat(1f)
                    });
                    continue;
                }
                if (type != "ik")
                {
                    // 变换 / 路径约束在 .hao2d v10 里仍没有对应数据段
                    dropped.Add(c["name"].AsString("constraint" + i) + "(" + type + ")");
                    continue;
                }
                var bones = ReadInts(c["boneIndices"]);
                int valid = 0;
                for (int j = 0; j < bones.Length; ++j)
                    if (bones[j] >= 0 && bones[j] < boneCount) bones[valid++] = bones[j];
                if (valid != bones.Length)
                {
                    var trimmed = new int[valid];
                    Array.Copy(bones, trimmed, valid);
                    bones = trimmed;
                }
                if (bones.Length == 0)
                {
                    dropped.Add(c["name"].AsString("ik" + i) + "(无有效骨骼链)");
                    continue;
                }
                int target = c["targetBoneIndex"].AsInt(-1);
                if (target >= boneCount) target = -1;

                iks.Add(new IkData
                {
                    name = c["name"].AsString("ik" + i),
                    boneIndices = bones,
                    targetBoneIndex = target,
                    mix = c["mix"].AsFloat(1f),
                    bendSign = c["bendSign"].AsFloat(1f) >= 0f ? (sbyte)1 : (sbyte)-1,
                    useBoneLength = c["useBoneLength"].AsBool(false),
                    // compress / stretch / softness 在 .hao2d 里没有对应字段，丢弃
                });
            }
            if (dropped.Count > 0)
            {
                warnings.Add(".hao2d 只能表达 IK / 物理约束：已丢弃 " + dropped.Count + " 个变换 / 路径 / 无效约束（" +
                             string.Join("、", dropped) + "），Unity 侧不会有这些约束");
            }
            physics = phys.ToArray();
            return iks.ToArray();
        }

        // ============================== 动画 ==============================

        static AnimData[] ReadAnimations(
            JNode node, int boneCount, int slotCount, int ikCount, int physicsCount, List<string> warnings)
        {
            int n = node.Count;
            var anims = new AnimData[n];
            int constraintTracks = 0;
            for (int i = 0; i < n; ++i)
            {
                var a = node[i];
                string name = a["name"].AsString("animation" + i);
                if (a["constraints"].Count > 0) ++constraintTracks;

                anims[i] = new AnimData
                {
                    name = name,
                    duration = a["duration"].AsFloat(0f),
                    bones = ReadBoneAnims(a["bones"], boneCount, name, warnings),
                    slots = ReadSlotAnims(a["slots"], slotCount, name, warnings),
                    deforms = ReadDeformAnims(a["deforms"], slotCount, name, warnings),
                    drawOrder = ReadDrawOrder(a["drawOrder"]),
                    events = ReadEvents(a["events"]),
                    // 编辑器 compile 时已同步产出 Unity 风格轨道：ikIndex 就是「constraints 里 ik 过滤后的下标」
                    iks = ReadIkAnims(a["iks"], ikCount, name, warnings),
                    physics = ReadPhysicsAnims(a["physics"], physicsCount, name, warnings),
                    physicsGlobal = ReadPhysicsGlobal(a["physicsGlobal"]),
                };
            }
            if (constraintTracks > 0)
            {
                warnings.Add(constraintTracks + " 个动画含约束关键帧轨道：.hao2d 只保留 IK 的 mix（iks 段）与物理轨道，" +
                             "变换 / 路径约束的参数与关键帧不会导出");
            }
            return anims;
        }

        static PhysicsAnim[] ReadPhysicsAnims(JNode node, int physicsCount, string animName, List<string> warnings)
        {
            int n = node.Count;
            var arr = new PhysicsAnim[n];
            int count = 0;
            int dropped = 0;
            for (int i = 0; i < n; ++i)
            {
                var t = node[i];
                int index = t["physicsIndex"].AsInt(-1);
                if (index < 0 || index >= physicsCount)
                {
                    ++dropped;
                    continue;
                }
                arr[count++] = new PhysicsAnim
                {
                    physicsIndex = index,
                    reset = ReadFloats(t["reset"]),
                    inertia = ReadFloatKeys(t["inertia"]),
                    strength = ReadFloatKeys(t["strength"]),
                    damping = ReadFloatKeys(t["damping"]),
                    mass = ReadFloatKeys(t["mass"]),
                    wind = ReadFloatKeys(t["wind"]),
                    gravity = ReadFloatKeys(t["gravity"]),
                    mix = ReadFloatKeys(t["mix"])
                };
            }
            if (dropped > 0) WarnDropped(warnings, animName, dropped, "物理轨道");
            if (count == n) return arr;
            var trimmed = new PhysicsAnim[count];
            Array.Copy(arr, trimmed, count);
            return trimmed;
        }

        static PhysicsGlobalAnim ReadPhysicsGlobal(JNode node)
        {
            PhysicsGlobalAnim g;
            g.inertia = ReadFloatKeys(node["inertia"]);
            g.strength = ReadFloatKeys(node["strength"]);
            g.damping = ReadFloatKeys(node["damping"]);
            g.mass = ReadFloatKeys(node["mass"]);
            g.wind = ReadFloatKeys(node["wind"]);
            g.gravity = ReadFloatKeys(node["gravity"]);
            g.mix = ReadFloatKeys(node["mix"]);
            return g;
        }

        static BoneAnim[] ReadBoneAnims(JNode node, int boneCount, string animName, List<string> warnings)
        {
            int n = node.Count;
            var arr = new BoneAnim[n];
            int count = 0;
            int dropped = 0;
            for (int i = 0; i < n; ++i)
            {
                var b = node[i];
                int boneIndex = b["boneIndex"].AsInt(-1);
                if (boneIndex < 0 || boneIndex >= boneCount)
                {
                    ++dropped;
                    continue;
                }
                arr[count++] = new BoneAnim
                {
                    boneIndex = boneIndex,
                    translate = ReadFloat2Keys(b["translate"]),
                    rotate = ReadFloatKeys(b["rotate"]),
                    scale = ReadFloat2Keys(b["scale"]),
                    shear = ReadFloat2Keys(b["shear"]),
                };
            }
            if (dropped > 0) WarnDropped(warnings, animName, dropped, "骨骼轨道");
            if (count == n) return arr;
            var trimmed = new BoneAnim[count];
            Array.Copy(arr, trimmed, count);
            return trimmed;
        }

        static SlotAnim[] ReadSlotAnims(JNode node, int slotCount, string animName, List<string> warnings)
        {
            int n = node.Count;
            var arr = new SlotAnim[n];
            int count = 0;
            int dropped = 0;
            for (int i = 0; i < n; ++i)
            {
                var s = node[i];
                int slotIndex = s["slotIndex"].AsInt(-1);
                if (slotIndex < 0 || slotIndex >= slotCount)
                {
                    ++dropped;
                    continue;
                }
                arr[count++] = new SlotAnim
                {
                    slotIndex = slotIndex,
                    color = ReadColorKeys(s["color"]),
                    displayIndex = ReadIntKeys(s["displayIndex"]),
                    displayAttachment = ReadStrings(s["displayAttachment"]),
                    visible = ReadIntKeys(s["visible"]),
                    subArmature = ReadSubArmatureKeys(s["subArmature"]),
                };
            }
            if (dropped > 0) WarnDropped(warnings, animName, dropped, "插槽轨道");
            if (count == n) return arr;
            var trimmed = new SlotAnim[count];
            Array.Copy(arr, trimmed, count);
            return trimmed;
        }

        static DeformAnim[] ReadDeformAnims(JNode node, int slotCount, string animName, List<string> warnings)
        {
            int n = node.Count;
            var arr = new DeformAnim[n];
            int count = 0;
            int dropped = 0;
            for (int i = 0; i < n; ++i)
            {
                var d = node[i];
                int slotIndex = d["slotIndex"].AsInt(-1);
                if (slotIndex < 0 || slotIndex >= slotCount)
                {
                    ++dropped;
                    continue;
                }
                var framesNode = d["frames"];
                int fn = framesNode.Count;
                var frames = new DeformKeyframe[fn];
                for (int k = 0; k < fn; ++k)
                {
                    var f = framesNode[k];
                    frames[k] = new DeformKeyframe
                    {
                        time = f["time"].AsFloat(),
                        offsets = ReadFloats(f["offsets"]),
                        vertexOffset = f["vertexOffset"].AsInt(0),
                        easing = ReadEasing(f["easing"]),
                        curve = ReadFloats(f["curve"]),
                    };
                }
                arr[count++] = new DeformAnim
                {
                    slotIndex = slotIndex,
                    attachmentName = d["attachmentName"].AsString(string.Empty),
                    // `skin`（轨道归属皮肤）不进 v9 二进制，运行期按「附件名是否在当前合并皮肤里」兜底
                    frames = frames,
                };
            }
            if (dropped > 0) WarnDropped(warnings, animName, dropped, "FFD 轨道");
            if (count == n) return arr;
            var trimmed = new DeformAnim[count];
            Array.Copy(arr, trimmed, count);
            return trimmed;
        }

        static IkAnim[] ReadIkAnims(JNode node, int ikCount, string animName, List<string> warnings)
        {
            int n = node.Count;
            var arr = new IkAnim[n];
            int count = 0;
            int dropped = 0;
            for (int i = 0; i < n; ++i)
            {
                var k = node[i];
                int ikIndex = k["ikIndex"].AsInt(-1);
                if (ikIndex < 0 || ikIndex >= ikCount)
                {
                    ++dropped;
                    continue;
                }
                arr[count++] = new IkAnim
                {
                    ikIndex = ikIndex,
                    mix = ReadFloatKeys(k["mix"]),
                };
            }
            if (dropped > 0) WarnDropped(warnings, animName, dropped, "IK 轨道");
            if (count == n) return arr;
            var trimmed = new IkAnim[count];
            Array.Copy(arr, trimmed, count);
            return trimmed;
        }

        static DrawOrderKeyframe[] ReadDrawOrder(JNode node)
        {
            int n = node.Count;
            var arr = new DrawOrderKeyframe[n];
            for (int i = 0; i < n; ++i)
            {
                var k = node[i];
                arr[i] = new DrawOrderKeyframe
                {
                    time = k["time"].AsFloat(),
                    order = ReadInts(k["order"]),
                };
            }
            return arr;
        }

        static EventKeyframe[] ReadEvents(JNode node)
        {
            int n = node.Count;
            var arr = new EventKeyframe[n];
            for (int i = 0; i < n; ++i)
            {
                var e = node[i];
                arr[i] = new EventKeyframe
                {
                    time = e["time"].AsFloat(),
                    name = e["name"].AsString(string.Empty),
                    stringParam = e["stringParam"].AsString(string.Empty),
                    intParam = e["intParam"].AsInt(0),
                    floatParam = e["floatParam"].AsFloat(0f),
                };
            }
            return arr;
        }

        // -------- 关键帧 --------

        static FloatKeyframe[] ReadFloatKeys(JNode node)
        {
            int n = node.Count;
            var arr = new FloatKeyframe[n];
            for (int i = 0; i < n; ++i)
            {
                var k = node[i];
                arr[i] = new FloatKeyframe
                {
                    time = k["time"].AsFloat(),
                    value = k["value"].AsFloat(),
                    easing = ReadEasing(k["easing"]),
                    curve = ReadFloats(k["curve"]),
                };
            }
            return arr;
        }

        static Float2Keyframe[] ReadFloat2Keys(JNode node)
        {
            int n = node.Count;
            var arr = new Float2Keyframe[n];
            for (int i = 0; i < n; ++i)
            {
                var k = node[i];
                arr[i] = new Float2Keyframe
                {
                    time = k["time"].AsFloat(),
                    value = ReadVec2(k["value"], float2.zero),
                    easing = ReadEasing(k["easing"]),
                    curve = ReadFloats(k["curve"]),
                };
            }
            return arr;
        }

        static ColorKeyframe[] ReadColorKeys(JNode node)
        {
            int n = node.Count;
            var arr = new ColorKeyframe[n];
            for (int i = 0; i < n; ++i)
            {
                var k = node[i];
                arr[i] = new ColorKeyframe
                {
                    time = k["time"].AsFloat(),
                    value = ReadColor(k["value"], Color.white),
                    easing = ReadEasing(k["easing"]),
                    curve = ReadFloats(k["curve"]),
                };
            }
            return arr;
        }

        static IntKeyframe[] ReadIntKeys(JNode node)
        {
            int n = node.Count;
            var arr = new IntKeyframe[n];
            for (int i = 0; i < n; ++i)
            {
                var k = node[i];
                arr[i] = new IntKeyframe
                {
                    time = k["time"].AsFloat(),
                    value = k["value"].AsInt(0),
                    easing = ReadEasing(k["easing"]),
                    curve = ReadFloats(k["curve"]),
                };
            }
            return arr;
        }

        static SubArmatureKeyframe[] ReadSubArmatureKeys(JNode node)
        {
            int n = node.Count;
            var arr = new SubArmatureKeyframe[n];
            for (int i = 0; i < n; ++i)
            {
                var k = node[i];
                arr[i] = new SubArmatureKeyframe
                {
                    time = k["time"].AsFloat(),
                    animation = k["animation"].AsString(string.Empty),
                    playTimes = k["playTimes"].AsInt(0),
                    offset = k["offset"].AsFloat(),
                    speed = k["speed"].AsFloat(1f),
                };
            }
            return arr;
        }

        static Easing ReadEasing(JNode node)
        {
            int e = node.AsInt((int)Easing.Linear);
            if (e < (int)Easing.Linear || e > (int)Easing.Bezier) return Easing.Linear;
            return (Easing)e;
        }

        // ============================== 数组读取 ==============================

        static float[] ReadFloats(JNode node)
        {
            int n = node.Count;
            if (n == 0) return Array.Empty<float>();
            var arr = new float[n];
            for (int i = 0; i < n; ++i) arr[i] = node[i].AsFloat();
            return arr;
        }

        static int[] ReadInts(JNode node)
        {
            int n = node.Count;
            if (n == 0) return Array.Empty<int>();
            var arr = new int[n];
            for (int i = 0; i < n; ++i) arr[i] = node[i].AsInt();
            return arr;
        }

        static string[] ReadStrings(JNode node)
        {
            int n = node.Count;
            if (n == 0) return Array.Empty<string>();
            var arr = new string[n];
            for (int i = 0; i < n; ++i) arr[i] = node[i].AsString(string.Empty);
            return arr;
        }

        /// <summary>
        /// 扁平数组 [x0,y0,x1,y1,...] → float2[]；也兼容 [[x,y],...] 的写法。
        /// 附件 uvs / vertices 在运行时导出里是 `Array.from(Float32Array)`，即扁平。
        /// </summary>
        static float2[] ReadVec2Array(JNode node)
        {
            int n = node.Count;
            if (n == 0) return Array.Empty<float2>();

            if (node[0].t == JNode.T.Arr)
            {
                var pairs = new float2[n];
                for (int i = 0; i < n; ++i) pairs[i] = ReadVec2(node[i], float2.zero);
                return pairs;
            }

            int count = n / 2;
            if ((n & 1) != 0) --count;   // 奇数个分量：丢掉最后一个，避免越界
            if (count <= 0) return Array.Empty<float2>();
            var arr = new float2[count];
            for (int i = 0; i < count; ++i)
                arr[i] = new float2(node[i * 2].AsFloat(), node[i * 2 + 1].AsFloat());
            return arr;
        }

        /// <summary>bindposes：每 16 个 float 一组，按列主序（c0..c3）构造，与 Hao2DCodec.ReadMatrix 一致。</summary>
        static float4x4[] ReadMatrices(JNode node)
        {
            int n = node.Count;
            if (n == 0) return Array.Empty<float4x4>();

            if (node[0].t == JNode.T.Arr)
            {
                int rows = n;
                var nested = new float4x4[rows];
                for (int i = 0; i < rows; ++i)
                {
                    var r = node[i];
                    if (r.Count < 16) return Array.Empty<float4x4>();
                    nested[i] = MakeMatrix(r, 0);
                }
                return nested;
            }

            int count = n / 16;
            var arr = new float4x4[count];
            for (int i = 0; i < count; ++i) arr[i] = MakeMatrix(node, i * 16);
            return arr;
        }

        static float4x4 MakeMatrix(JNode node, int offset)
        {
            return new float4x4(
                new float4(node[offset].AsFloat(), node[offset + 1].AsFloat(), node[offset + 2].AsFloat(), node[offset + 3].AsFloat()),
                new float4(node[offset + 4].AsFloat(), node[offset + 5].AsFloat(), node[offset + 6].AsFloat(), node[offset + 7].AsFloat()),
                new float4(node[offset + 8].AsFloat(), node[offset + 9].AsFloat(), node[offset + 10].AsFloat(), node[offset + 11].AsFloat()),
                new float4(node[offset + 12].AsFloat(), node[offset + 13].AsFloat(), node[offset + 14].AsFloat(), node[offset + 15].AsFloat()));
        }

        /// <summary>位置 / 缩放类数组：[x,y]（兼容 {x,y} 对象写法）。</summary>
        static float2 ReadVec2(JNode node, float2 fallback)
        {
            if (node.t == JNode.T.Arr)
            {
                if (node.Count <= 0) return fallback;
                if (node.Count == 1) return new float2(node[0].AsFloat(), fallback.y);
                return new float2(node[0].AsFloat(), node[1].AsFloat());
            }
            if (node.t == JNode.T.Obj) return new float2(node["x"].AsFloat(fallback.x), node["y"].AsFloat(fallback.y));
            // 单个数字：当作 x
            if (node.t == JNode.T.Num) return new float2(node.AsFloat(), fallback.y);
            return fallback;
        }

        /// <summary>颜色：[r,g,b,a]（兼容 {r,g,b,a} 对象写法）。</summary>
        static Color ReadColor(JNode node, Color fallback)
        {
            if (node.t == JNode.T.Arr)
            {
                int n = node.Count;
                float r = n > 0 ? node[0].AsFloat(fallback.r) : fallback.r;
                float g = n > 1 ? node[1].AsFloat(fallback.g) : fallback.g;
                float b = n > 2 ? node[2].AsFloat(fallback.b) : fallback.b;
                float a = n > 3 ? node[3].AsFloat(fallback.a) : fallback.a;
                return new Color(r, g, b, a);
            }
            if (node.t == JNode.T.Obj)
            {
                return new Color(
                    node["r"].AsFloat(fallback.r),
                    node["g"].AsFloat(fallback.g),
                    node["b"].AsFloat(fallback.b),
                    node["a"].AsFloat(fallback.a));
            }
            return fallback;
        }

        // ============================== 校验 / 告警 ==============================

        static void CheckNested(JNode nestedNode, string folderPath, List<string> warnings)
        {
            int n = nestedNode.Count;
            if (n == 0 || string.IsNullOrEmpty(folderPath)) return;

            var missing = new List<string>();
            for (int i = 0; i < n; ++i)
            {
                var item = nestedNode[i];
                string file = item["file"].AsString(string.Empty);
                if (string.IsNullOrEmpty(file)) continue;
                string armature = item["armatureName"].AsString(string.Empty);
                string stem = OutputNameFor(file, armature);
                string path = Path.Combine(folderPath, stem + ".hao2d").Replace('\\', '/');
                if (!File.Exists(path)) missing.Add(armature + "（" + stem + ".hao2d）");
            }
            if (missing.Count > 0)
            {
                warnings.Add("嵌套子骨架还没转换成 .hao2d：" + string.Join("、", missing) +
                             "；请先转换它们对应的 *_ske.json，否则父骨架里这些 display 不渲染");
            }
        }

        static void WarnDropped(List<string> warnings, string animName, int dropped, string what)
        {
            warnings.Add("动画「" + animName + "」有 " + dropped + " 条" + what + "指向不存在的下标，已丢弃");
        }

        static string SanitizeFileName(string name)
        {
            if (string.IsNullOrEmpty(name)) return string.Empty;
            var bad = Path.GetInvalidFileNameChars();
            var sb = new System.Text.StringBuilder(name.Length);
            for (int i = 0; i < name.Length; ++i)
            {
                char c = name[i];
                sb.Append(c == '/' || c == '\\' || c == ':' || Array.IndexOf(bad, c) >= 0 ? '_' : c);
            }
            return sb.ToString();
        }
    }
}
