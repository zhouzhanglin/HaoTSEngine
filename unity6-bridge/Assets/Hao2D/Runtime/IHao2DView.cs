namespace Hao2D
{
    /// <summary>
    /// <see cref="Hao2DRenderer"/> / <see cref="Hao2DUGUI"/> 以及它们的嵌套子骨架共用的插槽 / 皮肤操作。
    ///
    /// 两条渲染路径的公开方法签名刻意保持一致，所以运行期可以统一按这个接口处理：
    /// <code>
    /// void Equip(IHao2DView view) { view.SetSlotAttachment("weaponL", "sword_02"); }
    /// Equip(renderer);   // 世界空间
    /// Equip(ugui);       // UGUI
    /// Equip(renderer.GetNested("handL"));   // 子骨架内部
    /// </code>
    /// </summary>
    public interface IHao2DView
    {
        /// <summary>底层骨架（只读；高级用法 / 调试）。</summary>
        Skeleton skeleton { get; }

        /// <summary>切换皮肤（与基底皮肤叠加）。名字不存在返回 false 并保持当前皮肤。</summary>
        bool SetSkin(string skinName);

        // ---- 换装 / 显隐 / 显示下标 ----
        bool SetSlotAttachment(string slotName, string attachmentName);
        bool SetSlotAttachment(int slotIndex, int attachmentIndex);
        bool SetSlotVisible(string slotName, bool visible);
        bool SetSlotVisible(int slotIndex, bool visible);
        bool SetSlotDisplayIndex(string slotName, int displayIndex, bool force = false);
        bool SetSlotDisplayIndex(int slotIndex, int displayIndex, bool force = false);
        int GetSlotDisplayIndex(string slotName);
        int GetSlotDisplayIndex(int slotIndex);
        int FindSlotIndex(string slotName);
        int FindAttachmentIndex(int slotIndex, string attachmentName);

        // ---- 嵌套子骨架 ----
        /// <summary>某父插槽上当前显示的子骨架；没有子骨架 / 该 display 不是 Armature 时返回 null。</summary>
        IHao2DView GetNested(string slotName);
        /// <summary>按父插槽下标版：<see cref="GetNested(string)"/>。</summary>
        IHao2DView GetNested(int slotIndex);
        bool HasNested(string slotName);
        /// <summary>当前激活的嵌套子骨架数量（不含停用复用的实例）。</summary>
        int nestedCount { get; }
    }

    /// <summary>对「子骨架内部插槽」的便捷转发：Renderer / UGUI 行为完全一致。</summary>
    public static class Hao2DViewExtensions
    {
        /// <summary>
        /// 给 <paramref name="parentSlotName"/> 上的子骨架内部插槽换装。
        /// 例：<c>view.SetNestedSlotAttachment("handL", "weapon", "sword_02")</c>
        /// </summary>
        public static bool SetNestedSlotAttachment(this IHao2DView view, string parentSlotName, string slotName, string attachmentName)
        {
            var nested = view != null ? view.GetNested(parentSlotName) : null;
            return nested != null && nested.SetSlotAttachment(slotName, attachmentName);
        }

        /// <summary>隐藏 / 显示子骨架内部的某个插槽。</summary>
        public static bool SetNestedSlotVisible(this IHao2DView view, string parentSlotName, string slotName, bool visible)
        {
            var nested = view != null ? view.GetNested(parentSlotName) : null;
            return nested != null && nested.SetSlotVisible(slotName, visible);
        }

        /// <summary>改子骨架内部插槽的 displayIndex（-1 = 不显示）。</summary>
        public static bool SetNestedSlotDisplayIndex(this IHao2DView view, string parentSlotName, string slotName, int displayIndex, bool force = false)
        {
            var nested = view != null ? view.GetNested(parentSlotName) : null;
            return nested != null && nested.SetSlotDisplayIndex(slotName, displayIndex, force);
        }

        /// <summary>给子骨架换皮肤（之后父骨架换肤时会重新覆盖）。</summary>
        public static bool SetNestedSkin(this IHao2DView view, string parentSlotName, string skinName)
        {
            var nested = view != null ? view.GetNested(parentSlotName) : null;
            return nested != null && nested.SetSkin(skinName);
        }
    }
}
