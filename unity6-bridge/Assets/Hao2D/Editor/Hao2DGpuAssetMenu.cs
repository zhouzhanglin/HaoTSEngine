using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// Project 窗口里选中 GPU 烘焙产物（<see cref="Hao2DGpuAsset"/>）时的右键菜单：
    /// 「Hao2D」下可一键创建已引用该产物的 <see cref="Hao2DGpu"/> 对象，并选中它。
    ///
    /// 与 <see cref="Hao2DAssetMenu"/>（Create Hao2DRenderer / Create Hao2DUGUI）平行且独立：
    /// 本文件不修改任何既有文件，也不影响既有两个创建入口的行为。
    /// </summary>
    public static class Hao2DGpuAssetMenu
    {
        const string ItemGpu = "Assets/Hao2D/Create Hao2DGpu";
        const string UndoName = "Hao2D 创建 GPU 角色";

        // ---------------------------------------------------------------- 菜单项

        [MenuItem(ItemGpu, false, 112)]
        public static void CreateGpu()
        {
            var asset = SelectedAsset();
            if (asset == null) return;

            int undoGroup = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(UndoName);

            var go = new GameObject(ObjectName(asset));
            Undo.RegisterCreatedObjectUndo(go, UndoName);
            go.transform.position = SpawnPosition();

            // Hao2DGpu 不需要 MeshFilter / MeshRenderer：渲染走 Graphics.DrawMeshInstanced
            var g = go.AddComponent<Hao2DGpu>();
            g.asset = asset;                        // 必须先赋 asset —— animation 的 setter 会立即 Play
            string first = FirstAnimationName(asset);
            if (first != null) g.animation = first; // 有动画就先播第一个，免得建出来是静止的

            if (!asset.IsValid)
            {
                Debug.LogWarning("[Hao2D] \"" + asset.name + "\" 缺少模板 Mesh / 位置纹理 / 动画，还不能渲染；" +
                    "请先用 Assets/Hao2D/GPU Instancing/烘焙 GPU 资产… 烘焙一次。", asset);
            }

            Undo.CollapseUndoOperations(undoGroup);
            MarkDirty(go);
            SelectAndPing(go);
        }

        [MenuItem(ItemGpu, true)]
        static bool ValidateCreateGpu() { return SelectedAsset() != null; }

        // ---------------------------------------------------------------- 辅助
        // 与 Hao2DAssetMenu 同款实现（同类内 private，故各留一份，避免改动既有文件）

        static Hao2DGpuAsset SelectedAsset()
        {
            return Selection.activeObject as Hao2DGpuAsset;
        }

        /// <summary>放在当前 Scene 视图的中心（2D 时 z 取 0）；没有打开的 Scene 视图就放在原点。</summary>
        static Vector3 SpawnPosition()
        {
            var sv = SceneView.lastActiveSceneView;
            if (sv == null) return Vector3.zero;
            var p = sv.pivot;
            return new Vector3(p.x, p.y, 0f);
        }

        /// <summary>
        /// 对象名：去掉烘焙产物名的 "_Gpu" 后缀，让建出来的对象名与源角色一致
        /// （产物默认叫 &lt;源名&gt;_Gpu，去掉后便于与 Hao2DRenderer 的对象对照）。
        /// 名字本身就是后缀时回退原名，避免出现空名。
        /// </summary>
        static string ObjectName(Hao2DGpuAsset asset)
        {
            const string Suffix = "_Gpu";
            string n = asset != null ? asset.name : "Hao2DGpu";
            if (n.EndsWith(Suffix, System.StringComparison.Ordinal) && n.Length > Suffix.Length)
                n = n.Substring(0, n.Length - Suffix.Length);
            return string.IsNullOrEmpty(n) ? "Hao2DGpu" : n;
        }

        static string FirstAnimationName(Hao2DGpuAsset asset)
        {
            if (asset == null || asset.animations == null) return null;
            for (int i = 0; i < asset.animations.Length; ++i)
                if (!string.IsNullOrEmpty(asset.animations[i].name)) return asset.animations[i].name;
            return null;
        }

        static void MarkDirty(GameObject go)
        {
            if (go != null && go.scene.IsValid()) EditorSceneManager.MarkSceneDirty(go.scene);
        }

        static void SelectAndPing(GameObject go)
        {
            Selection.activeGameObject = go;
            EditorGUIUtility.PingObject(go);
            SceneView.RepaintAll();
        }
    }
}
