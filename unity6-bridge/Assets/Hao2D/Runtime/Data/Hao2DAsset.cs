using System;
using Unity.Mathematics;
using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// Hao2D 运行期只读数据源。由 .hao2d 经 ScriptedImporter 产出。
    /// 全部数组化，运行期零解析、零 GC。
    /// </summary>
    [CreateAssetMenu(menuName = "Hao2D/Asset", fileName = "NewHao2DAsset")]
    public class Hao2DAsset : ScriptableObject
    {
        /// <summary>
        /// 数据来源（由转换器写入、随 .hao2d 序列化）。用来分流「只在某一来源下成立」的算法：
        /// 例如 Shear 时间线、加权网格的 FFD 偏移语义、IK 的 l1 取法、矩阵式 FK 等。
        /// DragonBones 转换器写 <see cref="AnimType.DragonBone"/>，Spine 转换器写 <see cref="AnimType.Spine"/>。
        /// </summary>
        public AnimType dataType = AnimType.DragonBone;  // 仅供诊断/导入器；运行期不再按来源分流

        /// <summary>转换器算好的默认皮肤下标（运行期不再按名字猜）。</summary>
        public int defaultSkinIndex;

        /// <summary>
        /// 叠加皮肤（= 导出时编辑器当前皮肤；空串 = 只用基底皮肤）。
        /// 基底皮肤由 <see cref="defaultSkinIndex"/> 指定且永远生效，这个皮肤叠加在它之上（同名覆盖）。
        /// 例：Goblins 里武器在 default 皮肤、身体在 goblin 皮肤，两个都要生效才不会「只剩身体」。
        /// </summary>
        public string defaultSkin = "";

        /// <summary>来源是 Spine（运行期那些"仅 Spine 成立"的算法分支按它判断）。</summary>
        public bool IsSpine { get { return dataType == AnimType.Spine; } }

        /// <summary>来源是 DragonBones（保持原有行为的那条路径）。</summary>
        public bool IsDragonBone { get { return dataType == AnimType.DragonBone; } }

        public string armatureName;
        public float frameRate = 60f;

        public BoneData[] bones;       // 已按拓扑序排好
        public SlotData[] slots;
        public SkinData[] skins;
        public IkData[] iks;
        /// <summary>物理约束（.hao2d v10 起）。</summary>
        public PhysicsData[] physics;
        public AnimData[] animations;

        public float4x4[] bindposes;                    // 每骨骼的逆绑定矩阵（世界→骨骼局部）

        /// <summary>
        /// 运行期是否需要跑 Hao2D 自己的 IkSolver。
        /// 默认 true（自解析路径：IK 没进 localPose，运行期要解算）。
        /// SpineBakeAnimator 采样烘焙时设 false：IK/约束已由官方运行库反算进 localRot（读 AppliedPose），
        /// 运行期再跑 Hao2D 的 IkSolver 会用不同实现覆盖采样值 → 姿势错（attack 的腿就是被这个覆盖搞乱的）。
        /// </summary>
        public bool runtimeIK = true;

        /// <summary>运行期是否推进物理仿真（与 <see cref="runtimeIK"/> 同一套开关语义）。</summary>
        public bool runtimePhysics = true;

        /// <summary>骨架级风向 / 重力方向（物理约束的加速度方向，与 Spine 一致）。</summary>
        public float windX = 1f;
        public float windY = 0f;
        public float gravityX = 0f;
        public float gravityY = 1f;

        // 纹理与材质由 Importer 按 textureNames 从同目录解析并创建
        public Texture2D[] textures;
        public string[] textureNames;
        public Material[] materials;

        /// <summary>
        /// 可被嵌套引用的其它骨架资源（导入器按同目录的 .hao2d 自动解析、写入）。
        /// 运行期按 <see cref="AttachmentData.subArmature"/> 的**名字**在这里查找；
        /// 找不到时该嵌套 display 不渲染，并在 Console 给出一次提示。
        /// </summary>
        [Tooltip("可被本骨架嵌套引用的其它骨架（按 armatureName 匹配）。通常由导入器自动填充")]
        public Hao2DAsset[] nestedAssets;

        /// <summary>按骨架名找可嵌套资源；找不到返回 null。</summary>
        public Hao2DAsset FindNested(string armatureName)
        {
            if (string.IsNullOrEmpty(armatureName) || nestedAssets == null) return null;
            for (int i = 0; i < nestedAssets.Length; ++i)
            {
                var a = nestedAssets[i];
                if (a != null && a.armatureName == armatureName) return a;
            }
            return null;
        }
    }
}
