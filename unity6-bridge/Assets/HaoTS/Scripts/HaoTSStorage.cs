using System;
using UnityEngine;

namespace HaoTS
{
    /// <summary>
    /// 存储桥接（TS 的 IStorage ↔ Unity 本地库）。
    ///
    /// 落盘统一走 Assets/GameKit/DB/DBHelper.cs（IBoxDB）：
    /// - 只使用 StringObj 表，键值都是字符串，语义与 Web 的 localStorage 一致
    /// - 所有键统一打上 StorageTag（TAG 隔离命名空间），清档时按 TAG 批量删除
    /// - 键的命名空间前缀（`haots/...`）由 TS 侧 UnityStorage 拼好，这里原样存
    /// - DBHelper 在 WebGL / 只读文件系统等环境下可能不可用，这里全部 try/catch，
    ///   失败时返回空值并只告警一次，绝不让存档问题把游戏搞崩
    /// </summary>
    public partial class HaoTSBridge
    {
        /// <summary>框架占用的 IBoxDB TAG，避免和业务表混在一起</summary>
        private const byte StorageTag = 77;

        private bool _storageWarned;

        private void WarnStorage(string action, Exception e)
        {
            if (_storageWarned) return;
            _storageWarned = true;
            Debug.LogWarning("[HaoTS] 本地存储不可用（" + action + "）：" + e.Message + "，本次存档只在内存中生效");
        }

        /// <summary>键已由 TS 侧加上 `haots/` 前缀，这里只做 null 兜底</summary>
        private static string StorageKey(string key)
        {
            return key ?? string.Empty;
        }

        public void StorageSet(string key, string value)
        {
            try
            {
                global::DBHelper.Instance.SetString(StorageKey(key), value ?? string.Empty, StorageTag);
            }
            catch (Exception e)
            {
                WarnStorage("write", e);
            }
        }

        /// <summary>读取；不存在时返回空字符串（跨语言不传 null）</summary>
        public string StorageGet(string key)
        {
            try
            {
                return global::DBHelper.Instance.GetString(StorageKey(key), string.Empty, StorageTag) ?? string.Empty;
            }
            catch (Exception e)
            {
                WarnStorage("read", e);
                return string.Empty;
            }
        }

        public bool StorageHas(string key)
        {
            try
            {
                return global::DBHelper.Instance.HasKey(StorageKey(key), 's', StorageTag);
            }
            catch (Exception e)
            {
                WarnStorage("has", e);
                return false;
            }
        }

        public void StorageDelete(string key)
        {
            try
            {
                global::DBHelper.Instance.DeleteKey(StorageKey(key), 's', StorageTag);
            }
            catch (Exception e)
            {
                WarnStorage("delete", e);
            }
        }

        /// <summary>清空框架命名空间（按 TAG 批量删除）</summary>
        public void StorageClear()
        {
            try
            {
                global::DBHelper.Instance.DeleteTag(StorageTag, 's');
            }
            catch (Exception e)
            {
                WarnStorage("clear", e);
            }
        }
    }
}
