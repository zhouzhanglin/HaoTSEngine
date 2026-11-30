using System.Collections.Generic;
using Unity.Mathematics;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// 骨骼节点生成器（编辑期一次性，可撤销、可存盘）：
    /// 把勾选的骨骼生成为真实的 GameObject 节点（默认按骨骼父子层级嵌套、只包含所选骨骼），
    /// 挂在角色节点下的容器里，可直接在其下挂武器/特效/子物体。
    ///
    /// 运行期只有「生成森林的根」由 <see cref="BoneNodeSync"/> 驱动，子骨骼节点靠 Unity 层级自动跟随。
    /// </summary>
    internal static class BoneNodeGenerator
    {
        public const string DefaultContainerName = "BoneNodes";
        const string UndoName = "Hao2D 骨骼节点";
        const string ShowBonesUndoName = "Hao2D 显示骨骼";

        // ---------------------------------------------------------------- 对外入口

        /// <summary>生成 / 更新所选骨骼的节点。返回真正承载数据的组件（挂在角色节点上时会被移入容器）。</summary>
        public static BoneNodeSync Generate(BoneNodeSync sync)
        {
            if (sync == null) return null;

            var character = GetCharacter(sync);
            var asset = GetAsset(sync);
            if (character == null)
            {
                Debug.LogWarning("[Hao2D] 找不到角色的 Hao2DRenderer / Hao2DUGUI。骨骼节点容器需要挂在角色节点（或其子物体）下。", sync);
                return null;
            }
            if (asset == null || asset.bones == null || asset.bones.Length == 0)
            {
                Debug.LogWarning("[Hao2D] 角色还没有骨架数据：请先在 Hao2DRenderer / Hao2DUGUI 上指定 Hao2DAsset。", sync);
                return null;
            }

            sync = EnsureContainer(sync, character);          // 组件若挂在角色节点上，自动下沉到容器的子物体
            var container = sync.transform;

            int undoGroup = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(UndoName);

            var bones = asset.bones;
            var nameToIndex = new Dictionary<string, int>();
            for (int i = 0; i < bones.Length; ++i)
                if (!string.IsNullOrEmpty(bones[i].name)) nameToIndex[bones[i].name] = i;

            // 选中集合：按骨骼下标升序（骨骼数组已拓扑序，父一定排在子前面）
            var selected = new List<int>();
            var unknown = new List<string>();
            if (sync.selectedBones != null)
                for (int i = 0; i < sync.selectedBones.Length; ++i)
                {
                    var n = sync.selectedBones[i];
                    if (string.IsNullOrEmpty(n)) continue;
                    if (nameToIndex.TryGetValue(n, out var idx)) { if (!selected.Contains(idx)) selected.Add(idx); }
                    else unknown.Add(n);
                }
            selected.Sort();
            if (unknown.Count > 0)
                Debug.LogWarning("[Hao2D] 这些骨骼名在 asset 里不存在，已跳过：" + string.Join("、", unknown), sync);

            var isSel = new bool[bones.Length];
            for (int i = 0; i < selected.Count; ++i) isSel[selected[i]] = true;

            // 现有节点（复用，避免重复生成；也用于保留用户手挂的子物体）
            var existing = new List<BoneNodeMarker>();
            container.GetComponentsInChildren(true, existing);
            var nodeOfBone = new Dictionary<string, Transform>();
            for (int i = 0; i < existing.Count; ++i)
            {
                var mk = existing[i];
                if (mk == null || string.IsNullOrEmpty(mk.boneName)) continue;
                if (!nodeOfBone.ContainsKey(mk.boneName)) nodeOfBone[mk.boneName] = mk.transform;
            }

            var worldSetup = ComputeSetupWorld(asset);

            for (int k = 0; k < selected.Count; ++k)
            {
                int i = selected[k];
                string boneName = bones[i].name;
                if (string.IsNullOrEmpty(boneName)) continue;

                if (!nodeOfBone.TryGetValue(boneName, out var node) || node == null)
                {
                    var go = new GameObject(sync.namePrefix + boneName);
                    Undo.RegisterCreatedObjectUndo(go, UndoName);
                    Undo.SetTransformParent(go.transform, container, UndoName);
                    var mk = Undo.AddComponent<BoneNodeMarker>(go);
                    mk.boneName = boneName;
                    node = go.transform;
                }
                nodeOfBone[boneName] = node;

                // 镜像父级：最近的“已选中祖先”，且链路上每一级都遵守标准继承（否则只能挂到容器下）
                int parentBone = FindMirrorParent(bones, isSel, i, sync.hierarchyMode);
                Transform wantParent = container;
                if (parentBone >= 0 && nodeOfBone.TryGetValue(bones[parentBone].name, out var pn) && pn != null)
                    wantParent = pn;
                if (node.parent != wantParent) Undo.SetTransformParent(node, wantParent, UndoName);

                // 本地变换 = 相对镜像父级（父级未选中时用 setup 世界变换；根节点运行期会被跟随覆盖）
                float4x4 local = worldSetup == null ? float4x4.identity
                    : (parentBone >= 0 ? math.mul(math.inverse(worldSetup[parentBone]), worldSetup[i]) : worldSetup[i]);
                ApplyLocal(node, local);
            }

            // 取消勾选的旧节点
            for (int i = 0; i < existing.Count; ++i)
            {
                var mk = existing[i];
                if (mk == null || string.IsNullOrEmpty(mk.boneName)) continue;
                if (nameToIndex.TryGetValue(mk.boneName, out var idx) && isSel[idx]) continue;
                RemoveNode(mk);
            }

            sync.Rebuild();
            sync.SyncNow();                                   // 立刻对齐到当前姿态，不用等下一帧
            EditorUtility.SetDirty(sync);
            if (sync.gameObject.scene.IsValid()) EditorSceneManager.MarkSceneDirty(sync.gameObject.scene);
            Undo.CollapseUndoOperations(undoGroup);
            return sync;
        }

        /// <summary>
        /// 「显示骨骼」按钮的实现：确保角色节点下存在默认容器（BoneNodes），并选中 / Ping 它。
        /// - 已存在：只选中，不做任何改动；
        /// - 不存在：新建（可撤销），自动挂上 <see cref="BoneNodeSync"/> 并默认勾选 asset 的全部骨骼
        ///   —— 选中后 Scene 视图立刻画出整副骨架，再点该组件的『生成 / 更新节点』即得真实节点。
        /// </summary>
        public static Transform ShowBones(Transform character)
        {
            if (character == null) return null;

            int undoGroup = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(ShowBonesUndoName);

            var container = character.Find(DefaultContainerName);
            if (container == null)
            {
                container = CreateContainer(character, true);
                SelectAllBones(container.GetComponent<BoneNodeSync>(), GetAsset(character));
                if (container.gameObject.scene.IsValid()) EditorSceneManager.MarkSceneDirty(container.gameObject.scene);
            }
            else if (container.GetComponentInChildren<BoneNodeSync>(true) == null)
            {
                // 容器是手建的普通节点：补挂一个跟随器（否则没有任何可视效果），其余不动
                var sync = Undo.AddComponent<BoneNodeSync>(container.gameObject);
                SelectAllBones(sync, GetAsset(character));
                EditorUtility.SetDirty(sync);
                if (container.gameObject.scene.IsValid()) EditorSceneManager.MarkSceneDirty(container.gameObject.scene);
            }

            Undo.CollapseUndoOperations(undoGroup);

            Selection.activeGameObject = container.gameObject;
            EditorGUIUtility.PingObject(container.gameObject);
            SceneView.RepaintAll();                       // 让 Gizmos 立刻画出来
            return container;
        }

        /// <summary>把 asset 里所有骨骼名写进 selectedBones（跳过空名），便于一键查看整副骨架。</summary>
        static void SelectAllBones(BoneNodeSync sync, Hao2DAsset asset)
        {
            if (sync == null || asset == null || asset.bones == null) return;
            var names = new List<string>(asset.bones.Length);
            for (int i = 0; i < asset.bones.Length; ++i)
            {
                var n = asset.bones[i].name;
                if (!string.IsNullOrEmpty(n)) names.Add(n);
            }
            sync.selectedBones = names.ToArray();
            EditorUtility.SetDirty(sync);
        }

        /// <summary>清除容器下所有由生成器创建的节点（保留勾选列表，便于再次生成）。</summary>
        public static void Clear(BoneNodeSync sync)
        {
            if (sync == null) return;

            int undoGroup = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(UndoName);

            var markers = new List<BoneNodeMarker>();
            sync.transform.GetComponentsInChildren(true, markers);
            for (int i = 0; i < markers.Count; ++i) RemoveNode(markers[i]);

            sync.Rebuild();
            EditorUtility.SetDirty(sync);
            if (sync.gameObject.scene.IsValid()) EditorSceneManager.MarkSceneDirty(sync.gameObject.scene);
            Undo.CollapseUndoOperations(undoGroup);
        }

        // ---------------------------------------------------------------- 供 Inspector 使用

        /// <summary>取角色上的 Hao2DAsset（编辑期直接读组件的 asset 字段，不依赖运行期骨架）。</summary>
        internal static Hao2DAsset GetAsset(BoneNodeSync sync)
        {
            if (sync == null) return null;
            var r = sync.GetComponentInParent<Hao2DRenderer>();
            if (r != null) return r.asset;
            var g = sync.GetComponentInParent<Hao2DUGUI>();
            return g != null ? g.asset : null;
        }

        /// <summary>取角色节点上的 Hao2DAsset（角色节点版本）。</summary>
        internal static Hao2DAsset GetAsset(Transform character)
        {
            if (character == null) return null;
            var r = character.GetComponent<Hao2DRenderer>();
            if (r != null) return r.asset;
            var g = character.GetComponent<Hao2DUGUI>();
            return g != null ? g.asset : null;
        }

        /// <summary>角色节点（带 Hao2DRenderer / Hao2DUGUI 的那个物体）。</summary>
        internal static Transform GetCharacter(BoneNodeSync sync)
        {
            if (sync == null) return null;
            var r = sync.GetComponentInParent<Hao2DRenderer>();
            if (r != null) return r.transform;
            var g = sync.GetComponentInParent<Hao2DUGUI>();
            return g != null ? g.transform : null;
        }

        /// <summary>列出全部骨骼名与层级深度（供 Inspector 画缩进复选列表）。</summary>
        internal static void BuildBoneList(Hao2DAsset asset, List<string> names, List<int> depths)
        {
            names.Clear();
            depths.Clear();
            if (asset == null || asset.bones == null) return;
            var bones = asset.bones;
            for (int i = 0; i < bones.Length; ++i)
            {
                int d = 0, p = bones[i].parentIndex, guard = 0;
                while (p >= 0 && p < bones.Length && guard++ < 512) { d++; p = bones[p].parentIndex; }
                names.Add(bones[i].name);
                depths.Add(d);
            }
        }

        // ---------------------------------------------------------------- 内部实现

        /// <summary>
        /// 新建默认容器（BoneNodes）：Local 归零、缩放 1，可选顺带挂上 <see cref="BoneNodeSync"/>。
        /// 调用方负责撤销分组与场景标脏。
        /// </summary>
        static Transform CreateContainer(Transform character, bool addSync)
        {
            var go = new GameObject(DefaultContainerName);
            Undo.RegisterCreatedObjectUndo(go, UndoName);
            Undo.SetTransformParent(go.transform, character, UndoName);
            go.transform.localPosition = Vector3.zero;
            go.transform.localRotation = Quaternion.identity;
            go.transform.localScale = Vector3.one;
            if (addSync) Undo.AddComponent<BoneNodeSync>(go);
            return go.transform;
        }

        /// <summary>组件挂在角色节点上时，自动创建/复用一个名为 BoneNodes 的子物体并把组件搬过去。</summary>
        static BoneNodeSync EnsureContainer(BoneNodeSync sync, Transform character)
        {
            if (sync.transform != character) return sync;

            var child = character.Find(DefaultContainerName);
            if (child == null) child = CreateContainer(character, false);

            var target = child.GetComponent<BoneNodeSync>();
            if (target == null)
            {
                target = Undo.AddComponent<BoneNodeSync>(child.gameObject);
                EditorUtility.CopySerialized(sync, target);      // 带上已勾选的骨骼列表等设置
            }
            Undo.DestroyObjectImmediate(sync);                   // 角色节点上的那份移除，避免两处数据
            EditorUtility.SetDirty(target);
            return target;
        }

        /// <summary>
        /// 最近的可作为镜像父级的“已选中祖先”：要求链路上每一级都遵守标准继承
        /// （inheritRotation / inheritScale 都为 true），否则父子关系无法用 Unity 层级表达 → 挂到容器下。
        /// </summary>
        static int FindMirrorParent(BoneData[] bones, bool[] isSel, int bone, bool hierarchyMode)
        {
            if (!hierarchyMode) return -1;
            int child = bone;
            int p = bones[child].parentIndex;
            while (p >= 0 && p < bones.Length)
            {
                if (!bones[child].inheritRotation || !bones[child].inheritScale) return -1;
                if (isSel[p]) return p;
                child = p;
                p = bones[p].parentIndex;
            }
            return -1;
        }

        /// <summary>删除节点；若其下已有用户手挂的子物体，则保留节点本身（只去掉标记，不再跟随）。</summary>
        static void RemoveNode(BoneNodeMarker mk)
        {
            if (mk == null) return;
            var t = mk.transform;
            if (HasUserChildren(t))
            {
                Debug.LogWarning("[Hao2D] 节点「" + t.name + "」下有你手动添加的子物体，已保留为普通节点（不再跟随骨骼）。", t);
                Undo.DestroyObjectImmediate(mk);
                return;
            }
            Undo.DestroyObjectImmediate(t.gameObject);
        }

        static bool HasUserChildren(Transform t)
        {
            for (int i = 0; i < t.childCount; ++i)
                if (t.GetChild(i).GetComponent<BoneNodeMarker>() == null) return true;
            return false;
        }

        /// <summary>用转换期同一套 FK 算 setup 世界矩阵（与运行期骨架的初始姿态一致）。</summary>
        static float4x4[] ComputeSetupWorld(Hao2DAsset asset)
        {
            var bones = asset.bones;
            if (bones == null || bones.Length == 0) return null;
            var lp = new float2[bones.Length];
            var lr = new float[bones.Length];
            var ls = new float2[bones.Length];
            var lsh = new float2[bones.Length];
            for (int i = 0; i < bones.Length; ++i)
            {
                lp[i] = bones[i].localPosition;
                lr[i] = bones[i].rotation;
                ls[i] = bones[i].localScale;
                lsh[i] = bones[i].localShear;
            }
            return Hao2DConvertUtil.ComputeWorldMatrices(bones, lp, lr, ls, asset.dataType == AnimType.Spine, lsh);
        }

        static void ApplyLocal(Transform t, float4x4 m)
        {
            t.localPosition = new Vector3(m.c3.x, m.c3.y, 0f);
            // 旋转取 X 轴方向（c0 = X 轴、c1 = Y 轴，列主序）。原来写成 Atan2(c1.y, c0.y)
            // 等于把 (cosθ·sy, sinθ·sx) 当坐标用，得到的是 90°−θ 之类的错误角度。
            t.localRotation = Quaternion.Euler(0f, 0f, Mathf.Atan2(m.c0.y, m.c0.x) * Mathf.Rad2Deg);
            // 缩放取两列长度；镜像（行列式 < 0）把符号放回 X，与运行期 Skeleton.worldScale 一致
            float sx = math.length(m.c0.xy), sy = math.length(m.c1.xy);
            if (m.c0.x * m.c1.y - m.c1.x * m.c0.y < 0f) sx = -sx;
            t.localScale = new Vector3(sx, sy, 1f);
        }
    }
}
