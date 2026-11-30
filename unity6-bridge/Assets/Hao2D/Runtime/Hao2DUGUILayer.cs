using UnityEngine;
using UnityEngine.UI;

namespace Hao2D
{
    /// <summary>
    /// <see cref="Hao2DUGUI"/> 分层渲染的几何提交者（由 <see cref="Hao2DUGUIRenderSet"/> 自动创建）：
    /// 每个实例对应一个 (层, 材质组)，用自己的材质 / 贴图提交该组的三角形。
    ///
    /// 它不持有任何播放状态 —— 骨架 / 动画 / 顶点缓冲都由集合维护，这里只是在 Canvas 重建时
    /// 向集合索要「自己那组的顶点与三角形」（顶点已按层 remap，不重复提交整骨架）。
    ///
    /// 由 <see cref="Hao2DUGUI"/> 自动创建与维护（HideFlags.DontSave，不写入场景），请勿手动添加。
    /// </summary>
    [RequireComponent(typeof(RectTransform))]
    [RequireComponent(typeof(CanvasRenderer))]
    public class Hao2DUGUILayer : MaskableGraphic
    {
        internal Hao2DUGUIRenderSet source;
        internal int groupIndex;

        protected override void OnEnable()
        {
            base.OnEnable();
            raycastTarget = false;
        }

        /// <summary>贴图交给集合决定（按该组的材质 / 图集页），避免 Graphic 用默认白图覆盖材质的 _MainTex。</summary>
        public override Texture mainTexture
        {
            get
            {
                var t = source != null ? source.TextureOf(groupIndex) : null;
                return t != null ? t : base.mainTexture;
            }
        }

        protected override void OnPopulateMesh(VertexHelper vh)
        {
            vh.Clear();
            if (source != null) source.Fill(vh, groupIndex);
        }
    }
}
