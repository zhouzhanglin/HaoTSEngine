using System;
using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEditor.AssetImporters;
using UnityEngine;
using Hao2D;

namespace Hao2D.Editor
{
    /// <summary>
    /// 把 .hao2d 二进制 import 成 Hao2DAsset（ScriptableObject）。
    /// 纹理由 textureNames 从 .hao2d 同目录按名字解析；材质用 Sprites/Default 自动创建为子资产。
    /// </summary>
    [ScriptedImporter(1, "hao2d")]
    public class Hao2DImporter : ScriptedImporter
    {
        public override void OnImportAsset(AssetImportContext ctx)
        {
            Hao2DAsset asset;
            try
            {
                using (var fs = File.OpenRead(ctx.assetPath))
                {
                    asset = Hao2DCodec.Read(fs);
                }
            }
            catch (InvalidDataException e)
            {
                // 格式不做向后兼容：老 .hao2d（版本号对不上）必须重新转换，否则资源会变成空的、
                // 组件上的 asset 引用也会丢，表现就是「什么都不显示」。这里给一句能直接照做的提示。
                throw new InvalidDataException(
                    "[Hao2D] " + Path.GetFileName(ctx.assetPath) + " 读取失败：" + e.Message +
                    "\n该文件是用旧格式导出的。请在 Project 窗口选中它对应的 .json（或 Hao2DEditor 导出的 *_ske.json）" +
                    "重新执行右键菜单 → Hao2D → Convert to .hao2d。", e);
            }
            asset.name = Path.GetFileNameWithoutExtension(ctx.assetPath);

            ResolveTextures(ctx, asset);
            ResolveNestedAssets(ctx, asset);

            ctx.AddObjectToAsset("main", asset);
            ctx.SetMainObject(asset);
        }

        /// <summary>
        /// 嵌套骨架：把同目录下被本骨架引用的 .hao2d 解析成资源，写进 `nestedAssets`。
        ///
        /// 只收**确实被引用**的子骨架（按附件里的 subArmature 名字匹配），避免把所有骨架都拖进来；
        /// 被引用但还没导入的，登记依赖，等它导入后本资源会自动重新导入。
        /// </summary>
        void ResolveNestedAssets(AssetImportContext ctx, Hao2DAsset asset)
        {
            asset.nestedAssets = Array.Empty<Hao2DAsset>();
            var refs = new HashSet<string>(StringComparer.Ordinal);
            if (asset.skins != null && asset.slots != null)
            {
                for (int i = 0; i < asset.skins.Length; ++i)
                {
                    var slots = asset.skins[i].slots;
                    if (slots == null) continue;
                    for (int j = 0; j < slots.Length; ++j)
                    {
                        var atts = slots[j].attachments;
                        if (atts == null) continue;
                        for (int k = 0; k < atts.Length; ++k)
                        {
                            if (atts[k].type != AttachmentType.Armature) continue;
                            if (!string.IsNullOrEmpty(atts[k].subArmature)) refs.Add(atts[k].subArmature);
                        }
                    }
                }
            }
            if (refs.Count == 0) return;

            string dir = Path.GetDirectoryName(ctx.assetPath);
            if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) return;

            var found = new List<Hao2DAsset>();
            string self = asset.armatureName ?? string.Empty;
            foreach (var path in Directory.GetFiles(dir, "*.hao2d"))
            {
                string full = path.Replace('\\', '/');
                if (string.Equals(full, ctx.assetPath.Replace('\\', '/'), StringComparison.OrdinalIgnoreCase)) continue;

                string name;
                using (var fs = File.OpenRead(full))
                {
                    name = Hao2DCodec.ReadArmatureName(fs);
                }
                if (string.IsNullOrEmpty(name) || !refs.Contains(name) || name == self) continue;

                var nested = AssetDatabase.LoadAssetAtPath<Hao2DAsset>(full);
                if (nested == null)
                {
                    ctx.DependsOnArtifact(full);       // 还没导入：登记依赖，导入完成后本资源会重导
                    continue;
                }
                found.Add(nested);
            }
            asset.nestedAssets = found.ToArray();
        }

        void ResolveTextures(AssetImportContext ctx, Hao2DAsset asset)
        {
            string dir = Path.GetDirectoryName(ctx.assetPath);

            if (asset.textureNames == null || asset.textureNames.Length == 0)
            {
                asset.textures = System.Array.Empty<Texture2D>();
                asset.materials = System.Array.Empty<Material>();
                return;
            }

            var texs = new Texture2D[asset.textureNames.Length];
            var mats = new Material[asset.textureNames.Length];
            Shader shader = Hao2DConvertUtil.SpriteShader();

            for (int i = 0; i < asset.textureNames.Length; ++i)
            {
                string raw = asset.textureNames[i] ?? string.Empty;
                string baseName = Path.GetFileNameWithoutExtension(raw);

                Texture2D tex = Hao2DConvertUtil.FindTexture(dir, baseName);
                if (tex == null && !string.IsNullOrEmpty(raw))
                {
                    tex = AssetDatabase.LoadAssetAtPath<Texture2D>(Path.Combine(dir, raw));
                }
                texs[i] = tex;

                // 优先引用「与 .hao2d 并列」的 .mat（它的 shader / 参数由你维护，重新导入不会覆盖）。
                // 找不到才退回旧行为：生成一个 .hao2d 内部的子资产材质（每次导入都会重建）。
                // 注意：导入过程中不允许创建 / 修改外部资产，所以这里只读取。
                string matPath = Hao2DConvertUtil.SiblingMaterialPath(dir, baseName, i);
                var mat = AssetDatabase.LoadAssetAtPath<Material>(matPath);
                if (mat == null && tex != null)
                {
                    mat = new Material(shader);
                    mat.mainTexture = tex;
                    mat.name = tex.name + "_Hao2D";
                    ctx.AddObjectToAsset("mat_" + i, mat);
                }
                mats[i] = mat;
            }

            asset.textures = texs;
            asset.materials = mats;
        }
    }
}
