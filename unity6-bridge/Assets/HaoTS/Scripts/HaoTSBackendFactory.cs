using System;
using System.Collections.Generic;
using System.Reflection;
using Puerts;
using UnityEngine;

namespace HaoTS
{
    /// <summary>
    /// 反射创建 Puerts 的 V8 后端（本项目唯一后端，没有后端可选）。
    ///
    /// 为什么用反射：Packages/v8 是可选安装（npm run install:puerts），没装时写死类型会让工程编译失败。
    /// 为什么试多个类名：Puerts 各版本命名不完全一致（BackendV8 / V8Backend …），装完会打印真实类名供对照。
    ///
    /// iOS 的 jitless 不在 C# 侧设置：Puerts 原生库在
    /// unity/native_src/Src/JSEngine.cpp 用 #if PLATFORM_IOS 关闭 V8 的 JIT
    /// （jitless = Ignition 解释器执行，运行时不分配可执行内存），这是静态库编译期决定的。
    /// 只要装的是带 Plugins/iOS 的官方 V8 release，iOS 真机自然就是 jitless：
    /// 解释器随包、脚本随包、不动态生成机器码，符合 App Store 对解释型代码的要求。
    /// </summary>
    public static class HaoTSBackendFactory
    {
        private static readonly string[] V8Types =
        {
            "Puerts.BackendV8",
            "Puerts.V8Backend",
        };

        /// <summary>创建 V8 后端；<paramref name="actualName"/> 返回实际用上的后端名</summary>
        public static BackendJs Create(out string actualName)
        {
            // 全平台只用 V8；iOS 的 jitless 由原生库 PLATFORM_IOS 分支保证
            return CreateV8(out actualName);
        }

        /// <summary>该后端是否支持 WebAssembly（仅用于日志；物理固定走 PhysX）</summary>
        public static bool HasWebAssembly(string backendName)
        {
            // Puerts 3.0.3 官方 V8 release 未启用 WebAssembly。
            // Unity 端物理一律 PhysX，游戏代码也不应依赖 WASM。
            return false;
        }

        /// <summary>当前工程里能创建的 V8 后端（供「打包前自检」菜单打印）</summary>
        public static List<string> DescribeAvailable()
        {
            var found = new List<string>();
            foreach (var typeName in V8Types)
            {
                if (FindType(typeName) != null)
                {
                    found.Add($"{typeName} → V8");
                    break;
                }
            }
            return found;
        }

        private static BackendJs CreateV8(out string actualName)
        {
            var errors = string.Empty;
            foreach (var typeName in V8Types)
            {
                var backend = TryCreate(typeName, out var error);
                if (backend != null)
                {
                    actualName = "V8";
                    Debug.Log($"[HaoTS] JS 后端类: {typeName}");
                    return backend;
                }
                if (!string.IsNullOrEmpty(error)) errors += error + "\n";
            }

            actualName = "none";
            Debug.LogError($"[HaoTS] 创建 V8 后端失败（确认已执行 npm run install:puerts）：\n{errors}");
            return null;
        }

        private static Type FindType(string typeName)
        {
            foreach (var assembly in AppDomain.CurrentDomain.GetAssemblies())
            {
                var type = assembly.GetType(typeName, false);
                if (type != null && typeof(BackendJs).IsAssignableFrom(type)) return type;
            }
            return null;
        }

        private static BackendJs TryCreate(string typeName, out string error)
        {
            error = null;
            var type = FindType(typeName);
            if (type == null) return null;

            try
            {
                return (BackendJs)Activator.CreateInstance(type);
            }
            catch (TargetInvocationException e)
            {
                // 类型在但原生库没加载（最常见：装了包但缺对应平台的 Plugins）
                var inner = e.InnerException ?? e;
                error = $"  - {typeName}: {inner.GetType().Name} {inner.Message}";
                return null;
            }
            catch (Exception e)
            {
                error = $"  - {typeName}: {e.GetType().Name} {e.Message}";
                return null;
            }
        }
    }
}
