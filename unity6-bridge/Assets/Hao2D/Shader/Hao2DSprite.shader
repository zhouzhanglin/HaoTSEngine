// Hao2D 网格渲染（Hao2DRenderer）用 Shader —— 参考内置 Sprites/Default。
//
// 与 Sprites/Default 的差别只有一处：**贴图是否已经预乘 alpha** 由材质开关控制。
//   · 关闭（默认）：贴图是普通 alpha 图 → 输出时按 alpha 预乘（col.rgb *= col.a）。
//   · 开启：贴图本身就是预乘图（美术直接导出预乘结果）→ 不再重复相乘。
// 两种情况下混合都固定为 Blend One OneMinusSrcAlpha：
//   普通图 → 乘 alpha 后是预乘色，One/OneMinusSrcAlpha 得到正确的 alpha 合成；
//   预乘图 → 不乘，同样直接进 One/OneMinusSrcAlpha。因此只需要一个开关，不必切换 Blend。
//
// 多边形遮罩（Spine ClippingAttachment）在 CPU 侧由 MeshBuilder 裁剪三角形完成，
// 本 Shader 不需要 Mask/Masked stencil pass；这样 Hao2DRenderer 与 Hao2DUGUI 共用同一套材质。
//
// 其余特性与 Sprites/Default 保持一致，便于和 SpriteRenderer 混用同一套流程：
//   · _Color × 顶点色 × _RendererColor 染色（Hao2D 的整体染色/插槽色都走顶点色）；
//   · PixelSnap 像素对齐（多用于固定像素风）；
//   · _AlphaTex / _EnableExternalAlpha 外部 alpha（SpriteRenderer 的 ETC1 分离 alpha 流程）。
//
// 使用 [skill:Unity Shader Optimizer & LLM Cleaner] 的 DRY 规范：采样逻辑提取为函数，
// 顶点变换在 vert/frag 之间只写一次。
Shader "Hao2D/Sprite"
{
    Properties
    {
        _MainTex ("Sprite Texture", 2D) = "white" {}
        _Color ("Tint", Color) = (1,1,1,1)

        [MaterialToggle] _PremultipliedTexture ("Premultiplied Alpha", Float) = 0

        [HideInInspector] _RendererColor ("RendererColor", Color) = (1,1,1,1)
        [HideInInspector] _Flip ("Flip", Vector) = (1,1,1,1)
        [PerRendererData] _AlphaTex ("External Alpha", 2D) = "white" {}
        [PerRendererData] _EnableExternalAlpha ("Enable External Alpha", Float) = 0
        [MaterialToggle] PixelSnap ("Pixel snap", Float) = 0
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

        Cull Off
        Lighting Off
        ZWrite Off
        Blend One OneMinusSrcAlpha

        Pass
        {
            CGPROGRAM
            // UnitySprites.cginc 提供了这里需要的一切：appdata_t / v2f、_Color、_RendererColor、_Flip、
            // _MainTex / _AlphaTex、SampleSpriteTexture，以及完整的顶点函数 SpriteVert
            //（含翻转、PixelSnap、ETC1 外部 alpha）—— 所以顶点阶段直接复用它，不但零重复，
            // 还天然与 Sprites/Default 的顶点流程逐字一致。本 Shader 只替换 fragment。
            #pragma vertex SpriteVert
            #pragma fragment frag
            #pragma target 2.0
            #pragma multi_compile _ PIXELSNAP_ON
            #pragma multi_compile _ ETC1_EXTERNAL_ALPHA
            #include "UnityCG.cginc"
            #include "UnitySprites.cginc"

            float _PremultipliedTexture;

            fixed4 frag (v2f IN) : SV_Target
            {
                fixed4 tex = SampleSpriteTexture(IN.texcoord);
                fixed ca = IN.color.a;              // 顶点色（含 _Color / _RendererColor）的 alpha

                // 输出预乘色（Blend One OneMinusSrcAlpha 要求 rgb 已含全部 alpha）：
                //   普通贴图：rgb × 贴图alpha × 顶点alpha（= Sprites/Default 的行为，逐字一致）
                //   预乘贴图：rgb 已含贴图alpha，只补顶点alpha，避免重复相乘
                // 与 Hao2D/UI 用的是同一套公式（那里还多一个裁剪因子，且裁剪必须发生在预乘之前）。
                fixed3 rgb = tex.rgb * IN.color.rgb * lerp(tex.a, 1.0, _PremultipliedTexture) * ca;
                return fixed4(rgb, tex.a * ca);
            }
            ENDCG
        }
    }

    Fallback "Sprites/Default"
}
