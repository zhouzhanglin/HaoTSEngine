using System;
using System.IO;
using System.Linq;
using System.Reflection;
using UnityEditor;
using UnityEngine;

namespace HaoTS.Editor
{
    /// <summary>
    /// 生成 Puerts 静态绑定（wrap）。
    ///
    /// 为什么不直接 `using Puerts.Editor.Generator;`：
    /// 那会让本文件在**没装 Puerts** 时编译失败（框架包解压后还没跑 install 的状态）。
    /// 这里用反射调用，找不到生成器就给出明确的手动指引。
    ///
    /// 产物落在 Assets/HaoTS/Generated（`HaoTSPuertsConfig` 的 [CodeOutputDirectory]）：`*_Wrap.cs` + `RegisterInfo_Gen.cs`。
    /// 生成后 ScriptEnv 启动时会自动注册，驱动层不用改。
    /// </summary>
    public static class HaoTSBindingGen
    {
        private const string GeneratorType = "Puerts.Editor.Generator.StaticWrapperMenu";
        private const string GeneratorMethod = "GenerateStaticWrappersTo";

        [MenuItem("HaoTSGame/移动端/生成 Puerts 静态绑定")]
        private static void GenerateFromMenu()
        {
            var ok = Generate(out var message);
            if (ok)
            {
                Debug.Log(message);
                EditorUtility.DisplayDialog("HaoTS", "静态绑定已生成：Assets/HaoTS/Generated\n（建议把产物入库，避免每次 clone 重新生成）", "好");
            }
            else
            {
                Debug.LogError(message);
                EditorUtility.DisplayDialog("HaoTS", "生成失败，详见 Console。", "好");
            }
        }

        /// <summary>返回 true 表示生成成功（或无需生成）</summary>
        public static bool Generate(out string message)
        {
            var type = AppDomain.CurrentDomain.GetAssemblies()
                .Select(assembly => assembly.GetType(GeneratorType, false))
                .FirstOrDefault(found => found != null);

            if (type == null)
            {
                message =
                    "[HaoTS] 没找到 Puerts 的静态绑定生成器（Puerts 未安装或版本不同）。\n" +
                    "  手动路径：菜单 Tools/PuerTS/Generate C# Static Wrappers（或 Generate il2cpp/Static Wrapper Mode）。";
                return false;
            }

            var method = type.GetMethod(GeneratorMethod, BindingFlags.Public | BindingFlags.Static);
            if (method == null)
            {
                message =
                    $"[HaoTS] {GeneratorType} 里没有 {GeneratorMethod}（Puerts 版本不同）。\n" +
                    "  手动路径：菜单 Tools/PuerTS/Generate C# Static Wrappers。";
                return false;
            }

            // 与 HaoTSPuertsConfig 的 [CodeOutputDirectory] 保持一致：
            // 必须以 Assets 下的绝对路径传入，且尾部带分隔符（Puerts 内部用字符串拼接）
            var outputDir = Path.Combine(Application.dataPath, "HaoTS", "Generated") + Path.DirectorySeparatorChar;
            Directory.CreateDirectory(outputDir);

            try
            {
                method.Invoke(null, new object[] { outputDir });
            }
            catch (Exception e)
            {
                var inner = e is TargetInvocationException tie && tie.InnerException != null ? tie.InnerException : e;
                message = $"[HaoTS] 生成静态绑定失败：{inner.GetType().Name} {inner.Message}";
                return false;
            }

            AssetDatabase.Refresh();

            var register = Path.Combine(outputDir, "RegisterInfo_Gen.cs");
            if (!File.Exists(register))
            {
                message =
                    "[HaoTS] 生成器已执行，但没有产出 RegisterInfo_Gen.cs。\n" +
                    "  常见原因：HaoTSPuertsConfig 里的 [Binding] 列表为空，或配置类没被编译（看 Console 的 [PuerTS] 日志）。";
                return false;
            }

            var wrappers = Directory.GetFiles(outputDir, "*_Wrap.cs").Length;
            message =
                $"[HaoTS] 静态绑定已生成：{wrappers} 个 wrap + RegisterInfo_Gen.cs（{outputDir}）\n" +
                "  建议入库；出 IL2CPP 包前重新生成一次，确保桥接方法签名是最新的。";
            return true;
        }
    }
}
