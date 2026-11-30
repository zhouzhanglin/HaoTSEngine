using System.Collections.Generic;
using UnityEditor;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// <see cref="BoneNodeSync"/> 的 Inspector：从 asset 列出全部骨骼的缩进复选列表（带搜索），
    /// 一键「生成 / 更新节点」「清除跟随节点」。勾选数据存在组件上，生成物是真实的 GameObject。
    /// </summary>
    [CustomEditor(typeof(BoneNodeSync))]
    public class BoneNodeSyncEditor : UnityEditor.Editor
    {
        readonly List<string> _names = new List<string>();
        readonly List<int> _depths = new List<int>();
        readonly HashSet<string> _selected = new HashSet<string>();
        Hao2DAsset _cachedAsset;
        int _cachedCount = -1;

        string _search = "";
        bool _onlySelected;
        Vector2 _scroll;

        public override void OnInspectorGUI()
        {
            var sync = (BoneNodeSync)target;
            serializedObject.Update();

            var asset = BoneNodeGenerator.GetAsset(sync);
            var character = BoneNodeGenerator.GetCharacter(sync);

            if (character == null)
                EditorGUILayout.HelpBox("请把本组件挂在角色节点（含 Hao2DRenderer / Hao2DUGUI）之下。\n" +
                    "最简单的做法：在角色节点上 Add Component → Hao2D → Bone Node Sync，然后点『生成 / 更新节点』，" +
                    "会自动创建名为 BoneNodes 的子容器并把本组件移过去。", MessageType.Warning);
            else if (asset == null)
                EditorGUILayout.HelpBox("角色上还没有指定 Hao2DAsset。", MessageType.Warning);
            else if (sync.transform == character)
                EditorGUILayout.HelpBox("本组件目前挂在角色节点上（还没有独立容器）：点『生成 / 更新节点』会自动创建 BoneNodes 子容器并把组件移过去。\n" +
                    "在此之前它不会改动角色的缩放 / 显示，但也无法按 uiScale / unitScale 对齐骨骼节点。", MessageType.Info);
            else
                EditorGUILayout.HelpBox("容器：" + sync.name + "（角色：" + character.name + "）\n" +
                    "勾选骨骼后点『生成 / 更新节点』：只生成所选骨骼、默认按父子层级嵌套；" +
                    "运行期只有层级根节点跟随，子骨骼靠 Unity 层级自动跟随。可在节点下直接挂武器/特效。",
                    MessageType.None);

            // 勾选数据来自组件字段
            EnsureBoneList(asset);
            LoadSelection(sync);

            DrawOptions();
            EditorGUILayout.Space();

            bool doGenerate = false, doClear = false;
            bool changed = DrawBoneChecklist(asset);
            DrawButtons(character, asset, ref doGenerate, ref doClear);

            if (changed) WriteSelection(sync);

            serializedObject.ApplyModifiedProperties();

            if (doGenerate)
            {
                var s = BoneNodeGenerator.Generate(sync);
                if (s != null && s.gameObject != null)
                {
                    // 组件可能刚从角色节点被搬到容器上，选中新物体让 Inspector 跟着切过去
                    Selection.activeGameObject = s.gameObject;
                    EditorGUIUtility.PingObject(s.gameObject);
                }
            }
            if (doClear) BoneNodeGenerator.Clear(sync);
        }

        void DrawOptions()
        {
            EditorGUILayout.LabelField("选项", EditorStyles.boldLabel);
            EditorGUI.indentLevel++;
            DrawProp("hierarchyMode", "按父子层级生成");
            DrawProp("followRotation", "跟随旋转");
            DrawProp("namePrefix", "节点名前缀");
            DrawProp("drawGizmos", "选中时画所选骨骼");
            DrawProp("jointSize", "关节球半径（骨架单位）");
            EditorGUI.indentLevel--;
        }

        void DrawProp(string name, string label)
        {
            var p = serializedObject.FindProperty(name);
            if (p != null) EditorGUILayout.PropertyField(p, new GUIContent(label));
        }

        void EnsureBoneList(Hao2DAsset asset)
        {
            int count = asset != null && asset.bones != null ? asset.bones.Length : 0;
            if (ReferenceEquals(_cachedAsset, asset) && _cachedCount == count && _names.Count == count) return;
            _cachedAsset = asset;
            _cachedCount = count;
            BoneNodeGenerator.BuildBoneList(asset, _names, _depths);
        }

        void LoadSelection(BoneNodeSync sync)
        {
            _selected.Clear();
            if (sync.selectedBones == null) return;
            for (int i = 0; i < sync.selectedBones.Length; ++i)
                if (!string.IsNullOrEmpty(sync.selectedBones[i])) _selected.Add(sync.selectedBones[i]);
        }

        void WriteSelection(BoneNodeSync sync)
        {
            var arr = new string[_selected.Count];
            _selected.CopyTo(arr);
            System.Array.Sort(arr);                       // 输出稳定，便于 diff / 版本管理
            Undo.RecordObject(sync, "Hao2D 骨骼选择");
            sync.selectedBones = arr;
            EditorUtility.SetDirty(sync);

            var selProp = serializedObject.FindProperty("selectedBones");
            if (selProp != null)
            {
                selProp.arraySize = arr.Length;
                for (int i = 0; i < arr.Length; ++i) selProp.GetArrayElementAtIndex(i).stringValue = arr[i];
            }
        }

        /// <summary>画缩进复选列表；返回 true 表示勾选发生变化。</summary>
        bool DrawBoneChecklist(Hao2DAsset asset)
        {
            if (_names.Count == 0)
            {
                EditorGUILayout.HelpBox("asset 里没有骨骼。", MessageType.Info);
                return false;
            }

            EditorGUILayout.LabelField("骨骼（已选 " + _selected.Count + " / " + _names.Count + "）", EditorStyles.boldLabel);

            EditorGUILayout.BeginHorizontal();
            _search = EditorGUILayout.TextField(_search);
            if (GUILayout.Button("清空搜索", GUILayout.Width(64))) _search = "";
            EditorGUILayout.EndHorizontal();

            EditorGUILayout.BeginHorizontal();
            if (GUILayout.Button("全选（筛选结果）"))
            {
                for (int i = 0; i < _names.Count; ++i)
                    if (Match(i)) _selected.Add(_names[i]);
                return true;
            }
            if (GUILayout.Button("全部清空")) { _selected.Clear(); return true; }
            _onlySelected = GUILayout.Toggle(_onlySelected, "仅显示已选", GUI.skin.button, GUILayout.Width(90));
            EditorGUILayout.EndHorizontal();

            // 先数一遍可见项，用于滚动区高度
            int visible = 0;
            for (int i = 0; i < _names.Count; ++i) if (Match(i)) visible++;
            float height = Mathf.Clamp(visible * 20f + 8f, 40f, 280f);

            bool changed = false;
            _scroll = EditorGUILayout.BeginScrollView(_scroll, GUILayout.Height(height));
            for (int i = 0; i < _names.Count; ++i)
            {
                if (!Match(i)) continue;
                string boneName = string.IsNullOrEmpty(_names[i]) ? "[未命名骨骼 " + i + "]" : _names[i];
                bool cur = _selected.Contains(_names[i]);

                EditorGUILayout.BeginHorizontal();
                GUILayout.Space(Mathf.Min(_depths[i], 12) * 12f);
                bool now = EditorGUILayout.ToggleLeft(boneName, cur);
                EditorGUILayout.EndHorizontal();

                if (now != cur)
                {
                    if (now) _selected.Add(_names[i]); else _selected.Remove(_names[i]);
                    changed = true;
                }
            }
            EditorGUILayout.EndScrollView();
            return changed;
        }

        bool Match(int i)
        {
            if (_onlySelected && !_selected.Contains(_names[i])) return false;
            if (string.IsNullOrEmpty(_search)) return true;
            var n = _names[i];
            return !string.IsNullOrEmpty(n) && n.IndexOf(_search, System.StringComparison.OrdinalIgnoreCase) >= 0;
        }

        void DrawButtons(Transform character, Hao2DAsset asset, ref bool doGenerate, ref bool doClear)
        {
            EditorGUILayout.Space();
            bool ok = character != null && asset != null;
            using (new EditorGUI.DisabledScope(!ok))
            {
                EditorGUILayout.BeginHorizontal();
                if (GUILayout.Button("生成 / 更新节点", GUILayout.Height(24))) doGenerate = true;
                if (GUILayout.Button("清除跟随节点", GUILayout.Height(24), GUILayout.Width(120))) doClear = true;
                EditorGUILayout.EndHorizontal();
            }
            EditorGUILayout.LabelField("改完勾选后点『生成 / 更新节点』。清除只删生成器创建的节点；" +
                "若某个节点下已挂了你自己的子物体，该节点会保留为普通节点（不再跟随）。", EditorStyles.miniLabel);
            EditorGUILayout.LabelField("编辑模式下切换动画时节点会自动跟随（ExecuteAlways）。", EditorStyles.miniLabel);
        }
    }
}
