using System;
using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// 物理约束（对齐 Spine 4.3 的 physics constraint）：单根骨骼相对父骨骼的
    /// 弹簧 / 惯性二级动力学，用来做头发、尾巴、裙摆、挂饰的甩动。
    ///
    /// 数据由转换器写入、随 `.hao2d` v10 序列化；运行期由 <see cref="PhysicsSolver"/> 逐帧推进。
    /// </summary>
    [Serializable]
    public struct PhysicsData
    {
        public string name;
        /// <summary>被约束的骨骼下标（Spine 的 physics 只作用于单根骨骼）。</summary>
        public int boneIndex;

        // ---- 五个「影响通道」，0..1：越大越容易跟丢目标、甩得越厉害 ----
        public float x;
        public float y;
        public float rotate;
        public float scaleX;
        public float shearX;

        /// <summary>单帧位移参与仿真的幅度上限（世界单位）。</summary>
        public float limit;
        /// <summary>固定仿真步长（秒）。</summary>
        public float step;

        /// <summary>0 = 不处理 scaleY / 1 = Uniform / 2 = Volume（与 Spine 的 ScaleYMode 一致）。</summary>
        public int scaleYMode;

        // ---- 哪些参数由「全局物理轨道」驱动（动画里 constraintIndex = -1 的那一组） ----
        public bool inertiaGlobal;
        public bool strengthGlobal;
        public bool dampingGlobal;
        public bool massGlobal;
        public bool windGlobal;
        public bool gravityGlobal;
        public bool mixGlobal;

        // ---- 动力学参数 ----
        public float inertia;
        public float strength;
        public float damping;
        /// <summary>质量（&gt; 0）；运行期用 1/mass 参与计算。</summary>
        public float mass;
        public float wind;
        public float gravity;
        public float mix;
    }

    /// <summary>物理参数在某一时刻的取值（setup 或轨道覆盖后）。</summary>
    public struct PhysicsParams
    {
        public float inertia;
        public float strength;
        public float damping;
        public float mass;
        public float wind;
        public float gravity;
        public float mix;

        public static PhysicsParams From(PhysicsData data)
        {
            PhysicsParams p;
            p.inertia = data.inertia;
            p.strength = data.strength;
            p.damping = data.damping;
            p.mass = data.mass;
            p.wind = data.wind;
            p.gravity = data.gravity;
            p.mix = data.mix;
            return p;
        }
    }
}
