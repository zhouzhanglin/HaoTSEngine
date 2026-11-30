using System;
using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// 混合模式（DragonBones 与 Spine 的并集）。
    /// 不同 blend 不能合并到同一 sub-mesh。
    ///
    /// 没有 Mask：遮罩由 <see cref="AttachmentType.Clipping"/> 的多边形裁剪实现。
    /// 旧 .hao2d（Version 6 及更早）里的 Mask=5 在读取时按 Normal 处理，Below/None 各前移一位。
    /// </summary>
    public enum BlendMode
    {
        Normal = 0,
        Additive = 1,
        Multiply = 2,
        Screen = 3,
        Erase = 4,
        Below = 5,
        None = 6,
    }

    /// <summary>
    /// 插槽静态数据。一个插槽挂在一根骨骼上，承载若干附件显示。
    /// </summary>
    [Serializable]
    public struct SlotData
    {
        public string name;
        public int boneIndex;
        public Color color;
        public BlendMode blendMode;
        public int defaultDisplayIndex;
        public int defaultZOrder;
        public float z;                 // 非 UGUI 的深度偏移

        /// <summary>
        /// setup pose 里该插槽显示的附件名（Spine 的 slots[i].attachment；DragonBones 无此概念，为空）。
        /// 运行期在「当前合并皮肤」里按名字解析默认显示下标（见 MeshBuilder.SetupDisplayIndex），
        /// 也就是官方 SetSkin 之后按 setup 附件名重新取附件的那套语义；名字查不到才退回烘焙下标。
        /// </summary>
        public string setupAttachment;
    }
}
