using System;
using System.IO;
using System.Text;
using UnityEngine;

namespace HaoTS
{
    /// <summary>
    /// 诊断数据落盘。
    ///
    /// 为什么需要：有些验证只能在真机/编辑器里做（例如 PhysX 与 Rapier 的物理对齐），
    /// 结果要能被外部脚本读取。统一写到 `Application.persistentDataPath/HaoTSDiag/`，
    /// 不碰游戏自己的存档（IBoxDB）。
    ///
    /// 菜单：HaoTSGame/诊断/打开诊断目录
    /// </summary>
    public partial class HaoTSBridge
    {
        /// <summary>诊断目录（不存在时由写入方法创建）</summary>
        public static string DiagnosticsDirectory =>
            Path.Combine(Application.persistentDataPath, "HaoTSDiag");

        /// <summary>
        /// 把一段文本写到诊断目录，返回完整路径（失败返回空串）。
        /// JS 侧用它导出物理对齐数据，再由 `npm run physics:compare` 解析。
        /// </summary>
        public string DiagnosticsWriteFile(string name, string content)
        {
            try
            {
                Directory.CreateDirectory(DiagnosticsDirectory);

                // 只取文件名，避免 JS 传入 ../ 之类把文件写到别处
                var safeName = string.IsNullOrEmpty(name) ? "dump.txt" : Path.GetFileName(name);
                var full = Path.Combine(DiagnosticsDirectory, safeName);

                // 不带 BOM：Node 侧 JSON.parse 直接吃
                File.WriteAllText(full, content ?? string.Empty, new UTF8Encoding(false));

                Debug.Log($"[HaoTS] 诊断文件已写入: {full}（{((content ?? string.Empty).Length / 1024f):0.#} KB）");
                return full;
            }
            catch (Exception e)
            {
                Debug.LogError("[HaoTS] 写诊断文件失败: " + e);
                return string.Empty;
            }
        }

        /// <summary>诊断目录路径（供菜单/JS 展示）</summary>
        public string DiagnosticsDirectoryPath() => DiagnosticsDirectory;
    }
}
