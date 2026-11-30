using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// 编辑期骨架可视化：选中时画骨骼线段与关节（零额外 GameObject）。
    /// 挂在含 Hao2DRenderer 或 Hao2DUGUI 的对象上。
    /// </summary>
    [ExecuteAlways]
    public class SkeletonDebugger : MonoBehaviour
    {
        [Tooltip("是否画骨架")]
        public bool drawSkeleton = true;
        [Tooltip("关节球半径")]
        public float jointSize = 0.03f;

        Hao2DRenderer _renderer;
        Hao2DUGUI _graphic;

        void OnEnable()
        {
            _renderer = GetComponent<Hao2DRenderer>();
            if (_renderer == null) _graphic = GetComponent<Hao2DUGUI>();
        }

        Skeleton Skeleton => _renderer != null ? _renderer.skeleton : (_graphic != null ? _graphic.skeleton : null);

        void OnDrawGizmosSelected()
        {
            var skel = Skeleton;
            if (!drawSkeleton || skel == null || skel.asset == null) return;
            Transform root = _renderer != null ? _renderer.transform : (_graphic != null ? _graphic.transform : transform);

            // 骨骼矩阵是骨架世界单位：Renderer 要乘 unitScale，UGUI 要乘 uiScale（默认 100）才是显示坐标
            float s = 1f;
            if (_renderer != null) s = _renderer.EffectiveUnitScale();
            else if (_graphic != null) s = _graphic.uiScale > 0f ? _graphic.uiScale : 1f;

            Gizmos.color = new Color(1f, 0.4f, 0.2f, 0.9f);
            var bones = skel.asset.bones;
            var wm = skel.worldMatrices;
            for (int i = 0; i < bones.Length; ++i)
            {
                Vector3 p = root.TransformPoint(new Vector3(wm[i].c3.x * s, wm[i].c3.y * s, 0f));
                Gizmos.DrawSphere(p, jointSize * s);
                int pi = bones[i].parentIndex;
                if (pi >= 0)
                {
                    Vector3 pp = root.TransformPoint(new Vector3(wm[pi].c3.x * s, wm[pi].c3.y * s, 0f));
                    Gizmos.DrawLine(p, pp);
                }
            }
        }
    }
}
