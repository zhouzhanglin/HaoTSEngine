using System.Collections.Generic;
using UnityEditor;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// Hao2DUGUI（UGUI）的 Inspector：动画名用下拉（含 None），变化时立即切换动画。
    /// </summary>
    [CustomEditor(typeof(Hao2DUGUI))]
    [CanEditMultipleObjects]
    public class Hao2DUGUIEditor : UnityEditor.Editor
    {
        double _lastStatusRepaint;

        // 编辑模式下持续驱动播放循环，使预览动画能够动起来
        void OnEnable() { EditorApplication.update += EditorTick; }
        void OnDisable() { EditorApplication.update -= EditorTick; }

        void EditorTick()
        {
            if (Application.isPlaying)
            {
                // 运行模式下让“实际后端”状态行保持刷新（限流 ~4Hz，避免每帧重绘 Inspector）
                double now = EditorApplication.timeSinceStartup;
                if (now - _lastStatusRepaint >= 0.25)
                {
                    _lastStatusRepaint = now;
                    Repaint();
                }
                return;
            }
            for (int i = 0; i < targets.Length; ++i)
            {
                var c = targets[i] as Hao2DUGUI;
                if (c != null && c.isPlaying) { Hao2DEditorGUI.RequestPreviewRepaint(); return; }
            }
        }

        public override void OnInspectorGUI()
        {
            serializedObject.Update();
            var it = serializedObject.GetIterator();
            for (bool enterChildren = true; it.NextVisible(enterChildren); enterChildren = false)
            {
                if (it.name == "m_Animation")
                {
                    DrawAnimationPopup(it);
                    continue;
                }
                if (it.name == "skinName")
                {
                    var gc = target as Hao2DUGUI;
                    Hao2DEditorGUI.DrawSkinPopup(it, gc != null ? gc.asset : null);
                    continue;
                }
                if (it.name == "flipX")
                {
                    // Flip X / Y 合并成一行（在 flipX 处画一次，flipY 跳过），与 Hao2DRenderer 的 Inspector 一致
                    Hao2DEditorGUI.DrawFlipRow(it, serializedObject.FindProperty("flipY"));
                    continue;
                }
                if (it.name == "flipY") continue;
                EditorGUILayout.PropertyField(it, true);
                if (it.name == "useBurst")
                {
                    // 紧跟 useBurst 显示“实际后端”，直接看出有没有真的走 Burst
                    var c = target as Hao2DUGUI;
                    if (c != null) Hao2DEditorGUI.DrawSkinBackend(c.skinBackend);
                }
            }
            serializedObject.ApplyModifiedProperties();

            var self = target as Hao2DUGUI;
            if (self != null)
            {
                DrawMultiMaterialInfo(self);
                Hao2DEditorGUI.DrawShowBonesSection(self.transform);
            }
        }

        /// <summary>
        /// 分层状态：多材质 / 嵌套 display 都会走分层；资源多页却没开开关时直接告警，避免「贴图错乱」难排查。
        /// </summary>
        static void DrawMultiMaterialInfo(Hao2DUGUI c)
        {
            int texCount = c.asset != null && c.asset.textureNames != null ? c.asset.textureNames.Length : 0;
            bool hasNested = c.asset != null && c.asset.nestedAssets != null && c.asset.nestedAssets.Length > 0;

            if (c.multiMaterial || hasNested)
            {
                EditorGUILayout.Space();
                EditorGUILayout.LabelField("分层渲染", "层 " + c.LayerCount + " 个 / 图集页 " + texCount +
                    (hasNested ? " / 嵌套资源 " + c.asset.nestedAssets.Length + " 个" : ""));
                EditorGUILayout.HelpBox("每个 (层, 材质组) 由一个自动创建的 Hao2DUGUILayer 绘制（HideFlags.DontSave，不写入场景）；" +
                    (hasNested
                        ? "嵌套子骨架会生成 nest_xxx 节点，按 drawOrder 插在父骨架对应位置。"
                        : "子层会多产生 draw call —— 不同图集页本来也无法合批。"), MessageType.None);
            }
            else if (texCount > 1)
            {
                EditorGUILayout.Space();
                EditorGUILayout.HelpBox("该资源有 " + texCount + " 页图集，但「多材质」未开启：" +
                    "UGUI 单材质只能采样第 1 页，后续页的部件贴图会错乱。建议勾选 Multi Material。", MessageType.Warning);
            }
        }

        void DrawAnimationPopup(SerializedProperty prop)
        {
            var sg = target as Hao2DUGUI;
            var asset = sg != null ? sg.asset : null;

            var names = new List<string>();
            var options = Hao2DEditorGUI.BuildAnimationOptions(asset, names);

            EditorGUI.BeginChangeCheck();
            int newIdx = EditorGUILayout.Popup("Animation", Hao2DEditorGUI.PopupIndex(names, prop.stringValue), options);
            if (EditorGUI.EndChangeCheck())
            {
                string picked = newIdx <= 0 ? "" : names[newIdx - 1];
                foreach (var obj in targets)
                {
                    var c = obj as Hao2DUGUI;
                    if (c == null) continue;
                    Undo.RecordObject(c, "Hao2D Animation");
                    c.animation = picked;   // 立即切换动画
                    EditorUtility.SetDirty(c);
                }
                prop.stringValue = picked;
                Hao2DEditorGUI.RequestPreviewRepaint();
            }

            if (asset == null)
                EditorGUILayout.HelpBox("请先指定 Hao2DAsset 才能选择动画。", MessageType.Info);
        }
    }
}
