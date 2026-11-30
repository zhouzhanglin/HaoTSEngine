using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using TMPro;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEngine;
using UnityEngine.TextCore.Text;

namespace HaoTS.Editor
{
    /// <summary>
    /// 打包前自检（Android / iOS）。
    ///
    /// 这些东西「配错了不会在编辑器报错，只会在真机上崩」，所以做成一条菜单：
    /// Scripting Backend、目标架构、Puerts 后端包与平台是否匹配、link.xml、静态绑定、JS 包是否就位。
    ///
    /// 菜单：HaoTSGame/移动端/打包前自检
    /// </summary>
    public static class HaoTSMobileCheck
    {
        private sealed class Item
        {
            public string Level;   // "ok" / "warn" / "bad"
            public string Title;
            public string Detail;
        }

        [MenuItem("HaoTSGame/移动端/打包前自检")]
        private static void RunFromMenu()
        {
            var ok = Run(out var report);
            if (ok) Debug.Log(report);
            else Debug.LogError(report);

            EditorUtility.DisplayDialog(
                "HaoTS 打包前自检",
                ok ? "没有阻塞项，可以出包（警告项见 Console）。" : "有阻塞项，详见 Console。",
                "好");
        }

        /// <summary>返回 true 表示没有阻塞项（warn 不算）</summary>
        public static bool Run(out string report)
        {
            var items = new List<Item>();

            CheckTarget(items);
            CheckScripting(items);
            CheckPuertsPackages(items);
            CheckBackendMatch(items);
            CheckStripping(items);
            CheckGeneratedWrappers(items);
            CheckBundles(items);
            CheckLinkXml(items);
            CheckShaders(items);
            CheckFontAssets(items);
            CheckIosCompliance(items);

            var blocked = items.Count(item => item.Level == "bad");
            var warned = items.Count(item => item.Level == "warn");

            var sb = new StringBuilder();
            sb.AppendLine("[HaoTS 打包前自检]");
            foreach (var item in items)
            {
                var mark = item.Level == "ok" ? "✅" : item.Level == "warn" ? "⚠️" : "❌";
                sb.AppendLine($"  {mark} {item.Title}" + (string.IsNullOrEmpty(item.Detail) ? string.Empty : $"\n      {item.Detail}"));
            }

            sb.AppendLine(
                blocked == 0
                    ? $"  结论：通过（{warned} 条警告）"
                    : $"  结论：{blocked} 个阻塞项，{warned} 条警告");

            report = sb.ToString();
            return blocked == 0;
        }

        // ---------------------------------------------------------------- 各项检查

        private static void CheckTarget(List<Item> items)
        {
            var target = EditorUserBuildSettings.activeBuildTarget;
            var isMobile = target == BuildTarget.Android || target == BuildTarget.iOS;

            items.Add(new Item
            {
                Level = isMobile ? "ok" : "warn",
                Title = "目标平台：" + target,
                Detail = isMobile
                    ? null
                    : "当前不是 Android/iOS。下面的检查按移动端标准给出，桌面平台可忽略部分警告。",
            });
        }

        private static void CheckScripting(List<Item> items)
        {
            var group = BuildPipeline.GetBuildTargetGroup(EditorUserBuildSettings.activeBuildTarget);
            var named = NamedBuildTarget.FromBuildTargetGroup(group);

            var backend = PlayerSettings.GetScriptingBackend(named);
            items.Add(new Item
            {
                Level = backend == ScriptingImplementation.IL2CPP ? "ok" : "bad",
                Title = "Scripting Backend：" + backend,
                Detail = backend == ScriptingImplementation.IL2CPP
                    ? null
                    : "移动端必须用 IL2CPP（iOS 强制；Android 的 ARM64 也只支持 IL2CPP）。",
            });

            if (EditorUserBuildSettings.activeBuildTarget == BuildTarget.Android)
            {
                var arch = PlayerSettings.Android.targetArchitectures;
                var hasArm64 = (arch & AndroidArchitecture.ARM64) != 0;
                items.Add(new Item
                {
                    Level = hasArm64 ? "ok" : "bad",
                    Title = "Android 架构：" + arch,
                    Detail = hasArm64
                        ? null
                        : "Puerts 只提供 arm64-v8a / armeabi-v7a 原生库，必须勾选 ARM64（x86 模拟器跑不了）。",
                });
            }

            if (EditorUserBuildSettings.activeBuildTarget == BuildTarget.iOS)
            {
                var sdk = PlayerSettings.iOS.sdkVersion;
                items.Add(new Item
                {
                    Level = sdk == iOSSdkVersion.DeviceSDK ? "ok" : "warn",
                    Title = "iOS SDK：" + sdk,
                    Detail = sdk == iOSSdkVersion.DeviceSDK ? null : "Simulator 上没有真机原生库，只能用 Device SDK。",
                });
            }
        }

        private static void CheckPuertsPackages(List<Item> items)
        {
            var dir = Path.Combine(Directory.GetCurrentDirectory(), "Packages", "v8");
            if (!Directory.Exists(dir))
            {
                items.Add(new Item
                {
                    Level = "bad",
                    Title = "Puerts 后端包：未安装 V8",
                    Detail = "执行 npm run install:puerts 安装 core + v8（全平台同一个包，iOS 为 jitless V8）。",
                });
                return;
            }

            var android = Directory.Exists(Path.Combine(dir, "Plugins/Android"));
            var ios = Directory.Exists(Path.Combine(dir, "Plugins/iOS"));
            items.Add(new Item
            {
                Level = android && ios ? "ok" : "warn",
                Title = "Puerts 后端包：v8",
                Detail = $"Android 原生库={(android ? "有" : "无")}，iOS 原生库（jitless）={(ios ? "有" : "无")}",
            });
        }

        private static void CheckBackendMatch(List<Item> items)
        {
            var available = HaoTSBackendFactory.DescribeAvailable();
            var hasV8 = available.Count > 0;
            items.Add(new Item
            {
                Level = hasV8 ? "ok" : "bad",
                Title = hasV8
                    ? "可用的 JS 后端：" + string.Join(" / ", available)
                    : "可用的 JS 后端：无",
                Detail = hasV8
                    ? null
                    : "类型反射不到 Puerts.BackendV8，真机启动会直接失败。执行 npm run install:puerts 安装 Packages/v8。",
            });

            var target = EditorUserBuildSettings.activeBuildTarget;
            if (target == BuildTarget.iOS)
            {
                // jitless 是 Puerts 原生库在 PLATFORM_IOS 分支的编译期行为，C# 侧没有开关；
                // 这里只确认 V8 后端就位、且带 iOS 原生库。
                var hasIosLib = Directory.Exists(Path.Combine(
                    Directory.GetCurrentDirectory(), "Packages/v8/Plugins/iOS"));
                items.Add(new Item
                {
                    Level = hasV8 && hasIosLib ? "ok" : "bad",
                    Title = "iOS 后端：V8（jitless）",
                    Detail = hasV8 && hasIosLib
                        ? "Puerts 原生库在 PLATFORM_IOS 下关闭 JIT（Ignition 解释执行），无需 C# 侧配置。"
                        : "iOS 需要带 Plugins/iOS 的官方 V8 release（jitless 静态库）；执行 npm run install:puerts 重装。",
                });
            }
            else if (target == BuildTarget.Android)
            {
                items.Add(new Item
                {
                    Level = hasV8 ? "ok" : "bad",
                    Title = "Android 后端：V8",
                    Detail = hasV8 ? null : "执行 npm run install:puerts 安装 Packages/v8。",
                });
            }
        }

        private static void CheckStripping(List<Item> items)
        {
            var group = BuildPipeline.GetBuildTargetGroup(EditorUserBuildSettings.activeBuildTarget);
            var named = NamedBuildTarget.FromBuildTargetGroup(group);
            var level = PlayerSettings.GetManagedStrippingLevel(named);

            items.Add(new Item
            {
                Level = level == ManagedStrippingLevel.Disabled ? "warn" : "ok",
                Title = "托管代码裁剪：" + level,
                Detail = level == ManagedStrippingLevel.Disabled
                    ? "裁剪关闭会显著增大包体；打开裁剪时 link.xml 已保留桥接程序集，可放心用 Low/Medium。"
                    : null,
            });
        }

        private static void CheckGeneratedWrappers(List<Item> items)
        {
            var dir = Path.Combine(Application.dataPath, "HaoTS/Generated");
            var register = Path.Combine(dir, "RegisterInfo_Gen.cs");
            var hasWrappers = File.Exists(register);

            items.Add(new Item
            {
                Level = hasWrappers ? "ok" : "warn",
                Title = "Puerts 静态绑定：" + (hasWrappers ? "已生成" : "未生成（走反射模式）"),
                Detail = hasWrappers
                    ? "桥接调用走静态 wrap，IL2CPP 下更快更稳。"
                    : "反射模式在 IL2CPP 下可用但每次调用都要反射 + 装箱，UI 密集时明显变慢。\n" +
                      "      用菜单 HaoTSGame/移动端/生成 Puerts 静态绑定 生成一次（产物在 Assets/HaoTS/Generated）。",
            });
        }

        private static void CheckBundles(List<Item> items)
        {
            var dir = Path.Combine(Application.dataPath, "HaoTS/Resources/haots");
            if (!Directory.Exists(dir))
            {
                items.Add(new Item
                {
                    Level = "bad",
                    Title = "JS 包：Resources/haots 目录不存在",
                    Detail = "先跑 npm run build:unity。",
                });
                return;
            }

            var bundles = Directory.GetFiles(dir, "*.bytes")
                .Select(Path.GetFileName)
                .Where(name => name != null)
                .ToList();

            items.Add(new Item
            {
                Level = bundles.Count > 0 ? "ok" : "bad",
                Title = "JS 包：" + (bundles.Count > 0 ? string.Join(", ", bundles) : "没有"),
                Detail = bundles.Count > 0
                    ? "运行时用 Resources.Load<TextAsset> 同步读取（打进资源包，不依赖 StreamingAssets）。"
                    : "先跑 npm run build:unity。",
            });
        }

        private static void CheckLinkXml(List<Item> items)
        {
            var path = Path.Combine(Application.dataPath, "HaoTS/link.xml");
            items.Add(new Item
            {
                Level = File.Exists(path) ? "ok" : "bad",
                Title = "IL2CPP 保留清单：link.xml " + (File.Exists(path) ? "存在" : "缺失"),
                Detail = File.Exists(path) ? null : "缺了它，IL2CPP 会把桥接成员裁掉，真机抛 MissingMethodException。",
            });
        }

        /// <summary>
        /// 自定义 shader 全部靠运行时 Shader.Find，没有任何 .mat / 场景序列化引用。
        /// 没进 Always Included Shaders 的话，构建期会被 strip 掉 —— 编辑器正常、APK 全屏洋红。
        /// </summary>
        private static void CheckShaders(List<Item> items)
        {
            foreach (var name in HaoTSUrpSetup.RuntimeShaders)
            {
                var exists = Shader.Find(name) != null;
                items.Add(new Item
                {
                    Level = exists ? "ok" : "bad",
                    Title = $"Shader 资产：{name} " + (exists ? "存在" : "缺失"),
                    Detail = exists ? null : "确认 Assets/HaoTS/Shaders/ 已导入，且 shader 能编译通过。",
                });
            }

            var missing = HaoTSUrpSetup.ReportMissingShaders();
            items.Add(new Item
            {
                Level = missing.Length == 0 ? "ok" : "bad",
                Title = "Always Included Shaders：" +
                        (missing.Length == 0 ? "全部自定义 shader 已保活" : "缺 " + string.Join("、", missing)),
                Detail = missing.Length == 0
                    ? null
                    : "运行时用 Shader.Find 取 shader，漏进这个列表就会被构建期剔除，真机变洋红。\n" +
                      "      跑菜单 HaoTSGame/配置 URP 渲染管线，或重新执行打包（构建钩子会自动补）。",
            });
        }

        /// <summary>
        /// Dynamic SDF FontAsset 在真机靠 SourceFontFile 现场生成中文字形。
        /// 源字体引用断链 / 无预烘焙字形时，粗体（有烘焙）能显示、Regular 全空 —— 即「部分文字不显示」。
        /// </summary>
        private static void CheckFontAssets(List<Item> items)
        {
            CheckOneFontAsset(items, "Regular", HaoTSFontAssets.RegularPath, "haots/fonts/NotoSansSC-Regular");
            CheckOneFontAsset(items, "Bold", HaoTSFontAssets.BoldPath, "haots/fonts/NotoSansSC-Bold");
            // UGUI 文本走 TextMeshPro，用的是另一份资产（TMP_FontAsset 与 TextCore FontAsset 不同类）
            CheckOneTmpFontAsset(items, "Regular", HaoTSFontAssets.TmpRegularPath, "haots/fonts/NotoSansSC-Regular");
            CheckOneTmpFontAsset(items, "Bold", HaoTSFontAssets.TmpBoldPath, "haots/fonts/NotoSansSC-Bold");
        }

        /// <summary>
        /// UGUI（TMP）字体资产：检查存在性 + 生成参数。padding 与采样字号共同决定 SDF 描边宽度上限
        /// （≈ padding / (2 × samplingPointSize)），两者都要和常量一致：只对一半会让两端描边/容量错位。
        /// </summary>
        private static void CheckOneTmpFontAsset(List<Item> items, string suffix, string assetPath, string fontResource)
        {
            var asset = AssetDatabase.LoadAssetAtPath<TMP_FontAsset>(assetPath);
            var font = Resources.Load<Font>(fontResource);

            if (asset == null || font == null)
            {
                items.Add(new Item
                {
                    Level = "bad",
                    Title = $"UGUI 字体资产 {suffix}：" + (asset == null ? "TMP SDF 缺失" : "源 OTF 缺失"),
                    Detail = "UGUI 文本用 TextMeshPro（TMP_FontAsset），需执行菜单 " +
                             "HaoTSGame/资源/生成 UI 字体资产（FontAsset SDF），或重新出包（构建钩子会自动补）。",
                });
                return;
            }

            var expectedPadding = HaoTSFontAssets.MinAtlasPadding;
            var expectedPointSize = HaoTSBridge.UGUIFontSamplingPointSize;
            var pointSize = asset.faceInfo.pointSize;
            var paramsOk = asset.atlasPadding == expectedPadding && Mathf.RoundToInt(pointSize) == expectedPointSize;
            items.Add(new Item
            {
                Level = paramsOk ? "ok" : "bad",
                Title = $"UGUI 字体资产 {suffix}：sampling={Mathf.RoundToInt(pointSize)} padding={asset.atlasPadding}" +
                        $"（应为 {expectedPointSize} / {expectedPadding}）",
                Detail = paramsOk
                    ? null
                    : "采样/padding 与常量不一致时，描边上限与图集容量会和 Web 端错位：重新执行菜单 " +
                      "HaoTSGame/资源/生成 UI 字体资产 即可按新参数重建。",
            });
        }

        private static void CheckOneFontAsset(List<Item> items, string suffix, string assetPath, string fontResource)
        {
            var asset = AssetDatabase.LoadAssetAtPath<FontAsset>(assetPath);
            var font = Resources.Load<Font>(fontResource);

            if (asset == null || font == null)
            {
                items.Add(new Item
                {
                    Level = "bad",
                    Title = $"UI 字体资产 {suffix}：" + (asset == null ? "SDF 缺失" : "源 OTF 缺失"),
                    Detail = "先跑 npm run assets，再执行菜单 HaoTSGame/资源/生成 UI 字体资产（FontAsset SDF）。",
                });
                return;
            }

            var serialized = new SerializedObject(asset);
            var source = serialized.FindProperty("m_SourceFontFile");
            var glyphs = serialized.FindProperty("m_CharacterTable");
            var hasSource = source != null && source.objectReferenceValue == font;
            var baked = glyphs != null && glyphs.arraySize > 0;
            var valid = hasSource || baked;

            items.Add(new Item
            {
                Level = valid ? "ok" : "bad",
                Title = $"UI 字体资产 {suffix}：" +
                        (valid ? (baked ? "有预烘焙字形" : "Dynamic + 源字体有效") : "源字体断链且无预烘焙字形"),
                Detail = valid
                    ? (baked ? null : "真机由 TextCore 从 OTF 现场生成字形；确保 .otf 的 Include Font Data 已勾选。")
                    : "m_SourceFontFile 与 OTF 不一致，真机生不出中文字形 → 文字空白。\n" +
                      "      跑菜单 HaoTSGame/资源/生成 UI 字体资产，或重新执行打包（构建钩子会自动修）。",
            });
        }

        /// <summary>
        /// iOS 上架合规项：全是「编辑器里不报错、提交/上传时才被卡」的工程配置。
        /// 只在当前平台是 iOS 时给出。
        /// </summary>
        private static void CheckIosCompliance(List<Item> items)
        {
            if (EditorUserBuildSettings.activeBuildTarget != BuildTarget.iOS) return;

            var named = NamedBuildTarget.FromBuildTargetGroup(BuildTargetGroup.iOS);
            var bundleId = PlayerSettings.GetApplicationIdentifier(named);
            var isTemplate = string.IsNullOrEmpty(bundleId) ||
                             bundleId.StartsWith("com.Unity-Technologies", StringComparison.OrdinalIgnoreCase) ||
                             bundleId.Contains("template");
            items.Add(new Item
            {
                Level = isTemplate ? "bad" : "ok",
                Title = "iOS Bundle ID：" + (string.IsNullOrEmpty(bundleId) ? "未设置" : bundleId),
                Detail = isTemplate
                    ? "还是 Unity 模板值（或为空）。必须换成 App Store Connect 注册过的 App ID，否则二进制无法匹配上传。"
                    : null,
            });

            if (PlayerSettings.productName.Contains("bridge") || PlayerSettings.productName.Contains("template"))
            {
                items.Add(new Item
                {
                    Level = "warn",
                    Title = "iOS 显示名：" + PlayerSettings.productName,
                    Detail = "像模板工程名，上架前改成正式 App 名称（审核指南 2.3 元数据）。",
                });
            }

            var settings = AssetDatabase.LoadAllAssetsAtPath("ProjectSettings/ProjectSettings.asset");
            if (settings == null || settings.Length == 0) return;
            var serialized = new SerializedObject(settings[0]);

            var minOS = serialized.FindProperty("iOSTargetOSVersionString");
            if (minOS != null)
            {
                int major;
                int.TryParse((minOS.stringValue ?? string.Empty).Split('.')[0], out major);
                items.Add(new Item
                {
                    Level = major >= 13 ? "ok" : "warn",
                    Title = "iOS 最低部署目标：" + minOS.stringValue,
                    Detail = major >= 13
                        ? null
                        : "目标偏低本身不违规，但上传必须用较新的 iOS SDK / Xcode 构建；建议提到 13+ 并用 Unity 6 出包。",
                });
            }

            var analytics = serialized.FindProperty("submitAnalytics");
            if (analytics != null)
            {
                items.Add(new Item
                {
                    Level = analytics.boolValue ? "warn" : "ok",
                    Title = "Unity Analytics：" + (analytics.boolValue ? "开启" : "关闭"),
                    Detail = analytics.boolValue
                        ? "有数据上报就要在 App Privacy 问卷里如实声明；不用的话建议关掉，尤其儿童类目。"
                        : null,
                });
            }

            items.Add(new Item
            {
                Level = "warn",
                Title = "出口管制：ITSAppUsesNonExemptEncryption",
                Detail = "JS 包用 AES-128-CBC 加密。HaoTSIosPostprocess 出包时会按菜单设置写入该 key；" +
                         "确认加密用途属于豁免，否则切到「非豁免」并准备 ERN。App Store Connect 的出口合规问卷仍要如实回答。",
            });

            // HaoTSIosPostprocess 整个文件包在 #if UNITY_IOS 里；如果编辑器程序集没定义这个宏，
            // 后处理类会被静默编译掉，出包时什么都不写。这里用反射确认它真的在。
            var hook = Type.GetType("HaoTS.Editor.HaoTSIosPostprocess, Assembly-CSharp-Editor");
            items.Add(new Item
            {
                Level = hook != null ? "ok" : "bad",
                Title = "iOS 出包后处理：" + (hook != null ? "已注册" : "未编译"),
                Detail = hook != null
                    ? null
                    : "HaoTSIosPostprocess 没进编辑器程序集（UNITY_IOS 未定义 / 缺 iOS Build Support），" +
                      "Info.plist 的加密开关与 PrivacyInfo.xcprivacy 都不会自动写入，需要手工补。",
            });
        }

        /// <summary>只校验 shader / 字体这两类「编辑器正常、真机全废」的资源，供构建钩子当硬阻塞</summary>
        public static bool ValidateBuildAssets(out string report)
        {
            var items = new List<Item>();
            CheckShaders(items);
            CheckFontAssets(items);

            var sb = new StringBuilder();
            sb.AppendLine("[HaoTS 出包资源校验]");
            foreach (var item in items)
            {
                sb.AppendLine($"  {(item.Level == "ok" ? "✅" : "❌")} {item.Title}");
                if (!string.IsNullOrEmpty(item.Detail)) sb.AppendLine("      " + item.Detail);
            }
            report = sb.ToString();
            return items.All(item => item.Level != "bad");
        }
    }

    /// <summary>
    /// Android / iOS 出包钩子：先自动补齐 shader 保活与字体资产，再校验；不通过直接让 Build 失败。
    ///
    /// 编辑器里 [InitializeOnLoadMethod] 会补这些资源，但 GUI Build / batchmode 不等域重载，
    /// 且从框架包新建的工程默认就没生成过 SDF。与其出个紫色 + 没字的 APK，不如构建期报错。
    /// </summary>
    internal sealed class HaoTSBuildGuard : IPreprocessBuildWithReport
    {
        public int callbackOrder => -1000;

        public void OnPreprocessBuild(BuildReport report)
        {
            var target = report.summary.platform;
            if (target != BuildTarget.Android && target != BuildTarget.iOS) return;

            HaoTSUrpSetup.EnsureShaderIncluded(true);
            HaoTSFontAssets.EnsureValid(true);

            if (!HaoTSMobileCheck.ValidateBuildAssets(out var text))
            {
                Debug.LogError(text);
                throw new BuildFailedException("[HaoTS] shader / 字体资源校验失败，已中止出包（详见 Console）");
            }
            Debug.Log(text);

            // 其余检查项（JS 包、Puerts 后端、link.xml…）只打报告，不改变原有出包行为
            HaoTSMobileCheck.Run(out var full);
            Debug.Log(full);
        }
    }
}
