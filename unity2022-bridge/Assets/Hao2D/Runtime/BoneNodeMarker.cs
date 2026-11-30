using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// 标记「由 Hao2D 骨骼节点生成器创建」的节点，并记录它对应哪根骨骼。
    /// 只用于生成器的复用/清除，以及 <see cref="BoneNodeSync"/> 判断哪些节点需要被驱动（零渲染开销）。
    /// </summary>
    [DisallowMultipleComponent]
    [AddComponentMenu("Hao2D/Bone Node Marker（骨骼节点标记，由生成器添加）")]
    public class BoneNodeMarker : MonoBehaviour
    {
        [Tooltip("对应的骨骼名（Hao2DAsset.bones[i].name）")]
        public string boneName;
    }
}
