using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// 运行期按需创建的骨骼代理：把一个 GameObject 对齐到某根骨骼的世界矩阵。
    /// 用于挂武器、IK 目标、对接外部系统。挂在 Hao2DRenderer/Hao2DUGUI 子物体上。
    /// </summary>
    [ExecuteAlways]
    public class BoneProxy : MonoBehaviour
    {
        [Tooltip("骨骼索引（见 Hao2DAsset.bones）")]
        public int boneIndex = -1;
        public bool followRotation = true;

        Hao2DRenderer _renderer;
        Hao2DUGUI _graphic;

        void OnEnable()
        {
            _renderer = GetComponentInParent<Hao2DRenderer>();
            if (_renderer == null) _graphic = GetComponentInParent<Hao2DUGUI>();
        }

        void LateUpdate()
        {
            Skeleton skel = _renderer != null ? _renderer.skeleton : (_graphic != null ? _graphic.skeleton : null);
            if (skel == null || boneIndex < 0 || boneIndex >= skel.worldMatrices.Length) return;
            var m = skel.worldMatrices[boneIndex];
            Transform root = _renderer != null ? _renderer.transform : (_graphic != null ? _graphic.transform : transform);
            Vector3 localPos = new Vector3(m.c3.x, m.c3.y, 0f);
            transform.position = root.TransformPoint(localPos);
            if (followRotation)
            {
                // 骨骼 X 轴方向 = 矩阵第一列 (c0.x, c0.y)；用第二列算出来的是 90°−θ，角度会错。
                // 这与 Hao2DMath.FK 里 worldRot 的算法一致（带 shear / 非均匀缩放时也是真实可视朝向）。
                float z = Mathf.Atan2(m.c0.y, m.c0.x) * Mathf.Rad2Deg;
                transform.rotation = root.rotation * Quaternion.Euler(0, 0, z);
            }
        }
    }
}
