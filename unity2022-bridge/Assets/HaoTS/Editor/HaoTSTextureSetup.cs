using System.IO;
using UnityEditor;
using UnityEngine;

namespace HaoTS.Editor
{
    /// <summary>
    /// 贴图导入设置：按文件名后缀判定用途，批量修正 TextureImporter。
    ///
    /// 为什么必须做：法线贴图如果不是 `TextureImporterType.NormalMap`，Unity 不会做
    /// DXT5nm 之类的平台编码，`UnpackNormalScale` 解出来的法线是错的（表现为整片发紫/发黑）；
    /// ORM / AO / 粗糙度这类数据贴图如果开了 sRGB，会被多解一次 gamma，数值直接偏掉。
    ///
    /// 约定（与 `assets/textures/` 同名同步）：
    ///   xxx_n.png / xxx_normal.png   → Normal map
    ///   xxx_orm.png / xxx_ao.png     → 线性数据贴图（R/G/B 数据，不做 sRGB 解码）
    ///   *_rough* / *_metal* / *_mask* → 同上
    ///   其余                          → 普通 sRGB 贴图
    ///
    /// 菜单：HaoTSGame/资产/配置贴图导入设置
    /// 批处理：-executeMethod HaoTS.Editor.HaoTSTextureSetup.FixBatch
    /// </summary>
    public static class HaoTSTextureSetup
    {
        private const string TextureRoot = "Assets/HaoTS/Resources/haots/textures";

        [MenuItem("HaoTSGame/资产/配置贴图导入设置")]
        public static void FixBatch()
        {
            if (!AssetDatabase.IsValidFolder(TextureRoot))
            {
                Debug.LogWarning($"[HaoTS] 没有贴图目录：{TextureRoot}（先执行 npm run assets）");
                return;
            }

            var guids = AssetDatabase.FindAssets("t:Texture2D", new[] { TextureRoot });
            var changed = 0;
            foreach (var guid in guids)
            {
                var path = AssetDatabase.GUIDToAssetPath(guid);
                if (Apply(path)) changed++;
            }

            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();
            Debug.Log($"[HaoTS] 贴图导入设置已检查 {guids.Length} 张，修正 {changed} 张");
        }

        /// <summary>返回是否真的改了（避免对没变化的贴图触发重新导入）</summary>
        private static bool Apply(string path)
        {
            var importer = AssetImporter.GetAtPath(path) as TextureImporter;
            if (importer == null) return false;

            var file = Path.GetFileNameWithoutExtension(path).ToLowerInvariant();
            var isNormal = file.EndsWith("_n") || file.EndsWith("_normal") || file.EndsWith("_norm");
            var isData = file.EndsWith("_orm") || file.EndsWith("_ao") || file.Contains("_rough") ||
                         file.Contains("_metal") || file.Contains("_mask");

            var textureType = isNormal ? TextureImporterType.NormalMap : TextureImporterType.Default;
            // 数据贴图（法线 / ORM）不能开 sRGB，否则会被多解一次 gamma
            var srgb = !isNormal && !isData;

            if (importer.textureType == textureType && importer.sRGBTexture == srgb) return false;

            importer.textureType = textureType;
            importer.sRGBTexture = srgb;
            // 不显式设 normalMapFilter：它在 TextureImporterSettings 上（不在 TextureImporter 上），
            // 而 Normal map 的默认过滤就是 Standard，写它没有任何收益。
            importer.SaveAndReimport();

            Debug.Log($"[HaoTS] 贴图导入设置: {Path.GetFileName(path)} → {(isNormal ? "NormalMap" : "Default")}, sRGB={srgb}");
            return true;
        }
    }
}
