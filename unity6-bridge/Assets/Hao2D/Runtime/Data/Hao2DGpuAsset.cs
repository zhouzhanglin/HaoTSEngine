using System;
using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// 单个动画在烘焙产物里的元数据。帧区间是「位置纹理 / 颜色纹理的行号」——
    /// 两张纹理的行一一对应（同一行 = 同一动画的同一帧），crossfade 时用同一组行号采样。
    /// </summary>
    [Serializable]
    public struct GpuAnimInfo
    {
        public string name;
        public int startFrame;          // 该动画首帧在纹理中的行号
        public int frameCount;          // 帧数（>= 1）
        public float duration;          // 秒（源动画时长，用于把播放时间换算成相位）
        public bool loop;
        public EventKeyframe[] events;  // 事件时间表（运行时按播放时间在 CPU 侧触发）

        public int EndFrame { get { return startFrame + frameCount - 1; } }
    }

    /// <summary>
    /// 一个绘制批次：指向模板 Mesh 的一段索引 + 一个材质。
    /// 分组规则与 MeshBuilder 的子网格分组一致（只与紧邻的同 (材质, blend) 组合并），
    /// 从而保证画家算法顺序与 <see cref="Hao2DRenderer"/> 一致。
    /// </summary>
    [Serializable]
    public struct GpuSubMeshInfo
    {
        public int materialIndex;       // 指向 Hao2DGpuAsset.materials
        public BlendMode blend;
        public int indexStart;
        public int indexCount;
    }

    /// <summary>
    /// GPU Instancing 渲染路径的烘焙产物（由 Hao2DGpuSampler 生成）。
    ///
    /// 设计要点：
    /// - 模板 Mesh 的顶点布局 / UV / 索引 / 子网格**跨帧固定**（固定顶点布局 LUT），
    ///   因此一个 Mesh 可以服务所有实例、所有动画；随时间变化的只有「每帧每顶点的位置」，
    ///   存在 <see cref="animTex"/> 里（宽 = 顶点数，高 = 总帧数）。
    /// - 顶点色（含 slot 颜色动画与退化段的 alpha=0）存在 <see cref="colorTex"/> 里，
    ///   行与 animTex 对齐；<see cref="colorsBaked"/> 为 false 时只有 1 行（静态 setup 颜色）。
    /// - 该资产完全独立于 Hao2DAsset / Hao2DRenderer / Hao2DUGUI，只被 Hao2DGpu 使用。
    /// </summary>
    [CreateAssetMenu(menuName = "Hao2D/GPU Asset", fileName = "NewHao2DGpuAsset")]
    public class Hao2DGpuAsset : ScriptableObject
    {
        [Tooltip("来源 .hao2d 资源（仅供调试与重新烘焙时定位，运行期不读取）")]
        public Hao2DAsset source;

        [Tooltip("模板 Mesh：顶点布局固定，position 仅占位（真实位置来自 animTex），uv2.x 存顶点采样 u")]
        public Mesh templateMesh;

        [Tooltip("顶点位置纹理（RGBAHalf）：宽 = 顶点数，高 = 总帧数")]
        public Texture2D animTex;

        [Tooltip("顶点色纹理（RGBA32）：宽 = 顶点数，高 = 总帧数（colorsBaked=false 时高为 1）")]
        public Texture2D colorTex;

        [Tooltip("图集纹理（下标与 materials 对应）")]
        public Texture2D[] atlasTextures;

        [Tooltip("每个 (图集, blend) 组合一个材质变体，Shader 统一为 Hao2D/GpuInstanced")]
        public Material[] materials;

        public GpuAnimInfo[] animations;
        public GpuSubMeshInfo[] subMeshes;

        [Tooltip("模板顶点数（= animTex 宽度）")]
        public int vertexCount;
        [Tooltip("总烘焙帧数（= animTex 高度）")]
        public int totalFrames;

        [Tooltip("烘焙采样帧率（降采样后）")]
        public float bakeFps = 30f;
        [Tooltip("是否逐帧烘焙了顶点色（false = 只有静态 setup 颜色）")]
        public bool colorsBaked = true;
        [Tooltip("是否烘焙了顶点色（含动画）；等价于 colorTex != null")]
        public bool hasColorTex { get { return colorTex != null; } }

        [Tooltip("setup pose 的骨架包围盒（骨架单位，未乘 unitScale）")]
        public Bounds bounds;

        /// <summary>按名字找动画下标；找不到返回 -1。</summary>
        public int FindAnimation(string name)
        {
            if (animations == null || string.IsNullOrEmpty(name)) return -1;
            for (int i = 0; i < animations.Length; ++i)
                if (animations[i].name == name) return i;
            return -1;
        }

        /// <summary>该资产是否可用于渲染（基本自检）。</summary>
        public bool IsValid
        {
            get
            {
                return templateMesh != null && animTex != null
                    && animations != null && animations.Length > 0
                    && subMeshes != null && subMeshes.Length > 0;
            }
        }
    }
}
