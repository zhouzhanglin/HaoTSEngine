#if UNITY_IOS
using System.IO;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEditor.iOS.Xcode;
using UnityEngine;

namespace HaoTS.Editor
{
    /// <summary>
    /// iOS 出包后处理：把上架必须写进 Xcode 工程、又最容易漏的两项配置自动化。
    ///
    /// 1) Info.plist 的 ITSAppUsesNonExemptEncryption（出口管制问卷的前置开关）
    ///    本框架的 JS 包用 AES-128-CBC + HMAC 加密（HaoTSBundleKey.cs），仅用于保护自有内容。
    ///    **这是合规判断，不替你决定**：默认按「豁免」写 false；若你的加密不属于豁免类别，
    ///    点菜单 HaoTSGame/移动端/iOS 使用非豁免加密（需 ERN） 切成 true，并在 App Store Connect
    ///    提供 ERN。注意 App Store Connect 里的问卷仍要如实回答，这个 key 只是让问卷按对应分支走。
    ///
    /// 2) PrivacyInfo.xcprivacy（隐私清单）
    ///    2024 起使用 Required Reason API 的 App 必须提供，否则上传会收到 ITMS-91053 / 91065。
    ///    Unity 6 / 较新的 2022.3 会自己生成一份；**先检查 pbxproj 里是否已有**，有就完全不碰
    ///    （同名资源重复加进主 target 会导致 Xcode "multiple commands produce" 构建失败）。
    ///    只有确实没有时才生成一份最小清单并注册进主 target 的 Resources build phase。
    ///
    /// 另外把 Info.plist 里声明了的 NS*UsageDescription 列成警告：项目本身不用相机/麦克风/定位，
    /// 声明了不用的权限会被 5.1.1 问询，需要人工确认删掉。
    ///
    /// 为什么整个文件包在 #if UNITY_IOS 里：UnityEditor.iOS.Xcode 属于 iOS Build Support 模块，
    /// 只在当前激活平台是 iOS 时才引用，避免没装 iOS 模块的机器（或打 Android 包时）编译失败。
    /// </summary>
    internal sealed class HaoTSIosPostprocess : IPostprocessBuildWithReport
    {
        // 排在 Unity 自带与其它插件的后处理之后，避免我们写的 key 被覆盖
        public int callbackOrder => 1000;

        private const string PrefsKey = "HaoTS.iOS.UsesNonExemptEncryption";
        private const string ToggleMenu = "HaoTSGame/移动端/iOS 使用非豁免加密（需 ERN）";
        private const string ManifestName = "PrivacyInfo.xcprivacy";

        /// <summary>出口管制开关；可在菜单里切换，默认 false（自有内容保护，走豁免）</summary>
        internal static bool UsesNonExemptEncryption => EditorPrefs.GetBool(PrefsKey, false);

        [MenuItem(ToggleMenu)]
        private static void ToggleNonExemptEncryption()
        {
            EditorPrefs.SetBool(PrefsKey, !UsesNonExemptEncryption);
            Debug.Log(
                "[HaoTS][iOS] ITSAppUsesNonExemptEncryption 下次出包写为 " +
                UsesNonExemptEncryption +
                (UsesNonExemptEncryption
                    ? "。记得在 App Store Connect 的出口合规问卷里提供 ERN。"
                    : "。仍需在 App Store Connect 如实回答出口合规问卷。"));
        }

        [MenuItem(ToggleMenu, true)]
        private static bool ToggleNonExemptEncryptionValidate()
        {
            Menu.SetChecked(ToggleMenu, UsesNonExemptEncryption);
            return true;
        }

        public void OnPostprocessBuild(BuildReport report)
        {
            if (report.summary.platform != BuildTarget.iOS) return;

            var root = report.summary.outputPath;
            var infoPlistPath = Path.Combine(root, "Info.plist");
            if (!File.Exists(infoPlistPath))
            {
                Debug.LogError("[HaoTS][iOS] 找不到 Info.plist：" + infoPlistPath + "（Xcode 工程结构变了？）");
                return;
            }

            WriteEncryptionFlag(infoPlistPath);
            EnsurePrivacyManifest(root);
            ReportUsageDescriptions(infoPlistPath);

            Debug.Log("[HaoTS][iOS] 出包后处理完成：" + root);
        }

        // ---------------------------------------------------------------- 出口管制

        private static void WriteEncryptionFlag(string infoPlistPath)
        {
            var plist = new PlistDocument();
            plist.LoadFromString(File.ReadAllText(infoPlistPath));
            plist.root.SetBoolean("ITSAppUsesNonExemptEncryption", UsesNonExemptEncryption);
            File.WriteAllText(infoPlistPath, plist.WriteToString());

            Debug.Log(
                "[HaoTS][iOS] Info.plist 写入 ITSAppUsesNonExemptEncryption=" + UsesNonExemptEncryption +
                "（若判断有误，用菜单 " + ToggleMenu + " 切换后重新出包）");
        }

        // ---------------------------------------------------------------- 隐私清单

        private static string FindPbxProject(string root)
        {
            var projects = Directory.GetDirectories(root, "*.xcodeproj");
            if (projects.Length == 0) return null;
            var path = Path.Combine(projects[0], "project.pbxproj");
            return File.Exists(path) ? path : null;
        }

        private static void EnsurePrivacyManifest(string root)
        {
            var pbxPath = FindPbxProject(root);
            if (pbxPath == null)
            {
                Debug.LogWarning(
                    "[HaoTS][iOS] 找不到 project.pbxproj，无法自动注册隐私清单。" +
                    "请手动把 " + ManifestName + " 加进 Xcode 主 target 的 Copy Bundle Resources。");
                return;
            }

            // Unity 或某个插件已经生成并注册过时，绝对不要再塞一份同名资源
            if (File.ReadAllText(pbxPath).Contains(ManifestName))
            {
                Debug.Log("[HaoTS][iOS] Xcode 工程已包含 " + ManifestName + "（Unity/插件生成），不重复添加");
                return;
            }

            var manifestPath = Path.Combine(root, ManifestName);
            WritePrivacyManifest(manifestPath);

            var pbx = new PBXProject();
            pbx.ReadFromString(File.ReadAllText(pbxPath));
            var target = pbx.GetUnityMainTargetGuid();
            var fileGuid = pbx.AddFile(ManifestName, ManifestName, PBXSourceTree.Source);
            pbx.AddFileToBuildSection(target, pbx.GetResourcesBuildPhaseByTarget(target), fileGuid);
            File.WriteAllText(pbxPath, pbx.WriteToString());

            Debug.Log("[HaoTS][iOS] 已生成 " + ManifestName + " 并加入主 target 的 Resources");
        }

        /// <summary>
        /// 最小可用清单：声明不追踪、不收集数据，并列出 Unity 引擎常用的四类 Required Reason API。
        /// 苹果要求「按实际使用声明」——如果确认引擎没用到某一类，可以从下面的列表里删掉。
        /// </summary>
        private static void WritePrivacyManifest(string path)
        {
            var plist = new PlistDocument();
            plist.root.SetBoolean("NSPrivacyTracking", false);
            plist.root.CreateArray("NSPrivacyTrackingDomains");
            plist.root.CreateArray("NSPrivacyCollectedDataTypes");

            var apis = plist.root.CreateArray("NSPrivacyAccessedAPITypes");
            AddApi(apis, "NSPrivacyAccessedAPICategoryUserDefaults", "CA92.1");
            AddApi(apis, "NSPrivacyAccessedAPICategoryFileTimestamp", "C617.1");
            AddApi(apis, "NSPrivacyAccessedAPICategoryDiskSpace", "E174.1");
            AddApi(apis, "NSPrivacyAccessedAPICategorySystemBootTime", "35F9.1");

            File.WriteAllText(path, plist.WriteToString());
        }

        private static void AddApi(PlistElementArray array, string category, string reason)
        {
            var entry = array.AddDict();
            entry.SetString("NSPrivacyAccessedAPIType", category);
            entry.CreateArray("NSPrivacyAccessedAPITypeReasons").AddString(reason);
        }

        // ---------------------------------------------------------------- 权限描述

        private static readonly string[] UsageDescriptionKeys =
        {
            "NSCameraUsageDescription",
            "NSMicrophoneUsageDescription",
            "NSLocationWhenInUseUsageDescription",
            "NSLocationAlwaysAndWhenInUseUsageDescription",
            "NSLocationAlwaysUsageDescription",
            "NSPhotoLibraryUsageDescription",
            "NSPhotoLibraryAddUsageDescription",
            "NSContactsUsageDescription",
            "NSCalendarsUsageDescription",
            "NSRemindersUsageDescription",
            "NSMotionUsageDescription",
            "NSBluetoothAlwaysUsageDescription",
            "NSAppleMusicUsageDescription",
            "NSSpeechRecognitionUsageDescription",
            "NSHealthShareUsageDescription",
            "NSUserTrackingUsageDescription",
        };

        private static void ReportUsageDescriptions(string infoPlistPath)
        {
            var plist = new PlistDocument();
            plist.LoadFromString(File.ReadAllText(infoPlistPath));

            foreach (var key in UsageDescriptionKeys)
            {
                if (!plist.root.ContainsKey(key)) continue;
                Debug.LogWarning(
                    "[HaoTS][iOS] Info.plist 声明了 " + key +
                    "。项目没有对应的相机/麦克风/定位/追踪调用，若确实用不到请删掉，否则 5.1.1 会问询。");
            }
        }
    }
}
#endif
