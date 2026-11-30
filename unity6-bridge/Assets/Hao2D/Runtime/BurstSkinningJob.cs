#if HAO2D_BURST
using Unity.Burst;
using Unity.Collections;
using Unity.Jobs;
using Unity.Mathematics;

namespace Hao2D
{
    /// <summary>
    /// 可选 Burst 加速：加权网格的 LBS 顶点循环（与 MeshBuilder 纯 C# 路径逐位等价）。
    /// 仅在安装了 com.unity.burst 时编译（由 asmdef 的 versionDefines 定义 HAO2D_BURST）。
    /// 静态数据（骨索引/局部坐标/权重/setup 顶点）按附件缓存，每帧只更新世界矩阵、FFD 偏移与刚体矩阵。
    /// </summary>
    [BurstCompile]
    public struct BurstSkinningJob : IJobParallelFor
    {
        /// <summary>权重和判定阈值（与 MeshBuilder.WeightEpsilon / 编辑器 meshBuilder 一致）。</summary>
        const float WeightEpsilon = 1e-6f;

        [ReadOnly] public NativeArray<float4x4> worldMatrices;
        [ReadOnly] public NativeArray<float4x4> bindposes;

        [ReadOnly] public NativeArray<int> bone0;
        [ReadOnly] public NativeArray<int> bone1;
        [ReadOnly] public NativeArray<int> bone2;
        [ReadOnly] public NativeArray<int> bone3;

        [ReadOnly] public NativeArray<float2> local0;
        [ReadOnly] public NativeArray<float2> local1;
        [ReadOnly] public NativeArray<float2> local2;
        [ReadOnly] public NativeArray<float2> local3;

        [ReadOnly] public NativeArray<float4> weights;
        [ReadOnly] public NativeArray<float2> ffd;      // 每顶点 FFD 偏移（无 FFD 时全 0）

        /// <summary>setup 顶点：四骨权重全 0 的顶点回退刚体时用。</summary>
        [ReadOnly] public NativeArray<float2> vertices;

        /// <summary>插槽骨骼世界矩阵 × 附件 TRS（零权重顶点的刚体回退，与 C# 路径同一个矩阵）。</summary>
        public float4x4 rigid;

        public bool hasBind;
        public bool hasFfd;
        /// <summary>FFD 偏移已是骨内坐标（Spine 语义）：直接加到骨内坐标，不再乘 bindpose。</summary>
        public bool ffdInBoneSpace;

        public NativeArray<float2> outVertices;

        public void Execute(int i)
        {
            float4 w = weights[i];
            float2 d = hasFfd ? ffd[i] : float2.zero;
            float total = w.x + w.y + w.z + w.w;

            // 四骨权重全 0：不受任何骨骼影响 → 留在绑定位置（刚体变换），不能塌到原点
            if (total <= WeightEpsilon)
            {
                outVertices[i] = math.mul(rigid, new float4(vertices[i] + d, 0f, 1f)).xy;
                return;
            }

            float2 p = float2.zero;
            p += Contribution(w.x, bone0[i], local0[i], d);
            p += Contribution(w.y, bone1[i], local1[i], d);
            p += Contribution(w.z, bone2[i], local2[i], d);
            p += Contribution(w.w, bone3[i], local3[i], d);

            // 权重和 ≠ 1：按相对比例归一化（原样累加会把顶点朝原点拽过去）
            if (math.abs(total - 1f) > WeightEpsilon) p *= 1f / total;

            outVertices[i] = p;
        }

        // 单骨骼贡献：先在该骨骼局部加 FFD，再乘骨骼世界矩阵（FFD 先于蒙皮）
        float2 Contribution(float weight, int bone, float2 local, float2 d)
        {
            if (weight == 0f) return float2.zero;

            if (d.x != 0f || d.y != 0f)
            {
                if (ffdInBoneSpace)
                {
                    local += d;      // 已是骨内坐标，直接叠加
                }
                else if (hasBind)
                {
                    int bb = math.clamp(bone, 0, bindposes.Length - 1);
                    // FFD 是「偏移量」，只按 bindpose 的线性部分变换，不能带上平移
                    // （与 MeshBuilder.Skinned 里的 Hao2DMath.MulVector 语义一致，否则会给顶点加上骨骼的绑定位置）
                    local += math.mul(bindposes[bb], new float4(d, 0f, 0f)).xy;
                }
            }

            int b = math.clamp(bone, 0, worldMatrices.Length - 1);
            return weight * math.mul(worldMatrices[b], new float4(local, 0f, 1f)).xy;
        }
    }
}
#endif
