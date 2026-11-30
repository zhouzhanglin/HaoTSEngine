using System.Collections.Generic;
using UnityEditor;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// <see cref="Hao2DGpu"/> 的 Inspector，交互与 <c>Hao2DRendererEditor</c> 保持一致：
    /// 动画名用下拉（含 None，切换即生效）、sortingLayerName 用排序层下拉、
    /// 编辑模式下持续驱动预览动画（切了动画立刻能看到动起来）。
    ///
    /// 额外提供两类本组件专有的信息/操作：
    /// - 烘焙产物状态（顶点数 / 帧数 / 纹理尺寸 / 显存估算 / 材质是否就绪），一眼看出有没有烘焙好；
    /// - 轻量播放控制（播放 / 停止 / 暂停 / 进度拖动），便于在编辑期定格对比。
    ///
    /// 本文件不修改任何既有文件：动画下拉与排序层下拉各留一份实现（与既有编辑器里同名 private
    /// 辅助逻辑一致），只复用 <see cref="Hao2DEditorGUI.RequestPreviewRepaint"/>。
    /// </summary>
    [CustomEditor(typeof(Hao2DGpu))]
    [CanEditMultipleObjects]
    public class Hao2DGpuEditor : UnityEditor.Editor
    {
        const string CrossFadePrefKey = "Hao2D.GpuEditor.CrossFade";

        double _lastStatusRepaint;

        // 编辑模式下持续驱动播放循环，让 Inspector 里的预览动画能动起来（与 Hao2DRendererEditor 同机制）
        void OnEnable() { EditorApplication.update += EditorTick; }
        void OnDisable() { EditorApplication.update -= EditorTick; }

        void EditorTick()
        {
            if (Application.isPlaying)
            {
                // 运行模式下让「时间 / 进度」状态行保持刷新（限流 ~4Hz，避免每帧重绘 Inspector）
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
                var c = targets[i] as Hao2DGpu;
                if (c != null && c.isPlaying && !c.paused) { Hao2DEditorGUI.RequestPreviewRepaint(); return; }
            }
        }

        public override void OnInspectorGUI()
        {
            serializedObject.Update();
            var it = serializedObject.GetIterator();
            for (bool enterChildren = true; it.NextVisible(enterChildren); enterChildren = false)
            {
                if (it.name == "sortingLayerName")
                {
                    DrawSortingLayerPopup(it);
                    continue;
                }
                if (it.name == "m_Animation")
                {
                    DrawAnimationPopup(it);
                    continue;
                }
                EditorGUILayout.PropertyField(it, true);
                if (it.name == "asset")
                {
                    var c = target as Hao2DGpu;
                    if (c != null) DrawAssetStatus(c.asset);
                }
            }
            serializedObject.ApplyModifiedProperties();

            var self = target as Hao2DGpu;
            if (self != null)
            {
                DrawRenderModeInfo(self);
                DrawPlayback(self);
            }
        }

        // ---------------------------------------------------------------- 下拉

        /// <summary>排序层下拉（与既有 Hao2DRendererEditor 的同名私有实现一致；此处各留一份，避免改动既有文件）。</summary>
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

        /// <summary>动画下拉：首项 None，其后是烘焙产物里的动画名；切换即 Play（编辑模式立刻可见）。</summary>
        void DrawAnimationPopup(SerializedProperty prop)
        {
            var self = target as Hao2DGpu;
            var asset = self != null ? self.asset : null;

            var names = BuildAnimationNames(asset);
            var options = new List<string> { "None" };
            options.AddRange(names);

            EditorGUI.BeginChangeCheck();
            int newIdx = EditorGUILayout.Popup("Animation", PopupIndex(names, prop.stringValue), options.ToArray());
            if (EditorGUI.EndChangeCheck())
            {
                string picked = newIdx <= 0 ? "" : names[newIdx - 1];
                foreach (var obj in targets)
                {
                    var c = obj as Hao2DGpu;
                    if (c == null) continue;
                    Undo.RecordObject(c, "Hao2D GPU Animation");
                    c.animation = picked;       // 立即切换动画（空串 = Stop）
                    EditorUtility.SetDirty(c);
                }
                prop.stringValue = picked;
                Hao2DEditorGUI.RequestPreviewRepaint();
            }

            if (asset == null)
                EditorGUILayout.HelpBox("请先指定 Hao2DGpuAsset（在 .hao2d 上右键 → Hao2D/GPU Instancing/烘焙 GPU 资产…）。", MessageType.Info);
            else if (names.Count == 0)
                EditorGUILayout.HelpBox("该产物没有烘焙任何动画。", MessageType.Warning);
            else if (string.IsNullOrEmpty(prop.stringValue))
                EditorGUILayout.HelpBox("还没有选择动画：Animation 为空时不会渲染任何内容（进入播放模式也不会显示）。" +
                    "点下方播放控制的「播放」会自动用第一个动画，也可以在这里直接选一个。", MessageType.Info);
        }

        static List<string> BuildAnimationNames(Hao2DGpuAsset asset)
        {
            var names = new List<string>();
            if (asset == null || asset.animations == null) return names;
            for (int i = 0; i < asset.animations.Length; ++i)
            {
                var a = asset.animations[i];
                if (!string.IsNullOrEmpty(a.name)) names.Add(a.name);
            }
            return names;
        }

        static int PopupIndex(List<string> names, string current)
        {
            if (string.IsNullOrEmpty(current)) return 0;
            int i = names.IndexOf(current);
            return i >= 0 ? i + 1 : 0;
        }

        // ---------------------------------------------------------------- 产物状态

        /// <summary>烘焙产物自检：没烘焙 / 没烘全 / 材质缺失都直接在这里说清楚，不用翻日志。</summary>
        static void DrawAssetStatus(Hao2DGpuAsset a)
        {
            if (a == null)
            {
                EditorGUILayout.HelpBox("还没有指定 GPU 烘焙产物：选中 .hao2d 资源 → 右键 " +
                    "Assets/Hao2D/GPU Instancing/烘焙 GPU 资产…，再把生成的 <名称>_Gpu.asset 拖到这里。", MessageType.Info);
                return;
            }

            if (!a.IsValid)
            {
                EditorGUILayout.HelpBox("\"" + a.name + "\" 不是可用的 GPU 产物（缺少模板 Mesh / 位置纹理 / 动画 / 子网格），" +
                    "请重新烘焙。", MessageType.Error);
                return;
            }

            EditorGUI.indentLevel++;
            EditorGUILayout.LabelField("产物状态", EditorStyles.boldLabel);
            EditorGUILayout.LabelField("模板顶点", a.vertexCount.ToString());
            EditorGUILayout.LabelField("总帧数", a.totalFrames + "（" + a.bakeFps.ToString("0.#") + " fps）");
            EditorGUILayout.LabelField("子网格 / 材质", a.subMeshes.Length + " / " + (a.materials != null ? a.materials.Length : 0));

            long bytes = (long)a.vertexCount * a.totalFrames * (a.colorsBaked ? 12L : 8L);
            string texInfo = "位置 " + (a.animTex != null ? a.animTex.width + "x" + a.animTex.height : "-");
            if (a.colorTex != null) texInfo += "   颜色 " + a.colorTex.width + "x" + a.colorTex.height;
            EditorGUILayout.LabelField("纹理", texInfo);
            EditorGUILayout.LabelField("显存估算", "≈ " + (bytes / 1024f / 1024f).ToString("0.00") + " MB" +
                (a.colorsBaked ? "（含逐帧顶点色）" : "（静态顶点色）"));

            int missingMats = 0;
            if (a.materials != null)
                for (int i = 0; i < a.materials.Length; ++i) if (a.materials[i] == null) ++missingMats;
            if (a.materials == null || a.materials.Length == 0 || missingMats > 0)
                EditorGUILayout.HelpBox("有材质槽为空（未生成或引用丢失），实例不会被绘制；请重新烘焙产物以生成材质。", MessageType.Warning);

            if (a.source == null)
                EditorGUILayout.HelpBox("产物没有记录来源 .hao2d（重新转换 / 移动过资源时会这样），不影响渲染，但无法据此回溯源资源。", MessageType.Info);

            EditorGUI.indentLevel--;
        }

        // ---------------------------------------------------------------- 渲染路径

        /// <summary>渲染路径说明：两种模式的差别与各自限制，直接在 Inspector 里讲清楚。</summary>
        static void DrawRenderModeInfo(Hao2DGpu c)
        {
            EditorGUILayout.Space();

            // Renderer 模式会占用本对象上的 MeshRenderer，与 Hao2DRenderer（同样要 MeshFilter/MeshRenderer）冲突
            if (c.renderMode == GpuRenderMode.Renderer && c.GetComponent<Hao2DRenderer>() != null)
                EditorGUILayout.HelpBox("同一对象上还挂着 Hao2DRenderer：两者都要用 MeshFilter / MeshRenderer，" +
                    "会互相覆盖。请一个对象只保留一个渲染组件。", MessageType.Error);

            if (c.renderMode == GpuRenderMode.Renderer)
            {
                EditorGUILayout.LabelField("渲染路径", "Renderer（MeshRenderer + MaterialPropertyBlock）");
                EditorGUILayout.HelpBox("排序 / 视锥剔除 / GPU Instancing 由 Unity 负责：Sorting Layer、Sorting Order、" +
                    "position 与 SpriteRenderer 行为一致，可与 Sprite 等透明物体正确穿插。\n" +
                    "targetCamera 在此模式下无效（请改用 layer + 相机 Culling Mask）。", MessageType.None);
            }
            else
            {
                EditorGUILayout.LabelField("渲染路径", "InstancedBatch（DrawMeshInstanced）");
                EditorGUILayout.HelpBox("CPU 开销最低（同资产一次提交），但跨材质 / 跨资产的层叠顺序不受排序键控制，" +
                    "也无法与 Sprite 等其它渲染器穿插。\n同一资产内部的 Sorting Layer / Sorting Order / position 仍然精确生效。",
                    MessageType.Warning);
            }
        }

        // ---------------------------------------------------------------- 播放控制

        /// <summary>轻量播放控制：编辑模式下也能定格看某一帧（方便与 Hao2DRenderer 对照）。</summary>
        void DrawPlayback(Hao2DGpu c)
        {
            EditorGUILayout.Space();
            EditorGUILayout.LabelField("播放控制", EditorStyles.boldLabel);

            var a = c.asset;
            bool ready = a != null && a.IsValid;

            using (new EditorGUI.DisabledScope(!ready))
            {
                EditorGUILayout.BeginHorizontal();
                if (GUILayout.Button(c.isPlaying ? "重播" : "播放", GUILayout.Height(22f)))
                {
                    string name = c.currentAnimation;
                    if (string.IsNullOrEmpty(name)) name = c.animation;
                    if (string.IsNullOrEmpty(name)) name = FirstAnimationName(a);
                    if (!string.IsNullOrEmpty(name))
                    {
                        Undo.RecordObject(c, "Hao2D GPU Play");
                        c.Play(name, c.loop);
                        Hao2DEditorGUI.RequestPreviewRepaint();
                    }
                }
                using (new EditorGUI.DisabledScope(!c.isPlaying))
                {
                    if (GUILayout.Button("停止", GUILayout.Height(22f)))
                    {
                        Undo.RecordObject(c, "Hao2D GPU Stop");
                        c.Stop();
                        Hao2DEditorGUI.RequestPreviewRepaint();
                    }
                }
                EditorGUILayout.EndHorizontal();

                if (c.isPlaying)
                {
                    EditorGUI.BeginChangeCheck();
                    bool paused = EditorGUILayout.ToggleLeft("暂停（定格当前帧）", c.paused);
                    if (EditorGUI.EndChangeCheck()) { c.paused = paused; Hao2DEditorGUI.RequestPreviewRepaint(); }

                    float dur = c.duration;
                    if (dur > 0f)
                    {
                        EditorGUI.BeginChangeCheck();
                        float nt = EditorGUILayout.Slider("进度", c.normalizedTime, 0f, 1f);
                        if (EditorGUI.EndChangeCheck())
                        {
                            c.paused = true;                 // 拖动即定格，免得被时间线立刻覆盖
                            c.normalizedTime = nt;
                            Hao2DEditorGUI.RequestPreviewRepaint();
                        }
                        EditorGUILayout.LabelField("时间", c.time.ToString("0.###") + " / " + dur.ToString("0.###") + " s");
                    }

                    DrawCrossFadeRow(c, a);
                }
            }

            if (!ready)
                EditorGUILayout.HelpBox("指定有效的 GPU 产物后即可在这里播放 / 定格预览。", MessageType.Info);
        }

        /// <summary>CrossFade 试用行：选目标动画 + 时长，点一下就能看过渡效果。</summary>
        void DrawCrossFadeRow(Hao2DGpu c, Hao2DGpuAsset a)
        {
            var names = BuildAnimationNames(a);
            if (names.Count == 0) return;

            EditorGUILayout.BeginHorizontal();
            EditorGUI.BeginChangeCheck();
            float dur = Mathf.Max(0f, EditorGUILayout.FloatField("淡入淡出(秒)", EditorPrefs.GetFloat(CrossFadePrefKey, 0.25f)));
            if (EditorGUI.EndChangeCheck()) EditorPrefs.SetFloat(CrossFadePrefKey, dur);

            int cur = PopupIndex(names, c.currentAnimation);
            int pick = EditorGUILayout.Popup(Mathf.Max(cur, 0), names.ToArray(), GUILayout.Width(96f));
            if (GUILayout.Button("CrossFade", GUILayout.Width(90f)))
            {
                Undo.RecordObject(c, "Hao2D GPU CrossFade");
                c.CrossFade(names[pick], dur);
                Hao2DEditorGUI.RequestPreviewRepaint();
            }
            EditorGUILayout.EndHorizontal();
        }

        static string FirstAnimationName(Hao2DGpuAsset a)
        {
            if (a == null || a.animations == null) return null;
            for (int i = 0; i < a.animations.Length; ++i)
                if (!string.IsNullOrEmpty(a.animations[i].name)) return a.animations[i].name;
            return null;
        }
    }
}
