// 无光照 / 透明 / 加色材质（与原版 three 的 SpriteMaterial + AdditiveBlending 对齐）
//
// 为什么单独一个 shader 而不是改 HaoTS/Standard：
// Standard 承担 PBR + Neutral 色调映射，是双端颜色一致性的基准，不能塞混合模式进去。
// 这里只做「贴图 × 颜色」，混合模式由材质属性 _SrcBlend/_DstBlend/_ZWrite 控制（C# 侧设置）。
Shader "HaoTS/Unlit"
{
    Properties
    {
        [MainTexture] _MainTex ("Texture", 2D) = "white" {}
        [MainColor] _BaseColor ("Color", Color) = (1, 1, 1, 1)
        _SrcBlend ("SrcBlend", Float) = 5   // SrcAlpha
        _DstBlend ("DstBlend", Float) = 10  // OneMinusSrcAlpha
        _ZWrite ("ZWrite", Float) = 1
    }

    SubShader
    {
        Tags
        {
            "RenderType" = "Transparent"
            "Queue" = "Transparent"
            "RenderPipeline" = "UniversalPipeline"
            "IgnoreProjector" = "True"
        }

        Blend [_SrcBlend] [_DstBlend]
        ZWrite [_ZWrite]
        Cull Off

        Pass
        {
            Name "Unlit"
            Tags { "LightMode" = "UniversalForward" }

            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma target 2.0
            // 实例化（光圈/粒子这类重复物件）：不加这条所有实例会叠在原位
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            struct Attributes
            {
                float4 positionOS : POSITION;
                float2 uv : TEXCOORD0;
                float4 color : COLOR;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv : TEXCOORD0;
                float4 color : COLOR;
            };

            TEXTURE2D(_MainTex);
            SAMPLER(sampler_MainTex);

            // 与 HaoTS/Standard 共用同一个全局曝光（HaoTSBridge 启动时设为 1）
            float _HaoTSExposure;

            // 逐行复刻 three 的 NeutralToneMapping：three 端 unlit 也随场景一起过这条曲线，
            // 少了这一步，落日圆盘/火苗这类纯色物件会比 Web 明显偏亮（255,200,101 vs 238,185,86）。
            float3 HaoTSNeutralToneMapping(float3 color)
            {
                const float StartCompression = 0.8 - 0.04;
                const float Desaturation = 0.15;

                color *= _HaoTSExposure;

                float x = min(color.r, min(color.g, color.b));
                float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
                color -= offset;

                float peak = max(color.r, max(color.g, color.b));
                if (peak < StartCompression) return color;

                float d = 1.0 - StartCompression;
                float newPeak = 1.0 - d * d / (peak + d - StartCompression);
                color *= newPeak / peak;

                float g = 1.0 - 1.0 / (Desaturation * (peak - newPeak) + 1.0);
                return lerp(color, newPeak.xxx, g);
            }

            // SRP Batcher 要求所有材质属性都在同一个 CBUFFER 里
            CBUFFER_START(UnityPerMaterial)
                float4 _BaseColor;
                float _SrcBlend;
                float _DstBlend;
                float _ZWrite;
            CBUFFER_END

            Varyings vert(Attributes input)
            {
                Varyings output;
                UNITY_SETUP_INSTANCE_ID(input);
                output.positionCS = TransformObjectToHClip(input.positionOS.xyz);
                output.uv = input.uv;
                output.color = input.color;
                return output;
            }

            half4 frag(Varyings input) : SV_Target
            {
                half4 tex = SAMPLE_TEXTURE2D(_MainTex, sampler_MainTex, input.uv);
                half4 color = tex * _BaseColor * input.color;
                color.rgb = HaoTSNeutralToneMapping(color.rgb);
                return color;
            }
            ENDHLSL
        }
    }

    Fallback Off
}
