using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// 换装 / 换部件示例（以 Assets/Bone2D/Demo/Spine/Spineboy/spineboy.json 转换出的 spineboy.hao2d 为例）。
    ///
    /// 用法：挂到带 <see cref="Hao2DRenderer"/> 的对象上（asset 指向 spineboy.hao2d），运行即可点屏幕上的按钮。
    /// <see cref="Hao2DUGUI"/> 的这套 API 完全一致 —— 把 view 的类型换成 Hao2DUGUI 就行。
    ///
    /// spineboy 里适合演示的插槽（附件名写在下面各方法里）：
    /// - <b>gun / goggles</b>：任何动画都没有它们的 attachment 轨道 → 换装 / 隐藏最稳定，适合"武器、装备"；
    /// - <b>eye</b>：只有 death / frozen / pole 有轨道 → 在 idle 下换眼睛不会被覆盖；
    /// - <b>mouth / front_fist</b>：idle / run / walk / shoot 等大量动画都带轨道 →
    ///   播放时**动画优先**（官方语义）；想稳定看效果就 Stop() 之后再换；
    /// - <b>front_foot / rear_foot</b>：各有 3 个弯曲变体（正常 / _bend1 / _bend2）；
    /// - <b>muzzle</b>（枪口火焰）：setup 里是不显示的，要"先换附件、再打开可见性"两步。
    ///
    /// 原理：换装写在「setup 显示下标」上 —— 动画每帧重置也冲不掉它，换皮肤后还会按附件名重新解析。
    /// </summary>
    [AddComponentMenu("Hao2D/Demo/Change Attachment Demo")]
    public class ChangeAttachmentDemo : MonoBehaviour
    {
        [Tooltip("要操作的角色（留空则取同物体上的 Hao2DRenderer）")]
        [SerializeField] Hao2DUGUI view;

        [Tooltip("开始时播放的动画（留空 = 不播）")]
        [SerializeField] string startAnimation = "idle";

        [Tooltip("在屏幕上画一排演示按钮（仅示例交互，正式项目删掉即可）")]
        [SerializeField] bool showButtons = true;

        bool _gunVisible = true;
        bool _gogglesVisible = true;
        bool _muzzleVisible = false;

        void Start()
        {
            if (view == null)
            {
                Debug.LogWarning("[ChangeAttachmentDemo] 没找到 Hao2DRenderer：请把本组件挂在角色对象上，或手动指定 view。", this);
                return;
            }
            if (!string.IsNullOrEmpty(startAnimation)) view.Play(startAnimation, true);
        }

        // ============================ 1) 换眼睛（名字版本）============================
        // eye：eye_indifferent（setup 默认）/ eye_surprised

        public void EyeIndifferent() { Equip("eye", "eye_indifferent"); }
        public void EyeSurprised() { Equip("eye", "eye_surprised"); }

        // ============================ 2) 换嘴型 ============================
        // mouth：mouth_smile（setup 默认）/ mouth_oooo / mouth_grind
        // ⚠️ idle / run / walk / shoot… 都带 mouth 的 attachment 轨道，播放时会被动画盖掉

        public void MouthSmile() { Equip("mouth", "mouth_smile"); }
        public void MouthOooo() { Equip("mouth", "mouth_oooo"); }
        public void MouthGrind() { Equip("mouth", "mouth_grind"); }

        // ============================ 3) 换手（握拳 / 张开）============================

        public void FistClosed() { Equip("front_fist", "front_fist_closed"); }
        public void FistOpen() { Equip("front_fist", "front_fist_open"); }

        // ============================ 4) 脚部弯曲变体（前后脚各 3 个附件）============================

        public void FootNormal() { Foot(""); }
        public void FootBend1() { Foot("_bend1"); }
        public void FootBend2() { Foot("_bend2"); }

        void Foot(string suffix)
        {
            Equip("front_foot", "front_foot" + suffix);
            Equip("rear_foot", "rear_foot" + suffix);
        }

        // ============================ 5) 武器 / 配件：整插槽显示或隐藏 ============================
        // gun / goggles 没有任何动画轨道 → 用 SetSlotVisible 做"拿枪 / 收枪"最简单可靠

        public void SetGunVisible(bool visible)
        {
            if (view == null) return;
            if (view.SetSlotVisible("gun", visible)) _gunVisible = visible;
        }

        public void ToggleGun() { SetGunVisible(!_gunVisible); }

        public void ToggleGoggles()
        {
            if (view == null) return;
            if (view.SetSlotVisible("goggles", !_gogglesVisible)) _gogglesVisible = !_gogglesVisible;
        }

        /// <summary>
        /// 枪口火焰：setup 里它是「不显示」的，所以要两步 —— 先确认附件、再打开可见性。
        /// （shoot / shoot old / gun toss 这几个动画会自己控制它）
        /// </summary>
        public void SetMuzzleVisible(bool visible)
        {
            if (view == null) return;
            if (visible) Equip("muzzle", "muzzle");                  // 附件名与插槽同名
            if (view.SetSlotVisible("muzzle", visible)) _muzzleVisible = visible;
        }

        public void ToggleMuzzle() { SetMuzzleVisible(!_muzzleVisible); }

        // ============================ 6) 恢复默认 ============================

        /// <summary>恢复某个插槽的默认附件（取消换装）。</summary>
        public void RestoreEye() { Restore("eye"); }
        public void RestoreMouth() { Restore("mouth"); }

        /// <summary>把全部换装与隐藏恢复成默认。</summary>
        public void RestoreAll()
        {
            if (view == null) return;
            var skel = view.skeleton;
            if (skel == null || skel.asset == null) return;

            // 说明：组件上的每个 API 调用都会立刻重建一帧（20 个插槽 = 20 次重建）。
            // 批量操作更推荐「先把 skeleton 上的数据改完，再调一次 RefreshNow()」：
            //     for (int i = 0; i < skel.asset.slots.Length; ++i) skel.ClearSlotAttachmentOverride(i);
            //     for (int i = 0; i < skel.slotVisible.Length; ++i) skel.ClearSlotVisibleOverride(i);
            //     view.RefreshNow();
            for (int i = 0; i < skel.asset.slots.Length; ++i) view.ClearSlotAttachmentOverride(i);
            for (int i = 0; i < skel.slotVisible.Length; ++i) view.ClearSlotVisibleOverride(i);

            _gunVisible = _gogglesVisible = true;
            _muzzleVisible = false;
            Debug.Log("[ChangeAttachmentDemo] 已恢复全部默认（附件 + 可见性）");
        }

        void Restore(string slotName)
        {
            if (view == null) return;
            bool ok = view.ClearSlotAttachmentOverride(slotName);
            Debug.Log(ok
                ? "[ChangeAttachmentDemo] 已恢复 " + slotName + " 的默认附件（当前：" + CurrentAttachmentName(slotName) + "）"
                : "[ChangeAttachmentDemo] 恢复失败：没有找到插槽 " + slotName);
        }

        // ============================ 7) 下标版本（配置表里存下标时用）============================

        public void FistOpenByIndex()
        {
            if (view == null) return;
            int slot = view.FindSlotIndex("front_fist");
            int att = view.FindAttachmentIndex(slot, "front_fist_open");
            if (slot < 0 || att < 0)
            {
                Debug.LogWarning("[ChangeAttachmentDemo] 没找到 front_fist / front_fist_open");
                return;
            }
            view.SetSlotAttachment(slot, att);
            Debug.Log("[ChangeAttachmentDemo] front_fist → 附件下标 " + att +
                "（当前：" + CurrentAttachmentName("front_fist") + "）");
        }

        /// <summary>把所有插槽的「当前附件 + 可见性」打一份日志 —— 不知道附件名时先跑它。</summary>
        public void LogAllSlots()
        {
            if (view == null) return;
            var skel = view.skeleton;
            if (skel == null || skel.asset == null) return;

            var sb = new System.Text.StringBuilder("[ChangeAttachmentDemo] 插槽 → 当前附件：\n");
            for (int i = 0; i < skel.asset.slots.Length; ++i)
            {
                string slotName = skel.asset.slots[i].name;
                bool visible = skel.slotVisible != null && i < skel.slotVisible.Length && skel.slotVisible[i];
                sb.Append("  ").Append(slotName).Append(" = ").Append(CurrentAttachmentName(slotName))
                  .Append("    可见=").Append(visible).Append('\n');
            }
            Debug.Log(sb.ToString(), this);
        }

        // ============================ 内部工具 ============================

        bool Equip(string slotName, string attachmentName)
        {
            if (view == null) return false;
            bool ok = view.SetSlotAttachment(slotName, attachmentName);
            Debug.Log(ok
                ? "[ChangeAttachmentDemo] " + slotName + " → " + attachmentName +
                  "（当前：" + CurrentAttachmentName(slotName) + "）"
                : "[ChangeAttachmentDemo] 换装失败：" + slotName + " / " + attachmentName +
                  "（Console 里已列出该插槽可选的附件名）");
            return ok;
        }

        /// <summary>反查某个插槽当前显示的附件名（只用于日志显示）。</summary>
        string CurrentAttachmentName(string slotName)
        {
            var skel = view != null ? view.skeleton : null;
            if (skel == null || skel.asset == null) return "?";

            int si = view.FindSlotIndex(slotName);
            if (si < 0 || skel.slotAttIndex == null || si >= skel.slotAttIndex.Length) return "?";
            var map = skel.slotAttIndex[si];
            if (map == null) return "?";

            int di = (skel.slotDisplayIndex != null && si < skel.slotDisplayIndex.Length) ? skel.slotDisplayIndex[si] : -1;
            foreach (var kv in map)
                if (kv.Value == di) return kv.Key;
            return "#" + di;
        }

        // ============================ 示例交互（正式项目可删）============================

        void OnGUI()
        {
            if (!showButtons || view == null) return;

            GUILayout.BeginArea(new Rect(10f, 10f, 250f, 470f), GUI.skin.box);
            GUILayout.Label("spineboy attachment demo");
            GUILayout.Space(4f);

            GUILayout.Label("eye");
            if (GUILayout.Button("indifferent")) EyeIndifferent();
            if (GUILayout.Button("surprised")) EyeSurprised();

            GUILayout.Space(4f);
            GUILayout.Label("mouth (idle/run 会覆盖)");
            if (GUILayout.Button("smile")) MouthSmile();
            if (GUILayout.Button("oooo")) MouthOooo();
            if (GUILayout.Button("grind")) MouthGrind();

            GUILayout.Space(4f);
            GUILayout.Label("front_fist");
            if (GUILayout.Button("closed")) FistClosed();
            if (GUILayout.Button("open")) FistOpen();
            if (GUILayout.Button("open (by index)")) FistOpenByIndex();

            GUILayout.Space(4f);
            GUILayout.Label("foot");
            if (GUILayout.Button("normal")) FootNormal();
            if (GUILayout.Button("bend1")) FootBend1();
            if (GUILayout.Button("bend2")) FootBend2();

            GUILayout.Space(4f);
            GUILayout.Label("weapon / gear");
            if (GUILayout.Button("gun: " + (_gunVisible ? "on" : "off"))) ToggleGun();
            if (GUILayout.Button("goggles: " + (_gogglesVisible ? "on" : "off"))) ToggleGoggles();
            if (GUILayout.Button("muzzle: " + (_muzzleVisible ? "on" : "off"))) ToggleMuzzle();

            GUILayout.Space(4f);
            if (GUILayout.Button("restore all")) RestoreAll();
            if (GUILayout.Button("log all slots")) LogAllSlots();

            GUILayout.Space(4f);
            GUILayout.Label("play");
            GUILayout.BeginHorizontal();
            if (GUILayout.Button("idle")) view.Play("idle", true);
            if (GUILayout.Button("run")) view.Play("run", true);
            if (GUILayout.Button("shoot")) view.Play("shoot", true);
            if (GUILayout.Button("stop")) view.Stop();
            GUILayout.EndHorizontal();

            GUILayout.EndArea();
        }
    }
}
