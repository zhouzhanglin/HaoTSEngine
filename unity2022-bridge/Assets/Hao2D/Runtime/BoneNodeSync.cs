using System.Collections.Generic;
using Unity.Mathematics;
using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// 骨骼节点跟随器：挂在「骨骼节点容器」上（一般是角色节点的子物体，由生成器创建）。
    /// 容器下带 <see cref="BoneNodeMarker"/> 的节点里，**只有森林的根**需要每帧跟随：
    /// 子骨骼节点由 Unity 自身的父子层级跟随（零额外计算），所以哪怕选了 100 根骨骼也很便宜。
    ///
    /// 坐标系：容器是角色节点的子物体、Local 为 0/identity，所以容器局部空间 = 骨架局部空间。
    /// 根节点写的是「骨架单位」的 Local 姿态；Hao2DUGUI 下容器 LocalScale 会被自动设为 uiScale，
    /// 这样节点位置与屏幕上渲染出来的角色严格对齐（世界空间的 Hao2DRenderer 不缩放）。
    /// </summary>
    [ExecuteAlways]
    [DisallowMultipleComponent]
    [AddComponentMenu("Hao2D/Bone Node Sync（骨骼节点跟随）")]
    public class BoneNodeSync : MonoBehaviour
    {
        [Tooltip("要生成/跟随的骨骼名（生成器按它建节点；运行期按名字解析骨骼）")]
        public string[] selectedBones = System.Array.Empty<string>();

        [Tooltip("按骨骼父子层级生成节点（子骨骼靠层级自动跟随）；关闭则所选骨骼全部平铺在容器下")]
        public bool hierarchyMode = true;

        [Tooltip("节点是否跟随骨骼旋转（关闭则只跟随位置）")]
        public bool followRotation = true;

        [Tooltip("生成的节点名前缀，便于在 Hierarchy 里区分")]
        public string namePrefix = "";

        [Tooltip("选中本物体时，在 Scene 里画出所选骨骼的关节与连线")]
        public bool drawGizmos = true;

        [Tooltip("关节球半径（骨架单位）")]
        public float jointSize = 0.03f;

        Hao2DRenderer _renderer;
        Hao2DUGUI _graphic;
        Skeleton _skel;
        Hao2DAsset _asset;

        readonly Dictionary<string, int> _nameToIndex = new Dictionary<string, int>();
        readonly List<Transform> _roots = new List<Transform>();
        readonly List<int> _rootBones = new List<int>();
        readonly List<BoneNodeMarker> _markerBuf = new List<BoneNodeMarker>();
        readonly List<string> _missingBones = new List<string>();
        bool _dirty = true;
        int _lastChildCount = -1;
        bool _warnedOffset;
        bool _warnedOnGraphicRoot;

        /// <summary>本组件所在物体就是骨骼节点容器。</summary>
        public Transform Container => transform;

        void OnEnable() { CacheRefs(); _dirty = true; }
        void OnValidate() { _dirty = true; }

        /// <summary>层级被外部改动（生成/清除节点、手动改父级）后调用，下一帧重建跟随列表。</summary>
        public void Rebuild() { _dirty = true; }

        void LateUpdate() { SyncNow(); }

        /// <summary>立即把根节点对齐到当前姿态（生成器/编辑器在改完层级后调用，免得等到下一帧）。</summary>
        public void SyncNow()
        {
            if (!EnsureRefs()) return;
            SyncContainerScale();
            EnsureRoots();

            var wm = _skel.worldMatrices;
            var ws = _skel.worldScale;
            for (int i = 0; i < _roots.Count; ++i)
            {
                int b = _rootBones[i];
                var t = _roots[i];
                if (t == null) { _dirty = true; continue; }          // 节点被删掉了，下一帧重建
                if (b < 0 || b >= wm.Length) continue;

                float4x4 m = wm[b];
                t.localPosition = new Vector3(m.c3.x, m.c3.y, 0f);
                if (followRotation)
                    // 旋转取 X 轴方向（c0 = X 轴、c1 = Y 轴，列主序）。原来写成 Atan2(c1.y, c0.y)
                    // 得到的是 90°−θ 之类的错误角度；与 BoneNodeGenerator.ApplyLocal 的写法保持一致。
                    t.localRotation = Quaternion.Euler(0f, 0f, Mathf.Atan2(m.c0.y, m.c0.x) * Mathf.Rad2Deg);
                if (b < ws.Length) t.localScale = new Vector3(ws[b].x, ws[b].y, 1f);
            }

            WarnIfContainerOffset();
        }

        // ---- 引用 ----
        void CacheRefs()
        {
            _renderer = GetComponentInParent<Hao2DRenderer>();
            if (_renderer == null) _graphic = GetComponentInParent<Hao2DUGUI>();
        }

        bool EnsureRefs()
        {
            if (_renderer == null && _graphic == null) { CacheRefs(); if (_renderer == null && _graphic == null) return false; }

            var skel = _renderer != null ? _renderer.skeleton : (_graphic != null ? _graphic.skeleton : null);
            if (skel == null) return false;
            if (!ReferenceEquals(skel, _skel)) { _skel = skel; _dirty = true; }
            var asset = skel.asset;
            if (!ReferenceEquals(asset, _asset)) { _asset = asset; _dirty = true; }
            return true;
        }

        Skeleton CurrentSkeleton()
        {
            if (_renderer == null && _graphic == null) CacheRefs();
            if (_renderer != null) return _renderer.skeleton;
            if (_graphic != null) return _graphic.skeleton;
            return _skel;
        }

        /// <summary>
        /// 把「容器」缩放设成「骨架单位 → 目标空间」的换算系数，使骨骼节点与实际渲染出来的角色对齐：
        /// UGUI 用 <see cref="Hao2DUGUI.uiScale"/>（骨架单位 → UI 像素），世界空间用 <see cref="Hao2DRenderer.unitScale"/>。
        /// 只在容器是角色节点的<b>独立子物体</b>时生效；若本组件就挂在角色节点自己身上（还没生成容器），
        /// 绝不能去改它的缩放 —— 那是用户在 Inspector 里设置的显示缩放，改掉会让整个显示错乱。
        /// </summary>
        void SyncContainerScale()
        {
            Transform character = _graphic != null ? _graphic.transform : (_renderer != null ? _renderer.transform : null);
            if (character == null) return;
            if (transform == character) { WarnIfOnCharacterRoot(); return; }

            float s = _graphic != null
                ? Mathf.Max(0.0001f, _graphic.uiScale)
                : Mathf.Max(0.0001f, _renderer.EffectiveUnitScale());
            var ls = transform.localScale;
            if (!Mathf.Approximately(ls.x, s) || !Mathf.Approximately(ls.y, s))
                transform.localScale = new Vector3(s, s, 1f);
        }

        void WarnIfOnCharacterRoot()
        {
            if (_warnedOnGraphicRoot) return;
            _warnedOnGraphicRoot = true;
            Debug.LogWarning("[Hao2D] BoneNodeSync 挂在角色节点（Hao2DUGUI / Hao2DRenderer 所在物体）上：不会改动它的缩放" +
                "（那是你的显示缩放）。请在 Inspector 点『生成 / 更新节点』——会自动创建 BoneNodes 子容器并把本组件移过去，" +
                "之后骨骼节点才会按 uiScale / unitScale 与渲染出来的角色对齐。", this);
        }

        void WarnIfContainerOffset()
        {
            if (_warnedOffset) return;
            if (transform.localPosition == Vector3.zero && transform.localRotation == Quaternion.identity) return;
            _warnedOffset = true;
            Debug.LogWarning("[Hao2D] 骨骼节点容器「" + name + "」的 Local Position/Rotation 不是 0/identity，" +
                "骨骼节点会整体偏移。请让容器与角色节点对齐（位置 0、旋转 identity）。", this);
        }

        // ---- 跟随列表 ----
        void EnsureRoots()
        {
            int cc = transform.childCount;
            if (!_dirty && cc == _lastChildCount) return;
            _dirty = false;
            _lastChildCount = cc;

            _roots.Clear();
            _rootBones.Clear();
            _missingBones.Clear();
            if (_asset == null || _asset.bones == null) return;
            if (_nameToIndex.Count == 0) BuildNameIndex();

            _markerBuf.Clear();
            GetComponentsInChildren(true, _markerBuf);
            for (int i = 0; i < _markerBuf.Count; ++i)
            {
                var mk = _markerBuf[i];
                if (mk == null) continue;
                // 「根」= 向上到容器之间没有别的骨骼标记节点；其余靠 Unity 层级跟随
                if (HasMarkerAncestor(mk.transform)) continue;

                int b = ResolveBone(mk.boneName);
                if (b < 0)
                {
                    if (!string.IsNullOrEmpty(mk.boneName) && !_missingBones.Contains(mk.boneName)) _missingBones.Add(mk.boneName);
                    continue;
                }
                _roots.Add(mk.transform);
                _rootBones.Add(b);
            }

            if (_missingBones.Count > 0)
                Debug.LogWarning("[Hao2D] 骨骼节点容器「" + name + "」下有节点对应的骨骼名在 asset 里找不到（骨骼被重命名？）：" +
                    string.Join("、", _missingBones) + "。这些节点不会跟随。", this);
        }

        bool HasMarkerAncestor(Transform t)
        {
            for (var p = t.parent; p != null && p != transform; p = p.parent)
                if (p.GetComponent<BoneNodeMarker>() != null) return true;
            return false;
        }

        void BuildNameIndex()
        {
            _nameToIndex.Clear();
            var asset = _asset != null ? _asset : (CurrentSkeleton() != null ? CurrentSkeleton().asset : null);
            _asset = asset;
            if (asset == null || asset.bones == null) return;
            for (int i = 0; i < asset.bones.Length; ++i)
            {
                var n = asset.bones[i].name;
                if (!string.IsNullOrEmpty(n)) _nameToIndex[n] = i;
            }
        }

        int ResolveBone(string boneName)
        {
            if (string.IsNullOrEmpty(boneName)) return -1;
            if (_nameToIndex.Count == 0) BuildNameIndex();
            return _nameToIndex.TryGetValue(boneName, out var idx) ? idx : -1;
        }

        // ---- 只画所选骨骼 ----
        void OnDrawGizmosSelected()
        {
            if (!drawGizmos) return;
            var skel = CurrentSkeleton();
            var asset = skel != null ? skel.asset : null;
            if (asset == null || asset.bones == null || skel.worldMatrices == null) return;
            if (selectedBones == null || selectedBones.Length == 0) return;

            Transform root = _renderer != null ? _renderer.transform : (_graphic != null ? _graphic.transform : transform);
            if (root == null) return;
            if (_nameToIndex.Count == 0) { _asset = asset; BuildNameIndex(); }

            // 用 Gizmos.matrix 把「骨架单位」映射到世界，UGUI 下自动带上 uiScale
            float s = _graphic != null ? Mathf.Max(0.0001f, _graphic.uiScale) : 1f;
            var oldMatrix = Gizmos.matrix;
            var oldColor = Gizmos.color;
            Gizmos.matrix = root.localToWorldMatrix * Matrix4x4.Scale(new Vector3(s, s, 1f));
            Gizmos.color = new Color(0.2f, 0.9f, 1f, 0.95f);

            var wm = skel.worldMatrices;
            var bones = asset.bones;
            for (int i = 0; i < selectedBones.Length; ++i)
            {
                int b = ResolveBone(selectedBones[i]);
                if (b < 0 || b >= wm.Length) continue;
                Vector3 p = new Vector3(wm[b].c3.x, wm[b].c3.y, 0f);
                Gizmos.DrawSphere(p, jointSize);
                int pi = bones[b].parentIndex;                          // 连线连到真实父骨骼，便于看清层级
                if (pi >= 0 && pi < wm.Length)
                    Gizmos.DrawLine(p, new Vector3(wm[pi].c3.x, wm[pi].c3.y, 0f));
            }

            Gizmos.matrix = oldMatrix;
            Gizmos.color = oldColor;
        }
    }
}
