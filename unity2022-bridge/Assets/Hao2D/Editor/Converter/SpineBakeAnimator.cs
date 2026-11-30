using System.Collections.Generic;
using System.IO;
using Spine;
using Unity.Mathematics;
using UnityEngine;
using Hao2D;
using SpineAtlas = Spine.Atlas;
using SpineSkeleton = Spine.Skeleton;

namespace Hao2D.Editor
{
    /// <summary>
    /// 用 spine-csharp 官方运行库采样 Spine 动画，烘焙成 Hao2D 的 <see cref="AnimData"/>[]。
    ///
    /// 为什么需要它：Hao2D 自解析 Spine JSON 的动画时间轴时，要处理 curve 语义（3.x 归一化 vs 4.x 绝对值）、
    /// 字段改名（angle→value）、约束字段迁移（ik→constraints）等版本差异，每一项都是地雷（实测 4.x 的
    /// 绝对值 curve 被当归一化因子 → 手臂放大 9 倍）。改用官方运行库采样（它已正确处理所有版本），
    /// 把"理解 Spine 数据结构"的负担交给运行库，Hao2D 只管"在时间轴上采样 → 存绝对值关键帧"。
    ///
    /// 烘焙语义：采样得到的是局部变换绝对值（含 setup），直接存为 keyframe.value。
    /// 运行期 SampleInto 是替换式（rot[i]=采样值，不叠加 setup），所以绝对值正确。
    /// 全用 Linear easing + curve=null（密集采样后线性插值即可还原曲线）。
    /// IK / 约束由官方运行库在采样时反算进 localPose，Hao2D 运行期不再需要自己的 IK 解算。
    /// </summary>
    public static class SpineBakeAnimator
    {
        const float Ppu = 100f;
        const float InvPpu = 1f / Ppu;

        /// <summary>
        /// 用 spine-csharp 加载 skeleton，对每个动画按 <paramref name="sampleFps"/> 采样，烘焙成 Hao2D AnimData[]。
        /// 只烘焙骨骼变换（translate/rotate/scale/shear）；slot/deform/drawOrder 暂不处理（由调用方决定是否回退自解析补齐）。
        /// 返回 null 表示加载失败（调用方回退到自解析）。
        /// </summary>
        /// <param name="nameToNew">Spine 骨骼名 → Hao2D 拓扑序下标（旧 SpineConverter.Setup 阶段建好）。null 则按 Spine 原序。</param>
        /// <param name="setupBones">Hao2D 的骨骼 setup 数据（下标体系与 <paramref name="nameToNew"/> 的值一致），
        /// 用来判断某条烘焙轨道是否恒等于 setup、可以整条删掉。传 null 则跳过该优化。</param>
        public static AnimData[] Bake(string skeletonJsonText, string atlasText, string imagesDir,
            Dictionary<string, int> nameToNew, float sampleFps, Hao2D.BoneData[] setupBones)
        {
            try
            {
                var atlas = new SpineAtlas(new StringReader(atlasText), imagesDir ?? "", new DummyTextureLoader());
                var json = new SkeletonJson(atlas);
                SkeletonData data = json.ReadSkeletonData(new StringReader(skeletonJsonText));

                var skeleton = new SpineSkeleton(data);
                var result = new List<AnimData>();
                var spBoneDataItems = data.Bones.Items;
                int spBoneCount = data.Bones.Count;

                foreach (var anim in data.Animations)
                {
                    float dur = anim.Duration;
                    var ad = new AnimData { name = anim.Name, duration = dur };
                    int frameCount = Mathf.Max(1, Mathf.CeilToInt(dur * sampleFps));

                    int haoBoneCount = nameToNew != null ? nameToNew.Count : spBoneCount;

                    // ---- 原动画里各骨骼到底有哪些通道 ----
                    // 采样是无条件的：每根骨骼的 translate / rotate / scale / shear 四条轨道都会被烘出来，
                    // 哪怕原动画根本没 K 过它（值恒等于 setup）。这张表用来判断某条轨道能不能整条删掉。
                    var srcHasTrans = new bool[haoBoneCount];
                    var srcHasRot = new bool[haoBoneCount];
                    var srcHasScale = new bool[haoBoneCount];
                    var srcHasShear = new bool[haoBoneCount];
                    var spToHao = new int[spBoneCount];      // Spine 骨骼下标 → Hao2D 下标（-1 = 未收录）
                    for (int i = 0; i < spBoneCount; ++i)
                    {
                        int h = -1;
                        if (nameToNew != null) nameToNew.TryGetValue(spBoneDataItems[i].Name, out h);
                        else if (i < haoBoneCount) h = i;
                        spToHao[i] = h;
                    }
                    foreach (var tl in anim.Timelines)
                    {
                        int sp = -1, kind = -1;
                        // ⚠ 判定顺序不能换：Spine 的 ScaleTimeline / ShearTimeline 都继承自 TranslateTimeline，
                        // 先判 Translate 会把它们一并吃掉（变成「有 translate 通道」）。
                        if (tl is RotateTimeline) { sp = ((RotateTimeline)tl).BoneIndex; kind = 1; }
                        else if (tl is ScaleTimeline) { sp = ((ScaleTimeline)tl).BoneIndex; kind = 2; }
                        else if (tl is ShearTimeline) { sp = ((ShearTimeline)tl).BoneIndex; kind = 3; }
                        else if (tl is TranslateTimeline) { sp = ((TranslateTimeline)tl).BoneIndex; kind = 0; }
                        else
                        {
                            // 认不出来的**骨骼**时间轴（例如 Spine 4.3 的 TranslateX/Y、ScaleX/Y、ShearX/Y
                            // 分离轨道 —— 它们并不继承 TranslateTimeline）：既然不知道它影响哪个通道，
                            // 就保守地把该骨骼的四个通道全标成「原数据有」，宁可不删也不冒误删的风险。
                            var bt = tl as Spine.IBoneTimeline;
                            if (bt == null) continue;      // 非骨骼时间轴（attachment / color / deform / drawOrder …）
                            sp = bt.BoneIndex; kind = -2;
                        }
                        if (sp < 0 || sp >= spBoneCount) continue;
                        int h = spToHao[sp];
                        if (h < 0 || h >= haoBoneCount) continue;
                        if (kind == -2) { srcHasTrans[h] = srcHasRot[h] = srcHasScale[h] = srcHasShear[h] = true; }
                        else if (kind == 0) srcHasTrans[h] = true;
                        else if (kind == 1) srcHasRot[h] = true;
                        else if (kind == 2) srcHasScale[h] = true;
                        else srcHasShear[h] = true;
                    }
                    var translates = new List<Float2Keyframe>[haoBoneCount];
                    var rotates = new List<FloatKeyframe>[haoBoneCount];
                    var scales = new List<Float2Keyframe>[haoBoneCount];
                    var shears = new List<Float2Keyframe>[haoBoneCount];
                    for (int bi = 0; bi < haoBoneCount; ++bi)
                    {
                        translates[bi] = new List<Float2Keyframe>();
                        rotates[bi] = new List<FloatKeyframe>();
                        scales[bi] = new List<Float2Keyframe>();
                        shears[bi] = new List<Float2Keyframe>();
                    }

                    /*
                     * 物理预热（关键）：Spine 4.3 的物理约束是**有状态**的，帧 0 如果从
                     * `Physics.Reset`（静止姿态）开始烘焙，那么循环播放时每一圈都会把头发 / 裙子 /
                     * 秋千绳「拽回」静止姿态 —— 表现就是循环点一次明显的重置感（celestial-circus 最明显）。
                     *
                     * 解决办法：先把动画空跑两圈，让物理进入**稳态**（循环起点的姿态 ≈ 上一圈结尾），
                     * 再开始记录。记录阶段不再 Reset，`skeleton.Time` 从预热结束处继续累加。
                     * 没有物理约束的骨架（绝大多数）跳过预热，不增加烘焙耗时。
                     */
                    int warmupCycles = skeleton.PhysicsConstraints != null && skeleton.PhysicsConstraints.Count > 0 ? 2 : 0;
                    for (int c = 0; c < warmupCycles; ++c)
                    {
                        for (int f = 0; f <= frameCount; ++f)
                        {
                            float wt = (f == frameCount) ? dur : f / sampleFps;
                            skeleton.SetupPose();
                            anim.Apply(skeleton, 0, wt, false, null, 1f, MixFrom.Setup, false, false, false);
                            skeleton.Time = c * dur + wt;
                            skeleton.UpdateWorldTransform(c == 0 && f == 0 ? Spine.Physics.Reset : Spine.Physics.Update);
                        }
                    }

                    var spBones = skeleton.Bones.Items;
                    for (int f = 0; f <= frameCount; ++f)
                    {
                        float t = (f == frameCount) ? dur : f / sampleFps;
                        skeleton.SetupPose();
                        anim.Apply(skeleton, 0, t, false, null, 1f, MixFrom.Setup, false, false, false);
                        // 物理约束（Spine 4.3 新增）是**有状态**的：惯性 / 阻尼按时间累积，必须逐帧推进
                        // skeleton.Time 并走 Physics 更新，否则物理驱动的部件完全不参与动画
                        //（celestial-circus 有 32 条物理约束：girl/legs/foot-front|back（脚的抛起）、
                        //  hair/*（头发）、wings/*（翅膀）、skirt/*（裙子）、swing-*（秋千）等）。
                        // 时间接着预热之后继续累加（物理的 delta = skeleton.time - lastTime），
                        // 记录阶段**不再 Reset**，否则帧 0 又会被拽回静止姿态。
                        // 注意：这使烘焙结果与采样率绑定（60fps ≈ 官方 60fps 播放的物理表现），运行期不再依赖帧率。
                        skeleton.Time = warmupCycles * dur + t;
                        skeleton.UpdateWorldTransform(Spine.Physics.Update);

                        for (int si = 0; si < spBoneCount; ++si)
                        {
                            string boneName = spBoneDataItems[si].Name;
                            int hi;
                            if (nameToNew != null)
                            {
                                if (!nameToNew.TryGetValue(boneName, out hi)) continue;
                            }
                            else hi = si;

                            var pose = spBones[si].AppliedPose;   // AppliedPose 含 IK/约束反算（Pose 是 unconstrained）
                            // attack 的腿骨靠 IK 反算 rotate，读 Pose 会丢 IK → 腿不动；读 AppliedPose 拿到 IK 后的 localRot。
                            // 前提：运行期不再跑 Hao2D 自己的 IkSolver（会覆盖采样值），由 Hao2DAsset.runtimeIK 标记控制。
                            //
                            // 物理约束（Spine 4.3）例外：它直接改 appliedPose 的**世界变换**（WorldX/WorldY/A/B/C/D），
                            // 局部值 X/Y/Rotation 原样不动 —— 只读局部就完全丢物理（脚不抛起、头发不飘）。
                            // 这里从世界反算回局部：无物理的骨骼反算结果与局部值数学恒等（下面用阈值判定，差异可忽略时
                            // 沿用局部值，零回归）；被物理改过的骨骼则带上物理偏移。
                            // 位置：⚠ AppliedPose 的 WorldX/WorldY 是「按需填充」的 —— 没被约束/物理动过的骨骼
                            // 会保持 0，此时 WorldToParent(0,0) 返回的是「世界原点在父空间里的位置」，与骨骼毫无
                            // 关系。Hero 的 weapon-sword 就是这样被写成 (0.8981,-0.7260) 的世界单位值，剑的世界
                            // 位置因此落到原点（0,0）——在角色脚下，而不是手里。
                            float wlx = pose.X, wly = pose.Y;
                            bool worldPosValid = pose.WorldX != 0f || pose.WorldY != 0f;
                            if (worldPosValid) pose.WorldToParent(pose.WorldX, pose.WorldY, out wlx, out wly);

                            // 旋转：镜像（含父骨继承来的镜像）会让 2x2 世界矩阵的行列式 A·D−B·C 为负，
                            // Atan2(C,A) 求出的角度比真实旋转多 180° —— 必须先把横轴翻回来再求角。
                            // 关键：必须用「行列式」判定，不能只看 bone.ScaleX —— 子骨骼自己 scaleX=1 但
                            // **继承**父骨的镜像时，世界矩阵行列式同样为负（head-turn 的 hair01 / bone2）。
                            float localRot = pose.Rotation;
                            if (pose.A != 0f || pose.C != 0f)
                            {
                                float a = pose.A, c = pose.C;
                                float det = pose.A * pose.D - pose.B * pose.C;
                                if (det < 0f) { a = -a; c = -c; }
                                float worldRot = Mathf.Atan2(c, a) * Mathf.Rad2Deg;   // 世界矩阵 [a b][c d] 的旋转
                                localRot = pose.WorldToLocalRotation(worldRot);
                            }

                            // 只有世界位置确实被填充过，反算值才可信（物理约束只改世界变换、不动局部值）
                            bool physTouched = worldPosValid
                                            && (Mathf.Abs(wlx - pose.X) > 1e-4f || Mathf.Abs(wly - pose.Y) > 1e-4f
                                                || Mathf.Abs(Mathf.DeltaAngle(localRot, pose.Rotation)) > 0.01f);
                            if (physTouched)
                            {
                                translates[hi].Add(new Float2Keyframe { time = t, value = new float2(wlx, wly) * InvPpu, easing = Easing.Linear });
                                rotates[hi].Add(new FloatKeyframe { time = t, value = localRot, easing = Easing.Linear });
                            }
                            else
                            {
                                translates[hi].Add(new Float2Keyframe { time = t, value = new float2(pose.X, pose.Y) * InvPpu, easing = Easing.Linear });
                                rotates[hi].Add(new FloatKeyframe { time = t, value = pose.Rotation, easing = Easing.Linear });
                            }
                            scales[hi].Add(new Float2Keyframe { time = t, value = new float2(pose.ScaleX, pose.ScaleY), easing = Easing.Linear });
                            shears[hi].Add(new Float2Keyframe { time = t, value = new float2(pose.ShearX, pose.ShearY), easing = Easing.Linear });
                        }
                    }

                    var boneAnims = new BoneAnim[haoBoneCount];
                    for (int bi = 0; bi < haoBoneCount; ++bi)
                    {
                        // 检测官方 stepped 突变，把该段标回阶跃（见 MarkStepped 注释）
                        MarkStepped(scales[bi], 1.0f);        // 镜像切换：scale 1 → -1
                        MarkStepped(translates[bi], 0.1f);    // 10 像素以上的瞬间位移
                        MarkStepped(rotates[bi], 60f);        // 60 度以上的瞬间旋转
                        MarkStepped(shears[bi], 60f);

                        // ---- 关键帧简化：删掉能用直线近似替代的中间帧，大幅减小 .hao2d 体积 ----
                        // 采样烘焙是「每帧写一个关键帧」，但绝大多数轨道每帧变化很小甚至完全不动
                        // （静止的部件、匀速运动的部件），这些中间帧是纯冗余。典型压缩率 60%~80%。
                        // 阈值取「视觉无损」量级：位置 1e-4 世界单位（= 0.01 像素 @PPU100）、旋转 0.05 度。
                        Simplify(translates[bi], 1e-4f);
                        Simplify(scales[bi], 1e-4f);
                        Simplify(rotates[bi], 0.05f);
                        Simplify(shears[bi], 0.05f);

                        // ---- 冗余通道删除 ----
                        // 采样是无条件的（每根骨骼都烘出 4 条轨道），所以「原动画没 K 过、值又恒等于 setup」的
                        // 轨道是纯冗余。四个条件同时满足才整条删掉（置 null → 运行期该骨骼保持 setup）：
                        //   ① 简化后 ≤ 2 帧；② 帧值全部相同；③ 全部等于该骨骼的 setup 值；④ 原动画里没有这条通道。
                        // ④ 是安全阀：原数据有通道说明美术有意在某一刻把它拉回 setup（或从 setup 出发），
                        // 删掉会让「上一个动画残留的值」显形（换动画 / crossfade 时不会重置，即使当前值恰好也是 setup）。
                        // ②③ 由 Redundant 一并判定（每帧都 ≈ setup ⇒ 彼此必然相同），容差复用 Simplify 的那套。
                        // setup 值取自 **Hao2D 自己的骨骼数据**（下标体系与本循环的 bi 完全一致，且单位相同）。
                        // ⚠ 不能用 Spine.BoneData：这个裁剪版运行库把它裁得只剩 Name，
                        //   读它的 X / Rotation / Scale* 会报 CS1061（Bone 上的那份才在）。
                        bool hasSetup = setupBones != null && bi < setupBones.Length;
                        bool dropTrans = false, dropRot = false, dropScale = false, dropShear = false;
                        if (hasSetup)
                        {
                            var sb0 = setupBones[bi];
                            dropTrans = !srcHasTrans[bi] && Redundant(translates[bi], sb0.localPosition.x, sb0.localPosition.y, 1e-4f);
                            dropRot = !srcHasRot[bi] && Redundant(rotates[bi], sb0.rotation, 0.05f);
                            dropScale = !srcHasScale[bi] && Redundant(scales[bi], sb0.localScale.x, sb0.localScale.y, 1e-4f);
                            dropShear = !srcHasShear[bi] && Redundant(shears[bi], sb0.localShear.x, sb0.localShear.y, 0.05f);
                        }
                        // 四轨全冗余 → 这根骨骼整根不用存。BoneAnim 是 struct（值类型，数组元素不会为 null），
                        // 运行期 SampleInto 见到字段全 null 会直接跳过，语义与「存一条恒等于 setup 的轨道」完全一致。
                        if (dropTrans && dropRot && dropScale && dropShear) continue;
                        boneAnims[bi] = new BoneAnim
                        {
                            boneIndex = bi,
                            translate = !dropTrans && translates[bi].Count > 0 ? translates[bi].ToArray() : null,
                            rotate = !dropRot && rotates[bi].Count > 0 ? rotates[bi].ToArray() : null,
                            scale = !dropScale && scales[bi].Count > 0 ? scales[bi].ToArray() : null,
                            shear = !dropShear && shears[bi].Count > 0 ? shears[bi].ToArray() : null,
                        };
                    }
                    // 尾部连续的「整根空」骨骼可以整段砍掉：BoneAnim 是 struct（元素不能为 null），
                    // 但数组长度是自由的 —— 运行期按 b.boneIndex 索引，不依赖数组顺序与长度；
                    // 编码时数组长度只占 4 字节，砍掉尾部每根骨骼省 20 字节（boneIndex + 4 个长度前缀）。
                    int keep = boneAnims.Length;
                    while (keep > 0)
                    {
                        var lb = boneAnims[keep - 1];
                        if (lb.translate != null || lb.rotate != null || lb.scale != null || lb.shear != null) break;
                        --keep;
                    }
                    if (keep < boneAnims.Length) System.Array.Resize(ref boneAnims, keep);

                    ad.bones = boneAnims;
                    result.Add(ad);
                }
                return result.Count > 0 ? result.ToArray() : null;
            }
            catch (System.Exception e)
            {
                Debug.LogWarning("[SpineBakeAnimator] 采样烘焙失败，回退自解析：" + e.Message);
                return null;
            }
        }

        /// <summary>
        /// 检测采样点之间的"突变"，把前一帧标成 <see cref="Easing.Stepped"/>，还原官方的阶跃语义。
        ///
        /// 为什么需要：官方可用 stepped 关键帧表达"瞬间切换"。典型例子是 head-turn 的 head.scale ——
        /// t=0.10 从 1 直接切到 -1（水平镜像 = 转头），t=1.10 切回。若被采样成密集线性帧，
        /// 运行期会在两帧之间平滑过渡（scaleX 1 → 0 → -1，头先被压扁再反向展开），看起来"不自然"；
        /// 这与采样率无关（30/60fps 表现相同），是 easing 类型丢失。
        ///
        /// 判据：相邻采样点差值超过阈值即认为是突变。正常线性动画在 60fps 下每帧变化远小于阈值
        /// （位移 &lt; 1 像素、旋转 &lt; 10 度、缩放 &lt; 0.1），所以不会误判。
        /// </summary>
        static void MarkStepped(List<Float2Keyframe> list, float threshold)
        {
            for (int i = 0; i < list.Count - 1; ++i)
            {
                var a = list[i];
                var b = list[i + 1];
                if (Mathf.Abs(b.value.x - a.value.x) > threshold || Mathf.Abs(b.value.y - a.value.y) > threshold)
                {
                    a.easing = Easing.Stepped;
                    a.curve = null;
                    list[i] = a;        // struct 是值类型，必须写回
                }
            }
        }

        /// <summary>单值轨道（rotate）的突变检测，见 <see cref="MarkStepped(List{Float2Keyframe}, float)"/>。</summary>
        static void MarkStepped(List<FloatKeyframe> list, float threshold)
        {
            for (int i = 0; i < list.Count - 1; ++i)
            {
                var a = list[i];
                var b = list[i + 1];
                if (Mathf.Abs(b.value - a.value) > threshold)
                {
                    a.easing = Easing.Stepped;
                    a.curve = null;
                    list[i] = a;
                }
            }
        }

        /// <summary>
        /// 是否「整条轨道恒等于 setup」而可以整条删掉：帧数 ≤ 2，且每一帧的值都约等于给定值。
        /// <para>
        /// 注意这**只是必要条件之一** —— 调用处还会要求「原动画里没有这条通道」，单看这个不足以判定可删：
        /// 原数据里有通道时，即使当前值恰好等于 setup，也必须保留（美术有意在某一刻把它拉回 setup，
        /// 而删掉会让「上一个动画残留的值」在换动画 / crossfade 时显形）。
        /// </para>
        /// <para>容差与 <see cref="Simplify"/> 一致：位置 1e-4 世界单位（≈ 0.01 像素 @PPU100）、旋转 0.05 度。</para>
        /// </summary>
        static bool Redundant(List<Float2Keyframe> list, float sx, float sy, float eps)
        {
            if (list == null || list.Count == 0 || list.Count > 2) return false;
            for (int i = 0; i < list.Count; ++i)
                if (Mathf.Abs(list[i].value.x - sx) > eps || Mathf.Abs(list[i].value.y - sy) > eps) return false;
            return true;
        }

        /// <summary>单值轨道（rotate）版，按最短弧比较角度。</summary>
        static bool Redundant(List<FloatKeyframe> list, float s, float eps)
        {
            if (list == null || list.Count == 0 || list.Count > 2) return false;
            for (int i = 0; i < list.Count; ++i)
                if (Mathf.Abs(Mathf.DeltaAngle(list[i].value, s)) > eps) return false;
            return true;
        }

        /// <summary>
        /// 关键帧简化：删掉可以用直线近似替代的中间帧，大幅减小 .hao2d 体积。
        ///
        /// 为什么需要：采样烘焙是「每帧写一个关键帧」，但绝大多数轨道每帧变化很小甚至完全不动
        /// （静止的部件、匀速运动的部件），这些中间帧是纯冗余。典型压缩率 60%~80%
        /// （长期静止的部件可达 95%+）。.hao2d 是紧凑二进制（每 float 4 字节），
        /// 所以体积几乎全由关键帧条数决定 —— 这一步是最有效的优化。
        ///
        /// 算法：从锚点出发向后延伸，只要 [锚点..i] 之间所有点都落在「锚点 → i」的直线上（误差 ≤ eps）
        /// 就继续延伸；一旦不符合，就把 i-1 作为新的锚点。
        /// **Stepped（阶跃）段不简化**，否则会破坏瞬间切换语义（如 head-turn 的镜像切换）。
        /// 阈值取「视觉无损」量级：位置 1e-4 世界单位（= 0.01 像素 @PPU100）、旋转 0.05 度。
        /// </summary>
        static void Simplify(List<Float2Keyframe> list, float eps)
        {
            if (list == null || list.Count <= 2) return;
            var keep = new List<Float2Keyframe>(list.Count) { list[0] };
            int anchor = 0;
            for (int i = 1; i < list.Count; ++i)
            {
                bool straight = true;
                for (int j = anchor; j < i; ++j)                                  // 段内有阶跃 → 不简化
                    if (list[j].easing == Easing.Stepped) { straight = false; break; }
                if (straight)
                {
                    float dt = list[i].time - list[anchor].time;
                    if (dt <= 1e-6f) straight = false;
                    else
                        for (int j = anchor + 1; j < i; ++j)                      // 中间点是否都落在直线上
                        {
                            float f = (list[j].time - list[anchor].time) / dt;
                            if (math.length(math.lerp(list[anchor].value, list[i].value, f) - list[j].value) > eps)
                            { straight = false; break; }
                        }
                }
                if (!straight)
                {
                    int pivot = (i - 1 > anchor) ? i - 1 : i;                     // 拐点必须保留
                    keep.Add(list[pivot]);
                    anchor = pivot;
                    i = anchor;                                                   // 从新锚点重新延伸
                }
            }
            keep.Add(list[list.Count - 1]);
            if (keep.Count < list.Count) { list.Clear(); list.AddRange(keep); }
        }

        /// <summary>单值轨道（rotate）的简化，规则同 <see cref="Simplify(List{Float2Keyframe}, float)"/>。</summary>
        static void Simplify(List<FloatKeyframe> list, float eps)
        {
            if (list == null || list.Count <= 2) return;
            var keep = new List<FloatKeyframe>(list.Count) { list[0] };
            int anchor = 0;
            for (int i = 1; i < list.Count; ++i)
            {
                bool straight = true;
                for (int j = anchor; j < i; ++j)
                    if (list[j].easing == Easing.Stepped) { straight = false; break; }
                if (straight)
                {
                    float dt = list[i].time - list[anchor].time;
                    if (dt <= 1e-6f) straight = false;
                    else
                        for (int j = anchor + 1; j < i; ++j)
                        {
                            float f = (list[j].time - list[anchor].time) / dt;
                            float lerped = list[anchor].value + (list[i].value - list[anchor].value) * f;
                            if (Mathf.Abs(lerped - list[j].value) > eps) { straight = false; break; }
                        }
                }
                if (!straight)
                {
                    int pivot = (i - 1 > anchor) ? i - 1 : i;
                    keep.Add(list[pivot]);
                    anchor = pivot;
                    i = anchor;
                }
            }
            keep.Add(list[list.Count - 1]);
            if (keep.Count < list.Count) { list.Clear(); list.AddRange(keep); }
        }

        // 空 TextureLoader：采样骨骼变换不需要真实贴图，只让 Atlas 能解析区域名（附件创建即使失败也不影响骨骼采样）。
        class DummyTextureLoader : TextureLoader
        {
            public void Load(AtlasPage page, string path) { }
            public void Unload(object texture) { }   // 接口签名是 Unload(object) = System.Object，不是 UnityEngine.Object
        }
    }
}
