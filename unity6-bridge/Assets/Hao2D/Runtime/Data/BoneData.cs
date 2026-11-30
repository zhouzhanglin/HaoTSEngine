using System;
using Unity.Mathematics;

namespace Hao2D
{
    /// <summary>
    /// 骨骼静态数据（来源转换器，已按拓扑序排好，parentIndex &lt; 自身）。
    /// 运行期只读，无 GameObject。
    /// </summary>
    [Serializable]
    public struct BoneData
    {
        public string name;
        public int parentIndex;          // -1 表示根骨骼
        public float2 localPosition;
        public float rotation;            // 角度（度）
        public float2 localScale;
        public float2 localShear;          // Spine 专属：shearX/shearY（角度，度）；DragonBones / 其它来源恒为 0
        public bool inheritRotation;
        public bool inheritScale;
        public float length;             // 骨骼长度，用于调试画骨架
    }
}
