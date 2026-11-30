// Hao2D UGUI 渲染（Hao2DUGUI）用 Shader —— 参考内置 UI/Default。
//
// 相比 Sprites/Default 多出来的，正是 UGUI 需要的那几样：
//   · _ClipRect + UNITY_UI_CLIP_RECT：RectMask2D 的矩形裁剪（MaskableGraphic 会自动传参）；
//   · _Stencil* + ColorMask：Mask 组件的模板裁剪；
//   · UNITY_UI_ALPHACLIP：UI 的 alpha 裁剪开关；
//   · ZTest [unity_GUIZTestMode]：让 UI 的 ZTest 跟随 Canvas（Overlay / Camera 两种模式都对）。
//
// 预乘 alpha 的处理与 Hao2D/Sprite 完全一致（详见该文件的说明）：混合固定为
// Blend One OneMinusSrcAlpha，只用 _PremultipliedTexture 开关决定输出前是否乘 alpha。
//
// 使用 [skill:Unity Shader Optimizer & LLM Cleaner] 的 DRY 规范：顶点变换与裁剪在 vert/frag 之间只写一次。
Shader "Hao2D/UI"
{
    Properties
    {
        [PerRendererData] _MainTex ("Sprite Texture", 2D) = "white" {}
        _Color ("Tint", Color) = (1,1,1,1)

        [MaterialToggle] _PremultipliedTexture ("Premultiplied Alpha", Float) = 0

        _StencilComp ("Stencil Comparison", Float) = 8
        _Stencil ("Stencil ID", Float) = 0
        _StencilOp ("Stencil Operation", Float) = 0
        _StencilWriteMask ("Stencil Write Mask", Float) = 255
        _StencilReadMask ("Stencil Read Mask", Float) = 255

        _ColorMask ("Color Mask", Float) = 15

        [Toggle(UNITY_UI_ALPHACLIP)] _UseUIAlphaClip ("Use Alpha Clip", Float) = 0
    }

    SubShader
    {
        Tags
        {
            "Queue" = "Transparent"
            "IgnoreProjector" = "True"
            "RenderType" = "Transparent"
            "PreviewType" = "Plane"
            "CanUseSpriteAtlas" = "True"
        }

        Stencil
        {
            Ref [_Stencil]
            Comp [_StencilComp]
            Pass [_StencilOp]
            ReadMask [_StencilReadMask]
            WriteMask [_StencilWriteMask]
        }

        Cull Off
        Lighting Off
        ZWrite Off
        ZTest [unity_GUIZTestMode]
        Blend One OneMinusSrcAlpha
        ColorMask [_ColorMask]

        Pass
        {
            Name "Hao2DGUI"

            CGPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma target 2.0
            #pragma multi_compile_local _ UNITY_UI_CLIP_RECT
            #pragma multi_compile_local _ UNITY_UI_ALPHACLIP
            #include "UnityCG.cginc"
            #include "UnityUI.cginc"

            // UnityUI.cginc 只提供 UnityGet2DClipping / UnityGetUIDiffuseColor / UIGammaToLinear，
            // 下面这些都要自己声明（与内置 UI/Default 的写法一致）。
            sampler2D _MainTex;                 // 图集贴图
            fixed4 _Color;                      // 材质 Tint
            float4 _ClipRect;                   // RectMask2D 的裁剪矩形（由 MaskableGraphic 传入）
            float _PremultipliedTexture;

            struct appdata_t
            {
                float4 vertex   : POSITION;
                float4 color    : COLOR;
                float2 texcoord : TEXCOORD0;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct v2f
            {
                float4 vertex        : SV_POSITION;
                fixed4 color         : COLOR;
                float2 texcoord      : TEXCOORD0;
                float4 worldPosition : TEXCOORD1;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            v2f vert (appdata_t IN)
            {
                v2f OUT;
                UNITY_SETUP_INSTANCE_ID(IN);
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(OUT);

                OUT.worldPosition = IN.vertex;
                OUT.vertex = UnityObjectToClipPos(OUT.worldPosition);
                OUT.texcoord = IN.texcoord;
                OUT.color = IN.color * _Color;

                return OUT;
            }

            fixed4 frag (v2f IN) : SV_Target
            {
                fixed4 tex = tex2D(_MainTex, IN.texcoord);

                // 裁剪因子：必须在「预乘」之前算出来。
                // 反例（旧写法）：先 col.rgb *= col.a，再 col.a *= 裁剪 —— 此时 rgb 已按裁剪前的
                // alpha 预乘，alpha 变小而 rgb 没跟着缩，预乘关系被破坏，RectMask2D 边缘会出现亮边。
                fixed clipF = 1.0;
                #ifdef UNITY_UI_CLIP_RECT
                clipF = UnityGet2DClipping(IN.worldPosition.xy, _ClipRect);
                #endif

                fixed ca = IN.color.a * clipF;      // 顶点 alpha（含 _Color）× 裁剪

                // 输出预乘色（Blend One OneMinusSrcAlpha 要求 rgb 已含全部 alpha）：
                //   普通贴图：rgb × 贴图alpha × 顶点alpha × 裁剪（= Sprites/Default 的行为）
                //   预乘贴图：rgb 已含贴图alpha，只补顶点alpha × 裁剪
                fixed3 rgb = tex.rgb * IN.color.rgb * lerp(tex.a, 1.0, _PremultipliedTexture) * ca;

                #ifdef UNITY_UI_ALPHACLIP
                clip(tex.a * ca - 0.001);
                #endif

                return fixed4(rgb, tex.a * ca);
            }
            ENDCG
        }
    }

    Fallback "UI/Default"
}
