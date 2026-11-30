using UnityEngine;

/// <summary>
/// 按类型查场景对象的兼容封装。
///
/// 两个 Unity 工程共用同一份源码，但 API 不一样：
///   - Unity 2022.3（URP 14）只有 FindObjectsByType&lt;T&gt;(FindObjectsInactive, FindObjectsSortMode)
///   - Unity 6 新增了不带 sortMode 的重载，并把 FindObjectsSortMode 标记为 [Obsolete]
///
/// 直接用两参版本在 2022 能过、在 6 上刷 9 条 CS0618；
/// 用单参版本反过来直接编译失败。所以在这里按版本分支，业务侧只调 FindAll。
///
/// 注意：必须 public。Assets/HaoTS/Editor 下的脚本编译进 Assembly-CSharp-Editor，
/// 与运行时的 Assembly-CSharp 是两个程序集，internal 会在编辑器里直接报 CS0122。
/// </summary>
public static class HaoTSObjectQuery
{
#if UNITY_6000_0_OR_NEWER
    public static T[] FindAll<T>() where T : Object =>
        Object.FindObjectsByType<T>(FindObjectsInactive.Exclude);

    public static T[] FindAllIncludingInactive<T>() where T : Object =>
        Object.FindObjectsByType<T>(FindObjectsInactive.Include);
#else
    public static T[] FindAll<T>() where T : Object =>
        Object.FindObjectsByType<T>(FindObjectsInactive.Exclude, FindObjectsSortMode.None);

    public static T[] FindAllIncludingInactive<T>() where T : Object =>
        Object.FindObjectsByType<T>(FindObjectsInactive.Include, FindObjectsSortMode.None);
#endif
}
