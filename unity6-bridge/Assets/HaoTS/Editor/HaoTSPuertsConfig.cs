using System;
using System.Collections.Generic;
using System.IO;
using Puerts;
using UnityEngine;

/// <summary>
/// Puerts 静态绑定（wrap）配置。
///
/// 为什么需要它：
///   默认走反射绑定（ScriptEnv 在构造时找不到 PuertsStaticWrap.PuerRegisterInfo_Gen 就回退），
///   编辑器和桌面 Mono 能跑，但每次跨语言调用都要 MethodInfo.Invoke + 参数装箱；
///   出 IL2CPP 包时更危险：stripEngineCode / managedStrippingLevel 会把桥接成员裁掉，
///   运行期直接报 "not found"。
///
/// 为什么只绑 HaoTSBridge：
///   JS 侧（packages/backend-unity）从不直接使用 UnityEngine 类型，只调用 C# 传进去的
///   HaoTSBridge.Instance，所以需要 wrap 的类型只有这一个。
///
/// 怎么生成：
///   1) Tools/PuerTS/Generate C# Static Wrappers  —— 纯 C# 产物，Mono 后端也能立刻受益
///   2) Tools/PuerTS/Generate il2cpp/Static Wrapper Mode —— 只在要出 IL2CPP 包时需要，
///      额外生成 C++ 桥接源码与 link.xml（需要本机 C++ 工具链 / Xcode）
///
/// 产物落在 Assets/HaoTS/Generated（*_Wrap.cs + RegisterInfo_Gen.cs），
/// ScriptEnv 启动时会自动发现并注册，HaoTSDriver 不需要改动。生成物必须入库，
/// 否则每次 clone 都要手动点一次菜单。
/// </summary>
[Configure]
public static class HaoTSPuertsConfig
{
    private const string GeneratedDirName = "HaoTS/Generated";

    /// <summary>
    /// 需要生成静态绑定的类型。
    /// 注意：PuerTS 的 Configure.GetConfigureByTags 只认「属性类型实现 IEnumerable」的配置项，
    /// 所以即使只有一个类型也必须以集合形式返回。
    /// </summary>
    [Binding]
    public static IEnumerable<Type> Bindings => new[]
    {
        typeof(HaoTS.HaoTSBridge),
    };

    /// <summary>
    /// wrap 与 RegisterInfo_Gen.cs 的输出目录（必须在 Assets 下才会被 Unity 编译）。
    ///
    /// 两个坑：
    /// 1) 必须带尾部分隔符 —— PuerTS 生成 link.xml / ExtensionMethodInfos_Gen.cs 用的是
    ///    `outDir + "文件名"` 拼接（CSharpFileExporter.cs:439），少了分隔符会写到同级目录；
    /// 2) PuerTS 的 WriteFile 不会创建目录，目录不存在会直接抛 DirectoryNotFoundException，
    ///    所以这里顺手把目录建出来。
    /// </summary>
    [CodeOutputDirectory]
    public static string OutputDir
    {
        get
        {
            var dir = Path.Combine(Application.dataPath, GeneratedDirName);
            if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
            return dir + Path.DirectorySeparatorChar;
        }
    }
}
