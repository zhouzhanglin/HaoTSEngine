using System;
using System.Collections;
using System.Text;
using Puerts;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

namespace HaoTS.Editor
{
    /// <summary>
    /// 双端一致性自检（在 Unity 编辑器内运行，无需进入 Play 模式）。
    ///
    /// 做的事：
    ///   1. 从 `Resources/haots/` 读包（TextAsset，自动解密）
    ///   2. 用 Puerts 的 ScriptEnv 加载，调用 HaoTSMainStart(真实 C# 桥接) 启动 TS 引擎
    ///   3. 手动推进 120 帧，检查 GameObject 创建、物理落体、UI 节点创建
    ///
    /// 因为读包是异步的，入口改为协程：菜单 / 批处理都用 <see cref="HaoTSEditorPump"/> 驱动。
    ///
    /// 菜单：HaoTSGame/自检/运行双端自检
    /// 命令行：Unity -batchmode -executeMethod HaoTS.Editor.HaoTSAutoCheck.RunBatch
    /// （不要加 -quit：本方法会在自检结束后自己 EditorApplication.Exit）
    /// </summary>
    public static class HaoTSAutoCheck
    {
        private const string BundleName = "haotsgame.js";
        private const int Steps = 120;
        private const float StepSeconds = 1f / 60f;

        [MenuItem("HaoTSGame/自检/运行双端自检")]
        public static void RunFromMenu()
        {
            HaoTSEditorPump.Start(
                RunRoutine(ok => EditorUtility.DisplayDialog(
                    "HaoTS 自检",
                    ok ? "自检通过：Puerts 运行时、物理、UI、桥接均正常。" : "自检失败，请查看 Console 日志。",
                    "确定")));
        }

        public static void RunBatch()
        {
            HaoTSEditorPump.Start(RunRoutine(ok => EditorApplication.Exit(ok ? 0 : 1)));
        }

        public static IEnumerator RunRoutine(Action<bool> onDone)
        {
            if (!HaoTSBundle.TryLoadTextAsset(BundleName, out var code, out var error))
            {
                Debug.LogError("[HaoTS 自检] " + error + "，请先运行 `npm run build:unity`");
                onDone?.Invoke(false);
                yield break;
            }

            var report = new StringBuilder();
            report.AppendLine("[HaoTS 自检] 开始");

            // 有 PanelSettings 就临时挂一个 UIDocument，用于验证 UI Toolkit 链路
            var uiHost = TryCreateUIHost(out var hasUIHost);
            report.AppendLine($"  UI 宿主: {(hasUIHost ? "已创建（临时）" : "缺失，跳过 UI 创建校验")}");

            ScriptEnv env = null;
            var passed = false;
            var ran = false;

            try
            {
                var scriptBackend = HaoTSBackendFactory.Create(out var backendName);
                if (scriptBackend == null)
                {
                    Debug.LogError("[HaoTS 自检] 没有可用的 JS 后端（先运行 npm run install:puerts）");
                }
                else
                {
                    env = new ScriptEnv(scriptBackend);
                    report.AppendLine($"  原生后端: {backendName} 加载成功");

                    env.Eval(code, BundleName);

                    var start = env.Eval<Action<object>>("globalThis.HaoTSMainStart");
                    var frame = env.Eval<Action<float>>("globalThis.HaoTSFrame");
                    if (start == null || frame == null)
                    {
                        Debug.LogError("[HaoTS 自检] JS 包未导出 HaoTSMainStart/HaoTSFrame");
                    }
                    else
                    {
                        start(HaoTSBridge.Instance);

                        for (var i = 0; i < Steps; i++)
                        {
                            env.Tick();
                            frame(StepSeconds);
                        }

                        ran = true;
                    }
                }
            }
            catch (Exception e)
            {
                Debug.LogError("[HaoTS 自检] 执行异常: " + e);
                ran = false;
            }

            // ---- 校验 ----
            var objects = HaoTSObjectQuery.FindAll<GameObject>();
            var haotsObjects = 0;
            var spheres = 0;
            var badSpheres = 0;

            foreach (var go in objects)
            {
                if (go == null || !go.name.StartsWith("Haots_", StringComparison.Ordinal)) continue;
                haotsObjects++;

                var visual = go.transform.Find("Visual");
                var filter = visual != null ? visual.GetComponent<MeshFilter>() : null;
                var mesh = filter != null ? filter.sharedMesh : null;
                if (mesh == null || !mesh.name.StartsWith("Sphere", StringComparison.Ordinal)) continue;

                spheres++;
                var y = go.transform.position.y;
                // 半径 0.35 的球应静止在地面顶部 y≈0.35
                if (y < 0.2f || y > 0.6f) badSpheres++;
            }

            var uiRequested = HaoTSBridge.Instance.DiagnosticUIRequested;
            var uiCreated = HaoTSBridge.Instance.DiagnosticUICreated;

            report.AppendLine($"  GameObject: {haotsObjects} 个（含小球 {spheres} 个）");
            report.AppendLine($"  小球落地异常: {badSpheres} 个");
            report.AppendLine($"  UI 节点: 请求 {uiRequested} 个，创建 {uiCreated} 个");
            report.AppendLine($"  物理步进: {Steps} 帧");

            passed = ran &&
                haotsObjects >= 5 &&
                spheres >= 2 &&
                badSpheres == 0 &&
                uiRequested >= 5 &&
                (!hasUIHost || uiCreated >= 5);

            Cleanup(env, uiHost);

            if (passed)
            {
                Debug.Log(report + "[HaoTS 自检] 通过");
            }
            else
            {
                Debug.LogError(report + "[HaoTS 自检] 失败：请检查物理、桥接或 UI 逻辑");
            }

            onDone?.Invoke(passed);
        }

        private static GameObject TryCreateUIHost(out bool created)
        {
            created = false;
            var panel = AssetDatabase.LoadAssetAtPath<PanelSettings>(HaoTSDemoScene.PanelSettingsPath);
            if (panel == null) return null;

            var host = new GameObject("HaotsAutoCheckUI");
            var document = host.AddComponent<UIDocument>();
            document.panelSettings = panel;
            created = true;
            return host;
        }

        private static void Cleanup(ScriptEnv env, GameObject uiHost)
        {
            try
            {
                env?.Dispose();
            }
            catch
            {
                // 忽略销毁异常
            }

            if (uiHost != null) UnityEngine.Object.DestroyImmediate(uiHost);

            foreach (var go in HaoTSObjectQuery.FindAll<GameObject>())
            {
                if (go != null && go.name.StartsWith("Haots_", StringComparison.Ordinal))
                {
                    UnityEngine.Object.DestroyImmediate(go);
                }
            }
        }
    }
}
