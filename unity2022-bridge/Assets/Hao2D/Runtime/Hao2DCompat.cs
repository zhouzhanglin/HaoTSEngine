using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// Unity 版本兼容层：对象标识的类型与获取方式。
    ///
    /// Unity 6.5 起 GetInstanceID() 被标记为 Removed（调用直接报 CS0619），改用 64 位 EntityId；
    /// Unity 2022.3 与 6.0~6.4 仍是 32 位 InstanceID。
    /// 标识只用于批处理键与结构哈希（进程内），不序列化、不解析。
    ///
    /// 必须 public：Editor 程序集（Hao2D.Editor.asmdef）也调用 IdOf。
    /// </summary>
    public static class Hao2DCompat
    {
        /// <summary>取对象标识；obj 为空返回 default（2022 侧为 0）。</summary>
#if UNITY_6000_5_OR_NEWER
        public static UnityEngine.EntityId IdOf(Object obj) =>
            obj == null ? default : obj.GetEntityId();
#else
        public static int IdOf(Object obj) =>
            obj == null ? 0 : obj.GetInstanceID();
#endif

        /// <summary>把标识折叠成 int 参与结构哈希混合（只用于哈希，不作为存储 ID）。</summary>
#if UNITY_6000_5_OR_NEWER
        public static int HashOf(UnityEngine.EntityId id) => id.GetHashCode();
#else
        public static int HashOf(int id) => id;
#endif

        /// <summary>
        /// 场景内全量查找（含 inactive）。
        /// Unity 6 起带 FindObjectsSortMode 的重载与 FindObjectsOfType 都是废弃 API（警告刷屏），
        /// 2022.3 则只有带 sortMode 的两参重载。
        /// </summary>
        public static T[] FindAllIncludingInactive<T>() where T : Object
        {
#if UNITY_6000_0_OR_NEWER
            return Object.FindObjectsByType<T>(FindObjectsInactive.Include);
#else
            return Object.FindObjectsByType<T>(FindObjectsInactive.Include, FindObjectsSortMode.None);
#endif
        }
    }
}
