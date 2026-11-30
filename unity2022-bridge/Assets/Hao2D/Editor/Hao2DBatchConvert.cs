using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// 构建期批量转换：把资产管线同步进 <c>Assets/HaoTS/Resources/haots/hao2d/</c> 的
    /// Hao2D「导出运行时」数据（<c>*_ske.json</c> + <c>*_atlas.json</c> + 图集页 png）
    /// 转成 .hao2d；转换成功后删除这些中间 JSON —— Resources 里只留 .hao2d + png
    /// （+ 导入器自动生成的并列材质）。
    ///
    /// 为什么删：数据唯一真源是游戏仓库的 assets/hao2d/，Resources 里全是可重建产物；
    /// 不删的话 *_ske.json / *_atlas.json 会作为 TextAsset 打进包里白白增加体积。
    /// 手动入口「Assets/Hao2D/Convert to .hao2d」不删 JSON，只有本构建管线删。
    ///
    /// 复用 Hao2DConverterMenu 的转换链（RuntimeSkeConverter：直填转换、嵌套子骨架递归、
    /// 并列材质自动生成、同目录覆盖写保 GUID）—— 通过 Selection 指向目标 JSON 调它的公开入口，
    /// 不动它的任何内部实现，避免随 unitypackage 更新漂移。
    ///
    /// 用法：
    ///   菜单 HaoTSGame/资产/Hao2D 转换运行时数据
    ///   batchmode: -executeMethod Hao2D.Editor.Hao2DBatchConvert.ImportBatch
    ///   （node 侧封装见 tools/hao2d-convert.mjs）
    /// </summary>
    public static class Hao2DBatchConvert
    {
        /// <summary>资产管线固定的同步目录（与 tools/asset-pipeline/pipeline.mjs 保持一致）</summary>
        private const string RootDir = "Assets/HaoTS/Resources/haots/hao2d";

        [MenuItem("HaoTSGame/资产/Hao2D 转换运行时数据")]
        public static void RunFromMenu()
        {
            var ok = RunAll(out var report);
            if (ok) Debug.Log(report);
            else Debug.LogError(report);
        }

        /// <summary>batchmode 入口：成功退出码 0，失败 1（EditorApplication.Exit 决定）</summary>
        public static void ImportBatch()
        {
            var ok = RunAll(out var report);
            if (ok) Debug.Log(report);
            else Debug.LogError(report);
            EditorApplication.Exit(ok ? 0 : 1);
        }

        public static bool RunAll(out string report)
        {
            var sb = new System.Text.StringBuilder();
            sb.AppendLine("[Hao2D] 运行时数据 → .hao2d");

            if (!Directory.Exists(RootDir))
            {
                sb.AppendLine($"  ⚠️ 没有源目录 {RootDir}（assets/hao2d/ 为空？先跑 npm run assets）");
                report = sb.ToString();
                return true;
            }

            // 刚从 Node 侧复制进来的文件，AssetDatabase 还不认识：先 Refresh 登记一遍，
            // 否则 LoadAssetAtPath / DeleteAsset 对未登记文件不生效（与 HaoTSGltfImport 同一个坑）
            AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport);

            var skeFiles = Directory.GetFiles(RootDir, "*_ske.json", SearchOption.AllDirectories);
            if (skeFiles.Length == 0)
            {
                sb.AppendLine("  ⚠️ 没有需要转换的 *_ske.json（Hao2DEditor「导出运行时」后放进 assets/hao2d/）");
                report = sb.ToString();
                return true;
            }

            // 图集页 png 改成「无 mipmap / 不压缩 / Clamp / 不缩放」：默认导入（压缩 + mipmap +
            // max 2048）会把 4096 图集静默缩半、边缘发糊，2D 骨骼动画要的是原样采样。
            // 幂等：已是目标设置就跳过 reimport。
            foreach (var png in Directory.GetFiles(RootDir, "*.png", SearchOption.AllDirectories))
            {
                ApplyTextureImport(png.Replace('\\', '/'), sb);
            }

            var ok = true;
            foreach (var ske in skeFiles)
            {
                var assetPath = ske.Replace('\\', '/');
                // <骨架名>_ske.json → <骨架名>.hao2d（同目录，与手动转换同名规则一致）
                var target = assetPath.Substring(0, assetPath.Length - "_ske.json".Length) + ".hao2d";

                var ta = AssetDatabase.LoadAssetAtPath<TextAsset>(assetPath);
                if (ta == null)
                {
                    ok = false;
                    sb.AppendLine($"  ❌ {Path.GetFileName(assetPath)}：未被导入为 TextAsset，无法转换");
                    continue;
                }

                // RuntimeSke 分支是直填转换，不看帧率参数（不采样烘焙），传 60 与菜单默认一致
                Selection.activeObject = ta;
                Hao2DConverterMenu.ConvertSelected(60f);

                if (File.Exists(target))
                {
                    sb.AppendLine($"  ✅ {Path.GetFileName(target)}");
                }
                else
                {
                    ok = false;
                    sb.AppendLine($"  ❌ {Path.GetFileName(target)}：转换后没有生成（详见上方 [Hao2D] 警告）");
                }
            }

            // 转换完删掉中间 JSON（含 .meta）：只剩 .hao2d + 图集页 png
            var removed = 0;
            foreach (var json in Directory.GetFiles(RootDir, "*.json", SearchOption.AllDirectories))
            {
                // 防御：只删管线同步进来的两类，别把以后可能出现的其它 json 误删
                var fileName = Path.GetFileName(json);
                if (!fileName.EndsWith("_ske.json") && !fileName.EndsWith("_atlas.json")) continue;
                if (AssetDatabase.DeleteAsset(json.Replace('\\', '/'))) removed++;
            }

            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();
            sb.AppendLine($"  已删除中间 JSON {removed} 个（真源在 assets/hao2d/，重新同步即可恢复）");
            if (ok) sb.AppendLine("  完成。游戏里用 res://hao2d/<项目名>/<骨架名> 引用即可");

            report = sb.ToString();
            return ok;
        }

        /// <summary>图集纹理的幂等导入设置：无 mipmap、不压缩、Clamp + Bilinear、不缩放、保留透明</summary>
        private static void ApplyTextureImport(string assetPath, System.Text.StringBuilder sb)
        {
            var importer = AssetImporter.GetAtPath(assetPath) as TextureImporter;
            if (importer == null) return;

            var dirty = false;
            if (importer.mipmapEnabled) { importer.mipmapEnabled = false; dirty = true; }
            if (importer.wrapMode != TextureWrapMode.Clamp) { importer.wrapMode = TextureWrapMode.Clamp; dirty = true; }
            if (importer.filterMode != FilterMode.Bilinear) { importer.filterMode = FilterMode.Bilinear; dirty = true; }
            if (importer.textureCompression != TextureImporterCompression.Uncompressed) { importer.textureCompression = TextureImporterCompression.Uncompressed; dirty = true; }
            if (!importer.alphaIsTransparency) { importer.alphaIsTransparency = true; dirty = true; }
            if (importer.npotScale != TextureImporterNPOTScale.None) { importer.npotScale = TextureImporterNPOTScale.None; dirty = true; }
            // 默认单平台上限 2048：更大的图集页会被静默缩小
            if (importer.maxTextureSize < 4096) { importer.maxTextureSize = 4096; dirty = true; }

            if (!dirty) return;
            importer.SaveAndReimport();
            sb.AppendLine($"  ↻ 重导纹理 {Path.GetFileName(assetPath)}（无 mipmap / 不压缩 / Clamp）");
        }
    }
}
