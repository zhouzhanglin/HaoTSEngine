using System;
using UnityEditor;
using UnityEngine;

namespace HaoTS.Editor
{
    /// <summary>
    /// 切换 HaoTSDriver 使用的 JS 包（输入包文件名，如 `haots-my-game.js`）。
    ///
    /// 为什么是输入框而不是写死的菜单项：包名属于**具体项目**，
    /// 框架包里不应该出现任何示例游戏的名字。
    /// </summary>
    public static class HaoTSBundleSwitcher
    {
        private static string _bundleName = "haotsgame.js";

        [MenuItem("HaoTSGame/场景/切换 JS 包…")]
        private static void RunFromMenu()
        {
            var window = EditorWindow.GetWindow<HaoTSBundleSwitcherWindow>(true, "切换 JS 包", true);
            window.Show();
        }

        /// <summary>batchmode 入口：`-executeMethod HaoTS.Editor.HaoTSBundleSwitcher.SwitchBatch -bundle <名>`</summary>
        public static void SwitchBatch()
        {
            var name = GetCommandLineValue("-bundle");
            if (string.IsNullOrEmpty(name))
            {
                Debug.LogError("[HaoTS] 缺少 -bundle 参数（例如 -bundle haots-my-game.js）");
                EditorApplication.Exit(2);
                return;
            }

            SwitchBundle(name);
            EditorApplication.Exit(0);
        }

        private static string GetCommandLineValue(string flag)
        {
            var args = Environment.GetCommandLineArgs();
            var index = Array.IndexOf(args, flag);
            return index >= 0 && index + 1 < args.Length ? args[index + 1] : null;
        }

        /// <summary>供窗口与 batchmode 调用</summary>
        public static void SwitchBundle(string fileName)
        {
            var drivers = HaoTSObjectQuery.FindAllIncludingInactive<HaoTSDriver>();
            if (drivers.Length == 0)
            {
                Debug.LogWarning("[HaoTS] 场景里没有 HaoTSDriver（先用「创建 Demo 场景」生成）");
                return;
            }

            foreach (var driver in drivers)
            {
                var so = new SerializedObject(driver);
                so.FindProperty("bundleFileName").stringValue = fileName;
                so.ApplyModifiedPropertiesWithoutUndo();
            }

            AssetDatabase.SaveAssets();
            Debug.Log($"[HaoTS] Bundle 已切换为 {fileName}（{drivers.Length} 个 HaoTSDriver）");
        }
    }

    /// <summary>输入包名的小窗口（确认后立即写回场景里的 HaoTSDriver）</summary>
    public class HaoTSBundleSwitcherWindow : EditorWindow
    {
        private string _name = "haotsgame.js";

        private void OnGUI()
        {
            EditorGUILayout.HelpBox(
                "填写 JS 包名（含 .js 后缀）。构建产物：\n" +
                "  · Assets/HaoTS/Resources/haots/<包名>.bytes",
                MessageType.Info);

            _name = EditorGUILayout.TextField("Bundle File Name", _name);

            GUILayout.Space(8);
            if (GUILayout.Button("切换"))
            {
                HaoTSBundleSwitcher.SwitchBundle(_name);
                Close();
            }
        }
    }
}
