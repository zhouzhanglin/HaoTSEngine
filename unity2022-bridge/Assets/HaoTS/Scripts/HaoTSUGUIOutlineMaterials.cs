using System.Collections.Generic;
using TMPro;
using UnityEngine;

namespace HaoTS
{
    /// <summary>
    /// 文本 SDF 描边材质的运行期缓存（TextMeshPro）。
    ///
    /// 只缓存「参数模板」：以字体资产自带材质为原型 clone，图集纹理交给
    /// TMP_MaterialManager 按 atlasIndex 派生 fallback 材质 —— 中文走 Dynamic 图集，
    /// 图集满了会新建 atlas texture，自己把 _MainTex 固定下来就会指向旧图集（掉字/花屏）。
    ///
    /// 缓存键 = 字体资产 + 量化宽度 + 字号 + 颜色。TMP 不支持 MaterialPropertyBlock
    /// （材质会被 TMP 内部复制），所以每节点颜色只能进键；本项目描边样式通常只有几种，
    /// 量化后条目数是个位数。
    ///
    /// 不要改 `fontAsset.material` 本体：它是共享资产，UI Toolkit 那边也在用。
    /// </summary>
    internal static class HaoTSOutlineMaterials
    {
        /// <summary>
        /// 缓存键：字体资产按引用比较（不用 GetInstanceID —— Unity 6.6 起它被标成 Obsolete(error)，
        /// 而 2022 又没有 GetEntityId，引用键两边都能编译且没有哈希碰撞风险）。
        /// </summary>
        private readonly struct Key : System.IEquatable<Key>
        {
            private readonly TMP_FontAsset _font;
            private readonly int _width;
            private readonly int _size;
            private readonly int _color;

            public Key(TMP_FontAsset font, int width, int size, int color)
            {
                _font = font;
                _width = width;
                _size = size;
                _color = color;
            }

            public bool Equals(Key other)
            {
                return _font == other._font && _width == other._width && _size == other._size && _color == other._color;
            }

            public override bool Equals(object obj)
            {
                return obj is Key other && Equals(other);
            }

            public override int GetHashCode()
            {
                unchecked
                {
                    var hash = _font != null ? _font.GetHashCode() : 0;
                    hash = (hash * 397) ^ _width;
                    hash = (hash * 397) ^ _size;
                    hash = (hash * 397) ^ _color;
                    return hash;
                }
            }
        }

        private static readonly Dictionary<Key, Material> Cache = new Dictionary<Key, Material>();

        private static bool _missingChannelLogged;
        private static bool _appliedLogged;

        /// <summary>取（或创建）一份描边材质；widthPx 是向外扩张的 UI 像素。</summary>
        public static Material Get(TMP_FontAsset fontAsset, float widthPx, float fontSize, Color color)
        {
            if (fontAsset == null || fontAsset.material == null) return null;

            // 宽度按 0.5px、字号按 1px、颜色按 8bit 量化：命中率与观感的平衡点
            int widthKey = Mathf.RoundToInt(Mathf.Max(widthPx, 0f) * 2f);
            int sizeKey = Mathf.RoundToInt(Mathf.Max(fontSize, 1f));
            int colorKey = (Mathf.RoundToInt(Mathf.Clamp01(color.r) * 255f) << 24)
                         | (Mathf.RoundToInt(Mathf.Clamp01(color.g) * 255f) << 16)
                         | (Mathf.RoundToInt(Mathf.Clamp01(color.b) * 255f) << 8)
                         | Mathf.RoundToInt(Mathf.Clamp01(color.a) * 255f);
            var key = new Key(fontAsset, widthKey, sizeKey, colorKey);
            if (Cache.TryGetValue(key, out var cached) && cached != null) return cached;

            var source = fontAsset.material;
            var material = new Material(source)
            {
                name = "HaoTS_Outline_" + fontAsset.name + "_" + widthPx.ToString("0.##"),
                // 不写进场景/资产：这是纯运行期缓存
                hideFlags = HideFlags.DontSave,
            };

            // 非 SDF 材质（位图字体 / 未导入 TMP Essentials 导致 shader 丢失）没有描边通道
            if (material.shader == null || !material.HasProperty(ShaderUtilities.ID_OutlineWidth))
            {
                if (!_missingChannelLogged)
                {
                    _missingChannelLogged = true;
                    Debug.LogError(
                        "[HaoTS] 文本描边不可用：字体材质 shader 是 " +
                        (material.shader != null ? material.shader.name : "null") +
                        "，没有 _OutlineWidth 通道（需要 TextMeshPro 的 SDF shader）。" +
                        "执行菜单 HaoTSGame/资源/生成 UI 字体资产（FontAsset SDF）导入 TMP 基础资源后重试。");
                }
                Object.Destroy(material);
                return source;
            }

            // SDF shader 里 outline 是 shader_feature：不打开关键字，_OutlineWidth 完全不生效
            material.EnableKeyword("OUTLINE_ON");
            material.SetFloat(ShaderUtilities.ID_OutlineSoftness, 0f);
            var sdfWidth = ToSdfWidth(fontAsset, widthPx, fontSize);
            material.SetFloat(ShaderUtilities.ID_OutlineWidth, sdfWidth);
            material.SetColor(ShaderUtilities.ID_OutlineColor, color);

            // TMP 的描边是「骑在字形轮廓上」的（顶点着色器里 bias ± outline），
            // 描边会把字面往里吃掉同样多 —— 表现就是右图那种「字变细」。
            // 用 _FaceDilate 把字面顶回去：weight 增加 ow×ratioA×0.5 正好等价于 bias 下移 outline，
            // 于是字面边界回到无描边时的位置，描边整体变成只向外扩（与 Web 的 strokeText 一致）。
            var baseDilate = source.HasProperty(ShaderUtilities.ID_FaceDilate)
                ? source.GetFloat(ShaderUtilities.ID_FaceDilate)
                : 0f;
            material.SetFloat(ShaderUtilities.ID_FaceDilate, baseDilate + sdfWidth);

            // _ScaleRatio_A 是按 _OutlineWidth / _FaceDilate 算出来的，改完必须重算：
            // 否则 GetPadding 与着色器里的距离缩放还是旧值（描边被削平或超出 padding）
            ShaderUtilities.UpdateShaderRatios(material);

            if (HaoTSBridge.Verbose && !_appliedLogged)
            {
                _appliedLogged = true;
                Debug.Log(
                    "[HaoTS] 描边材质已生成：" + material.shader.name +
                    " fontSize=" + fontSize + " width=" + widthPx + "px" +
                    " em=" + (widthPx / Mathf.Max(fontSize, 1f)).ToString("0.###") +
                    " → _OutlineWidth=" +
                    material.GetFloat(ShaderUtilities.ID_OutlineWidth).ToString("0.###") +
                    " _FaceDilate=" +
                    material.GetFloat(ShaderUtilities.ID_FaceDilate).ToString("0.###") +
                    " keyword=" + material.IsKeywordEnabled("OUTLINE_ON") +
                    " gradientScale=" + material.GetFloat(ShaderUtilities.ID_GradientScale) +
                    " padding=" + fontAsset.atlasPadding +
                    " pointSize=" + fontAsset.faceInfo.pointSize);
            }

            Cache[key] = material;
            return material;
        }

        /// <summary>
        /// UI 像素 → SDF 归一化宽度（0..1）。
        ///
        /// 实测标定：86px 标题 / 8px 描边 → 材质面板手调 _OutlineWidth ≈ 0.15 时与 Web 端一致，
        ///   ⇒ _OutlineWidth ≈ 1.6 × (widthPx / fontSize)
        ///
        /// 图集参数从 90/20 同比减半到 45/10 后这条比例不用重标定：描边上限只跟
        /// padding / (2 × samplingPointSize) 这个比值有关（仍是 0.111em），
        /// 所以 Web 端的 0.09em 描边在 Unity 端粗细不变，也不会被 padding 削平。
        ///
        /// 说明：按 TMP_SDF-Mobile 顶点着色器硬推（_ScaleRatioA × _GradientScale × 0.5 /
        /// samplingPointSize）算出来的值会比实际粗好几倍 —— 着色器那套归一化不等于最终像素外扩，
        /// padding / samplingPointSize 也不参与这条比例（它们只决定“装不装得下”和字形精度）。
        /// 所以这里只保留实测线性系数；要整体调粗/调细就改下面这个 1.6。
        /// </summary>
        private static float ToSdfWidth(TMP_FontAsset fontAsset, float widthPx, float fontSize)
        {
            var em = Mathf.Max(widthPx, 0f) / Mathf.Max(fontSize, 1f);
            return Mathf.Clamp(em * 1.6f, 0f, 1f);
        }

        /// <summary>清空缓存（UGUIClear / 退出 Play 时调用）；字体资产自带材质不在这里。</summary>
        public static void Clear()
        {
            foreach (var material in Cache.Values)
            {
                if (material != null) Object.Destroy(material);
            }
            Cache.Clear();
        }
    }
}
