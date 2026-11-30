// Hao2D GPU Instancing 渲染（VAT：顶点动画纹理）。
// 与 Hao2DRenderer / Hao2DUGUI 完全独立：骨架/蒙皮在编辑期由 Hao2DGpuSampler 烘焙成
// 「模板 Mesh + 每帧顶点位置纹理」，运行期只更新逐实例参数并提交 DrawMeshInstanced。
//
// 注意：模板 Mesh 的拓扑在烘焙期固定，**不支持动态多边形遮罩（Clipping）**。
// 带遮罩的骨架请改用 Hao2DRenderer / Hao2DUGUI（CPU 裁剪）。
//
// 顶点流（模板 Mesh，跨帧固定）：
//   POSITION : 占位（真实位置来自 _AnimTex）
//   TEXCOORD0: 图集 UV
//   TEXCOORD1: x = (顶点下标 + 0.5) / 位置纹理宽度（顶点采样 u 坐标）
//
// 逐实例参数（UNITY_INSTANCING_BUFFER，由 MaterialPropertyBlock 的数组传入）：
//   _AnimA / _AnimB : (起始帧, 帧数, 相位 0..1, 混合权重)
//   _Tint           : 整体染色（与烘焙的顶点色相乘）
//   _Params         : (骨架单位→目标单位缩放, 帧间插值开关, 保留, 保留)
//
// 使用 [skill:Unity Shader Optimizer & LLM Cleaner] 的 DRY 规范：采样逻辑全部提取成函数复用；
// 不同混合模式不复制 Pass，而是用 ShaderLab 的 `Blend [_SrcBlend] [_DstBlend]` 由材质参数驱动，
// 因此整个 Shader 只有一份 Pass 实现。
Shader "Hao2D/GpuInstanced"
{
    Properties
    {
        _MainTex ("Atlas", 2D) = "white" {}
        [NoScaleOffset] _AnimTex ("Vertex Position (VAT)", 2D) = "black" {}
        [NoScaleOffset] _ColorTex ("Vertex Color", 2D) = "white" {}
        [HideInInspector] _ColorsBaked ("Colors Baked Per Frame", Float) = 1
        // 混合因子（UnityEngine.Rendering.BlendMode 的整数值）：默认 = Sprites/Default 的
        // One / OneMinusSrcAlpha（预乘 alpha），保证与 Hao2DRenderer 外观一致。
        [HideInInspector] _SrcBlend ("Src Blend", Float) = 1
        [HideInInspector] _DstBlend ("Dst Blend", Float) = 10
    }

    SubShader
    {
        Tags
        {
            "Queue" = "Transparent"
            "RenderType" = "Transparent"
            "IgnoreProjector" = "True"
            "PreviewType" = "Plane"
            "CanUseSpriteAtlas" = "True"
        }

        Cull Off
        Lighting Off
        ZWrite Off
        Blend [_SrcBlend] [_DstBlend]

        Pass
        {
            CGPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma target 3.0              // 顶点阶段 tex2Dlod 需要 SM3.0 / ES3.0
            #pragma multi_compile_instancing
            #include "UnityCG.cginc"

            sampler2D _MainTex;
            float4 _MainTex_ST;

            sampler2D _AnimTex;
            float4 _AnimTex_TexelSize;      // .y = 1 / 高度（帧数）

            sampler2D _ColorTex;
            float4 _ColorTex_TexelSize;     // .y = 1 / 高度（帧数，静态色时为 1）

            float _ColorsBaked;             // 1 = 顶点色逐帧烘焙；0 = 只有第 0 行

            UNITY_INSTANCING_BUFFER_START(Props)
                UNITY_DEFINE_INSTANCED_PROP(float4, _AnimA)
                UNITY_DEFINE_INSTANCED_PROP(float4, _AnimB)
                UNITY_DEFINE_INSTANCED_PROP(float4, _Tint)
                UNITY_DEFINE_INSTANCED_PROP(float4, _Params)
            UNITY_INSTANCING_BUFFER_END(Props)

            struct appdata
            {
                float4 vertex : POSITION;
                float2 uv     : TEXCOORD0;   // 图集 UV
                float2 vid    : TEXCOORD1;   // x = 顶点采样 u
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct v2f
            {
                float4 pos : SV_POSITION;
                float2 uv  : TEXCOORD0;
                fixed4 col : COLOR;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            // ---- VAT 采样（共用，避免在两条动画上重复代码） ----

            /// <summary>采样位置纹理的指定行（frame = 绝对行号），返回骨架世界坐标 xy。</summary>
            float2 SampleVat(float vid, float frame)
            {
                float v = (frame + 0.5) * _AnimTex_TexelSize.y;
                return tex2Dlod(_AnimTex, float4(vid, v, 0.0, 0.0)).xy;
            }

            /// <summary>采样顶点色纹理的指定行；静态色（未烘焙动画色）时恒取第 0 行。</summary>
            fixed4 SampleColor(float vid, float frame)
            {
                float f = _ColorsBaked > 0.5 ? frame : 0.0;
                return tex2Dlod(_ColorTex, float4(vid, (f + 0.5) * _ColorTex_TexelSize.y, 0.0, 0.0));
            }

            /// <summary>
            /// 取一条动画在顶点 vid 上的位置与当前帧号。
            /// 相位 z 会把 [起始帧, 起始帧+帧数-1] 映射成一行；interp >= 0.5 时在相邻两帧间插值。
            /// </summary>
            void SampleAnim(float vid, float4 anim, float interp, out float2 pos, out float frame)
            {
                float start = anim.x;
                float last  = start + max(anim.y, 1.0) - 1.0;
                frame = clamp(start + saturate(anim.z) * max(anim.y - 1.0, 0.0), start, last);

                if (interp < 0.5)
                {
                    pos = SampleVat(vid, frame);
                }
                else
                {
                    float f0 = floor(frame);
                    float f1 = min(f0 + 1.0, last);
                    pos = lerp(SampleVat(vid, f0), SampleVat(vid, f1), frame - f0);
                }
            }

            v2f vert(appdata v)
            {
                v2f o;
                UNITY_SETUP_INSTANCE_ID(v);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(o);

                float4 animA = UNITY_ACCESS_INSTANCED_PROP(Props, _AnimA);
                float4 animB = UNITY_ACCESS_INSTANCED_PROP(Props, _AnimB);
                float4 tint  = UNITY_ACCESS_INSTANCED_PROP(Props, _Tint);
                float4 prm   = UNITY_ACCESS_INSTANCED_PROP(Props, _Params);

                float vid = v.vid.x;
                float weightB = animB.w;

                float2 posA, posB;
                float frameA, frameB;
                SampleAnim(vid, animA, prm.y, posA, frameA);
                if (weightB > 0.0)
                {
                    SampleAnim(vid, animB, prm.y, posB, frameB);
                }
                else
                {
                    // 无 crossfade：第二份直接复用第一份，省一次纹理采样
                    posB = posA;
                    frameB = frameA;
                }

                // 骨架单位 → 目标单位；两份动画按权重混合
                float2 local = lerp(posA, posB, weightB) * prm.x;
                fixed4 col = lerp(SampleColor(vid, frameA), SampleColor(vid, frameB), weightB) * tint;

                float3 worldPos = mul(UNITY_MATRIX_M, float4(local, 0.0, 1.0)).xyz;
                o.pos = mul(UNITY_MATRIX_VP, float4(worldPos, 1.0));
                o.uv = v.uv;            // 图集 UV 已在模板 Mesh 里算好，不做 _MainTex_ST 变换
                o.col = col;
                return o;
            }

            fixed4 frag(v2f i) : SV_Target
            {
                // 与 Sprites/Default 相同的预乘 alpha 输出（Blend One OneMinusSrcAlpha）
                fixed4 c = tex2D(_MainTex, i.uv) * i.col;
                c.rgb *= c.a;
                return c;
            }
            ENDCG
        }
    }

    Fallback "Sprites/Default"
}
