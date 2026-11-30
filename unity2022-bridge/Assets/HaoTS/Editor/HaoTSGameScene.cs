using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace HaoTS.Editor
{
    /// <summary>
    /// `npm run build:unity` 的批处理场景入口：保证 games/&lt;name&gt; 有对应场景，
    /// 并让场景里的 HaoTSDriver 指向刚打出的 JS 包。
    ///
    /// 两条触发路径：
    ///   1. Unity 没开 / 工程没被占用 → batchmode 调 EnsureBatch（Node 直接调）。
    ///   2. Unity 正开着 → Node 在 Library/HaoTSSceneRequest.txt 写请求，
    ///      编辑器下一帧自动消费（不用关工程、不用手动点菜单）。
    ///
    /// 已有同名场景（忽略大小写 / 连字符，例如 AirStrike.unity ↔ air-strike）时只打开它、
    /// 校正 bundle 与 Build Settings，**不重建**，避免抹掉场景里手工摆过的对象。
    /// 没有才用 HaoTSDemoScene 的骨架在 Assets/HaoTS/Scenes/ 下新建一份。
    /// </summary>
    public static class HaoTSGameScene
    {
        private const string NewSceneDir = "Assets/HaoTS/Scenes";
        private const string RequestFileName = "HaoTSSceneRequest.txt";

        /// <summary>batchmode 入口；脚本自身负责退出码</summary>
        public static void EnsureBatch()
        {
            var game = GetCommandLineValue("-scene");
            var bundle = GetCommandLineValue("-bundle");
            if (string.IsNullOrEmpty(game) || string.IsNullOrEmpty(bundle) || !IsSafeName(game))
            {
                Debug.LogError("[HaoTS] EnsureBatch 需要 -scene <游戏目录名> 与 -bundle <JS 包名>（只含字母/数字/-/_）");
                EditorApplication.Exit(2);
                return;
            }

            var ok = Ensure(game, bundle);
            RemoveRequest();
            EditorApplication.Exit(ok ? 0 : 1);
        }

        /// <summary>
        /// 编辑器已打开时，监听 Node 写下的请求文件。
        /// 场景有未保存改动 / 正在播放 / 正在编译时不打断，请求留到下一帧。
        /// </summary>
        [InitializeOnLoadMethod]
        private static void WatchBuildRequest()
        {
            EditorApplication.update -= PollRequest;
            EditorApplication.update += PollRequest;
        }

        private static void PollRequest()
        {
            if (EditorApplication.isPlayingOrWillChangePlaymode ||
                EditorApplication.isCompiling || EditorApplication.isUpdating) return;

            var path = RequestPath();
            if (!File.Exists(path)) return;

            string[] lines;
            try
            {
                lines = File.ReadAllLines(path);
            }
            catch
            {
                return; // 文件可能正被 Node 写入，下一帧再读
            }

            if (lines.Length < 2)
            {
                Debug.LogError("[HaoTS] 场景请求文件格式错误（缺少游戏名 / 包名），已忽略");
                RemoveRequest();
                return;
            }

            var game = lines[0].Trim();
            var bundle = lines[1].Trim();
            if (!IsSafeName(game) || string.IsNullOrEmpty(bundle))
            {
                Debug.LogError("[HaoTS] 场景请求文件参数非法：" + game + " / " + bundle);
                RemoveRequest();
                return;
            }

            var active = SceneManager.GetActiveScene();
            if (active.IsValid() && active.isDirty)
            {
                Debug.LogWarning("[HaoTS] 当前场景有未保存改动，已推迟自动建场景（先保存场景）");
                return;
            }

            Debug.Log("[HaoTS] 收到 build:unity 场景请求：" + game + " → " + bundle);
            if (!Ensure(game, bundle)) return; // 失败保留请求，便于修正后重试
            RemoveRequest();
        }

        /// <summary>真正干活：找/建场景 → 校正 bundle → 加入 Build Settings → 保存</summary>
        private static bool Ensure(string game, string bundle)
        {
            string scenePath;
            var created = false;
            try
            {
                scenePath = FindScene(game);
                if (scenePath == null)
                {
                    scenePath = NewSceneDir + "/" + game + ".unity";
                    HaoTSDemoScene.CreateAt(scenePath);
                    created = true;
                }
                else
                {
                    EditorSceneManager.OpenScene(scenePath, OpenSceneMode.Single);
                }
            }
            catch (Exception error)
            {
                Debug.LogError("[HaoTS] 场景准备失败：" + error.Message);
                return false;
            }

            var drivers = HaoTSObjectQuery.FindAllIncludingInactive<HaoTSDriver>();
            if (drivers.Length == 0)
            {
                Debug.LogError("[HaoTS] 场景 " + scenePath + " 里没有 HaoTSDriver，无法启动游戏包");
                return false;
            }

            HaoTSBundleSwitcher.SwitchBundle(bundle);
            AddToBuildSettings(scenePath);

            var scene = SceneManager.GetActiveScene();
            EditorSceneManager.MarkSceneDirty(scene);
            EditorSceneManager.SaveScene(scene);
            AssetDatabase.SaveAssets();

            Debug.Log("[HaoTS] 场景就绪：" + scenePath + " → " + bundle +
                      (created ? "（新建）" : "（已存在，复用并校正配置）"));
            return true;
        }

        /// <summary>按归一化名字找 Assets 下已有的场景（AirStrike ↔ air-strike）</summary>
        private static string FindScene(string game)
        {
            var key = Normalize(game);
            foreach (var guid in AssetDatabase.FindAssets("t:Scene"))
            {
                var path = AssetDatabase.GUIDToAssetPath(guid);
                if (!path.StartsWith("Assets/", StringComparison.Ordinal)) continue;
                if (!path.EndsWith(".unity", StringComparison.OrdinalIgnoreCase)) continue;
                if (Normalize(Path.GetFileNameWithoutExtension(path)) == key) return path;
            }
            return null;
        }

        private static string Normalize(string value)
        {
            return new string(value.Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant).ToArray());
        }

        private static bool IsSafeName(string value)
        {
            return value.Length > 0 && value.All(c => char.IsLetterOrDigit(c) || c == '-' || c == '_');
        }

        private static void AddToBuildSettings(string path)
        {
            var scenes = new List<EditorBuildSettingsScene>(EditorBuildSettings.scenes);
            if (scenes.Exists(item => item.path == path)) return;
            scenes.Add(new EditorBuildSettingsScene(path, true));
            EditorBuildSettings.scenes = scenes.ToArray();
        }

        private static string RequestPath()
        {
            return Path.GetFullPath(Path.Combine(Application.dataPath, "..", "Library", RequestFileName));
        }

        private static void RemoveRequest()
        {
            try
            {
                var path = RequestPath();
                if (File.Exists(path)) File.Delete(path);
            }
            catch (Exception error)
            {
                Debug.LogWarning("[HaoTS] 删除场景请求文件失败：" + error.Message);
            }
        }

        private static string GetCommandLineValue(string flag)
        {
            var args = Environment.GetCommandLineArgs();
            var index = Array.IndexOf(args, flag);
            return index >= 0 && index + 1 < args.Length ? args[index + 1] : null;
        }
    }
}
