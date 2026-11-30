using System.Collections.Generic;
using System.IO;
using System.Text;
using Unity.Jobs.LowLevel.Unsafe;
using UnityEditor;
using UnityEngine;

namespace HaoTS.Editor
{
    /// <summary>
    /// 把 glTF/GLB **导入成真正的 Unity Prefab**（构建期，Unity batchmode 调用）。
    ///
    /// 为什么需要它：`tools/gltf-to-unity-model.mjs` 的 OBJ 路线只能覆盖静态网格；
    /// 一旦需要 PBR 材质、骨骼动画、多 UV，就必须让 Unity 自己解析 glTF —— 也就是 glTFast。
    ///
    /// 依赖：`com.unity.cloud.gltfast`（菜单 `HaoTSGame/资产/安装 glTFast` 可一键装）。
    /// 本文件**不引用** glTFast 的类型：它只依赖「glTF 被 Unity 导入后主资产是 GameObject」这一事实，
    /// 所以没装包时也能编译，只是运行时如实报错「先装 glTFast」。
    ///
    /// 流程：
    ///   1. Node 侧把 `assets/models/*.gltf|*.glb` 复制到 `Assets/HaoTS/ModelSources/`
    ///   2. glTFast 的 ScriptedImporter 把源文件导入成 GameObject
    ///   3. 这里另存为 `Assets/HaoTS/Resources/haots/models/&lt;名字&gt;.prefab`
    ///   4. `Resources.Load&lt;GameObject&gt;("haots/models/&lt;名字&gt;")` 即可拿到（与 OBJ 路线同一个入口）
    ///
    /// 批处理入口：
    ///   Unity -batchmode -projectPath &lt;工程&gt; -executeMethod HaoTS.Editor.HaoTSGltfImport.ImportBatch
    /// </summary>
    public static class HaoTSGltfImport
    {
        private const string SourceDir = "Assets/HaoTS/ModelSources";
        private const string OutputDir = "Assets/HaoTS/Resources/haots/models";

        [MenuItem("HaoTSGame/资产/导入 glTF 为 Prefab")]
        private static void RunFromMenu()
        {
            var ok = ImportAll(out var report);
            if (ok) Debug.Log(report);
            else Debug.LogError(report);

            EditorUtility.DisplayDialog("导入 glTF", ok ? "已完成，详见 Console。" : "有失败项，详见 Console。", "好");
        }

        /// <summary>batchmode 入口：成功退出码 0，失败 1</summary>
        public static void ImportBatch()
        {
            var ok = ImportAll(out var report);
            if (ok) Debug.Log(report);
            else Debug.LogError(report);

            EditorApplication.Exit(ok ? 0 : 1);
        }

        public static bool ImportAll(out string report)
        {
            var sb = new StringBuilder();
            sb.AppendLine("[HaoTS] 导入 glTF 为 Prefab");

            if (!Directory.Exists(SourceDir))
            {
                sb.AppendLine($"  ⚠️ 没有源目录 {SourceDir}（先跑 npm run build:unity）");
                report = sb.ToString();
                return true;
            }

            var files = new List<string>();
            foreach (var pattern in new[] { "*.glb", "*.gltf" })
            {
                files.AddRange(Directory.GetFiles(SourceDir, pattern, SearchOption.AllDirectories));
            }

            if (files.Count == 0)
            {
                sb.AppendLine("  ⚠️ 源目录里没有 .glb/.gltf（assets/models 为空？）");
                report = sb.ToString();
                return true;
            }

            Directory.CreateDirectory(OutputDir);
            var ok = true;

            // batchmode 下 Unity 把 job 系统压成单线程执行，glTFast 6.x 的蒙皮权重归一化
            // （SortAndNormalizeBoneWeightsJob）会因此抛出
            // 「You must call JobHandle.Complete() ... before you can read」而整个导入失败 ——
            // .gltf（无蒙皮）没事，.glb 带骨骼必挂。关掉 job 调试检查即可让它在主线程跑完。
            if (Application.isBatchMode)
            {
                JobsUtility.JobDebuggerEnabled = false;
            }

            // 源文件是从 Node 侧刚复制进来的，AssetDatabase 还不知道它们存在。
            // 不先 Refresh 的话，ImportAsset 对「未登记的新文件」不生效 —— 表现就是
            // 「.glb 明明在 Assets 下，LoadAssetAtPath 却是 null」（.gltf 因为是旧文件才没暴露）。
            AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport);

            foreach (var file in files)
            {
                var assetPath = file.Replace('\\', '/');
                var name = Path.GetFileNameWithoutExtension(assetPath);

                // 先把源文件导入完成（glTFast 的 ScriptedImporter 在这一步跑）
                AssetDatabase.ImportAsset(assetPath, ImportAssetOptions.ForceSynchronousImport);

                var source = AssetDatabase.LoadAssetAtPath<GameObject>(assetPath);

                // 再兜一次：某些情况下 ScriptedImporter 需要第二次触发才落地
                if (source == null)
                {
                    AssetDatabase.ImportAsset(
                        assetPath,
                        ImportAssetOptions.ForceUpdate | ImportAssetOptions.ForceSynchronousImport);
                    source = AssetDatabase.LoadAssetAtPath<GameObject>(assetPath);
                }

                if (source == null)
                {
                    ok = false;
                    sb.AppendLine(
                        $"  ❌ {name}：Unity 没有把它导入成 GameObject —— " +
                        "多半是没装 glTFast（HaoTSGame/资产/安装 glTFast）");
                    continue;
                }

                var target = $"{OutputDir}/{name}.prefab";
                var instance = Object.Instantiate(source);

                try
                {
                    PrefabUtility.SaveAsPrefabAsset(instance, target, out var saved);
                    if (!saved)
                    {
                        ok = false;
                        sb.AppendLine($"  ❌ {name}：保存 Prefab 失败（{target}）");
                        continue;
                    }
                }
                catch (System.Exception e)
                {
                    ok = false;
                    sb.AppendLine($"  ❌ {name}：{e.GetType().Name} {e.Message}");
                    continue;
                }
                finally
                {
                    Object.DestroyImmediate(instance);
                }

                var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(target);
                sb.AppendLine($"  ✅ {name}.prefab{Describe(prefab, assetPath)}");
            }

            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();

            if (ok) sb.AppendLine("  完成。游戏里继续用 res://models/<名字>.gltf 引用即可");

            report = sb.ToString();
            return ok;
        }

        /// <summary>
        /// 描述一个模型的能力：静态顶点 / 蒙皮网格 / 骨骼 / 动画片段。
        ///
        /// 为什么要分开统计：**蒙皮模型没有 MeshFilter**（用 SkinnedMeshRenderer），
        /// 只数 MeshFilter 会显示「0 顶点」，看起来像导入失败，实际是导入成功但没显示出来。
        /// 动画片段则存在源模型资产里（glTFast 把 clip 作为子资产），Prefab 引用它们。
        /// </summary>
        private static string Describe(GameObject model, string sourcePath)
        {
            if (model == null) return "（空）";

            var staticVertices = 0;
            foreach (var filter in model.GetComponentsInChildren<MeshFilter>())
            {
                if (filter.sharedMesh != null) staticVertices += filter.sharedMesh.vertexCount;
            }

            var skinned = model.GetComponentsInChildren<SkinnedMeshRenderer>();
            var skinnedVertices = 0;
            var bones = 0;
            foreach (var renderer in skinned)
            {
                if (renderer == null) continue;
                if (renderer.sharedMesh != null) skinnedVertices += renderer.sharedMesh.vertexCount;
                if (renderer.bones != null) bones = Mathf.Max(bones, renderer.bones.Length);
            }

            var animator = model.GetComponentInChildren<Animator>();
            var clips = 0;
            foreach (var asset in AssetDatabase.LoadAllAssetsAtPath(sourcePath))
            {
                if (asset is AnimationClip) clips++;
            }

            var parts = new List<string>();
            if (staticVertices > 0) parts.Add($"{staticVertices} 顶点");
            if (skinned.Length > 0) parts.Add($"蒙皮网格 {skinned.Length} 个 / {skinnedVertices} 顶点 / {bones} 骨骼");
            if (animator != null) parts.Add("有 Animator");
            if (clips > 0) parts.Add($"动画片段 {clips} 条");
            if (parts.Count == 0) parts.Add("没有网格");

            return "（" + string.Join("，", parts) + "）";
        }
    }
}
