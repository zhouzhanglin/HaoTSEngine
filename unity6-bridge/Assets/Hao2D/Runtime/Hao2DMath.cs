using Unity.Mathematics;

namespace Hao2D
{
    /// <summary>
    /// 运行期 2D 矩阵工具（与编辑期 Hao2DConvertUtil 同语义，供 Runtime/Burst 使用）。
    /// </summary>
    public static class Hao2DMath
    {
        public const float Deg2Rad = UnityEngine.Mathf.Deg2Rad;

        public static float4x4 Trs(float2 pos, float rotDeg, float2 scale)
        {
            return float4x4.TRS(new float3(pos, 0f), quaternion.RotateZ(rotDeg * Deg2Rad), new float3(scale, 1f));
        }

        public static float4x4 Mul(float4x4 a, float4x4 b) { return math.mul(a, b); }

        public static float4x4 Invert(float4x4 m) { return math.inverse(m); }

        public static float2 MulPoint(float4x4 m, float2 p)
        {
            return math.mul(m, new float4(p, 0f, 1f)).xy;
        }

        /// <summary>按矩阵的线性部分变换方向/偏移量（不含平移）。用于把偏移从插槽空间换算到骨骼局部空间。</summary>
        public static float2 MulVector(float4x4 m, float2 v)
        {
            return math.mul(m, new float4(v, 0f, 0f)).xy;
        }

        /// <summary>
        /// Spine 式矩阵 FK。局部 2x2 = [cos(r+shearX)*sx, -sin(r+90+shearY)*sy; sin(r+shearX)*sx, cos(r+90+shearY)*sy]
        /// （即官方 <c>rotationY = rotation + 90 + shearY</c>），非根骨骼直接与父矩阵线性部分相乘。
        /// 与 TRS 版 FK 的两点差别：① 能表达 shearX / shearY；② 父骨骼带非均匀缩放 / 镜像时，
        /// 组合方式与官方一致（TRS 版是把旋转、缩放分开乘，结果会偏）。
        /// 骨骼须已拓扑序（parentIndex &lt; 自身）。仅用于 <see cref="AnimType.Spine"/> 资源。
        /// </summary>
        public static void FK(BoneData[] bones, float2[] localPos, float[] localRot, float2[] localScale, float2[] localShear,
            float4x4[] world, float[] worldRot, float2[] worldScale, int startBone = 0)
        {
            for (int i = startBone < 0 ? 0 : startBone; i < bones.Length; ++i)
            {
                var b = bones[i];
                float r = localRot[i];
                float2 sc = localScale[i];
                float2 sh = localShear != null ? localShear[i] : float2.zero;
                float rY = r + 90f + sh.y;                    // 官方：Y 轴角度 = rotation + 90 + shearY
                // 官方写法：a = cos(r+shearX)*sx，b = cos(rotationY)*sy，c = sin(r+shearX)*sx，d = sin(rotationY)*sy
                float la = C(sc.x, r + sh.x);
                float lb = C(sc.y, rY);
                float lc = S(sc.x, r + sh.x);
                float ld = S(sc.y, rY);

                int p = b.parentIndex;
                float2 wp;
                float a, bb, c, d;
                if (p < 0)
                {
                    wp = localPos[i];
                    a = la; bb = lb; c = lc; d = ld;
                }
                else
                {
                    float4x4 pm = world[p];
                    // float4x4 列主序：c0 = (a, c)，c1 = (b, d)
                    float pa = pm.c0.x, pc = pm.c0.y, pb = pm.c1.x, pd = pm.c1.y;
                    wp = MulPoint(pm, localPos[i]);
                    if (!b.inheritRotation)
                    {
                        // 注意：Spine 3.4–3.7 用的是「两个独立标志 + 标量 worldRotation/worldScale」模型：
                        // 不继承父旋转，但 inheritScale 时**仍要乘父的世界缩放**（等价"自身旋转 + 父缩放模长"）。
                        // 不能当成 4.x 的 Inherit.OnlyTranslation（那个是旋转缩放都不继承）——
                        // raptor 这类 3.4 资源的脚趾骨（inheritRotation:false，父骨非均匀缩放）会因此被压扁。
                        float kx = 1f, ky = 1f;
                        if (b.inheritScale)
                        {
                            kx = math.length(pm.c0.xy);      // 父 X 轴长度
                            ky = math.length(pm.c1.xy);      // 父 Y 轴长度
                        }
                        a = la * kx; c = lc * kx;            // X 列缩放
                        bb = lb * ky; d = ld * ky;           // Y 列缩放
                    }
                    else if (!b.inheritScale)
                    {
                        // 等价官方 NoScale：只继承父的旋转（去掉父缩放 / 镜像再乘自身）
                        float pr = UnityEngine.Mathf.Atan2(pc, pa);
                        float cs = UnityEngine.Mathf.Cos(pr), sn = UnityEngine.Mathf.Sin(pr);
                        a = cs * la - sn * lc; bb = cs * lb - sn * ld;
                        c = sn * la + cs * lc; d = sn * lb + cs * ld;
                    }
                    else
                    {
                        // 官方 Inherit.Normal：P * L
                        a = pa * la + pb * lc; bb = pa * lb + pb * ld;
                        c = pc * la + pd * lc; d = pc * lb + pd * ld;
                    }
                }

                world[i] = new float4x4(new float4(a, c, 0f, 0f), new float4(bb, d, 0f, 0f),
                                        new float4(0f, 0f, 1f, 0f), new float4(wp, 0f, 1f));
                // 供子骨骼 / Gizmos / 节点同步读取：旋转取 X 轴角度，缩放取两列长度（镜像把符号放回 X）
                worldRot[i] = UnityEngine.Mathf.Atan2(c, a) * UnityEngine.Mathf.Rad2Deg;
                float sx = math.length(new float2(a, c));
                float sy = math.length(new float2(bb, d));
                if (a * d - bb * c < 0f) sx = -sx;
                worldScale[i] = new float2(sx, sy);
            }
        }

        static float C(float s, float deg) { return math.cos(deg * Deg2Rad) * s; }
        static float S(float s, float deg) { return math.sin(deg * Deg2Rad) * s; }

    }
}
