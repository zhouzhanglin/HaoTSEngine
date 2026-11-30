#if UNITY_EDITOR
using System.IO;
using TMPro;
using UnityEditor;
using UnityEngine;
using UnityEngine.TextCore.LowLevel;
using UnityEngine.TextCore.Text;

namespace HaoTS
{
    /// <summary>
    /// 把 Resources 里的 NotoSansSC OTF 生成成 **持久化的 FontAsset（SDF）**。
    ///
    /// 为什么必须生成资产：
    ///   UI Toolkit 从 Unity 2022.2 起用 TextCore 排版，`unityFont` 被忽略；
    ///   而直接把 `Font` 塞进 `unityFontDefinition` 时，TextCore 会**现场创建**一个临时 FontAsset
    ///   （连同图集纹理）。它可能被资源回收，UI 侧还留着引用，于是报
    ///   「m_AtlasTextures of FontAsset doesn't exist anymore」并把布局测量打断。
    ///   落成资产后 FontAsset 由 AssetDatabase 持有，不会再被回收，粗体也能真正生效。
    /// </summary>
    public static class HaoTSFontAssets
    {
        public const string Folder = "Assets/HaoTS/Resources/haots/fonts";
        /// <summary>UI Toolkit（TextCore）用的字体资产</summary>
        public const string RegularPath = Folder + "/NotoSansSC-Regular SDF.asset";
        public const string BoldPath = Folder + "/NotoSansSC-Bold SDF.asset";
        /// <summary>UGUI（TextMeshPro）用的字体资产：TMP_FontAsset 与 TextCore FontAsset 不是同一个类</summary>
        public const string TmpRegularPath = Folder + "/NotoSansSC-Regular TMP SDF.asset";
        public const string TmpBoldPath = Folder + "/NotoSansSC-Bold TMP SDF.asset";

        /// <summary>图集采样字号（与运行期动态生成共用同一个常量，避免两边不一致）</summary>
        private const int AtlasSamplingPointSize = HaoTS.HaoTSBridge.UGUIFontSamplingPointSize;
        /// <summary>图集边长（与运行期动态生成共用同一个常量）</summary>
        private const int AtlasSize = HaoTS.HaoTSBridge.UGUIFontAtlasSize;
        /// <summary>UI Toolkit（TextCore）资产沿用的 padding：那条链路不需要描边余量，取 TMP 的一半再舍去半像素</summary>
        private const int TextCoreAtlasPadding = 5;
        /// <summary>
        /// TMP（UGUI 文本）资产的 padding，决定 SDF 描边宽度上限：
        /// 上限 ≈ padding / (2 × samplingPointSize)（em），10 / (2 × 45) ≈ 0.111em。
        ///
        /// 采样与 padding 从 90/20 同比减半到 45/10：比值不变 ⇒ 描边上限仍是 0.111em，
        /// Web 端 0.09em 的描边（标题/按钮口径）照旧装得下、粗细也不变；
        /// 但单个字形的图集占位从 (90+40)² 降到 (45+20)² —— 1024 图集每页汉字数从 7×7≈49
        /// 涨到 15×15≈225（≈4.6 倍）。
        /// 只砍 padding 不行：上限会掉到 0.056em，Web 的 0.09em 到 Unity 端就被削平了。
        /// </summary>
        public const int MinAtlasPadding = HaoTS.HaoTSBridge.UGUIFontAtlasPadding;

        [MenuItem("HaoTSGame/资源/生成 UI 字体资产（FontAsset SDF）")]
        public static void GenerateFromMenu()
        {
            // UGUI 文本改走 TextMeshPro 后，TMP 的基础资源（TMP Settings 等）是必需的：
            // 在这个「准备资产」的显式入口里顺带导入，避免域重载时静默改工程
            EnsureTmpEssentials(true, true);
            var created = EnsureGenerated(true);
            Debug.Log(created ? "[HaoTS] 字体资产已生成" : "[HaoTS] 字体资产已存在，无需重复生成");
        }

        /// <summary>缺哪个补哪个；返回是否生成了新资产</summary>
        public static bool EnsureGenerated(bool verbose = false)
        {
            var created = false;
            created |= EnsureOne("Regular", "haots/fonts/NotoSansSC-Regular", RegularPath, verbose);
            created |= EnsureOne("Bold", "haots/fonts/NotoSansSC-Bold", BoldPath, verbose);
            created |= EnsureTmpOne("Regular", "haots/fonts/NotoSansSC-Regular", TmpRegularPath, verbose);
            created |= EnsureTmpOne("Bold", "haots/fonts/NotoSansSC-Bold", TmpBoldPath, verbose);
            return created;
        }

        /// <summary>
        /// 打包前调用：生成 + **校验** SDF 资产。
        ///
        /// 编辑器里域重载会自动补资产，APK 里没有这一步；而且历史资产出现过
        /// `m_SourceFontFileGUID` 指向旧字体（断链）的情况 —— Dynamic FontAsset 在真机上
        /// 必须靠 SourceFontFile 现场栅格化中文字形，引用断了就一个字都生成不出来，
        /// 表现为「部分文字不显示」（有预烘焙字形的 Bold 能显示，Regular 全空）。
        ///
        /// 用 SerializedObject 按序列化字段名修，而不是猜 FontAsset 的公开属性：
        /// 这些字段在 Unity 2022 / Unity 6 都稳定，编译期不依赖 TextCore 内部 API。
        /// </summary>
        public static bool EnsureValid(bool verbose = false)
        {
            // 不在构建/域重载时自动导入第三方资源包，只校验并报错；导入走显式的生成菜单
            var tmpReady = EnsureTmpEssentials(false, verbose);
            EnsureGenerated(verbose);
            var ok = tmpReady;
            ok &= RepairOne("Regular", "haots/fonts/NotoSansSC-Regular", RegularPath, verbose);
            ok &= RepairOne("Bold", "haots/fonts/NotoSansSC-Bold", BoldPath, verbose);
            // UGUI 文本用的 TMP 资产同样是 Dynamic，源字体断链 → 真机中文字形生不出来
            ok &= RepairOne("Regular(TMP)", "haots/fonts/NotoSansSC-Regular", TmpRegularPath, verbose);
            ok &= RepairOne("Bold(TMP)", "haots/fonts/NotoSansSC-Bold", TmpBoldPath, verbose);
            return ok;
        }

        /// <summary>
        /// TMP 基础资源（TMP Settings 等）：UGUI 文本改用 TextMeshPro 后必需。
        /// 缺了它在编辑器里 TextMeshProUGUI 会静默等待资源导入（文字不显示），
        /// 真机上会在 LoadDefaultSettings 里空引用。
        /// `import = false` 时只做检查（构建/域重载用），`true` 时静默导入 essentials（不导 Examples）。
        /// </summary>
        private static bool EnsureTmpEssentials(bool import, bool verbose)
        {
            if (Resources.Load<TMP_Settings>("TMP Settings") != null) return true;

            if (!import)
            {
                Debug.LogError(
                    "[HaoTS] 缺少 TextMeshPro 基础资源（TMP Settings）：UGUI 文本在真机上会空引用、" +
                    "编辑器里不显示文字。执行菜单 HaoTSGame/资源/生成 UI 字体资产（FontAsset SDF） 会自动导入。");
                return false;
            }

            TMP_PackageResourceImporter.ImportResources(true, false, false);
            AssetDatabase.Refresh();
            if (verbose) Debug.Log("[HaoTS] 已导入 TextMeshPro Essential Resources（UGUI 文本需要 TMP Settings）");

            // 刚导入时 shader 可能还没被 AssetDatabase 收录，此时立刻 CreateFontAsset 会抛
            // ArgumentNullException（内部 new Material(Shader.Find("TextMeshPro/Mobile/Distance Field"))）
            if (!TmpSdfShaderReady(true))
            {
                Debug.LogError("[HaoTS] TMP 的 SDF shader 仍未就绪（TextMeshPro/Mobile/Distance Field 找不到）" +
                               "，文本无法渲染、描边也无法生成。请确认 Assets/TextMesh Pro/Shaders 已导入。");
                return false;
            }

            return Resources.Load<TMP_Settings>("TMP Settings") != null;
        }

        /// <summary>
        /// TMP 的 SDF shader 是否可用。CreateFontAsset 内部是 `new Material(Shader.Find(...))`，
        /// shader 缺失会直接抛 ArgumentNullException，所以创建字体资产前必须先确认。
        /// </summary>
        private static bool TmpSdfShaderReady(bool refresh)
        {
            const string shaderName = "TextMeshPro/Mobile/Distance Field";
            if (Shader.Find(shaderName) != null) return true;
            if (!refresh) return false;
            AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport);
            return Shader.Find(shaderName) != null;
        }

        /// <summary>
        /// 已有资产是不是用「当前常量」生成的：采样字号或 padding 与常量不符就该重建。
        ///
        /// 旧逻辑只判 padding「偏小」，于是把两个值一起减半（90/20 → 45/10）时旧资产既不会报错、
        /// 也不会变小，图集继续按旧参数吃容量。用 SerializedObject 按字段名读，
        /// TextCore 的 FontAsset 与 TMP_FontAsset 都能用（图集边长只在 verbose 里报告，不作为重建条件）。
        /// </summary>
        private static bool StaleGenerationSettings(
            UnityEngine.Object asset, float pointSize, int atlasPadding, string assetPath, bool verbose)
        {
            var serialized = new SerializedObject(asset);
            var paddingProperty = serialized.FindProperty("m_AtlasPadding");
            var atlasWidthProperty = serialized.FindProperty("m_AtlasWidth");

            var oldPointSize = Mathf.RoundToInt(pointSize);
            var oldPadding = paddingProperty != null ? paddingProperty.intValue : atlasPadding;
            if (oldPointSize == AtlasSamplingPointSize && oldPadding == atlasPadding) return false;

            if (verbose)
            {
                var oldAtlas = atlasWidthProperty != null ? atlasWidthProperty.intValue : -1;
                Debug.Log(
                    $"[HaoTS] 字体资产生成参数过期（pointSize={oldPointSize} padding={oldPadding} atlas={oldAtlas}）→ " +
                    $"按 pointSize={AtlasSamplingPointSize} padding={atlasPadding} atlas={AtlasSize} 重建：{assetPath}");
            }
            return true;
        }

        private static bool RepairOne(string suffix, string fontResource, string assetPath, bool verbose)
        {
            // 用 Object 而不是 FontAsset：同一套修复逻辑 TextCore 资产与 TMP 资产都要用
            var asset = AssetDatabase.LoadAssetAtPath<UnityEngine.Object>(assetPath);
            var font = Resources.Load<Font>(fontResource);
            if (asset == null || font == null)
            {
                Debug.LogError(
                    $"[HaoTS] UI 字体资产不可用：{assetPath}（{(asset == null ? "SDF 缺失" : "源 OTF 缺失")}）。" +
                    "先跑 npm run assets，再执行菜单 HaoTSGame/资源/生成 UI 字体资产。");
                return false;
            }

            var serialized = new SerializedObject(asset);
            var changed = false;

            var source = serialized.FindProperty("m_SourceFontFile");
            if (source != null && source.objectReferenceValue != font)
            {
                source.objectReferenceValue = font;
                changed = true;
            }

            var guid = serialized.FindProperty("m_SourceFontFileGUID");
            var expectedGuid = AssetDatabase.AssetPathToGUID(AssetDatabase.GetAssetPath(font));
            if (guid != null && guid.stringValue != expectedGuid)
            {
                guid.stringValue = expectedGuid;
                changed = true;
            }

            // Dynamic 图集在构建时清掉动态数据，真机只剩 1×1 空图集；
            // 保住源字体引用 + 不清空，让设备端 TextCore 能继续按需生成字形。
            var clearOnBuild = serialized.FindProperty("m_ClearDynamicDataOnBuild");
            if (clearOnBuild != null && clearOnBuild.boolValue)
            {
                clearOnBuild.boolValue = false;
                changed = true;
            }

            if (changed)
            {
                serialized.ApplyModifiedPropertiesWithoutUndo();
                EditorUtility.SetDirty(asset);
                AssetDatabase.SaveAssets();
                if (verbose) Debug.Log("[HaoTS] 已修复字体资产引用：" + assetPath);
            }
            return true;
        }

        /// <summary>
        /// 行高对齐：
        /// - UI Toolkit（TextCore 资产）对齐浏览器 `line-height: normal` 实测的 **1.49 em**；
        /// - UGUI（TMP 资产）对齐 core 的文本排版口径 **1.2 em**
        ///   （CanvasTextMeasurer 与 backend-three 的 applyText 都是 fontSize × 1.2）。
        ///
        /// 注意：只改 `faceInfo.lineHeight` 不够（排版时会用 asc/desc 重算），
        /// 所以这里按 baseline 等比缩放 `ascentLine / descentLine`，让
        /// `ascentLine - descentLine == lineHeight == ratio × pointSize`。
        /// </summary>
        private const float TextCoreLineHeightRatio = 1.49f;
        private const float TmpLineHeightRatio = 1.2f;

        private static void NormalizeLineHeight(FontAsset fontAsset, float ratio)
        {
            var face = fontAsset.faceInfo;
            if (face.pointSize <= 0f) return;

            var target = face.pointSize * ratio;
            var current = face.ascentLine - face.descentLine;

            if (current > 0.01f)
            {
                var scale = target / current;
                face.ascentLine = face.baseline + (face.ascentLine - face.baseline) * scale;
                face.descentLine = face.baseline + (face.descentLine - face.baseline) * scale;
            }

            face.lineHeight = Mathf.RoundToInt(target);
            fontAsset.faceInfo = face;

            Debug.Log(
                $"[HaoTS] 字体度量归一化 {fontAsset.name}: pointSize={face.pointSize:0.#} " +
                $"lineHeight={face.lineHeight} asc={face.ascentLine:0.#} desc={face.descentLine:0.#} " +
                $"（目标 {ratio:0.##}em）");
        }

        /// <summary>同一套等比缩放，作用在 TMP 字体资产上（UGUI 文本）。</summary>
        private static void NormalizeLineHeight(TMP_FontAsset fontAsset, float ratio)
        {
            var face = fontAsset.faceInfo;
            if (face.pointSize <= 0f) return;

            var target = face.pointSize * ratio;
            var current = face.ascentLine - face.descentLine;

            if (current > 0.01f)
            {
                var scale = target / current;
                face.ascentLine = face.baseline + (face.ascentLine - face.baseline) * scale;
                face.descentLine = face.baseline + (face.descentLine - face.baseline) * scale;
            }

            face.lineHeight = Mathf.RoundToInt(target);
            fontAsset.faceInfo = face;

            Debug.Log(
                $"[HaoTS] TMP 字体度量归一化 {fontAsset.name}: lineHeight={face.lineHeight} " +
                $"（目标 {ratio:0.##}em）");
        }

        private static bool EnsureOne(string suffix, string fontResource, string assetPath, bool verbose)
        {
            var existing = AssetDatabase.LoadAssetAtPath<FontAsset>(assetPath);
            // 生成参数（采样 / padding）和当前常量不一致就重建：
            // 否则旧资产不会报错，只是继续按旧参数吃图集容量（这次 90/20 → 45/10 就靠这条生效）
            if (existing != null &&
                StaleGenerationSettings(existing, existing.faceInfo.pointSize, TextCoreAtlasPadding, assetPath, verbose))
            {
                AssetDatabase.DeleteAsset(assetPath);
                existing = null;
            }

            if (existing != null)
            {
                // 已有资产也要校一次行高（升级后不用手动删了重建）
                var face = existing.faceInfo;
                var expected = face.pointSize * TextCoreLineHeightRatio;
                var needsFix =
                    face.pointSize > 0f &&
                    (face.lineHeight != Mathf.RoundToInt(expected) ||
                     Mathf.Abs(face.ascentLine - face.descentLine - expected) > 0.5f);
                if (needsFix)
                {
                    NormalizeLineHeight(existing, TextCoreLineHeightRatio);
                    EditorUtility.SetDirty(existing);
                    AssetDatabase.SaveAssets();
                    if (verbose) Debug.Log("[HaoTS] 已校正 " + assetPath + " 的行高");
                }
                return false;
            }

            var font = Resources.Load<Font>(fontResource);
            if (font == null)
            {
                Debug.LogWarning("[HaoTS] 找不到字体 " + fontResource + "，请先执行 npm run assets");
                return false;
            }

            Directory.CreateDirectory(Folder);

            // 45 号采样 + 1024 图集 + 动态填充：中文字符集太大，只能动态生成字形
            // 注意限定名：TMPro 与 TextCore 都有 AtlasPopulationMode
            var fontAsset = FontAsset.CreateFontAsset(
                font,
                AtlasSamplingPointSize,
                TextCoreAtlasPadding,
                GlyphRenderMode.SDFAA,
                AtlasSize,
                AtlasSize,
                UnityEngine.TextCore.Text.AtlasPopulationMode.Dynamic,
                true);
            if (fontAsset == null)
            {
                Debug.LogWarning("[HaoTS] FontAsset 创建失败：" + fontResource);
                return false;
            }

            fontAsset.name = "NotoSansSC-" + suffix + " SDF";
            NormalizeLineHeight(fontAsset, TextCoreLineHeightRatio);
            AssetDatabase.CreateAsset(fontAsset, assetPath);

            // 图集纹理与材质要作为子资产一起保存，否则重载工程后引用全丢
            var atlas = fontAsset.atlasTextures;
            if (atlas != null)
            {
                for (var i = 0; i < atlas.Length; i++)
                {
                    if (atlas[i] == null) continue;
                    atlas[i].name = fontAsset.name + " Atlas " + i;
                    AssetDatabase.AddObjectToAsset(atlas[i], fontAsset);
                }
            }

            if (fontAsset.material != null)
            {
                fontAsset.material.name = fontAsset.name + " Material";
                AssetDatabase.AddObjectToAsset(fontAsset.material, fontAsset);
            }

            EditorUtility.SetDirty(fontAsset);
            AssetDatabase.SaveAssets();
            AssetDatabase.ImportAsset(assetPath, ImportAssetOptions.ForceUpdate);

            if (verbose) Debug.Log("[HaoTS] 已生成字体资产 " + assetPath);
            return true;
        }

        /// <summary>
        /// 生成 UGUI（TextMeshPro）用的字体资产。
        ///
        /// 为什么单独一份：`TMP_FontAsset` 与 TextCore 的 `FontAsset` 是两个不同的类，
        /// 不能互相加载（UI Toolkit 继续用上面那份，互不影响）。
        /// padding 取 MinAtlasPadding（SDF 描边余量），行高归一成 1.2em（与 core 的文本排版口径一致）。
        /// </summary>
        private static bool EnsureTmpOne(string suffix, string fontResource, string assetPath, bool verbose)
        {
            var existing = AssetDatabase.LoadAssetAtPath<TMP_FontAsset>(assetPath);
            // 同样按「采样 / padding」判定：旧判断只认 padding 偏小，
            // 采样减半这类改动不会触发重建，图集就一直按旧容量吃
            if (existing != null &&
                StaleGenerationSettings(existing, existing.faceInfo.pointSize, MinAtlasPadding, assetPath, verbose))
            {
                AssetDatabase.DeleteAsset(assetPath);
                existing = null;
            }

            if (existing != null)
            {
                var face = existing.faceInfo;
                var expected = face.pointSize * TmpLineHeightRatio;
                var needsFix =
                    face.pointSize > 0f &&
                    (face.lineHeight != Mathf.RoundToInt(expected) ||
                     Mathf.Abs(face.ascentLine - face.descentLine - expected) > 0.5f);
                if (needsFix)
                {
                    NormalizeLineHeight(existing, TmpLineHeightRatio);
                    EditorUtility.SetDirty(existing);
                    AssetDatabase.SaveAssets();
                    if (verbose) Debug.Log("[HaoTS] 已校正 TMP 字体行高：" + assetPath);
                }
                return false;
            }

            var font = Resources.Load<Font>(fontResource);
            if (font == null)
            {
                Debug.LogWarning("[HaoTS] 找不到字体 " + fontResource + "，请先执行 npm run assets");
                return false;
            }

            Directory.CreateDirectory(Folder);

            // 缺 SDF shader 时 CreateFontAsset 会抛 ArgumentNullException：
            // 先检查，避免整个 GenerateFromMenu 被异常中断（其余资产也补不上）
            if (!TmpSdfShaderReady(true))
            {
                Debug.LogError("[HaoTS] 跳过 TMP 字体资产生成：TMP 的 SDF shader 不可用。" +
                               "先执行菜单 HaoTSGame/资源/生成 UI 字体资产 导入 TMP 基础资源。");
                return false;
            }

            TMP_FontAsset fontAsset = null;
            try
            {
                fontAsset = TMP_FontAsset.CreateFontAsset(
                    font,
                    AtlasSamplingPointSize,
                    MinAtlasPadding,
                    GlyphRenderMode.SDFAA,
                    AtlasSize,
                    AtlasSize,
                    TMPro.AtlasPopulationMode.Dynamic,
                    true);
            }
            catch (System.Exception e)
            {
                Debug.LogError("[HaoTS] TMP FontAsset 创建异常（" + fontResource + "）：" + e.Message);
                return false;
            }

            if (fontAsset == null)
            {
                Debug.LogWarning("[HaoTS] TMP FontAsset 创建失败：" + fontResource);
                return false;
            }

            fontAsset.name = "NotoSansSC-" + suffix + " TMP SDF";
            NormalizeLineHeight(fontAsset, TmpLineHeightRatio);
            AssetDatabase.CreateAsset(fontAsset, assetPath);

            var atlas = fontAsset.atlasTextures;
            if (atlas != null)
            {
                for (var i = 0; i < atlas.Length; i++)
                {
                    if (atlas[i] == null) continue;
                    atlas[i].name = fontAsset.name + " Atlas " + i;
                    AssetDatabase.AddObjectToAsset(atlas[i], fontAsset);
                }
            }

            if (fontAsset.material != null)
            {
                fontAsset.material.name = fontAsset.name + " Material";
                AssetDatabase.AddObjectToAsset(fontAsset.material, fontAsset);
            }

            EditorUtility.SetDirty(fontAsset);
            AssetDatabase.SaveAssets();
            AssetDatabase.ImportAsset(assetPath, ImportAssetOptions.ForceUpdate);

            if (verbose) Debug.Log("[HaoTS] 已生成 TMP 字体资产 " + assetPath);
            return true;
        }
    }
}
#endif
