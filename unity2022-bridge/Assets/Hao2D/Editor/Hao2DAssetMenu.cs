using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.UI;

namespace Hao2D.Editor
{
    /// <summary>
    /// Project 窗口里选中 .hao2d（<see cref="Hao2DAsset"/>）时的右键菜单：
    /// 「Hao2D」下可一键创建已引用该资源的 <see cref="Hao2DRenderer"/>（世界空间 Mesh）或
    /// <see cref="Hao2DUGUI"/>（UGUI）对象，并选中它。
    /// </summary>
    public static class Hao2DAssetMenu
    {
        const string ItemRenderer = "Assets/Hao2D/Create Hao2DRenderer";
        const string ItemUGUI = "Assets/Hao2D/Create Hao2DUGUI";
        const string UndoName = "Hao2D 创建角色";

        // ---------------------------------------------------------------- 菜单项

        [MenuItem(ItemRenderer, false, 110)]
        public static void CreateRenderer()
        {
            var asset = SelectedAsset();
            if (asset == null) return;

            int undoGroup = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(UndoName);

            var go = new GameObject(asset.name);
            Undo.RegisterCreatedObjectUndo(go, UndoName);
            go.transform.position = SpawnPosition();

            // [RequireComponent] 会自动带上 MeshFilter / MeshRenderer
            var r = go.AddComponent<Hao2DRenderer>();
            r.asset = asset;
            string first = FirstAnimationName(asset);
            if (first != null) r.animation = first;      // 有动画就先播第一个，免得建出来是静止的

            Undo.CollapseUndoOperations(undoGroup);
            MarkDirty(go);
            SelectAndPing(go);
        }

        [MenuItem(ItemRenderer, true)]
        static bool ValidateCreateRenderer() { return SelectedAsset() != null; }

        [MenuItem(ItemUGUI, false, 111)]
        public static void CreateUGUI()
        {
            var asset = SelectedAsset();
            if (asset == null) return;

            int undoGroup = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(UndoName);

            var canvas = FindOrCreateCanvas();

            var go = new GameObject(asset.name, typeof(RectTransform));
            Undo.RegisterCreatedObjectUndo(go, UndoName);
            var rt = (RectTransform)go.transform;
            Undo.SetTransformParent(rt, canvas.transform, UndoName);
            rt.localPosition = Vector3.zero;
            rt.localRotation = Quaternion.identity;
            rt.localScale = Vector3.one;
            rt.anchoredPosition = Vector2.zero;

            // CanvasRenderer 由 [RequireComponent] 自动补上
            var g = go.AddComponent<Hao2DUGUI>();
            g.asset = asset;
            string first = FirstAnimationName(asset);
            if (first != null) g.animation = first;

            Undo.CollapseUndoOperations(undoGroup);
            MarkDirty(go);
            SelectAndPing(go);
        }

        [MenuItem(ItemUGUI, true)]
        static bool ValidateCreateUGUI() { return SelectedAsset() != null; }

        // ---------------------------------------------------------------- 辅助

        static Hao2DAsset SelectedAsset()
        {
            return Selection.activeObject as Hao2DAsset;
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
        /// UGUI 必须挂在 Canvas 下才有意义：优先用当前场景里已有的 Canvas，真的没有才新建一个 Overlay Canvas。
        /// </summary>
        static Canvas FindOrCreateCanvas()
        {
            var canvas = FindSceneCanvas();
            if (canvas != null) return canvas;

            var go = new GameObject("Canvas", typeof(Canvas), typeof(CanvasScaler), typeof(GraphicRaycaster));
            Undo.RegisterCreatedObjectUndo(go, UndoName);
            var c = go.GetComponent<Canvas>();
            c.renderMode = RenderMode.ScreenSpaceOverlay;

            var scaler = go.GetComponent<CanvasScaler>();
            scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize;
            scaler.referenceResolution = new Vector2(1920f, 1080f);
            scaler.matchWidthOrHeight = 0.5f;
            MarkDirty(go);
            return c;
        }

        /// <summary>
        /// 取「当前激活场景」里的 Canvas：优先根节点上的 ScreenSpaceOverlay（最常见的那个），
        /// 其次是该场景里任意 Canvas。包含未激活的（场景里的 Canvas 常被临时关掉，不该因此又建一个）；
        /// 其他已加载场景（如 Additive）与预制体阶段的 Canvas 会被排除。
        /// </summary>
        static Canvas FindSceneCanvas()
        {
            var all = Resources.FindObjectsOfTypeAll<Canvas>();
            var active = SceneManager.GetActiveScene();
            Canvas any = null;
            for (int i = 0; i < all.Length; ++i)
            {
                var c = all[i];
                if (c == null) continue;
                var sc = c.gameObject.scene;
                if (!sc.IsValid() || !sc.isLoaded || sc != active) continue;
                if (any == null) any = c;
                if (c.renderMode == RenderMode.ScreenSpaceOverlay && c.transform.parent == null) return c;
            }
            return any;
        }

        static string FirstAnimationName(Hao2DAsset asset)
        {
            if (asset == null || asset.animations == null) return null;
            for (int i = 0; i < asset.animations.Length; ++i)
            {
                var a = asset.animations[i];
                if (a != null && !string.IsNullOrEmpty(a.name)) return a.name;
            }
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
