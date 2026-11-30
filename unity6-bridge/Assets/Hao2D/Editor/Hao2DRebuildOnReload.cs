using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// 脚本重编译 / 域重载后，主动把场景（含 Prefab Mode）里的 Hao2DRenderer / Hao2DUGUI 重建一次。
    ///
    /// 背景：这些组件的运行时状态（Skeleton / MeshBuilder / Mesh / 层节点 / nest）
    /// 都是非序列化的，域重载后的初始化时序受 Unity 版本、资源重新导入影响，
    /// 偶尔会出现「编译后角色空着 / 子骨架不显示 / 动画卡住」。这里在脚本重载完成后
    /// 统一强制重建，保证场景状态与代码一致。
    ///
    /// 注意：Project 窗口里未打开的 Prefab 资产没有运行时实例，[ExecuteAlways] 不会运行，
    /// 它的 Preview 是静态的 —— 这是 Unity 的行为；双击进入 Prefab Mode 后会正常重建。
    /// </summary>
    internal static class Hao2DRebuildOnReload
    {
        [UnityEditor.Callbacks.DidReloadScripts]
        static void RebuildAll()
        {
            RebuildLoadedScenes();

            // Prefab Mode（临时场景）：显式处理一遍，避免 FindObjectsOfType 没覆盖到
            var stage = PrefabStageUtility.GetCurrentPrefabStage();
            if (stage != null && stage.prefabContentsRoot != null)
                RebuildRoot(stage.prefabContentsRoot);
        }

        static void RebuildLoadedScenes()
        {
            var renderers = Hao2DCompat.FindAllIncludingInactive<Hao2DRenderer>();   // 含 inactive
            for (int i = 0; i < renderers.Length; ++i)
            {
                var r = renderers[i];
                if (r != null && !EditorUtility.IsPersistent(r)) r.ForceRebuild();   // 跳过 Prefab 资产
            }

            var guis = Hao2DCompat.FindAllIncludingInactive<Hao2DUGUI>();
            for (int i = 0; i < guis.Length; ++i)
            {
                var g = guis[i];
                if (g != null && !EditorUtility.IsPersistent(g)) g.ForceRebuild();
            }
        }

        static void RebuildRoot(GameObject root)
        {
            // 只重建最外层的组件即可：根的 ForceRebuild 会通过 SyncNested / SyncChildren
            // 重建它自己的 nest 子骨架（子骨架在重建过程中会被销毁再创建，不必单独处理）。
            var renderers = root.GetComponentsInChildren<Hao2DRenderer>(true);
            for (int i = 0; i < renderers.Length; ++i)
            {
                var r = renderers[i];
                if (r == null) continue;
                // Prefab Mode 里 prefabContentsRoot 的 parent 通常为 null，
                // 之前 `parent == null → continue` 会把根骨架直接跳过，导致 nest 子骨架没重建。
                var parent = r.transform.parent;
                if (parent != null && parent.GetComponentInParent<Hao2DRenderer>() != null) continue;   // 子骨架，交给父级
                r.ForceRebuild();
            }

            var guis = root.GetComponentsInChildren<Hao2DUGUI>(true);
            for (int i = 0; i < guis.Length; ++i)
            {
                var g = guis[i];
                if (g == null) continue;
                var parentSet = g.transform.parent != null ? g.transform.parent.GetComponentInParent<Hao2DUGUI>() : null;
                if (parentSet != null) continue;   // 嵌套层，交给根
                g.ForceRebuild();
            }
        }
    }
}
