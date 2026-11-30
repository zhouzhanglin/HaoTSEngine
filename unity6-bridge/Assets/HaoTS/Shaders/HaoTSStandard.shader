// HaoTS/Standard
// 目的：在 URP 中逐项复刻 three.js 的 MeshStandardMaterial，让同一份 TS 参数在两端得到一致结果。
//
// 与 URP Lit 的关键差异（都是为了让 three 的结果可复现）：
//   1. 环境光只计算漫反射，不做 IBL 镜面（three 在没有 envMap 时也没有环境镜面）
//   2. 镜面使用 three 的 BRDF_GGX = HaoTSD_GGX * HaoTSV_SmithGGXCorrelated * HaoTSF_Schlick
//   3. 光照强度已在 C# 侧除以 π（补偿 URP 的 Lambert 没有 1/π），
//      因此这里漫反射直接用 irradiance * diffuseColor，镜面乘 π 还原
Shader "HaoTS/Standard"
{
    Properties
    {
        // 四个贴图槽共用同一套 UV（_MainTex_ST）；法线 / ORM / 自发光不加独立平铺，
        // 否则两端「一张图一个 repeat」的语义就对不上了。
        [MainTexture] _MainTex ("Albedo", 2D) = "white" {}
        [NoScaleOffset] _BumpMap ("Normal", 2D) = "bump" {}
        [NoScaleOffset] _OrmMap ("ORM (R=AO G=Roughness B=Metallic)", 2D) = "white" {}
        [NoScaleOffset] _EmissionMap ("Emission", 2D) = "black" {}
        [HDR] _EmissionColor ("Emission Color", Color) = (0, 0, 0, 1)
        _NormalScale ("Normal Scale", Float) = 1

        _BaseColor ("Base Color", Color) = (1, 1, 1, 1)
        _Metallic ("Metallic", Range(0, 1)) = 0
        _Smoothness ("Smoothness", Range(0, 1)) = 0.5
        [Enum(UnityEngine.Rendering.CullMode)] _Cull ("Cull", Float) = 2
    }

    SubShader
    {
        Tags
        {
            "RenderType" = "Opaque"
            "RenderPipeline" = "UniversalPipeline"
            "Queue" = "Geometry"
        }

        HLSLINCLUDE
        #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

        // 贴图不走 CBUFFER（纹理与采样器是独立绑定），标量/向量必须进 CBUFFER
        TEXTURE2D(_MainTex);
        SAMPLER(sampler_MainTex);
        TEXTURE2D(_BumpMap);
        SAMPLER(sampler_BumpMap);
        TEXTURE2D(_OrmMap);
        SAMPLER(sampler_OrmMap);
        TEXTURE2D(_EmissionMap);
        SAMPLER(sampler_EmissionMap);

        // SRP Batcher 硬性要求：Properties 里声明的每个材质属性都必须出现在这一个
        // UnityPerMaterial CBUFFER 里，且所有 Pass 的布局完全一致（这里统一写在 HLSLINCLUDE，
        // 天然满足）。任何一个属性漏在 CBUFFER 外面，整个 shader 就不再 compatible，
        // 批处理退化为普通路径 —— 所以 _Metallic / _Smoothness 必须留在这里。
        CBUFFER_START(UnityPerMaterial)
            float4 _MainTex_ST;
            half4 _BaseColor;
            half _Metallic;
            half _Smoothness;
            half _Cull;
            half4 _EmissionColor;
            half _NormalScale;
        CBUFFER_END
        ENDHLSL

        Pass
        {
            Name "ForwardLit"
            Tags { "LightMode" = "UniversalForward" }

            Cull [_Cull]
            ZWrite On
            ZTest LEqual

            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma target 3.0

            // 由 C# 每帧写入的环境光（线性 RGB）。
            // 不用 SampleSH：Unity 的探针管线会被场景 Lightings Settings 覆盖，实测不可靠。
            float4 _HaoTSAmbient;

            // 环境贴图（IBL）：C# 从等距柱状贴图统计出的上下半球颜色；未启用时全 0
            float4 _HaoTSEnvSky;
            float4 _HaoTSEnvGround;
            float _HaoTSEnvEnabled;

            // metallic / smoothness 见 HLSLINCLUDE 里的说明（普通 uniform，不进 CBUFFER）
            // 与 three 的 toneMappingExposure 对齐
            float _HaoTSExposure;
            // 调试着色：默认编译期裁掉，只有菜单打开调试模式时 C# 才开启该关键字，
            // 正式运行时这一段不产生任何逐像素开销。
            float _HaoTSDebug;

            // 实例化：Graphics.DrawMeshInstanced 需要 shader 支持 per-instance 数据，
            // 否则每个实例都会拿到同一份 unity_ObjectToWorld（全叠在原位）
            #pragma multi_compile_instancing

            #pragma multi_compile _ HAOTS_DEBUG_VIEW
            // 顶点色（布料披风）：材质全是运行时 new Material 出来的，构建里没有任何 .mat 引用它。
            // 用 shader_feature 的话这个变体会被 strip 掉，真机 EnableKeyword 后拿不到变体 → 洋红/不显示，
            // 所以必须 multi_compile_local，强制把开/关两个变体都打进包。
            #pragma multi_compile_local _ _HAOTS_VERTEX_COLOR
            #pragma multi_compile _ _MAIN_LIGHT_SHADOWS _MAIN_LIGHT_SHADOWS_CASCADE _MAIN_LIGHT_SHADOWS_SCREEN
            #pragma multi_compile_fragment _ _SHADOWS_SOFT
            #pragma multi_compile _ _ADDITIONAL_LIGHTS_VERTEX _ADDITIONAL_LIGHTS
            #pragma multi_compile_fragment _ _ADDITIONAL_LIGHT_SHADOWS
            #pragma multi_compile_fog

            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Lighting.hlsl"

            struct Attributes
            {
                float4 positionOS : POSITION;
                float3 normalOS : NORMAL;
                float2 uv : TEXCOORD0;
                float4 color : COLOR;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 positionWS : TEXCOORD0;
                float3 normalWS : TEXCOORD1;
                float fogFactor : TEXCOORD2;
                float4 shadowCoord : TEXCOORD3;
                float2 uv : TEXCOORD4;
                float4 color : COLOR;
            };

            Varyings vert(Attributes input)
            {
                Varyings output;
                UNITY_SETUP_INSTANCE_ID(input);
                VertexPositionInputs positionInputs = GetVertexPositionInputs(input.positionOS.xyz);
                output.positionCS = positionInputs.positionCS;
                output.positionWS = positionInputs.positionWS;
                output.normalWS = TransformObjectToWorldNormal(input.normalOS);
                // 四个贴图槽共用这一套 UV（scale/offset 来自 textureRepeat）
                output.uv = TRANSFORM_TEX(input.uv, _MainTex);
                output.color = input.color;
                output.fogFactor = ComputeFogFactor(positionInputs.positionCS.z);
                // 仅屏幕空间阴影用得上（顶点插值的屏幕坐标逐像素正确）；
                // 级联阴影的索引不能在这里算，见 frag 里的说明。
                output.shadowCoord = GetShadowCoord(positionInputs);
                return output;
            }

            // 由屏幕空间导数构造切线基（Schüler 的「无预计算切线法线映射」）。
            // 自建几何与合批网格都没有 TANGENT 通道，走导数是唯一不需要资产配合的做法。
            float3x3 HaoTSCotangentFrame(float3 N, float3 positionWS, float2 uv)
            {
                float3 dpdx = ddx(positionWS);
                float3 dpdy = ddy(positionWS);
                float2 duvdx = ddx(uv);
                float2 duvdy = ddy(uv);

                float3 dp2perp = cross(dpdy, N);
                float3 dp1perp = cross(N, dpdx);

                float3 T = dp2perp * duvdx.x + dp1perp * duvdy.x;
                float3 B = dp2perp * duvdx.y + dp1perp * duvdy.y;

                // 没有 UV（顶点缓冲里 uvs 为空）时 T/B 退化为 0，结果仍是原始法线
                float invmax = rsqrt(max(dot(T, T), dot(B, B)) + 1e-8);
                return float3x3(T * invmax, B * invmax, N);
            }

            // ---------------- three.js 的 BRDF 实现 ----------------

            // GGX 法线分布（three: HaoTSD_GGX）
            float HaoTSD_GGX(float NoH, float a)
            {
                float a2 = a * a;
                float d = (NoH * a2 - NoH) * NoH + 1.0;
                return a2 / max(PI * d * d, 1e-6);
            }

            // 相关 Smith 可见性（three: HaoTSV_SmithGGXCorrelated）
            float HaoTSV_SmithGGXCorrelated(float NoV, float NoL, float a)
            {
                float a2 = a * a;
                float gv = NoL * sqrt(NoV * NoV * (1.0 - a2) + a2);
                float gl = NoV * sqrt(NoL * NoL * (1.0 - a2) + a2);
                return 0.5 / max(gv + gl, 1e-6);
            }

            float3 HaoTSF_Schlick(float3 f0, float VoH)
            {
                return f0 + (1.0 - f0) * pow(saturate(1.0 - VoH), 5.0);
            }

            // three: BRDF_GGX = F * V * D
            float3 HaoTSBrdfGgx(float3 f0, float roughness, float NoH, float NoV, float NoL, float VoH)
            {
                float a = max(roughness * roughness, 1e-3);
                float D = HaoTSD_GGX(NoH, a);
                float V = HaoTSV_SmithGGXCorrelated(NoV, NoL, a);
                float3 F = HaoTSF_Schlick(f0, VoH);
                return F * V * D;
            }

            // three: envBRDFApprox —— 环境镜面的 AB 拟合（不做逐像素积分）
            float3 HaoTSEnvBrdfApprox(float3 specularColor, float roughness, float NoV)
            {
                const float4 c0 = float4(-1.0, -0.0275, -0.572, 0.022);
                const float4 c1 = float4(1.0, 0.0425, 1.04, -0.04);
                float4 r = roughness * c0 + c1;
                float a004 = min(r.x * r.x, exp2(-9.28 * NoV)) * r.x + r.y;
                float2 AB = float2(-1.04, 1.04) * a004 + r.zw;
                return specularColor * AB.x + AB.y;
            }

            // 逐行复刻 three 的 NeutralToneMapping（Khronos PBR Neutral）。
            // 放在 shader 里而不是依赖 URP Volume：避免 renderPostProcessing / Volume 配置带来的不确定性。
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

            half4 frag(Varyings input) : SV_Target
            {
                float3 N0 = normalize(input.normalWS);
                float3 V = normalize(_WorldSpaceCameraPos - input.positionWS);

                // ---- albedo 贴图 ----
                float3 albedo = _BaseColor.rgb *
                    SAMPLE_TEXTURE2D(_MainTex, sampler_MainTex, input.uv).rgb;
                // 顶点色：布料披风是白色材质 + 顶点色（金边/暗红），与 three 的 vertexColors 一致
                #ifdef _HAOTS_VERTEX_COLOR
                    albedo *= input.color.rgb;
                #endif

                // ---- 法线贴图 ----
                // 默认贴图 "bump" 解出来是 (0,0,1)，等价于不扰动
                float3 normalTS = UnpackNormalScale(
                    SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, input.uv), _NormalScale);
                float3 N = normalize(
                    mul(normalTS, HaoTSCotangentFrame(N0, input.positionWS, input.uv)));

                float NoV = max(saturate(dot(N, V)), 1e-4);

                // ---- ORM：R=AO，G=粗糙度，B=金属度（默认白图 = 完全不改变参数）----
                float4 orm = SAMPLE_TEXTURE2D(_OrmMap, sampler_OrmMap, input.uv);
                float occlusion = orm.r;
                // 材质面板里的 Metallic / Smoothness 就是这两个因子，roughness = 1 - smoothness。
                float metallic = saturate(_Metallic * orm.b);
                float roughness = saturate((1.0 - _Smoothness) * orm.g);

                // three: diffuseColor = albedo * (1 - metalness)，f0 = mix(0.04, albedo, metalness)
                float3 diffuseColor = albedo * (1.0 - metallic);
                float3 f0 = lerp(0.04, albedo, metallic);

                float3 color = 0;

                // ---- 主光 ----
                // 注意：GetMainLight() 无参版本把 shadowAttenuation 写死成 1（URP RealtimeLights.hlsl），
                // 之前就是这里导致 Unity 侧完全没有阴影，树荫下依旧满强度直射光 + 镜面高光，
                // 与 three 端（castShadow=true，漫反射和镜面都被阴影衰减）对不上。
                //
                // 阴影坐标必须在这里逐像素算：级联索引 ComputeCascadeIndex 依赖像素的世界位置，
                // 放到顶点里算会被插值放大 —— 64 米宽的地面只有 24 个顶点，整面会取到错误的级联，
                // 表现为地面大片斜向暗带（URP 的 Lit 也是这么分流的：
                // 只有 REQUIRES_VERTEX_SHADOW_COORD_INTERPOLATOR 时才用顶点插值）。
                float4 shadowCoord;
                #if defined(_MAIN_LIGHT_SHADOWS_SCREEN) && !defined(_SURFACE_TYPE_TRANSPARENT)
                    shadowCoord = input.shadowCoord;                          // 屏幕空间阴影：顶点插值即正确
                #else
                    shadowCoord = TransformWorldToShadowCoord(input.positionWS); // 级联：逐像素
                #endif
                Light mainLight = GetMainLight(shadowCoord);
                {
                    float3 L = normalize(mainLight.direction);
                    float NoL = saturate(dot(N, L));
                    float3 H = normalize(L + V);
                    float NoH = saturate(dot(N, H));
                    float VoH = saturate(dot(V, H));

                    float3 irradiance = mainLight.color *
                        (NoL * mainLight.distanceAttenuation * mainLight.shadowAttenuation);

                    color += irradiance * diffuseColor;
                    color += irradiance * PI * HaoTSBrdfGgx(f0, roughness, NoH, NoV, NoL, VoH);
                }

                // ---- 附加光：管线设成 Per Vertex 时走这个分支 ----
                // URP 的 LightRenderingMode = Per Vertex 会只编译 _ADDITIONAL_LIGHTS_VERTEX，
                // 只写 _ADDITIONAL_LIGHTS 的话营地火光在洞里完全不亮（实测过）。
                #ifdef _ADDITIONAL_LIGHTS_VERTEX
                    color += VertexLighting(input.positionWS, N) * diffuseColor;
                #endif

                // ---- 附加光（点光 / 聚光）----
                #ifdef _ADDITIONAL_LIGHTS
                uint lightCount = GetAdditionalLightsCount();
                for (uint i = 0u; i < lightCount; ++i)
                {
                    Light light = GetAdditionalLight(i, input.positionWS);
                    float3 L = normalize(light.direction);
                    float NoL = saturate(dot(N, L));
                    float3 H = normalize(L + V);
                    float NoH = saturate(dot(N, H));
                    float VoH = saturate(dot(V, H));

                    float3 irradiance = light.color *
                        (NoL * light.distanceAttenuation * light.shadowAttenuation);

                    color += irradiance * diffuseColor;
                    color += irradiance * PI * HaoTSBrdfGgx(f0, roughness, NoH, NoV, NoL, VoH);
                }
                #endif

                // ---- 环境光（漫反射）----
                // 常量环境光 + 环境贴图的半球近似；没有环境贴图时后半项恒为 0，
                // 与改造前的行为完全一致（不需要额外分支）。
                float3 ambient = _HaoTSAmbient.rgb;
                ambient += lerp(_HaoTSEnvGround.rgb, _HaoTSEnvSky.rgb, saturate(N.y * 0.5 + 0.5));
                // AO 只作用在间接光上（与 three 的 aoMap 一致：直射光不受遮挡）
                color += ambient * diffuseColor * occlusion;

                // ---- 环境镜面（IBL）----
                // 只在载入环境贴图后采样：没有贴图时不必白付一次 cubemap 采样。
                if (_HaoTSEnvEnabled > 0.5)
                {
                    float3 reflectWS = reflect(-V, N);
                    // three 的做法：反射方向按 roughness² 靠向法线，粗糙表面才不会像镜面
                    reflectWS = normalize(lerp(reflectWS, N, roughness * roughness));
                    float3 radiance = GlossyEnvironmentReflection(reflectWS, roughness, 1.0h);
                    color += radiance * HaoTSEnvBrdfApprox(f0, roughness, NoV) * occlusion;
                }

                // ---- 自发光：不受光照与 AO 影响，与 three 的 emissive 一致 ----
                color += _EmissionColor.rgb *
                    SAMPLE_TEXTURE2D(_EmissionMap, sampler_EmissionMap, input.uv).rgb;

                // ---- 调试输出（用于定位是哪一步把颜色弄错）----
                #ifdef HAOTS_DEBUG_VIEW
                if (_HaoTSDebug > 0.5)
                {
                    if (_HaoTSDebug < 1.5) return half4(albedo, 1.0);            // 1: 材质基色
                    if (_HaoTSDebug < 2.5) return half4(diffuseColor, 1.0);      // 2: 漫反射反照率
                    if (_HaoTSDebug < 3.5) return half4(_HaoTSAmbient.rgb, 1.0); // 3: 环境光常量
                    if (_HaoTSDebug < 4.5) return half4(GetMainLight().color, 1.0); // 4: 主光颜色×强度
                    if (_HaoTSDebug < 5.5) return half4(metallic, roughness, 0.0, 1.0); // 5: 金属度/粗糙度
                    // 6: 固定常量 0.5 —— 用于检测输出链路是否多了一次颜色编解码
                    //    正确落地值应为 188（sRGB(0.5)）；若为 10 则说明被多解码了一次
                    return half4(0.5, 0.5, 0.5, 1.0);
                }
                #endif

                // 与 three 的顺序一致：雾 → 色调映射 → sRGB 编码（编码由渲染管线完成）
                color = MixFog(color, input.fogFactor);
                color = HaoTSNeutralToneMapping(color);
                return half4(color, 1.0);
            }
            ENDHLSL
        }

        Pass
        {
            Name "ShadowCaster"
            Tags { "LightMode" = "ShadowCaster" }

            ZWrite On
            ZTest LEqual
            ColorMask 0
            Cull [_Cull]

            HLSLPROGRAM
            #pragma vertex shadowVert
            #pragma fragment shadowFrag
            #pragma target 3.0
            #pragma multi_compile_instancing
            #pragma multi_compile_vertex _ _CASTING_PUNCTUAL_LIGHT_SHADOW

            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            // URP 14（Unity 2022）的 Shadows.hlsl 里 SampleShadowmap 用了 LerpWhiteTo，
            // 但那个头文件没有 include 定义它的 CommonMaterial.hlsl（URP 17 才补上）。
            // 少了这一行，2022 里本 pass 编译失败 → 阴影图永远画不出来 → 整个场景一个影子都没有。
            #include "Packages/com.unity.render-pipelines.core/ShaderLibrary/CommonMaterial.hlsl"
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Shadows.hlsl"

            float3 _LightDirection;
            float3 _LightPosition;

            struct ShadowAttributes
            {
                float4 positionOS : POSITION;
                float3 normalOS : NORMAL;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct ShadowVaryings
            {
                float4 positionCS : SV_POSITION;
            };

            ShadowVaryings shadowVert(ShadowAttributes input)
            {
                ShadowVaryings output;
                UNITY_SETUP_INSTANCE_ID(input);

                float3 positionWS = TransformObjectToWorld(input.positionOS.xyz);
                float3 normalWS = TransformObjectToWorldNormal(input.normalOS);

                #if _CASTING_PUNCTUAL_LIGHT_SHADOW
                    float3 lightDirectionWS = normalize(_LightPosition - positionWS);
                #else
                    float3 lightDirectionWS = _LightDirection;
                #endif

                float4 positionCS = TransformWorldToHClip(ApplyShadowBias(positionWS, normalWS, lightDirectionWS));

                #if UNITY_REVERSED_Z
                    positionCS.z = min(positionCS.z, UNITY_NEAR_CLIP_VALUE);
                #else
                    positionCS.z = max(positionCS.z, UNITY_NEAR_CLIP_VALUE);
                #endif

                output.positionCS = positionCS;
                return output;
            }

            half4 shadowFrag(ShadowVaryings input) : SV_Target
            {
                return 0;
            }
            ENDHLSL
        }

        Pass
        {
            Name "DepthOnly"
            Tags { "LightMode" = "DepthOnly" }

            ZWrite On
            ColorMask R
            Cull [_Cull]

            HLSLPROGRAM
            #pragma vertex depthVert
            #pragma fragment depthFrag
            #pragma target 3.0
            #pragma multi_compile_instancing

            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            struct DepthAttributes
            {
                float4 positionOS : POSITION;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct DepthVaryings
            {
                float4 positionCS : SV_POSITION;
            };

            DepthVaryings depthVert(DepthAttributes input)
            {
                DepthVaryings output;
                UNITY_SETUP_INSTANCE_ID(input);
                output.positionCS = TransformObjectToHClip(input.positionOS.xyz);
                return output;
            }

            half4 depthFrag(DepthVaryings input) : SV_Target
            {
                return 0;
            }
            ENDHLSL
        }
    }

    FallBack "Hidden/Universal Render Pipeline/FallbackError"
}
