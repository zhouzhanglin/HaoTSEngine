using System.Collections.Generic;
using System.IO;
using System.Text;
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

namespace HaoTS.Editor
{
    /// <summary>
    /// 双端一致性诊断：把 Unity 侧的相机、环境光、灯光、指针数值打印成一行行可比对的文本，
    /// 与 Web 端 `__HAOTS_DIAG__()` 的输出逐项对照。
    ///
    /// 菜单：HaoTSGame/双端一致性诊断（建议进入 Play 模式后点击）
    /// </summary>
    public static class HaoTSDiag
    {
        /// <summary>
        /// 把当前 Game 视图原样导出为 PNG，供与 Web 截图做逐像素对比。
        /// 必须处于 Play 模式。
        /// </summary>
        /// <summary>
        /// 逐对象审计：把每个 MeshRenderer 实际拿到的 _BaseColor（线性）倒推回 sRGB，
        /// 与 TS 侧传入的十六进制色对照，用于确认颜色转换是否逐项正确。
        /// </summary>
        /// <summary>打开诊断目录（物理对齐导出的 json 在这里）</summary>
        [MenuItem("HaoTSGame/诊断/打开诊断目录")]
        private static void OpenDiagnosticsDirectory()
        {
            Directory.CreateDirectory(HaoTSBridge.DiagnosticsDirectory);
            EditorUtility.RevealInFinder(HaoTSBridge.DiagnosticsDirectory);
            Debug.Log("[HaoTS] 诊断目录: " + HaoTSBridge.DiagnosticsDirectory);
        }

        [MenuItem("HaoTSGame/诊断/打印 UI 文本度量")]
        private static void DumpUiTextMetrics()
        {
            if (!Application.isPlaying)
            {
                Debug.LogWarning("[HaoTS] 需要在 Play 模式下使用：先打开一个面板，再点这个菜单");
                return;
            }

            HaoTSBridge.Instance.DumpUiTextMetrics();
        }

        /// <summary>
        /// 物理自检：确认「有 WebAssembly 走 Rapier / 没有走 PhysX」这条链路真的通了。
        ///
        /// 判断方式：`engine.physics.kind`（TS 侧日志也会打一行），这里从 C# 侧看刚体数量与射线命中。
        /// 没有刚体时射线打不中，属正常（说明游戏没接物理），日志里会写清楚。
        /// </summary>
        [MenuItem("HaoTSGame/诊断/物理自检")]
        private static void PhysicsSelfTest()
        {
            if (!Application.isPlaying)
            {
                Debug.LogWarning("[HaoTS] 需要在 Play 模式下使用");
                return;
            }

            var bridge = HaoTSBridge.Instance;
            var bodies = bridge.PhysicsBodyCount;

            // 从高处向下打一条射线，验证 PhysX 是否在工作（没有碰撞体时必然未命中）
            var hit = bridge.PhysicsRaycast(0f, 50f, 0f, 0f, -1f, 0f, 500f);

            var sb = new StringBuilder();
            sb.AppendLine("[HaoTS 物理自检]");
            sb.AppendLine($"  实现: {(bodies > 0 ? "Unity PhysX（C# 侧有刚体）" : "无刚体：游戏未创建物理体，或当前走 Rapier")}");
            sb.AppendLine($"  刚体数量: {bodies}");
            sb.AppendLine($"  向下射线命中: {hit}");

            if (hit)
            {
                sb.AppendLine(
                    $"  命中点: ({bridge.PhysicsHitPointX:0.##}, {bridge.PhysicsHitPointY:0.##}, {bridge.PhysicsHitPointZ:0.##})" +
                    $" 距离 {bridge.PhysicsHitDistance:0.##} 刚体 {bridge.PhysicsHitBodyHandle}");
            }

            Debug.Log(sb.ToString());
        }

        [MenuItem("HaoTSGame/诊断/检查所有对象颜色")]
        public static void CheckObjectColors()
        {
            var sb = new StringBuilder();
            sb.AppendLine("[HaoTS 颜色审计] ===== 每个对象的 _BaseColor（线性 → 反推 sRGB）=====");
            sb.AppendLine($"  色彩空间: {QualitySettings.activeColorSpace}");

            var seen = new HashSet<Material>();
            var renderers = HaoTSObjectQuery.FindAll<MeshRenderer>();
            foreach (var renderer in renderers)
            {
                var material = renderer.sharedMaterial;
                if (material == null || !material.HasProperty("_BaseColor")) continue;
                if (!seen.Add(material)) continue;

                var linear = material.GetColor("_BaseColor");
                var r = Mathf.RoundToInt(Mathf.LinearToGammaSpace(linear.r) * 255f);
                var g = Mathf.RoundToInt(Mathf.LinearToGammaSpace(linear.g) * 255f);
                var b = Mathf.RoundToInt(Mathf.LinearToGammaSpace(linear.b) * 255f);

                var owner = renderer.transform.parent != null ? renderer.transform.parent.name : renderer.name;

                // PBR 参数：现在由材质属性 _Metallic / _Smoothness 直接驱动 shader，
                // 这里读到的就是 shader 实际用的值（rough = 1 - smooth）。
                var metallic = material.HasProperty("_Metallic") ? material.GetFloat("_Metallic") : -1f;
                var smoothness = material.HasProperty("_Smoothness") ? material.GetFloat("_Smoothness") : -1f;
                sb.AppendLine(
                    $"  {owner}: 线性=({linear.r:F4}, {linear.g:F4}, {linear.b:F4}) → 反推 #FF{Rgb(r, g, b)}" +
                    $"  metal={metallic:F2} rough={1f - smoothness:F2}" +
                    $"  cast={renderer.shadowCastingMode} recv={renderer.receiveShadows}");
            }

            sb.AppendLine($"  共 {seen.Count} 个唯一材质");

            // ---- 光照输入：高光过亮时先确认这几项与 three 侧一致 ----
            sb.AppendLine("===== 光照输入 =====");
            foreach (var light in HaoTSObjectQuery.FindAll<Light>())
            {
                var owner = light.transform.parent != null ? light.transform.parent.name : light.name;
                sb.AppendLine(
                    $"  {owner}/{light.name}: type={light.type} color={ColorUtility.ToHtmlStringRGB(light.color)}" +
                    $" intensity={light.intensity:F4} shadows={light.shadows} strength={light.shadowStrength:F2}" +
                    $" dir={light.transform.forward}");
            }

            var ambient = Shader.GetGlobalVector("_HaoTSAmbient");
            sb.AppendLine(
                $"  环境光: mode={RenderSettings.ambientMode} _HaoTSAmbient=({ambient.x:F4}, {ambient.y:F4}, {ambient.z:F4})" +
                $" exposure={Shader.GetGlobalFloat("_HaoTSExposure"):F2}");

            var pipeline = GraphicsSettings.currentRenderPipeline as UniversalRenderPipelineAsset;
            if (pipeline != null)
            {
                sb.AppendLine(
                    $"  管线: {pipeline.name} cascade={pipeline.shadowCascadeCount} distance={pipeline.shadowDistance}" +
                    $" mainShadow={pipeline.supportsMainLightShadows} soft={pipeline.supportsSoftShadows}" +
                    $" renderer={pipeline.scriptableRenderer?.GetType().Name}");
            }
            else
            {
                sb.AppendLine("  管线: 非 URP");
            }

            var camera = Camera.main;
            if (camera != null)
            {
                sb.AppendLine($"  相机: near={camera.nearClipPlane} far={camera.farClipPlane} fov={camera.fieldOfView}");
            }

            Debug.Log(sb.ToString());
        }

        private static string Rgb(int r, int g, int b)
        {
            return $"{Mathf.Clamp(r, 0, 255):X2}{Mathf.Clamp(g, 0, 255):X2}{Mathf.Clamp(b, 0, 255):X2}";
        }

        private static int _debugMode;

        private static bool _autoRunning;
        private static int _autoMode;
        private static int _pendingMode;
        private static double _autoNextTime;

        /// <summary>一键采集四张调试图（基色/漫反射/环境光/主光），约 3 秒完成</summary>
        [MenuItem("HaoTSGame/诊断/自动采集调试图")]
        public static void AutoCaptureDebugViews()
        {
            if (!Application.isPlaying)
            {
                Debug.LogWarning("[HaoTS] 请先进入 Play 模式再采集");
                return;
            }

            _autoRunning = true;
            _autoMode = 1;
            HaoTSBridge.SetDebugMode(1);
            _autoNextTime = EditorApplication.timeSinceStartup + 0.6;
            EditorApplication.update += AutoCaptureStep;
            Debug.Log("[HaoTS] 开始自动采集调试图（约 3 秒，请勿切走窗口）");
        }

        private static void AutoCaptureStep()
        {
            if (!_autoRunning)
            {
                EditorApplication.update -= AutoCaptureStep;
                return;
            }

            if (EditorApplication.timeSinceStartup < _autoNextTime) return;

            // 延后应用下一模式（让上一张截图先落地）
            if (_pendingMode > 0)
            {
                HaoTSBridge.SetDebugMode(_pendingMode);
                _pendingMode = 0;
                _autoNextTime = EditorApplication.timeSinceStartup + 0.5;
                return;
            }

            if (!Application.isPlaying)
            {
                _autoRunning = false;
                EditorApplication.update -= AutoCaptureStep;
                HaoTSBridge.SetDebugMode(0);
                return;
            }

            var path = $"/tmp/haots-unity-capture-{_autoMode}.png";
            ScreenCapture.CaptureScreenshot(path);
            Debug.Log($"[HaoTS] 已导出 {path}（模式 {_autoMode}）");

            _autoMode++;
            if (_autoMode > 6)
            {
                HaoTSBridge.SetDebugMode(0);
                _autoRunning = false;
                EditorApplication.update -= AutoCaptureStep;
                Debug.Log("[HaoTS] 采集完成，已恢复正常渲染");
                return;
            }

            // 关键：CaptureScreenshot 抓的是"下一帧"，如果立刻切模式会抓到新模式。
            // 这里延后 0.15 秒再切，保证每张图对应它自己的模式。
            _pendingMode = _autoMode;
            _autoNextTime = EditorApplication.timeSinceStartup + 0.15;
        }

        /// <summary>循环切换调试着色：0 正常 / 1 基色 / 2 漫反射 / 3 环境光 / 4 主光</summary>
        [MenuItem("HaoTSGame/诊断/调试着色模式 +1")]
        public static void NextDebugMode()
        {
            _debugMode = (_debugMode + 1) % 5;
            HaoTSBridge.SetDebugMode(_debugMode);
            Debug.Log($"[HaoTS] 调试模式={_debugMode}（0正常 1基色 2漫反射 3环境光 4主光）");
        }

        /// <summary>把当前 Game 视图导出为 PNG（文件名带调试模式），供与 Web 逐像素对比</summary>
        [MenuItem("HaoTSGame/诊断/截取当前画面")]
        public static void CaptureFrame()
        {
            if (!Application.isPlaying)
            {
                Debug.LogWarning("[HaoTS] 截屏需要先进入 Play 模式");
                return;
            }

            var path = $"/tmp/haots-unity-capture-{_debugMode}.png";
            ScreenCapture.CaptureScreenshot(path);
            Debug.Log($"[HaoTS] 已导出画面: {path}（模式 {_debugMode}，文件可能延迟一帧写入）");
        }

        [MenuItem("HaoTSGame/诊断/双端一致性诊断")]
        public static void Run()
        {
            Debug.Log(BuildReport());
        }

        /// <summary>生成诊断文本（供菜单与自检脚本复用）</summary>
        public static string BuildReport()
        {
            var sb = new StringBuilder();
            sb.AppendLine("[HaoTS 诊断] ===== 双端一致性报告 =====");
            sb.AppendLine(
                $"  渲染: 色彩空间={PlayerSettings.colorSpace} 管线={(GraphicsSettings.defaultRenderPipeline != null ? GraphicsSettings.defaultRenderPipeline.name : "内置管线")}");

            // ---- 相机 ----
            var cameras = HaoTSObjectQuery.FindAll<Camera>();
            if (cameras.Length == 0)
            {
                sb.AppendLine("  相机: 未找到（请先进入 Play 模式，相机由游戏运行时创建）");
            }
            else
            {
                foreach (var camera in cameras)
                {
                    var t = camera.transform;
                    sb.AppendLine(
                        $"  相机 {camera.name}: pos={Fmt(t.position)} forward={Fmt(t.forward)} right={Fmt(t.right)} up={Fmt(t.up)} " +
                        $"fov={camera.fieldOfView:F1} aspect={camera.aspect:F3} ortho={camera.orthographic} clear={camera.clearFlags}");
                }
            }

            // ---- 灯光 ----
            var lights = HaoTSObjectQuery.FindAll<Light>();
            var directionalCount = 0;
            foreach (var light in lights)
            {
                if (light.type != LightType.Directional) continue;
                directionalCount++;
                sb.AppendLine(
                    $"  平行光 {light.name}: forward={Fmt(light.transform.forward)} intensity={light.intensity:F3} " +
                    $"color={Fmt(light.color)} shadows={light.shadows}");
            }
            if (directionalCount == 0) sb.AppendLine("  平行光: 无");

            // ---- 环境光 ----
            var probe = RenderSettings.ambientProbe;
            sb.AppendLine(
                $"  环境: mode={RenderSettings.ambientMode} ambientLight={Fmt(RenderSettings.ambientLight)} " +
                $"skybox={(RenderSettings.skybox != null ? RenderSettings.skybox.name : "null")}");
            // SphericalHarmonicsL2 用索引器访问：[通道(0=R,1=G,2=B), 系数]
            sb.AppendLine(
                $"  SH常数: R0={probe[0, 0]:F4} G0={probe[1, 0]:F4} B0={probe[2, 0]:F4} " +
                $"R1={probe[0, 1]:F4} G1={probe[1, 1]:F4} B1={probe[2, 1]:F4}");

            // ---- 指针 ----
            var mouse = Input.mousePosition;
            sb.AppendLine(
                $"  指针: mouse=({mouse.x:F1}, {mouse.y:F1}) 翻转后Y={(Screen.height - mouse.y):F1} " +
                $"screen={Screen.width}x{Screen.height} dpi={Screen.dpi:F0}");

            // ---- 圆锥绕序自检（用 Unity 内置立方体作为「正面绕序」基准）----
            var cube = GameObject.CreatePrimitive(PrimitiveType.Cube);
            var cubeMesh = cube.GetComponent<MeshFilter>().sharedMesh;
            var cubeOutward = WindingAgreesWithNormal(cubeMesh);
            UnityEngine.Object.DestroyImmediate(cube);

            var coneMesh = ConeMeshProvider.Get();
            var coneOutward = WindingAgreesWithNormal(coneMesh);
            sb.AppendLine(
                $"  圆锥: 三角数={coneMesh.triangles.Length / 3} 绕序与法线一致={coneOutward} " +
                $"（Unity 基准立方体={cubeOutward}，两者相同即为正确）");

            // ---- 场景规模（验证同种子生成同一张图）----
            var all = HaoTSObjectQuery.FindAll<GameObject>();
            var haotsObjects = 0;
            foreach (var go in all)
            {
                if (go.name.StartsWith("Haots_", System.StringComparison.Ordinal)) haotsObjects++;
            }
            sb.AppendLine($"  场景: Haots_ 对象 {haotsObjects} 个");

            return sb.ToString();
        }

        /// <summary>
        /// 用第一个三角面判断「绕序方向」与「顶点法线方向」是否一致。
        /// 以 Unity 内置立方体的结果作为基准：两者相同说明绕序符合 Unity 的正面约定。
        /// </summary>
        private static bool WindingAgreesWithNormal(Mesh mesh)
        {
            if (mesh == null || mesh.triangles.Length < 3) return false;

            var triangles = mesh.triangles;
            var vertices = mesh.vertices;
            var normals = mesh.normals;

            var a = vertices[triangles[0]];
            var b = vertices[triangles[1]];
            var c = vertices[triangles[2]];
            var faceNormal = Vector3.Cross(b - a, c - a);

            return Vector3.Dot(faceNormal, normals[triangles[0]]) > 0f;
        }

        private static string Fmt(Vector3 v)
        {
            return $"({v.x:F2}, {v.y:F2}, {v.z:F2})";
        }

        private static string Fmt(Color c)
        {
            return $"({c.r:F3}, {c.g:F3}, {c.b:F3})";
        }
    }
}
