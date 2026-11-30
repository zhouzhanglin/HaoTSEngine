using System;
using System.Collections;
using System.Collections.Generic;
using UnityEditor;
using UnityEngine;

namespace HaoTS.Editor
{
    /// <summary>
    /// 在编辑器里驱动协程。
    ///
    /// 自检脚本从「同步读文件」改成「UnityWebRequest 异步读包」后，菜单点击与
    /// `-executeMethod` 都没有 MonoBehaviour 宿主可以 `StartCoroutine`，
    /// 这里用 `EditorApplication.update` 手动步进（遇到 `AsyncOperation` 就等 `isDone`）。
    /// </summary>
    public static class HaoTSEditorPump
    {
        private class Job
        {
            public IEnumerator Routine;
            public Action Done;
            public AsyncOperation Pending;
        }

        private static readonly List<Job> Jobs = new List<Job>();

        /// <summary>启动一个协程；<paramref name="onDone"/> 在协程结束时回调（可为 null）</summary>
        public static void Start(IEnumerator routine, Action onDone = null)
        {
            if (routine == null) throw new ArgumentNullException(nameof(routine));

            Jobs.Add(new Job { Routine = routine, Done = onDone });
            if (Jobs.Count == 1) EditorApplication.update += Tick;
        }

        private static void Tick()
        {
            for (var i = Jobs.Count - 1; i >= 0; i--)
            {
                var job = Jobs[i];

                if (job.Pending != null)
                {
                    if (!job.Pending.isDone) continue;
                    job.Pending = null;
                }

                bool moved;
                try
                {
                    moved = job.Routine.MoveNext();
                }
                catch (Exception e)
                {
                    Debug.LogError("[HaoTS] 编辑器协程异常：" + e);
                    moved = false;
                }

                if (moved)
                {
                    job.Pending = job.Routine.Current as AsyncOperation;
                    continue;
                }

                Jobs.RemoveAt(i);

                // 回调里可能调用 EditorApplication.Exit，放在最后执行
                try
                {
                    job.Done?.Invoke();
                }
                catch (Exception e)
                {
                    Debug.LogError("[HaoTS] 编辑器协程回调异常：" + e);
                }
            }

            if (Jobs.Count == 0) EditorApplication.update -= Tick;
        }
    }
}
