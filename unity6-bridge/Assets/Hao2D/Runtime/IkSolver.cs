using Unity.Mathematics;
using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// IK 解算。两骨链用解析解（与 DB / Spine 的 IK 约束语义一致：膝盖落在「根→目标」直线由
    /// <see cref="IkData.bendPositive"/> 决定的那一侧），其余链条长度退回 CCD。
    /// FK 之后调用；解算过程中只重算受影响的后缀骨骼。
    /// </summary>
    public static class IkSolver
    {
        public static void Solve(Skeleton skel)
        {
            var a = skel.asset;
            if (a.iks == null || a.iks.Length == 0) return;
            var bones = a.bones;
            if (bones == null || bones.Length == 0) return;

            // 按骨骼层级顺序（父链先解）应用约束 —— 对任何来源都是更正确的
            //（串联 IK 若按 JSON 顺序先解子链，父链随后解会把子链的解整个作废）。
            for (int b = 0; b < bones.Length; ++b)
                for (int i = 0; i < a.iks.Length; ++i)
                {
                    var ik = a.iks[i];
                    if (ik.boneIndices != null && ik.boneIndices.Length > 0 && ik.boneIndices[0] == b)
                        SolveOne(skel, bones, ik);
                }
        }

        /// <summary>解一条约束（含参数校验）。</summary>
        static void SolveOne(Skeleton skel, BoneData[] bones, IkData ik)
        {
            if (ik.mix <= 0f || ik.boneIndices == null || ik.boneIndices.Length == 0) return;
            if (ik.targetBoneIndex < 0 || ik.targetBoneIndex >= skel.worldMatrices.Length) return;
            int tip = ik.boneIndices[ik.boneIndices.Length - 1];
            if (tip < 0 || tip >= skel.worldMatrices.Length || tip >= bones.Length) return;

            if (ik.boneIndices.Length == 2 && ik.boneIndices[0] >= 0 && ik.boneIndices[0] < bones.Length)
                SolveTwoBone(skel, bones, ik);
            else
                SolveCcd(skel, bones, ik, tip);
        }

        // ---- 两骨链解析解 ----
        // 余弦定理求根骨与「根→目标」方向的夹角；膝盖侧向由 bendPositive 决定
        // （约定：bendPositive == true ↔ 膝盖在 (根→目标) 的正叉积一侧）。
        // 相比 CCD：结果确定（腿接近伸直时不会把膝盖甩到另一侧）、也不需要多次重算 FK。
        static void SolveTwoBone(Skeleton skel, BoneData[] bones, IkData ik)
        {
            int b0 = ik.boneIndices[0], b1 = ik.boneIndices[1];
            if (b1 < 0 || b1 >= bones.Length) return;

            float2 target = skel.worldMatrices[ik.targetBoneIndex].c3.xy;
            float2 p0 = skel.worldMatrices[b0].c3.xy;

            // 第一段长度 l1 的取法按数据来源分流（见 Hao2DAsset.dataType）：
            //  - Spine（官方 IkConstraint）：用「父骨原点 → 子骨原点」的**实际距离**（由子骨的局部偏移决定），
            //    而不是父骨自身的 length —— 偏移式摆放的骨架两者会不同；
            //  - DragonBones：仍用根骨 length × 缩放（保持原有行为，避免影响已有资源）。
            float l1 = ik.useBoneLength
                ? bones[b0].length * Mathf.Abs(skel.worldScale[b0].x)
                : math.length(skel.worldMatrices[b1].c3.xy - p0);
            float l2 = bones[b1].length * Mathf.Abs(skel.worldScale[b1].x);
            if (l1 <= 1e-6f || l2 <= 1e-6f) return;

            float2 d = target - p0;
            float dLen = math.length(d);
            if (dLen <= 1e-6f) return;
            float2 u = d / dLen;

            // 够不到时先拉直（dist 夹到可达长度），避免 acos 越界
            float reach = l1 + l2;
            float dist = dLen > reach ? reach : dLen;

            float cosA = Mathf.Clamp((l1 * l1 + dist * dist - l2 * l2) / (2f * l1 * dist), -1f, 1f);
            float a1 = Mathf.Acos(cosA);
            // 弯曲方向：转换器按来源语义算好的 bendSign（+1/-1），运行期直接用。
            float side = ik.bendSign;
            float2 kneeDir = Rotate(u, a1 * side);

            // 1) 定根骨：世界朝向 = 根→膝盖 方向
            SetWorldRot(skel, bones, b0, Mathf.Atan2(kneeDir.y, kneeDir.x) * Mathf.Rad2Deg, ik.mix);
            skel.UpdateFKFrom(b0);

            // 2) 用「实际」膝盖位置算末端骨朝向（这样 mix、骨骼缩放都会自然生效）
            float2 knee = skel.worldMatrices[b1].c3.xy;
            float2 endDir = target - knee;
            float endLen = math.length(endDir);
            if (endLen <= 1e-6f) return;
            SetWorldRot(skel, bones, b1, Mathf.Atan2(endDir.y, endDir.x) * Mathf.Rad2Deg, ik.mix);
            skel.UpdateFKFrom(b1);
        }

        // ---- 通用 CCD（单骨 / 3 骨以上）----
        static void SolveCcd(Skeleton skel, BoneData[] bones, IkData ik, int tip)
        {
            float2 target = skel.worldMatrices[ik.targetBoneIndex].c3.xy;
            float tipLen = bones[tip].length;
            for (int iter = 0; iter < 5; ++iter)
            {
                for (int c = ik.boneIndices.Length - 1; c >= 0; --c)
                {
                    int bone = ik.boneIndices[c];
                    if (bone < 0 || bone >= bones.Length) continue;
                    float2 pivot = skel.worldMatrices[bone].c3.xy;
                    float2 toEnd = math.normalizesafe(TipPos(skel.worldMatrices[tip], tipLen) - pivot);
                    float2 toTarget = math.normalizesafe(target - pivot);
                    float ang = SignedAngle(toEnd, toTarget) * ik.mix;
                    if (ang == 0f) continue;
                    skel.localRot[bone] += ang * Mathf.Rad2Deg;
                    skel.UpdateFKFrom(bone);
                }
            }
        }

        /// <summary>把骨骼的世界朝向设为目标值（按 mix 混合），再换算回局部旋转写回。</summary>
        static void SetWorldRot(Skeleton skel, BoneData[] bones, int bone, float worldDeg, float mix)
        {
            int p = bones[bone].parentIndex;
            float parentWorld = p >= 0 ? skel.worldRot[p] : 0f;
            float local = (p >= 0 && bones[bone].inheritRotation) ? worldDeg - parentWorld : worldDeg;
            skel.localRot[bone] = Mathf.LerpAngle(skel.localRot[bone], local, mix);
        }

        static float2 Rotate(float2 v, float radians)
        {
            float c = Mathf.Cos(radians), s = Mathf.Sin(radians);
            return new float2(v.x * c - v.y * s, v.x * s + v.y * c);
        }

        static float2 TipPos(float4x4 m, float len)
        {
            return m.c3.xy + math.mul(m, new float4(len, 0f, 0f, 0f)).xy;
        }

        static float SignedAngle(float2 a, float2 b)
        {
            float dot = math.dot(a, b);
            float cross = a.x * b.y - a.y * b.x;
            return math.atan2(cross, dot);
        }
    }
}
