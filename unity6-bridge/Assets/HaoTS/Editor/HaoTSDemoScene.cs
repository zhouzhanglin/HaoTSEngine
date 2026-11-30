using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.SceneManagement;

using UnityEngine.UIElements;

namespace HaoTS.Editor
{
    /// <summary>
    /// 一键生成可运行的 Demo 场景（URP + Puerts + 声明式 UI）。
    ///
    /// 结构：
    ///   HaoTSDriver  —— 挂 HaoTSDriver，负责启动 TS 引擎
    ///   HaoTSUI      —— 挂 UIDocument，宿主声明式 UI
    ///
    /// 菜单：HaoTSGame/创建 Demo 场景
    /// </summary>
    public static class HaoTSDemoScene
    {
        private const string UiDir = "Assets/HaoTS/UI Toolkit";
        private const string ThemePath = UiDir + "/UnityDefaultRuntimeTheme.tss";
        private const string PanelPath = UiDir + "/HaoTSPanelSettings.asset";
        private const string SceneDir = "Assets/HaoTS/Scenes";
        private const string ScenePath = SceneDir + "/HaoTSDemo.unity";

        public static string PanelSettingsPath => PanelPath;

        [MenuItem("HaoTSGame/场景/创建 Demo 场景")]
        public static void Create()
        {
            CreateInternal(true);
        }

        /// <summary>批处理用：不弹对话框</summary>
        public static void CreateSilent()
        {
            CreateInternal(false);
        }

        /// <summary>批处理用：在指定路径建场景（不弹对话框），供 npm run build:unity 按游戏名生成</summary>
        public static void CreateAt(string scenePath)
        {
            CreateInternal(false, scenePath);
        }

        /// <summary>
        /// 修复当前场景的 UIDocument：补齐/生成 PanelSettings 资产并写回场景。
        ///
        /// 用途：assets 被同步脚本或版本管理弄丢后，UIDocument 会显示
        /// “Missing (Panel Settings)”，运行时 UI 一片空白；这里不重建场景，只修引用。
        /// </summary>
        [MenuItem("HaoTSGame/场景/修复 UIDocument（生成 PanelSettings）")]
        public static void RepairUIDocument()
        {
            var panel = EnsurePanelSettings();
            if (panel == null)
            {
                EditorUtility.DisplayDialog("HaoTS", "PanelSettings 创建失败，请查看 Console。", "确定");
                return;
            }

            var documents = HaoTSObjectQuery.FindAllIncludingInactive<UIDocument>();
            if (documents.Length == 0)
            {
                var host = new GameObject("HaoTSUI");
                documents = new[] { host.AddComponent<UIDocument>() };
                Debug.Log("[HaoTS] 场景里没有 UIDocument，已补建 HaoTSUI");
            }

            foreach (var document in documents)
            {
                document.panelSettings = panel;

                // 直接赋值有时不会立刻序列化（会变成 fileID: 0），用 SerializedObject 强制写入
                var serialized = new SerializedObject(document);
                var property = serialized.FindProperty("m_PanelSettings");
                if (property != null)
                {
                    property.objectReferenceValue = panel;
                    serialized.ApplyModifiedPropertiesWithoutUndo();
                }

                EditorUtility.SetDirty(document);
                document.gameObject.SetActive(true);
                document.enabled = true;
            }

            var scene = SceneManager.GetActiveScene();
            if (scene.IsValid() && scene.isLoaded)
            {
                EditorSceneManager.MarkSceneDirty(scene);
                EditorSceneManager.SaveScene(scene);
            }

            Debug.Log($"[HaoTS] 已修复 {documents.Length} 个 UIDocument → {PanelPath}");
        }

        private static void CreateInternal(bool interactive, string scenePath = null)
        {
            // 注意顺序：NewScene 会触发资源卸载，PanelSettings 必须在这之后再加载，
            // 否则拿到的实例可能已被销毁（MissingReferenceException）。
            var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);

            var driver = new GameObject("HaoTSDriver");
            driver.AddComponent<HaoTSDriver>();

            var ui = new GameObject("HaoTSUI");
            var document = ui.AddComponent<UIDocument>();

            var panel = EnsurePanelSettings();
            if (panel == null)
            {
                Debug.LogError("[HaoTS] PanelSettings 加载/创建失败，UI 将无法渲染");
            }
            else
            {
                document.panelSettings = panel;

                // 直接赋值有时不会立刻序列化到场景里（会变成 fileID: 0），用 SerializedObject 强制写入
                var serialized = new SerializedObject(document);
                var panelProperty = serialized.FindProperty("m_PanelSettings");
                if (panelProperty != null)
                {
                    panelProperty.objectReferenceValue = panel;
                    serialized.ApplyModifiedPropertiesWithoutUndo();
                }
                EditorUtility.SetDirty(document);
            }

            // 必须显式标脏，否则 SaveScene 不会写入修改
            EditorSceneManager.MarkSceneDirty(scene);

            // 环境光写进场景（否则 URP 会沿用场景 Lighting Settings 里烘焙的蓝色天空光）
            ApplySceneLighting();

            var targetPath = string.IsNullOrEmpty(scenePath) ? ScenePath : scenePath;
            Directory.CreateDirectory(Path.GetDirectoryName(targetPath));
            EditorSceneManager.SaveScene(scene, targetPath);
            AssetDatabase.Refresh();
            AddToBuildSettings(targetPath);

            Debug.Log($"[HaoTS] 场景已创建：{targetPath}（相机与灯光由游戏在运行时创建）");

            if (!interactive) return;
            EditorUtility.DisplayDialog(
                "HaoTS",
                "Demo 场景已创建并打开。\n直接点 Play 即可运行（首次会加载 Rapier WASM）。",
                "确定");
        }

        [MenuItem("HaoTSGame/场景/切换包为 Demo")]
        public static void UseDemoBundle()
        {
            SwitchBundle("haotsgame.js");
        }

        /// <summary>修改场景里 HaoTSDriver 的 bundleFileName</summary>
        private static void SwitchBundle(string fileName)
        {
            var drivers = HaoTSObjectQuery.FindAllIncludingInactive<HaoTSDriver>();
            if (drivers.Length == 0)
            {
                Debug.LogWarning("[HaoTS] 当前场景没有 HaoTSDriver，先用 HaoTSGame/创建 Demo 场景");
                return;
            }

            foreach (var driver in drivers)
            {
                var serialized = new SerializedObject(driver);
                var property = serialized.FindProperty("bundleFileName");
                if (property == null) continue;
                property.stringValue = fileName;
                serialized.ApplyModifiedPropertiesWithoutUndo();
                EditorUtility.SetDirty(driver);
            }

            EditorSceneManager.MarkSceneDirty(drivers[0].gameObject.scene);
            Debug.Log($"[HaoTS] 已把 {drivers.Length} 个 HaoTSDriver 的包切换为 {fileName}（记得保存场景）");
        }

        /// <summary>
        /// 确保 PanelSettings 资产存在（含默认运行时主题）。
        ///
        /// **不动已存在资产的设计分辨率**：那是各个游戏自己的设计稿尺寸（现有 4 个 demo 仍是
        /// 390×844）。新资产才写设计分辨率标准（1080×1920 + Expand，见
        /// <see cref="HaoTSBridge.DesignWidth"/>）；想给现有工程套标准，跑菜单
        /// `HaoTSGame/UI/应用标准设计分辨率`。
        /// </summary>
        public static PanelSettings EnsurePanelSettings()
        {
            Directory.CreateDirectory(UiDir);
            if (!File.Exists(ThemePath))
            {
                // UIElements 的默认运行时主题：内部指向 unity-theme://default
                File.WriteAllText(ThemePath, "@import url(\"unity-theme://default\");\n");
                AssetDatabase.ImportAsset(ThemePath);
            }

            var existing = AssetDatabase.LoadAssetAtPath<PanelSettings>(PanelPath);
            if (existing != null)
            {
                EnsurePanelTheme(existing);
                return existing;
            }

            var panel = ScriptableObject.CreateInstance<PanelSettings>();
            ApplyDesignResolution(panel);
            EnsurePanelTheme(panel);

            AssetDatabase.CreateAsset(panel, PanelPath);
            AssetDatabase.SaveAssets();
            AssetDatabase.ImportAsset(PanelPath);

            // 重新从磁盘加载，确保拿到的是有效的资产实例
            var created = AssetDatabase.LoadAssetAtPath<PanelSettings>(PanelPath);
            Debug.Log($"[HaoTS] 已创建 PanelSettings：{PanelPath}（加载结果: {(created == null ? "失败" : "成功")}）");
            return created;
        }

        /// <summary>
        /// 把环境光写进场景本身。
        ///
        /// 实测结论：运行时改 RenderSettings.ambientProbe 只能改"配置值"，
        /// URP 实际用的是场景 Lighting Settings 里烘焙好的 SH，所以画面一直偏天空盒的蓝。
        /// 在编辑期设置这些字段，会随场景序列化，Play 时才是对的。
        /// </summary>
        public static void ApplySceneLighting(bool saveScene = false)
        {
            // 与 RPG 的 ambient（0x94b0a0 × 1.7 ÷ π）对齐，保证两端一致
            RenderSettings.ambientMode = AmbientMode.Flat;
            RenderSettings.ambientLight = new Color(0.160f, 0.235f, 0.190f, 1f);
            RenderSettings.ambientIntensity = 1f;

            // 天空盒既贡献环境光也贡献反射，本作不需要，全部切断
            RenderSettings.skybox = null;
            RenderSettings.defaultReflectionMode = DefaultReflectionMode.Custom;
            RenderSettings.customReflectionTexture = null;
            RenderSettings.fog = false;

            var scene = SceneManager.GetActiveScene();
            if (!scene.IsValid() || !scene.isLoaded) return;

            EditorSceneManager.MarkSceneDirty(scene);
            // 只标记 dirty 不够：必须保存才会写进 .unity 的 RenderSettings 段
            if (saveScene) EditorSceneManager.SaveScene(scene);
        }

        /// <summary>域重载时自动校正场景环境光</summary>
        [InitializeOnLoadMethod]
        private static void AutoFixSceneLighting()
        {
            EditorApplication.delayCall += () =>
            {
                if (EditorApplication.isPlayingOrWillChangePlaymode) return;

                var same =
                    RenderSettings.ambientMode == AmbientMode.Flat &&
                    RenderSettings.skybox == null &&
                    RenderSettings.defaultReflectionMode == DefaultReflectionMode.Custom;

                if (same) return;

                ApplySceneLighting(true);
                Debug.Log("[HaoTS] 场景环境光已校正并保存：Flat + 无天空盒 + 关闭反射探针");
            };
        }

        /// <summary>
        /// 域重载时补一次 FontAsset（SDF）。
        ///
        /// 没有它的话，UI Toolkit 会在排版时现场把 Font 转成临时 FontAsset，
        /// 图集被回收后就会抛「m_AtlasTextures of FontAsset doesn't exist anymore」。
        /// </summary>
        [InitializeOnLoadMethod]
        private static void AutoEnsureFontAssets()
        {
            EditorApplication.delayCall += () =>
            {
                if (EditorApplication.isPlayingOrWillChangePlaymode) return;
                // EnsureValid 除了补缺失资产，还会修 SourceFontFile 断链与 ClearDynamicDataOnBuild，
                // 这两项正是「编辑器正常、APK 里部分文字空白」的根因
                HaoTSFontAssets.EnsureValid();
            };
        }

        /// <summary>域重载时自动校正已存在的 PanelSettings（避免手动点菜单）</summary>
        [InitializeOnLoadMethod]
        private static void AutoFixPanelSettings()
        {
            EditorApplication.delayCall += () =>
            {
                if (EditorApplication.isPlayingOrWillChangePlaymode) return;

                var panel = AssetDatabase.LoadAssetAtPath<PanelSettings>(PanelPath);
                if (panel == null)
                {
                    // 资产丢了（同步脚本 / 版本管理常见）：当前场景有 UIDocument 就自动重建并补回引用。
                    // 只标脏不保存，避免在用户没打算改场景时静默写盘。
                    var documents = HaoTSObjectQuery.FindAllIncludingInactive<UIDocument>();
                    if (documents.Length == 0) return;

                    panel = EnsurePanelSettings();
                    if (panel == null) return;

                    foreach (var document in documents)
                    {
                        if (document.panelSettings != null) continue;
                        document.panelSettings = panel;
                        EditorUtility.SetDirty(document);
                    }
                    Debug.Log("[HaoTS] PanelSettings 资产缺失，已重建并补回场景引用（记得 Ctrl+S 保存场景）");
                    return;
                }

                if (panel.themeStyleSheet != null && panel.scaleMode == PanelScaleMode.ScaleWithScreenSize) return;

                EnsurePanelTheme(panel);
                Debug.Log("[HaoTS] PanelSettings 已补齐运行时主题与 ScaleWithScreenSize（设计分辨率保持不变）");
            };
        }

        /// <summary>
        /// 把**设计分辨率标准**写进 PanelSettings：1080×1920 + Expand
        /// （UI Toolkit 里就是同名的 <see cref="PanelScreenMatchMode.Expand"/>，不是 Shrink ——
        ///  Shrink 会裁切画布，是相反的行为）。
        ///
        /// 想给现有工程套标准就点菜单 `HaoTSGame/UI/应用标准设计分辨率`；
        /// 新建的 PanelSettings 资产默认就是这组值。
        /// </summary>
        [MenuItem("HaoTSGame/UI/应用标准设计分辨率（1080×1920 Expand）")]
        public static void ApplyStandardDesignResolution()
        {
            var panel = EnsurePanelSettings();
            if (panel == null)
            {
                EditorUtility.DisplayDialog("HaoTS", "PanelSettings 加载/创建失败，请看 Console。", "确定");
                return;
            }

            ApplyDesignResolution(panel);
            AssetDatabase.SaveAssets();
            Debug.Log(
                "[HaoTS] PanelSettings 已切换为设计分辨率标准 "
                + HaoTSBridge.DesignWidth + "×" + HaoTSBridge.DesignHeight
                + "（Expand）—— UI 里所有 px 数值都要按新设计稿重排");
        }

        private static void ApplyDesignResolution(PanelSettings panel)
        {
            panel.referenceResolution = new Vector2Int(HaoTSBridge.DesignWidth, HaoTSBridge.DesignHeight);
            panel.screenMatchMode = HaoTSBridge.DesignScreenMatchMode;
            panel.match = 0f; // Expand 模式下被忽略
            EditorUtility.SetDirty(panel);
        }

        /// <summary>主题与缩放模式：与设计分辨率无关，任何工程都必须满足</summary>
        private static void EnsurePanelTheme(PanelSettings panel)
        {
            panel.themeStyleSheet = AssetDatabase.LoadAssetAtPath<ThemeStyleSheet>(ThemePath);
            panel.scaleMode = PanelScaleMode.ScaleWithScreenSize;
            EditorUtility.SetDirty(panel);
            AssetDatabase.SaveAssets();
        }

        private static void AddToBuildSettings(string path)
        {
            var scenes = new List<EditorBuildSettingsScene>(EditorBuildSettings.scenes);
            if (scenes.Exists(s => s.path == path)) return;
            scenes.Add(new EditorBuildSettingsScene(path, true));
            EditorBuildSettings.scenes = scenes.ToArray();
        }
    }
}
