using System;
using Unity.Mathematics;
using UnityEngine;

namespace Hao2D
{
    public enum AttachmentType
    {
        Region = 0,        // 普通图片（四边形）
        Mesh = 1,          // 网格（含权重蒙皮）
        LinkedMesh = 2,    // 引用其它皮肤里的网格
        BoundingBox = 3,   // 碰撞/区域，不参与渲染
        Clipping = 4,      // 多边形遮罩（Spine ClippingAttachment）：自身不渲染，裁剪后续附件
        /// <summary>
        /// 嵌套骨架：本附件不产生几何，而是在 <see cref="AttachmentData.subArmature"/> 指定的
        /// **另一个 Hao2DAsset** 上渲染一个子骨架实例（见 Hao2DRenderer 的 nestedAssets）。
        /// 与 DragonBones 的 slot display type = "armature" 对应。
        /// </summary>
        Armature = 5,
    }

    /// <summary>
    /// 单顶点的骨骼权重（固定 4 骨骼，转换器把多权重归并到前 4 个并归一化）。
    /// 每个骨骼带各自的局部坐标（lx,ly）：运行期 vertex = Σ boneMatrix[bk]·(lxk,lyk)·wk。
    /// Spine 直接给每骨骼局部坐标；DB 顶点是世界坐标，转换器用 bindpose 反算成每骨骼局部。
    /// </summary>
    [Serializable]
    public struct VertexWeight
    {
        public int b0, b1, b2, b3;
        public float lx0, ly0, lx1, ly1, lx2, ly2, lx3, ly3;
        public float w0, w1, w2, w3;
    }

    /// <summary>
    /// 附件数据：插槽的某种显示内容。
    /// Region：用 size 生成 4 顶点四边形；Mesh：自带 vertices/uvs/triangles/weights。
    /// </summary>
    [Serializable]
    public struct AttachmentData
    {
        public string name;
        public AttachmentType type;

        public float2 position;          // 相对挂载骨骼的局部偏移（**骨骼空间**，会被骨骼旋转带着转）
        public float rotation;           // 度
        public float2 scale;
        public float2 size;              // Region 的显示尺寸（宽,高）= 图集区域（裁剪后）尺寸

        /// <summary>
        /// Region 的内容中心相对「未裁剪原图中心」的位移，单位与世界一致（已按 PPU 换算），
        /// 表达在**附件局部轴**上（旋转/缩放之前）。
        /// <para>
        /// 渲染时叠加在四边形的局部角点上（见 <c>MeshBuilder.EmitRegion</c>），**不能**并进
        /// <see cref="position"/> —— 那是骨骼空间的量，会被**骨骼**的旋转带着转，而裁剪偏移只该跟
        /// **附件自己**的旋转走。并进 position 的后果是零件被骨骼转偏（例如 Rooster 的下嘴跑到上嘴上方）。
        /// </para>
        /// <para>来源：DB 的 <c>frameX/frameY</c>（与 Spine atlas 的 offset 同号同值）；未裁剪时为 0。</para>
        /// </summary>
        public float2 contentOffset;

        public Color color;
        public string textureName;       // 对应图集中的纹理名

        public float2[] uvs;             // 顶点 UV（Region 为 4 个）
        public float2[] vertices;        // 局部顶点（Mesh）；Region 可空
        public int[] triangles;
        public int[] edges;
        public int hull;                // 外环顶点数

        public VertexWeight[] weights;  // 每顶点权重（Mesh）；Region 可空

        public bool ffdInBoneSpace;      // FFD 偏移是否已是骨内坐标（Spine=true；DB=false，需经 bindpose 变方向）

        // LinkedMesh 引用
        public string linkedMeshSkin;
        public string linkedMeshAttachment;

        /// <summary>
        /// 遮罩结束插槽名（仅 Clipping）。空串 = 裁到绘制顺序末尾；
        /// 结束插槽自身不被裁剪（与 Spine 一致）。
        /// </summary>
        public string clipEndSlot;
        /// <summary>反向遮罩（只保留多边形外部；按 Spine 语义强制凸形）</summary>
        public bool clipInverse;
        /// <summary>多边形是凸的（裁剪加速标记）</summary>
        public bool clipConvex;

        // ---------------- 嵌套骨架（type == Armature） ----------------

        /// <summary>被引用的骨架名（= 子 Hao2DAsset.armatureName），由 nestedAssets 解析成资源。</summary>
        public string subArmature;
        /// <summary>setup 默认播放的子骨架动画名；空串 = setup 姿态。</summary>
        public string subAnimation;
        /// <summary>setup 默认播放次数：0 或负数 = 无限循环（每轮从 subOffset 起播）；正数 = 播 n 次后定格。</summary>
        public int subPlayTimes;
        /// <summary>setup 默认起始偏移（秒）。</summary>
        public float subOffset;
        /// <summary>
        /// setup 默认倍速，1 = 原速。默认值是 0（struct 不能写字段初始化器，Unity 的 C# 版本旧），
        /// 读取方按「≤ 0 视为 1」兜底（见 Hao2DRenderer.SyncNested）。
        /// </summary>
        public float subSpeed;
    }
}
