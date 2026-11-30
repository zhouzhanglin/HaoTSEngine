using System;
using System.IO;
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

namespace HaoTS.Editor
{
    /// <summary>
    /// 把工程切换到 / 修复为 URP。
    ///
    /// 设计要点：不依赖任何写死的资产路径，全部按类型在工程里查找。
    /// 资产被移动、.meta 被重建导致 GUID 引用断裂时，这里会自动修复。
    ///
    /// 菜单：HaoTSGame/配置 URP 渲染管线
    /// 命令行：-executeMethod HaoTS.Editor.HaoTSUrpSetup.SetupBatch
    /// </summary>
    public static class HaoTSUrpSetup
    {
        private const string SettingsDir = "Assets/HaoTS/Settings";

        /// <summary>
        /// 主光阴影覆盖距离（米）。必须与 three 端 `SHADOW_DISTANCE`
        /// （packages/core/src/components/light.ts）保持同一个数字：
        /// three 按它贴合主相机可见范围，URP 按它决定「远处建筑投不投影」。
        /// 两端不一致时，同一块地面会一端有影子一端没有。
        /// </summary>
        private const float ShadowDistance = 50f;

        [MenuItem("HaoTSGame/配置 URP 渲染管线")]
        public static void SetupFromMenu()
        {
            var ok = Setup(true);
            EditorUtility.DisplayDialog(
                "HaoTS",
                ok ? "URP 已就绪：管线、Renderer、Volume、色彩空间均已校准。" : "配置失败，请查看 Console。",
                "确定");
        }

        public static void SetupBatch()
        {
            var ok = Setup(true);
            EditorApplication.Exit(ok ? 0 : 1);
        }

        /// <summary>首次加载后自动校准（管线缺失或色彩空间不是 Linear 时）</summary>
        [InitializeOnLoadMethod]
        private static void AutoSetupOnce()
        {
            EditorApplication.delayCall += () =>
            {
                if (EditorApplication.isPlayingOrWillChangePlaymode) return;

                var needsPipeline = GraphicsSettings.defaultRenderPipeline == null;
                var needsLinear = PlayerSettings.colorSpace != ColorSpace.Linear;
                var needsRepair =
                    IsRendererMissing() ||
                    IsVolumeProfileMissing() ||
                    IsTonemappingNotNeutral() ||
                    IsDefaultVolumeProfileDirty() ||
                    IsAdditionalLightsNotPerPixel() ||
                    IsShadowDistanceMismatch();

                // shader 保活是幂等的，且不依赖其它项是否需要修复：以前只在 needsRepair 时
                // 顺带补一次，结果 HaoTS/Unlit 一直没进 Always Included，APK 里被 strip
                EnsureShaderIncluded(false);

                if (!needsPipeline && !needsLinear && !needsRepair) return;

                Setup(false);
            };
        }

        public static bool Setup(bool verbose)
        {
            var pipeline = FindPipelineAsset();
            if (pipeline == null)
            {
                Debug.LogError("[HaoTS] 工程里找不到 URP 管线资产（UniversalRenderPipelineAsset）");
                return false;
            }

            // 1) Renderer 引用（GUID 断裂时这里会修好，否则 URP 会报 Default Renderer is missing）
            EnsureRendererAssigned(pipeline, verbose);

            // 2) 后处理校准
            var profile = EnsureVolumeProfile(pipeline, verbose);
            AlignVolumeProfile(profile, verbose);

            // 关键：URP 全局默认 Volume Profile 不能指向带调色组件的测试配置，
            // 否则 LiftGammaGain/SplitToning 等会作用在所有相机上（本次画面偏灰、G 通道减半的根因）
            FixDefaultVolumeProfile(verbose);

            // 运行时用 Shader.Find 取自定义 shader，必须加入 Always Included，否则打包会被剔除
            EnsureShaderIncluded(verbose);

            // 附加光必须逐像素：管线默认「Per Vertex」时，点光只在顶点上生效，
            // 大平面的地板完全收不到营地火光（HaoTS/Standard 走的是逐像素分支）
            EnsureAdditionalLightsPerPixel(verbose);

            // 主光阴影距离必须与 three 端 SHADOW_DISTANCE 同值，否则「远处建筑该不该
            // 投影」两端结论不同：同一块地面会一端有影子、一端没有
            EnsureShadowDistance(verbose);

            // 3) 应用到 GraphicsSettings 与全部质量等级
            GraphicsSettings.defaultRenderPipeline = pipeline;

            var previous = QualitySettings.GetQualityLevel();
            for (var i = 0; i < QualitySettings.names.Length; i++)
            {
                QualitySettings.SetQualityLevel(i, false);
                QualitySettings.renderPipeline = pipeline;
            }
            QualitySettings.SetQualityLevel(previous, false);

            // 4) 色彩空间：URP 只支持 Linear，且与 three.js 的线性工作流一致
            if (PlayerSettings.colorSpace != ColorSpace.Linear)
            {
                PlayerSettings.colorSpace = ColorSpace.Linear;
                Debug.Log("[HaoTS] 色彩空间已切换为 Linear（URP 必需，与 three.js 一致），资源会重新导入一次");
            }

            AssetDatabase.SaveAssets();

            if (verbose)
            {
                Debug.Log(
                    $"[HaoTS] URP 就绪：{pipeline.name}，质量等级 {QualitySettings.names.Length} 个，色彩空间 {PlayerSettings.colorSpace}");
            }
            return true;
        }

        // ---------------------------------------------------------------- 状态检测

        /// <summary>管线资产的 Renderer 引用是否断裂（资产被移动 / .meta 重建后常见）</summary>
        private static bool IsRendererMissing()
        {
            var pipeline = FindPipelineAsset();
            if (pipeline == null) return false;

            var serialized = new SerializedObject(pipeline);
            var list = serialized.FindProperty("m_RendererDataList");
            if (list == null) return false;

            return list.arraySize == 0 || list.GetArrayElementAtIndex(0).objectReferenceValue == null;
        }

        /// <summary>URP 全局默认 Volume 是否指向了带调色组件的脏配置</summary>
        private static bool IsDefaultVolumeProfileDirty()
        {
            var clean = FindCleanProfile();
            if (clean == null) return false;

            foreach (var target in FindGlobalSettingsAssets())
            {
                var serialized = new SerializedObject(target);
                var property = serialized.GetIterator();
                while (property.Next(true))
                {
                    if (property.propertyType != SerializedPropertyType.ObjectReference) continue;
                    if (property.name != "m_VolumeProfile" && property.name != "m_DefaultSettingsVolumeProfile") continue;
                    if (property.objectReferenceValue is VolumeProfile profile && profile != clean)
                    {
                        return true;
                    }
                }
            }

            return false;
        }

        /// <summary>把全局默认 Volume Profile 统一指向干净的 SampleSceneProfile</summary>
        private static void FixDefaultVolumeProfile(bool verbose)
        {
            var clean = FindCleanProfile();
            if (clean == null) return;

            foreach (var target in FindGlobalSettingsAssets())
            {
                if (target == null) continue;

                var serialized = new SerializedObject(target);
                var property = serialized.GetIterator();
                var changed = false;

                while (property.Next(true))
                {
                    if (property.propertyType != SerializedPropertyType.ObjectReference) continue;
                    if (property.name != "m_VolumeProfile" && property.name != "m_DefaultSettingsVolumeProfile") continue;
                    if (property.objectReferenceValue is VolumeProfile profile && profile != clean)
                    {
                        Debug.Log($"[HaoTS] 全局 Volume Profile 引用被替换：{profile.name} → {clean.name}");
                        property.objectReferenceValue = clean;
                        changed = true;
                    }
                }

                if (!changed) continue;
                serialized.ApplyModifiedPropertiesWithoutUndo();
                EditorUtility.SetDirty(target);
                AssetDatabase.SaveAssets();
            }

            if (verbose) Debug.Log("[HaoTS] 全局默认 Volume Profile 检查完成");
        }

        /// <summary>
        /// 运行时靠 Shader.Find 取的**所有**自定义 shader，都必须进 Always Included Shaders。
        ///
        /// 两个 shader 都没有任何 .mat / .prefab / .unity 序列化引用，构建期会被 shader stripping
        /// 剔掉 —— 编辑器正常、APK 里 Shader.Find 返回 null → new Material(null) → 全屏洋红。
        /// 少加一个（历史上就漏过 HaoTS/Unlit）就漏一个，所以这里按名单逐个补齐。
        /// </summary>
        public static readonly string[] RuntimeShaders = { "HaoTS/Standard", "HaoTS/Unlit" };

        public static void EnsureShaderIncluded(bool verbose)
        {
            var settings = AssetDatabase.LoadAllAssetsAtPath("ProjectSettings/GraphicsSettings.asset");
            if (settings == null || settings.Length == 0) return;

            var serialized = new SerializedObject(settings[0]);
            var array = serialized.FindProperty("m_AlwaysIncludedShaders");
            if (array == null) return;

            var changed = false;
            foreach (var name in RuntimeShaders)
            {
                var shader = Shader.Find(name);
                if (shader == null)
                {
                    Debug.LogError($"[HaoTS] 找不到 Shader \"{name}\"，请确认 Assets/HaoTS/Shaders/ 已导入");
                    continue;
                }

                var found = false;
                for (var i = 0; i < array.arraySize; i++)
                {
                    if (array.GetArrayElementAtIndex(i).objectReferenceValue == shader)
                    {
                        found = true;
                        break;
                    }
                }
                if (found) continue;

                array.InsertArrayElementAtIndex(array.arraySize);
                array.GetArrayElementAtIndex(array.arraySize - 1).objectReferenceValue = shader;
                changed = true;
                if (verbose) Debug.Log($"[HaoTS] 已把 {name} 加入 Always Included Shaders");
            }

            if (!changed) return;
            serialized.ApplyModifiedPropertiesWithoutUndo();
            AssetDatabase.SaveAssets();
        }

        /// <summary>打包前自检用：返回没有进 Always Included 的 shader 名单</summary>
        public static string[] ReportMissingShaders()
        {
            var settings = AssetDatabase.LoadAllAssetsAtPath("ProjectSettings/GraphicsSettings.asset");
            if (settings == null || settings.Length == 0) return RuntimeShaders;

            var serialized = new SerializedObject(settings[0]);
            var array = serialized.FindProperty("m_AlwaysIncludedShaders");
            if (array == null) return RuntimeShaders;

            var missing = new System.Collections.Generic.List<string>();
            foreach (var name in RuntimeShaders)
            {
                var shader = Shader.Find(name);
                var found = false;
                for (var i = 0; i < array.arraySize; i++)
                {
                    if (shader != null && array.GetArrayElementAtIndex(i).objectReferenceValue == shader)
                    {
                        found = true;
                        break;
                    }
                }
                if (!found) missing.Add(name);
            }
            return missing.ToArray();
        }

        /// <summary>Volume 里是否还有启用的组件（色调映射已移到 shader 内，Volume 必须全关）</summary>
        private static bool IsTonemappingNotNeutral()
        {
            var profile = FindVolumeProfile();
            if (profile == null) return false;

            foreach (var component in profile.components)
            {
                if (component.active) return true;
            }
            return false;
        }

        private static bool IsVolumeProfileMissing()
        {
            var pipeline = FindPipelineAsset();
            if (pipeline == null) return false;

            var serialized = new SerializedObject(pipeline);
            var property = serialized.FindProperty("m_VolumeProfile");
            return property != null && property.objectReferenceValue == null;
        }

        // ---------------------------------------------------------------- 查找

        private static UniversalRenderPipelineAsset FindPipelineAsset()
        {
            UniversalRenderPipelineAsset configured = null;
            if (GraphicsSettings.defaultRenderPipeline is UniversalRenderPipelineAsset fromGraphics)
            {
                configured = fromGraphics;
            }
            else if (QualitySettings.renderPipeline is UniversalRenderPipelineAsset fromQuality)
            {
                configured = fromQuality;
            }

            // 桌面端优先用 PC 管线；只有找不到时才沿用当前配置的（可能是 Mobile）
            //
            // Unity 6 工程里的资产叫 PC_RPAsset；Unity 2022 的 URP 模板叫
            // URP-HighFidelity / URP-Balanced / URP-Performant，没有 PC_ 前缀，
            // 所以这里再按 HighFidelity 兜一层，避免按 GUID 顺序随机挑到 Performant。
            UniversalRenderPipelineAsset high = null;
            UniversalRenderPipelineAsset fallback = null;
            foreach (var guid in AssetDatabase.FindAssets("t:UniversalRenderPipelineAsset"))
            {
                var path = AssetDatabase.GUIDToAssetPath(guid);
                var asset = AssetDatabase.LoadAssetAtPath<UniversalRenderPipelineAsset>(path);
                if (asset == null) continue;

                if (path.IndexOf("PC_", StringComparison.OrdinalIgnoreCase) >= 0) return asset;
                if (path.IndexOf("HighFidelity", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    path.IndexOf("High Fidelity", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    high ??= asset;
                }
                fallback ??= asset;
            }

            return configured ?? high ?? fallback;
        }

        /// <summary>
        /// 把工程里所有 URP 管线资产的附加光渲染模式改成 Per Pixel。
        ///
        /// 模板默认的「Per Vertex」在低模大平面上几乎看不到点光（一个 64 米的地面只有十几个顶点），
        /// 表现就是营地火光在 Unity 里完全不亮，而 Web 端亮得很明显。
        /// </summary>
        private static void EnsureAdditionalLightsPerPixel(bool verbose)
        {
            var changed = 0;
            foreach (var guid in AssetDatabase.FindAssets("t:UniversalRenderPipelineAsset"))
            {
                var path = AssetDatabase.GUIDToAssetPath(guid);
                var asset = AssetDatabase.LoadAssetAtPath<UniversalRenderPipelineAsset>(path);
                if (asset == null) continue;
                if (asset.additionalLightsRenderingMode == LightRenderingMode.PerPixel) continue;

                var serialized = new SerializedObject(asset);
                var property = serialized.FindProperty("m_AdditionalLightsRenderingMode");
                if (property == null) continue;
                property.intValue = (int)LightRenderingMode.PerPixel;
                serialized.ApplyModifiedPropertiesWithoutUndo();
                EditorUtility.SetDirty(asset);
                changed++;
            }

            if (changed > 0)
            {
                AssetDatabase.SaveAssets();
                Debug.Log($"[HaoTS] 已把 {changed} 个 URP 管线资产的附加光改为 Per Pixel（点光源可见）");
            }
            else if (verbose)
            {
                Debug.Log("[HaoTS] 附加光已是 Per Pixel");
            }
        }

        /// <summary>是否有管线资产的附加光不是 Per Pixel</summary>
        private static bool IsAdditionalLightsNotPerPixel()
        {
            foreach (var guid in AssetDatabase.FindAssets("t:UniversalRenderPipelineAsset"))
            {
                var asset = AssetDatabase.LoadAssetAtPath<UniversalRenderPipelineAsset>(
                    AssetDatabase.GUIDToAssetPath(guid));
                if (asset != null && asset.additionalLightsRenderingMode != LightRenderingMode.PerPixel) return true;
            }
            return false;
        }

        /// <summary>
        /// 把工程里所有 URP 管线资产的主光阴影距离改成与 three 端一致的 50m。
        ///
        /// 模板默认就是 50，但用户改过画质、或换过管线资产时会漂移；一旦漂移，
        /// three（按 50m 贴合相机可见范围）与 URP 的投影结论就不再一致。
        /// </summary>
        private static void EnsureShadowDistance(bool verbose)
        {
            var changed = 0;
            foreach (var guid in AssetDatabase.FindAssets("t:UniversalRenderPipelineAsset"))
            {
                var path = AssetDatabase.GUIDToAssetPath(guid);
                var asset = AssetDatabase.LoadAssetAtPath<UniversalRenderPipelineAsset>(path);
                if (asset == null) continue;
                if (Mathf.Approximately(asset.shadowDistance, ShadowDistance)) continue;

                var serialized = new SerializedObject(asset);
                var property = serialized.FindProperty("m_ShadowDistance");
                if (property == null) continue;
                property.floatValue = ShadowDistance;
                serialized.ApplyModifiedPropertiesWithoutUndo();
                EditorUtility.SetDirty(asset);
                changed++;
            }

            if (changed > 0)
            {
                AssetDatabase.SaveAssets();
                Debug.Log($"[HaoTS] 已把 {changed} 个 URP 管线资产的阴影距离对齐为 {ShadowDistance}m（与 three 端 SHADOW_DISTANCE 一致）");
            }
            else if (verbose)
            {
                Debug.Log($"[HaoTS] 阴影距离已是 {ShadowDistance}m（与 three 端一致）");
            }
        }

        /// <summary>是否有管线资产的阴影距离与 three 端不一致</summary>
        private static bool IsShadowDistanceMismatch()
        {
            foreach (var guid in AssetDatabase.FindAssets("t:UniversalRenderPipelineAsset"))
            {
                var asset = AssetDatabase.LoadAssetAtPath<UniversalRenderPipelineAsset>(
                    AssetDatabase.GUIDToAssetPath(guid));
                if (asset != null && !Mathf.Approximately(asset.shadowDistance, ShadowDistance)) return true;
            }
            return false;
        }

        private static UniversalRendererData FindRendererData()
        {
            UniversalRendererData fallback = null;
            foreach (var guid in AssetDatabase.FindAssets("t:UniversalRendererData"))
            {
                var path = AssetDatabase.GUIDToAssetPath(guid);
                var asset = AssetDatabase.LoadAssetAtPath<UniversalRendererData>(path);
                if (asset == null) continue;

                if (path.IndexOf("PC_", StringComparison.OrdinalIgnoreCase) >= 0) return asset;
                fallback ??= asset;
            }
            return fallback;
        }

        /// <summary>
        /// 干净的 Volume Profile（默认关掉全部后处理组件）。
        ///
        /// 不写死路径：Unity 6 的 URP 模板把它放在 Assets/Settings/，
        /// Unity 2022 的模板放在 Assets/Settings/ 但全局设置资产在 Assets/ 根目录。
        /// </summary>
        private static VolumeProfile FindCleanProfile()
        {
            foreach (var guid in AssetDatabase.FindAssets("t:VolumeProfile"))
            {
                var path = AssetDatabase.GUIDToAssetPath(guid);
                if (path.IndexOf("SampleScene", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    return AssetDatabase.LoadAssetAtPath<VolumeProfile>(path);
                }
            }
            return null;
        }

        /// <summary>
        /// 找 URP 全局设置资产（含子资产）。
        ///
        /// 2022（URP 14）放在 Assets/UniversalRenderPipelineGlobalSettings.asset，
        /// 2023+ / Unity 6（URP 15+）放在 Assets/Settings/ 下，路径不同，只能按类型找。
        /// </summary>
        private static System.Collections.Generic.IEnumerable<UnityEngine.Object> FindGlobalSettingsAssets()
        {
            foreach (var guid in AssetDatabase.FindAssets("t:UniversalRenderPipelineGlobalSettings"))
            {
                var path = AssetDatabase.GUIDToAssetPath(guid);
                foreach (var asset in AssetDatabase.LoadAllAssetsAtPath(path))
                {
                    if (asset != null) yield return asset;
                }
            }
        }

        private static VolumeProfile FindVolumeProfile()
        {
            VolumeProfile fallback = null;
            foreach (var guid in AssetDatabase.FindAssets("t:VolumeProfile"))
            {
                var path = AssetDatabase.GUIDToAssetPath(guid);
                var asset = AssetDatabase.LoadAssetAtPath<VolumeProfile>(path);
                if (asset == null) continue;

                if (path.IndexOf("SampleScene", StringComparison.OrdinalIgnoreCase) >= 0) return asset;
                fallback ??= asset;
            }
            return fallback;
        }

        // ---------------------------------------------------------------- 修复

        private static void EnsureRendererAssigned(UniversalRenderPipelineAsset pipeline, bool verbose)
        {
            var rendererData = FindRendererData();
            if (rendererData == null)
            {
                Debug.LogError(
                    "[HaoTS] 找不到 UniversalRendererData，请在 Project 里用 Assets > Create > Rendering > URP Renderer 新建一个");
                return;
            }

            var serialized = new SerializedObject(pipeline);
            var list = serialized.FindProperty("m_RendererDataList");
            if (list == null)
            {
                Debug.LogError("[HaoTS] URP 管线资产上找不到 m_RendererDataList 字段");
                return;
            }

            // 注意：断链的引用在 SerializedProperty 里可能不是 null（是 Missing 占位对象），
            // 所以这里不做 null 判断，直接无条件写入正确的资产。
            list.arraySize = Mathf.Max(1, list.arraySize);
            list.GetArrayElementAtIndex(0).objectReferenceValue = rendererData;
            serialized.ApplyModifiedPropertiesWithoutUndo();

            // 少这一步磁盘文件不会更新
            EditorUtility.SetDirty(pipeline);

            if (verbose) Debug.Log($"[HaoTS] URP Renderer 已指向：{rendererData.name}");
        }

        private static VolumeProfile EnsureVolumeProfile(UniversalRenderPipelineAsset pipeline, bool verbose)
        {
            var profile = FindVolumeProfile();
            if (profile == null)
            {
                Directory.CreateDirectory(SettingsDir);
                profile = ScriptableObject.CreateInstance<VolumeProfile>();
                AssetDatabase.CreateAsset(profile, SettingsDir + "/HaoTS_VolumeProfile.asset");
                Debug.Log("[HaoTS] 已创建 Volume Profile：Assets/HaoTS/Settings/HaoTS_VolumeProfile.asset");
            }

            var serialized = new SerializedObject(pipeline);
            var property = serialized.FindProperty("m_VolumeProfile");
            if (property == null) return profile;

            property.objectReferenceValue = profile;
            serialized.ApplyModifiedPropertiesWithoutUndo();
            EditorUtility.SetDirty(pipeline);

            if (verbose) Debug.Log($"[HaoTS] URP Volume 已指向：{profile.name}");
            return profile;
        }

        /// <summary>
        /// 只保留 ACES 色调映射，关闭 Bloom / Vignette / MotionBlur。
        /// three 端是 ACESFilmic + exposure 1.05，这样两端色调才接近。
        /// </summary>
        private static void AlignVolumeProfile(VolumeProfile profile, bool verbose)
        {
            if (profile == null) return;

            var changed = false;
            foreach (var component in profile.components)
            {
                // 全部关闭：色调映射已由 HaoTS/Standard 在 shader 内实现（与 three 同一曲线），
                // Volume 再参与会导致二次 tonemap。
                if (component.active)
                {
                    component.active = false;
                    changed = true;
                }
            }

            if (!changed) return;
            EditorUtility.SetDirty(profile);
            if (verbose) Debug.Log("[HaoTS] Volume 已对齐：ACES 色调映射，关闭 Bloom/Vignette/MotionBlur");
        }
    }
}
