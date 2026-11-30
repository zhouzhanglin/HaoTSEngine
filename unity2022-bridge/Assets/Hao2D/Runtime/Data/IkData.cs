using System;

namespace Hao2D
{
    /// <summary>
    /// IK 约束：1~2 根骨骼链朝目标骨骼旋转。
    /// </summary>
    [Serializable]
    public struct IkData
    {
        public string name;
        public int[] boneIndices;        // 1 或 2 根
        public int targetBoneIndex;
        public float mix;                // 0~1
        public sbyte bendSign;           // 弯曲方向 +1/-1（转换器按来源语义算好，运行期直接用）
        public bool useBoneLength;       // l1 取 bone.length×|scale|（DB）还是骨原点实际距离（Spine）
    }
}
