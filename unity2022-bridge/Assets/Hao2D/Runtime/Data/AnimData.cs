using System;
using Unity.Mathematics;
using UnityEngine;

namespace Hao2D
{
    public enum Easing
    {
        Linear = 0,
        Stepped = 1,
        Bezier = 2,   // curve 存 Spine 风格的 4 个贝塞尔控制量
    }

    public enum AnimType
    {
        DragonBone = 1,
        Spine = 2
    }

    [Serializable]
    public struct FloatKeyframe
    {
        public float time;
        public float value;
        public Easing easing;
        public float[] curve;
    }

    [Serializable]
    public struct Float2Keyframe
    {
        public float time;
        public float2 value;
        public Easing easing;
        public float[] curve;
    }

    [Serializable]
    public struct ColorKeyframe
    {
        public float time;
        public Color value;
        public Easing easing;
        public float[] curve;
    }

    [Serializable]
    public struct IntKeyframe
    {
        public float time;
        public int value;
        public Easing easing;
        public float[] curve;
    }

    /// <summary>
    /// 「子骨架」通道的一帧：控制嵌套骨架播什么。离散量（动画名）按阶跃采样，
    /// 同一帧还带播放次数 / 起始偏移 / 倍速。
    /// </summary>
    [Serializable]
    public struct SubArmatureKeyframe
    {
        public float time;
        /// <summary>子骨架动画名；空串 = 回 setup 姿态。</summary>
        public string animation;
        /// <summary>0 或负数 = 无限循环（每轮从 offset 起播）；正数 = 播 n 次后定格。</summary>
        public int playTimes;
        /// <summary>起始偏移（秒）。</summary>
        public float offset;
        /// <summary>倍速，1 = 原速。</summary>
        public float speed;
    }

    /// <summary>运行期某插槽当前生效的子骨架控制状态（由 AnimationPlayer 阶跃采样后给出）。</summary>
    [Serializable]
    public struct SubArmatureState
    {
        public string animation;
        public int playTimes;
        public float offset;
        public float speed;
        /// <summary>命中的关键帧时间（子时钟从它起算）。</summary>
        public float keyTime;
        /// <summary>false = 该插槽当前没有「子骨架」关键帧，渲染层用附件 setup 值。</summary>
        public bool hasKey;
    }

    [Serializable]
    public struct DeformKeyframe
    {
        public float time;
        public float[] offsets;         // 顶点 (x,y) 偏移；从 vertexOffset 开始覆盖
        public int vertexOffset;        // 偏移作用到的起始顶点索引
        public Easing easing;
        public float[] curve;
    }

    [Serializable]
    public struct DrawOrderKeyframe
    {
        public float time;
        public int[] order;             // 该时刻完整的插槽绘制顺序（插槽索引）
    }

    [Serializable]
    public struct EventKeyframe
    {
        public float time;
        public string name;
        public string stringParam;
        public int intParam;
        public float floatParam;
    }

    [Serializable]
    public struct BoneAnim
    {
        public int boneIndex;
        public Float2Keyframe[] translate;
        public FloatKeyframe[] rotate;
        public Float2Keyframe[] scale;
        public Float2Keyframe[] shear;
    }

    [Serializable]
    public struct SlotAnim
    {
        public int slotIndex;
        public ColorKeyframe[] color;
        public IntKeyframe[] displayIndex;

        /// <summary>
        /// 与 <see cref="displayIndex"/> 一一对应的附件名（空串 = 该帧隐藏 / 用下标兜底）。
        /// 运行期优先用它在「当前合并皮肤」里解析下标，换皮肤后 attachment 时间线切到的附件才是对的；
        /// 名字缺失或查不到时退回 displayIndex（转换期按默认皮肤烘焙）。
        /// </summary>
        public string[] displayAttachment;

        public IntKeyframe[] visible;

        /// <summary>
        /// 「子骨架」控制帧：只有挂了嵌套骨架 display 的插槽才会有。
        /// 首个关键帧之前沿用附件的 setup 值（subAnimation / subPlayTimes / subOffset / subSpeed）。
        /// </summary>
        public SubArmatureKeyframe[] subArmature;
    }

    [Serializable]
    public struct DeformAnim
    {
        public int slotIndex;
        public string attachmentName;
        public DeformKeyframe[] frames;
    }

    [Serializable]
    public struct IkAnim
    {
        public int ikIndex;
        public FloatKeyframe[] mix;
    }

    /// <summary>物理约束的动画轨道（`.hao2d` v10）。</summary>
    [Serializable]
    public struct PhysicsAnim
    {
        public int physicsIndex;
        /// <summary>「重置」时刻（秒，升序）：到该时刻清空仿真状态。</summary>
        public float[] reset;
        public FloatKeyframe[] inertia;
        public FloatKeyframe[] strength;
        public FloatKeyframe[] damping;
        public FloatKeyframe[] mass;
        public FloatKeyframe[] wind;
        public FloatKeyframe[] gravity;
        public FloatKeyframe[] mix;
    }

    /// <summary>全局物理轨道（对齐 Spine 的 `physics[""]`；只有勾了 *Global 的约束采用）。</summary>
    [Serializable]
    public struct PhysicsGlobalAnim
    {
        public FloatKeyframe[] inertia;
        public FloatKeyframe[] strength;
        public FloatKeyframe[] damping;
        public FloatKeyframe[] mass;
        public FloatKeyframe[] wind;
        public FloatKeyframe[] gravity;
        public FloatKeyframe[] mix;
    }

    [Serializable]
    public class AnimData
    {
        public string name;
        public float duration;          // 秒
        public BoneAnim[] bones;
        public SlotAnim[] slots;
        public DeformAnim[] deforms;
        public DrawOrderKeyframe[] drawOrder;
        public EventKeyframe[] events;
        public IkAnim[] iks;
        public PhysicsAnim[] physics;
        public PhysicsGlobalAnim physicsGlobal;
    }
}
