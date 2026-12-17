using System;
using UnityEditor;
using UnityEngine;

namespace HaoTS.Editor
{
    /// <summary>
    /// 图集纹理的导入规则。
    ///
    /// UI 图集必须关掉 mipmap：缩小时会采样到相邻碎图，出现串色和九宫格边缘发虚；
    /// 同时不做 NPOT 缩放、不压缩，保证按钮/图标在原生尺寸下清晰。
    ///
    /// 图集使用完整的图集导入规则。资源管线导出的独立 PNG 保留原始宽高，
    /// 避免 UGUI Image 按被拉伸后的纹理比例布局。
    /// </summary>
    internal sealed class HaoTSAtlasTexturePostprocessor : AssetPostprocessor
    {
        private const string ResourceFolder = "Assets/HaoTS/Resources/haots";
        internal const string AtlasFolder = ResourceFolder + "/atlas";

        private void OnPreprocessTexture()
        {
            var path = assetPath.Replace('\\', '/');
            var importer = (TextureImporter)assetImporter;
            if (path.StartsWith(AtlasFolder + "/", StringComparison.Ordinal))
            {
                Apply(importer);
            }
            else if (path.StartsWith(ResourceFolder + "/", StringComparison.Ordinal) &&
                     path.EndsWith(".png", StringComparison.OrdinalIgnoreCase) &&
                     importer.textureShape == TextureImporterShape.Texture2D)
            {
                importer.npotScale = TextureImporterNPOTScale.None;
            }
        }

        internal static void Apply(TextureImporter importer)
        {
            importer.textureType = TextureImporterType.Default;
            importer.textureShape = TextureImporterShape.Texture2D;
            // 关键：图集不需要 mipmap
            importer.mipmapEnabled = false;
            importer.alphaIsTransparency = true;
            importer.npotScale = TextureImporterNPOTScale.None;
            importer.wrapMode = TextureWrapMode.Clamp;
            importer.filterMode = FilterMode.Bilinear;
            // UI 图集不做压缩，避免色块与 alpha 边缘失真（代价是显存，2048² RGBA 约 16MB）
            importer.textureCompression = TextureImporterCompression.Uncompressed;
            importer.maxTextureSize = 2048;
        }

        /// <summary>
        /// 已经导入过的图集不会重走 OnPreprocessTexture，
        /// 首次升级到这个版本时在启动后补一次强制重导。
        /// </summary>
        [InitializeOnLoadMethod]
        private static void ReimportLegacyAtlases()
        {
            EditorApplication.delayCall += () =>
            {
                if (EditorApplication.isPlayingOrWillChangePlaymode) return;
                foreach (var path in FindAtlasTextures())
                {
                    if (AssetImporter.GetAtPath(path) is TextureImporter importer && importer.mipmapEnabled)
                    {
                        AssetDatabase.ImportAsset(path, ImportAssetOptions.ForceUpdate);
                    }
                }
            };
        }

        [MenuItem("HaoTSGame/资产/重导图集纹理（关闭 Mipmap）")]
        private static void ReimportAll()
        {
            var paths = FindAtlasTextures();
            if (paths.Length == 0)
            {
                Debug.Log($"[HaoTS] {AtlasFolder} 下还没有图集纹理，先跑 npm run assets");
                return;
            }

            foreach (var path in paths)
            {
                if (AssetImporter.GetAtPath(path) is TextureImporter importer) Apply(importer);
                AssetDatabase.ImportAsset(path, ImportAssetOptions.ForceUpdate);
            }
            Debug.Log($"[HaoTS] 已重导 {paths.Length} 张图集纹理（关闭 Mipmap、不压缩）");
        }

        private static string[] FindAtlasTextures()
        {
            if (!AssetDatabase.IsValidFolder(AtlasFolder)) return Array.Empty<string>();
            var guids = AssetDatabase.FindAssets("t:Texture2D", new[] { AtlasFolder });
            var paths = new string[guids.Length];
            for (var i = 0; i < guids.Length; i++)
            {
                paths[i] = AssetDatabase.GUIDToAssetPath(guids[i]);
            }
            return paths;
        }
    }
}
