using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEngine;

namespace HaoTS.Editor
{
    /// <summary>
    /// 模型链路自检：确认 `npm run build:unity` 转出来的 OBJ 真的能被 Unity 导入并 `Resources.Load` 到。
    ///
    /// 背景：Unity 端不运行时解析 glTF，模型必须先在工程里成为「可 Resources.Load 的对象」。
    /// 构建脚本 `tools/gltf-to-unity-model.mjs` 把 `assets/models/*.gltf` 转成
    /// `Assets/HaoTS/Resources/haots/models/*.obj`（Unity 内置导入器支持），
    /// 于是 `res://models/x.gltf` 在两端语义一致（Web 走 GLTFLoader，Unity 走这个 OBJ）。
    ///
    /// 菜单：HaoTSGame/资产/检查模型导入
    /// </summary>
    public static class HaoTSModelCheck
    {
        private const string ModelDir = "Assets/HaoTS/Resources/haots/models";

        /// <summary>batchmode 入口：模型链路自检（成功 0 / 失败 1）</summary>
        public static void CheckBatch()
        {
            var ok = Check(out var report);
            if (ok) Debug.Log(report);
            else Debug.LogError(report);
            EditorApplication.Exit(ok ? 0 : 1);
        }

        [MenuItem("HaoTSGame/资产/检查模型导入")]
        private static void Run()
        {
            var ok = Check(out var report);
            if (ok) Debug.Log(report);
            else Debug.LogWarning(report);

            EditorUtility.DisplayDialog("模型导入检查", ok ? "全部通过，详见 Console。" : "有缺失，详见 Console。", "好");
        }

        /// <summary>返回 true 表示所有 OBJ 都能 Load 到</summary>
        public static bool Check(out string report)
        {
            var sb = new System.Text.StringBuilder();
            sb.AppendLine("[HaoTS 模型导入检查]");

            if (!Directory.Exists(ModelDir))
            {
                sb.AppendLine($"  ⚠️ 目录不存在：{ModelDir}（先跑 npm run build:unity）");
                report = sb.ToString();
                return false;
            }

            // 四种产物都查：glb/gltf（单份模式）、prefab、obj（回退）；同一个名字只查一次
            var files = new List<string>();
            var seen = new HashSet<string>();

            foreach (var pattern in new[] { "*.glb", "*.gltf", "*.prefab", "*.obj" })
            {
                foreach (var file in Directory.GetFiles(ModelDir, pattern))
                {
                    var key = Path.GetFileNameWithoutExtension(file);
                    if (seen.Add(key)) files.Add(file);
                }
            }

            if (files.Count == 0)
            {
                sb.AppendLine("  ⚠️ 没有模型（assets/models 下没有 glTF，或构建时加了 --skip-models）");
                report = sb.ToString();
                return true;
            }

            var allOk = true;

            // 新复制进来的模型可能还没被导入（编辑器开着时刷新是异步的）：
            // 不先同步 Refresh，检查结果就取决于点菜单的时机 —— 老模型能过、刚放进来的不行。
            AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport);

            foreach (var file in files)
            {
                var name = Path.GetFileNameWithoutExtension(file);
                var assetPath = file.Replace('\\', '/');
                var asset = Resources.Load<GameObject>("haots/models/" + name);

                // 兜底：还拿不到就强制重导一次
                if (asset == null)
                {
                    AssetDatabase.ImportAsset(
                        assetPath,
                        ImportAssetOptions.ForceUpdate | ImportAssetOptions.ForceSynchronousImport);
                    asset = Resources.Load<GameObject>("haots/models/" + name);
                }

                if (asset == null)
                {
                    allOk = false;
                    sb.AppendLine(
                        $"  ❌ {name}{Path.GetExtension(file)} 已存在，但 Resources.Load 拿不到。" +
                        " 说明导入本身失败了，看 Console 里 glTFast 的报错");
                    continue;
                }

                var filter = asset.GetComponentInChildren<MeshFilter>();
                var vertices = filter != null && filter.sharedMesh != null ? filter.sharedMesh.vertexCount : 0;

                var skinned = asset.GetComponentsInChildren<SkinnedMeshRenderer>();
                var skinnedVertices = 0;
                var bones = 0;
                foreach (var item in skinned)
                {
                    if (item == null) continue;
                    if (item.sharedMesh != null) skinnedVertices += item.sharedMesh.vertexCount;
                    if (item.bones != null) bones = Mathf.Max(bones, item.bones.Length);
                }

                // 与 HaoTSAnimation.FindClip 一致：单份模式用模型自身，Prefab 模式退回 src 副本
                var clips = Resources.LoadAll<AnimationClip>($"haots/models/{name}");
                if (clips.Length == 0) clips = Resources.LoadAll<AnimationClip>($"haots/models/src/{name}");
                var animator = asset.GetComponentInChildren<Animator>();
                var renderer = asset.GetComponentInChildren<Renderer>();
                var material = renderer != null && renderer.sharedMaterial != null ? renderer.sharedMaterial.shader.name : "无材质";

                var parts = new List<string> { $"{vertices} 静态顶点" };
                if (skinned.Length > 0) parts.Add($"蒙皮 {skinned.Length} 个 / {skinnedVertices} 顶点 / {bones} 骨骼");
                if (animator != null) parts.Add("Animator ✓");
                if (clips.Length > 0) parts.Add($"可加载动画片段 {clips.Length} 条");
                parts.Add($"材质 {material}");

                sb.AppendLine($"  ✅ {name}（{Path.GetExtension(file)}）→ Resources.Load 成功（{string.Join("，", parts)}）");
            }

            report = sb.ToString();
            return allOk;
        }
    }
}
