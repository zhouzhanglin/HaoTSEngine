using System.Collections.Generic;
using UnityEditor;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// Hao2DRenderer 的 Inspector：sortingLayerName 用排序层下拉、动画名用下拉（含 None），
    /// 下拉变化时立即切换动画（编辑模式下也会刷新预览）。
    /// </summary>
    [CustomEditor(typeof(Hao2DRenderer))]
    [CanEditMultipleObjects]
    public class Hao2DRendererEditor : UnityEditor.Editor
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
                var c = targets[i] as Hao2DRenderer;
                if (c != null && c.isPlaying) { Hao2DEditorGUI.RequestPreviewRepaint(); return; }
            }
        }

        public override void OnInspectorGUI()
        {
            serializedObject.Update();
            // Depth Step 只在开启深度排序时可编辑（多选且取值不一致时保持可编辑，避免误改不到）
            var depthProp = serializedObject.FindProperty("useDepthSorting");
            bool depthOn = depthProp == null || depthProp.hasMultipleDifferentValues || depthProp.boolValue;

            var it = serializedObject.GetIterator();
            for (bool enterChildren = true; it.NextVisible(enterChildren); enterChildren = false)
            {
                if (it.name == "sortingLayerName")
                {
                    DrawSortingLayerPopup(it);
                    continue;
                }
                if (it.name == "depthStep")
                {
                    using (new EditorGUI.DisabledScope(!depthOn))
                        EditorGUILayout.PropertyField(it, true);
                    continue;
                }
                if (it.name == "m_Animation")
                {
                    DrawAnimationPopup(it);
                    continue;
                }
                if (it.name == "skinName")
                {
                    var rc = target as Hao2DRenderer;
                    Hao2DEditorGUI.DrawSkinPopup(it, rc != null ? rc.asset : null);
                    continue;
                }
                if (it.name == "flipX")
                {
                    // Flip X / Y 合并成一行（在 flipX 处画一次，flipY 跳过）
                    Hao2DEditorGUI.DrawFlipRow(it, serializedObject.FindProperty("flipY"));
                    continue;
                }
                if (it.name == "flipY") continue;
                EditorGUILayout.PropertyField(it, true);
                if (it.name == "useBurst")
                {
                    // 紧跟 useBurst 显示“实际后端”，直接看出有没有真的走 Burst
                    var c = target as Hao2DRenderer;
                    if (c != null) Hao2DEditorGUI.DrawSkinBackend(c.skinBackend);
                }
            }
            serializedObject.ApplyModifiedProperties();

            var self = target as Hao2DRenderer;
            if (self != null) Hao2DEditorGUI.DrawShowBonesSection(self.transform);
        }

        static void DrawSortingLayerPopup(SerializedProperty prop)
        {
            var layers = SortingLayer.layers;
            if (layers == null || layers.Length == 0)
            {
                EditorGUILayout.PropertyField(prop, true);
                return;
            }
            var names = new string[layers.Length];
            int cur = 0;
            for (int i = 0; i < layers.Length; ++i)
            {
                names[i] = layers[i].name;
                if (layers[i].name == prop.stringValue) cur = i;
            }
            EditorGUI.BeginChangeCheck();
            int newIdx = EditorGUILayout.Popup(prop.displayName, cur, names);
            if (EditorGUI.EndChangeCheck() && newIdx >= 0 && newIdx < names.Length)
                prop.stringValue = names[newIdx];
        }

        void DrawAnimationPopup(SerializedProperty prop)
        {
            var sr = target as Hao2DRenderer;
            var asset = sr != null ? sr.asset : null;

            var names = new List<string>();
            var options = Hao2DEditorGUI.BuildAnimationOptions(asset, names);

            EditorGUI.BeginChangeCheck();
            int newIdx = EditorGUILayout.Popup("Animation", Hao2DEditorGUI.PopupIndex(names, prop.stringValue), options);
            if (EditorGUI.EndChangeCheck())
            {
                string picked = newIdx <= 0 ? "" : names[newIdx - 1];
                foreach (var obj in targets)
                {
                    var c = obj as Hao2DRenderer;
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

    /// <summary>
    /// Hao2DRenderer / Hao2DUGUI Inspector 共用的动画下拉与“编辑模式预览”辅助。
    /// </summary>
    public static class Hao2DEditorGUI
    {
        /// <summary>
        /// 构造下拉选项：首项固定为 "None"，其后依次是 asset.animations 里的动画名。
        /// names 与选项一一对齐（不含 "None"），供回填索引使用。
        /// </summary>
        public static string[] BuildAnimationOptions(Hao2DAsset asset, List<string> names)
        {
            names.Clear();
            var options = new List<string> { "None" };
            if (asset != null && asset.animations != null)
            {
                for (int i = 0; i < asset.animations.Length; ++i)
                {
                    var a = asset.animations[i];
                    if (a != null && !string.IsNullOrEmpty(a.name))
                    {
                        options.Add(a.name);
                        names.Add(a.name);
                    }
                }
            }
            return options.ToArray();
        }

        /// <summary>把当前动画名换算成下拉索引（空串 = 0 = None）。</summary>
        public static int PopupIndex(List<string> names, string current)
        {
            if (string.IsNullOrEmpty(current)) return 0;
            int i = names.IndexOf(current);
            return i >= 0 ? i + 1 : 0;
        }

        /// <summary>
        /// 构造皮肤下拉选项：首项是「默认（第一个皮肤）」（= 空串），其后是 asset.skins 里除第一个之外的名字
        /// —— 默认皮肤是隐含生效的基础层，不必单独列出来。
        /// </summary>
        public static string[] BuildSkinOptions(Hao2DAsset asset, List<string> names)
        {
            names.Clear();
            var options = new List<string> { "默认（第一个皮肤）" };
            if (asset != null && asset.skins != null)
            {
                for (int i = 1; i < asset.skins.Length; ++i)
                {
                    var n = asset.skins[i].name;
                    if (!string.IsNullOrEmpty(n)) { options.Add(n); names.Add(n); }
                }
            }
            return options.ToArray();
        }

        /// <summary>
        /// 皮肤下拉（两个组件的 Inspector 共用）：写回 <c>skinName</c>，控件值由 ApplyModifiedProperties 落地。
        /// 指定皮肤会与默认皮肤叠加（同名附件覆盖、新附件追加）。
        /// </summary>
        public static void DrawSkinPopup(SerializedProperty prop, Hao2DAsset asset)
        {
            if (prop == null) return;
            var names = new List<string>();
            var options = BuildSkinOptions(asset, names);
            EditorGUI.BeginChangeCheck();
            int newIdx = EditorGUILayout.Popup("Skin", PopupIndex(names, prop.stringValue), options);
            if (EditorGUI.EndChangeCheck()) prop.stringValue = newIdx <= 0 ? "" : names[newIdx - 1];

            if (asset == null)
                EditorGUILayout.HelpBox("请先指定 Hao2DAsset 才能选择皮肤。", MessageType.Info);
        }

        /// <summary>
        /// Flip X / Flip Y 并排一行（两个 Inspector 共用）：左侧保留与其它字段一致的标题列，
        /// 右侧两个勾选框。多选且取值不一致时按 Unity 惯例显示成「—」。
        /// </summary>
        public static void DrawFlipRow(SerializedProperty flipX, SerializedProperty flipY)
        {
            EditorGUILayout.BeginHorizontal();
            EditorGUILayout.PrefixLabel(new GUIContent("Flip", "水平 / 垂直镜像（通过对 localScale 取符号实现）"));
            DrawToggleLeft(flipX, "X");
            DrawToggleLeft(flipY, "Y");
            EditorGUILayout.EndHorizontal();
        }

        static void DrawToggleLeft(SerializedProperty prop, string label)
        {
            if (prop == null) return;
            EditorGUI.showMixedValue = prop.hasMultipleDifferentValues;
            EditorGUI.BeginChangeCheck();
            bool v = EditorGUILayout.ToggleLeft(label, prop.boolValue, GUILayout.Width(52f));
            EditorGUI.showMixedValue = false;
            if (EditorGUI.EndChangeCheck()) prop.boolValue = v;
        }

        /// <summary>
        /// 显示组件“实际使用”的蒙皮后端。仅在真正走 Burst 时显示绿色，其余情况给出原因提示，
        /// 便于在 Inspector 里直接确认有没有生效（无需看日志或 Profiler）。
        /// </summary>
        public static void DrawSkinBackend(SkinBackend backend)
        {
            string text;
            switch (backend)
            {
                case SkinBackend.Burst: text = "Burst（IJobParallelFor + BurstCompile）"; break;
                case SkinBackend.NoBurstPackage: text = "纯 C#（未安装 com.unity.burst）"; break;
                case SkinBackend.Disabled: text = "纯 C#（useBurst 未勾选）"; break;
                case SkinBackend.NoWeightedMesh: text = "纯 C#（当前资源无加权网格）"; break;
                default: text = "纯 C#（尚未构建）"; break;
            }

            var prev = GUI.color;
            if (backend == SkinBackend.Burst) GUI.color = new Color(0.45f, 1f, 0.45f);
            EditorGUILayout.LabelField("实际蒙皮后端", text);
            GUI.color = prev;

            if (backend == SkinBackend.NoBurstPackage)
                EditorGUILayout.HelpBox("未检测到 com.unity.burst（HAO2D_BURST 未定义），Burst 路径未参与编译。", MessageType.Warning);
            else if (backend == SkinBackend.NoWeightedMesh)
                EditorGUILayout.HelpBox("该资源没有加权（蒙皮）网格：Burst 只加速加权网格，刚体 / FFD 网格始终走纯 C# 路径。", MessageType.Info);
        }

        /// <summary>
        /// Inspector 最下方的「显示骨骼」区：一键创建（或复用）角色节点下的 BoneNodes 容器并选中它。
        /// 新建的容器自带 BoneNodeSync 且默认勾选全部骨骼，选中后 Scene 视图立刻画出整副骨架；
        /// 已有容器时只选中它 —— 方便直接在其下挂武器 / 特效，或用 BoneNodeSync 面板调整跟随骨骼。
        /// </summary>
        public static void DrawShowBonesSection(Transform character)
        {
            if (character == null) return;

            EditorGUILayout.Space();
            EditorGUILayout.LabelField("骨骼节点", EditorStyles.boldLabel);

            if (GUILayout.Button("显示骨骼", GUILayout.Height(24f)))
                BoneNodeGenerator.ShowBones(character);

            if (BoneNodeGenerator.GetAsset(character) == null)
                EditorGUILayout.HelpBox("还没有指定 Hao2DAsset：容器能建出来，但列不出骨骼。", MessageType.Info);
            else
                EditorGUILayout.LabelField("创建 / 选中角色节点下的 BoneNodes 容器（有就只选中）。" +
                    "选中后 Scene 里显示所选骨骼；在容器的 BoneNodeSync 上点『生成 / 更新节点』即得到真实节点，" +
                    "可直接在其下挂武器 / 特效。", EditorStyles.miniLabel);
        }

        /// <summary>编辑模式下请求推进播放循环并重绘场景，让切换后的动画立刻可见。</summary>
        public static void RequestPreviewRepaint()
        {
            if (Application.isPlaying) return;
            EditorApplication.QueuePlayerLoopUpdate();
            SceneView.RepaintAll();
        }
    }
}
