using System;
using System.Collections.Generic;
using Unity.Mathematics;
using UnityEngine;
using UnityEngine.UI;

namespace Hao2D
{
    /// <summary>
    /// UGUI 渲染：MaskableGraphic，OnPopulateMesh 直接读取 MeshBuilder 缓冲，单 Material。
    /// asset 变化（Inspector 或脚本）会立即重建骨架与材质。
    /// </summary>
    [ExecuteAlways]
    [RequireComponent(typeof(RectTransform))]
    [RequireComponent(typeof(CanvasRenderer))]
    public class Hao2DUGUI : MaskableGraphic, IHao2DView
    {
        public Hao2DAsset asset;
        [Tooltip("皮肤名：留空 = 只用基底皮肤；指定其它皮肤时会与基底皮肤**叠加**" +
                 "（同名附件覆盖、新附件追加），例如 goblins 的 goblin / goblingirl。皮肤数据已在资源里，切换不需要重新转换")]
        public string skinName = "";
        [SerializeField] string m_Animation = "";
        public bool loop = true;
        public bool drawDebugBones = false;
        [Tooltip("是否在 Hierarchy 中显示分层渲染的派生节点（主骨架的网格段层 / nest 子骨架）。\n" +
                 "默认关闭；开启后可在 Hierarchy 里展开查看，仅用于调试。")]
        public bool showChildNodes = false;
        [Tooltip("使用 Burst + IJobParallelFor 加速加权网格蒙皮（需安装 com.unity.burst）")]
        public bool useBurst = false;
        [Tooltip("骨架单位 → UI 像素的换算。骨架数据是世界单位（1 单位 ≈ 原始 100 像素），直接画到 UI 里只有几像素，通常设 100")]
        public float uiScale = 100f;
        public bool flipY = false;  // 转换器已把数据翻成 y-up，默认不翻转
        public bool flipX = false;  // 水平镜像（左右翻转）
        [Tooltip("多材质（多页图集）支持：资源有多个图集页 / 多个材质分组时开启。\n" +
                 "组件会按 MeshBuilder 的分组自动创建子层，每层用自己的材质与贴图提交自己那部分几何，" +
                 "从而正确显示第 2 页及以后的图集。\n" +
                 "关闭（默认）= 与以前完全一致的单材质行为（多页资源下第 2 页起贴图会错乱）。\n" +
                 "子层是自动维护的隐藏对象（HideFlags.DontSave），不需要手动管理。")]
        public bool multiMaterial = false;
        [Tooltip("UGUI 用的 Shader（留空 = 自动找 Hao2D/UI）。\n" +
                 "留空时用 Shader.Find 查找；如果运行期取不到（该 Shader 没被任何材质引用、也没进 " +
                 "Project Settings → Graphics → Always Included Shaders），就沿用材质原本的 Shader。\n" +
                 "想确保生效：把这个字段拖上 Assets/Hao2D/Shader/Hao2DUI.shader，或把它加进 Always Included Shaders。")]
        public Shader uiShader;

        /// <summary>
        /// 当前动画名。Inspector 下拉变化或脚本赋值都会立即切换（None/空串 = 停止）。
        /// </summary>
        public new string animation
        {
            get { return m_Animation; }
            set
            {
                if (m_Animation == value) return;
                m_Animation = value;
                EnsureInit();
                if (_player == null) return;
                if (string.IsNullOrEmpty(value)) _player.Stop();
                else _player.Play(value, loop);
                SetVerticesDirty();
            }
        }

        public bool isPlaying { get { return _player != null && _player.IsPlaying; } }

        /// <summary>
        /// 整体颜色（默认白 = 不变色）：与每个插槽（含动画）的颜色相乘后作用于最终显示，用于整体染色 / 淡入淡出。
        /// 这里重写 uGUI 的 <see cref="Graphic.color"/> 是因为本组件的顶点色是自己填的
        /// （不像 Image 那样直接把 color 写进顶点），不重写的话 Inspector 里的 Color 对画面没有任何影响。
        /// </summary>
        public override Color color
        {
            get { return base.color; }
            set
            {
                if (base.color == value) return;
                base.color = value;        // 内部会 SetVerticesDirty，触发 OnPopulateMesh
                _needsRefresh = true;      // 顶点缓冲也要重建（Refresh 里会把 Tint 写进 MeshBuilder）
                Refresh();
            }
        }

        /// <summary>当前实际使用的蒙皮后端（只读，供 Inspector 显示 / 排查是否真的走了 Burst）。</summary>
        public SkinBackend skinBackend
        {
            get
            {
                if (!MeshBuilder.BurstCompiled) return SkinBackend.NoBurstPackage;
                if (!useBurst) return SkinBackend.Disabled;
                if (!_inited || _builder == null) return SkinBackend.NotBuilt;
                if (_builder.LastBuildUsedBurst) return SkinBackend.Burst;
                return _builder.LastBuildHadWeightedMesh ? SkinBackend.NotBuilt : SkinBackend.NoWeightedMesh;
            }
        }

        // ---- 动画事件 ----
        /// <summary>帧事件（参数为事件名）。</summary>
        public event Action<string> OnEvent;
        /// <summary>帧事件完整数据（含 string/int/float 参数）。</summary>
        public event Action<EventKeyframe> OnEventData;
        /// <summary>非循环动画播放完毕（参数为动画名，每个动画只触发一次）。</summary>
        public event Action<string> OnComplete;

        // ---- 播放控制 / 进度 ----
        /// <summary>底层播放器（高级用法：自定义时间推进、直接订阅事件）。</summary>
        public AnimationPlayer player { get { EnsureInit(); return _player; } }

        /// <summary>当前动画名；无则返回空串。</summary>
        public string currentAnimation { get { return _player != null && _player.CurrentAnimation != null ? _player.CurrentAnimation : ""; } }

        /// <summary>当前动画时长（秒）。</summary>
        public float duration { get { return _player != null ? _player.Duration : 0f; } }

        /// <summary>当前播放时间（秒）。赋值即跳转并立即刷新显示。</summary>
        public float time
        {
            get { return _player != null ? _player.Time : 0f; }
            set
            {
                EnsureInit();
                if (_player == null) return;
                EnsureSeekTarget();
                _player.Time = value;
                Refresh();
            }
        }

        /// <summary>播放进度 0..1。赋值即跳转并立即刷新显示（适合拖拽预览 / 精确控制）。</summary>
        public float normalizedTime
        {
            get { return _player != null ? _player.NormalizedTime : 0f; }
            set
            {
                EnsureInit();
                if (_player == null) return;
                EnsureSeekTarget();
                _player.NormalizedTime = value;
                Refresh();
            }
        }

        /// <summary>非循环动画是否已播完。</summary>
        public bool isCompleted { get { return _player != null && _player.IsCompleted; } }

        /// <summary>皮肤变化：重建皮肤映射并重填缓冲（骨骼 / 动画状态不受影响）。</summary>
        void ApplySkin()
        {
            if (asset == null) return;
            _builder.Init(asset, skinName);
            if (_skel != null)
            {
                _skel.setupDisplayIndex = (int[])_builder.SetupDisplayIndex.Clone();   // 换皮肤后槽位默认附件跟着换（副本）
                _skel.setupDisplayBase = _builder.SetupDisplayIndex;
                _skel.slotAttIndex = _builder.SlotAttachmentIndex;
                _skel.ApplySetupDisplay();
                _skel.ReapplySlotAttachmentOverrides();                 // 换装设置按附件名在新皮肤里重新解析
            }
            // 换肤会重建姿态：物理从干净状态重新开始
            if (_player != null) _player.ResetPhysics();
            WarnIfSkinMissing();
            _needsRefresh = true;
        }

        /// <summary>皮肤名写错时提示一次（避免"切了没反应"）。</summary>
        void WarnIfSkinMissing()
        {
            if (_warnedSkin || HasSkin(skinName)) return;
            _warnedSkin = true;
            Debug.LogWarning("[Hao2D] 「" + name + "」指定的皮肤不存在：\"" + skinName +
                "\"，当前只用默认皮肤。可选：" + MeshBuilder.SkinNames(asset), this);
        }

        /// <summary>立即恢复为 setup pose（Stop 后想回到初始姿势时调用）。</summary>
        public void SetToSetupPose()
        {
            EnsureInit();
            if (_skel != null) _skel.SetToSetupPose();
            Refresh();
        }

        /// <summary>
        /// 切换皮肤并立即生效（<paramref name="skinName"/> 留空 = 默认皮肤）。皮肤数据本就在资源里，不需要重新转换。
        /// 比直接给字段 <see cref="skinName"/> 赋值多了三点：
        /// ① 立即重建（不必等下一帧 Update 的变化检测）；
        /// ② 组件未启用（enabled = false）时也能切（那条检测在 Update 里，组件禁用就不会跑）；
        /// ③ 名字不存在时返回 false 并**保持当前皮肤不变**（直接赋字段会静默回退到默认皮肤）。
        /// </summary>
        public bool SetSkin(string skinName)
        {
            EnsureInit();
            if (!_inited) return false;                          // 资源为空 / 初始化失败
            if (!HasSkin(skinName))
            {
                Debug.LogWarning("[Hao2D] 「" + name + "」切换皮肤失败：不存在 \"" + skinName +
                    "\"。可选：" + MeshBuilder.SkinNames(asset), this);
                return false;
            }
            this.skinName = skinName ?? "";
            _lastSkin = this.skinName;      // 与 Update 里的变化检测对齐，免得它下一帧再切一次
            _warnedSkin = false;            // 已经切成功了，以后写错时应该还能再警告
            ApplySkin();
            Refresh();
            return true;
        }

        /// <summary>骨架里是否有该皮肤（空名 = 默认皮肤，恒为有效；资源为空时视为有效）。</summary>
        bool HasSkin(string n)
        {
            if (string.IsNullOrEmpty(n) || asset == null || asset.skins == null) return true;
            for (int i = 0; i < asset.skins.Length; ++i)
                if (asset.skins[i].name == n) return true;
            return false;
        }

        // ============================== 骨骼查询 ==============================

        /// <summary>按名字找骨骼下标；找不到返回 -1。</summary>
        public int FindBoneIndex(string boneName)
        {
            EnsureInit();
            return _skel != null ? _skel.FindBoneIndex(boneName) : -1;
        }

        /// <summary>
        /// 读某根骨骼**相对本角色**的变换（位置 / 旋转 / 缩放）；下标越界返回 false。
        /// 位置与缩放已乘 <see cref="uiScale"/>（骨架单位 → UI 像素，与网格同尺度），但**不含**本 RectTransform
        /// 的位置 / 旋转 / 缩放 —— 要 UI 坐标请再走一次 <c>rectTransform.TransformPoint</c>。
        /// 姿态取自骨架最近一次刷新（动画在播时每帧更新；停止时是 setup pose）。
        /// </summary>
        public bool TryGetBone(int boneIndex, out BoneLocalTransform t)
        {
            EnsureInit();
            t = default;
            if (_skel == null || !_skel.TryGetBone(boneIndex, out t)) return false;
            float s = uiScale != 0f ? uiScale : 1f;
            if (!Mathf.Approximately(s, 1f)) { t.position *= s; t.scale *= s; }
            return true;
        }

        /// <summary>按名字版：<see cref="FindBoneIndex"/> + <see cref="TryGetBone(int, out BoneLocalTransform)"/>。</summary>
        public bool TryGetBone(string boneName, out BoneLocalTransform t)
        {
            EnsureInit();
            return TryGetBone(_skel != null ? _skel.FindBoneIndex(boneName) : -1, out t);
        }

        // ============================== 换装 / 隐藏插槽 ==============================

        /// <summary>按名字找插槽下标（换装 / 隐藏插槽用）；找不到返回 -1。</summary>
        public int FindSlotIndex(string slotName)
        {
            EnsureInit();
            return _skel != null ? _skel.FindSlotIndex(slotName) : -1;
        }

        /// <summary>按名字找附件的显示下标（指向当前皮肤）；找不到返回 -1。</summary>
        public int FindAttachmentIndex(int slotIndex, string attachmentName)
        {
            EnsureInit();
            return _skel != null ? _skel.FindAttachmentIndex(slotIndex, attachmentName) : -1;
        }

        /// <summary>
        /// 换装：把 <paramref name="slotName"/> 插槽显示的附件切成 <paramref name="attachmentName"/>
        /// （名字取自当前皮肤）。写入 setup 显示下标，动画每帧的 SetupTo 不会重置它；换皮肤后按名字重新解析。
        /// 插槽 / 附件名不存在时返回 false，并在 Console 列出该插槽可选的附件名。
        /// </summary>
        public bool SetSlotAttachment(string slotName, string attachmentName)
        {
            EnsureInit();
            if (_skel != null && _skel.SetSlotAttachment(slotName, attachmentName)) { Refresh(); return true; }
            Debug.LogWarning("[Hao2D] 「" + name + "」换装失败：插槽 \"" + slotName + "\" 或附件 \"" + attachmentName +
                "\" 不存在。当前可选：" + AttachmentNamesOf(slotName), this);
            return false;
        }

        /// <summary>换装（按插槽下标 + 附件下标；下标可用 <see cref="FindAttachmentIndex"/> 拿）。</summary>
        public bool SetSlotAttachment(int slotIndex, int attachmentIndex)
        {
            EnsureInit();
            if (_skel == null || !_skel.SetSlotAttachment(slotIndex, attachmentIndex)) return false;
            Refresh();
            return true;
        }

        /// <summary>隐藏 / 显示插槽（按名字）：可用于"脱下"某个部件。</summary>
        public bool SetSlotVisible(string slotName, bool visible)
        {
            EnsureInit();
            if (_skel == null || !_skel.SetSlotVisible(slotName, visible)) return false;
            Refresh();
            return true;
        }

        /// <summary>隐藏 / 显示插槽（按下标）。</summary>
        public bool SetSlotVisible(int slotIndex, bool visible)
        {
            EnsureInit();
            if (_skel == null || !_skel.SetSlotVisible(slotIndex, visible)) return false;
            Refresh();
            return true;
        }

        /// <summary>取消某插槽的可见性覆盖（恢复为可见）。</summary>
        public void ClearSlotVisibleOverride(int slotIndex)
        {
            EnsureInit();
            if (_skel == null) return;
            _skel.ClearSlotVisibleOverride(slotIndex);
            Refresh();
        }

        /// <summary>取消换装：恢复该插槽在当前皮肤下的默认附件。</summary>
        public bool ClearSlotAttachmentOverride(int slotIndex)
        {
            EnsureInit();
            if (_skel == null || !_skel.ClearSlotAttachmentOverride(slotIndex)) return false;
            Refresh();
            return true;
        }

        /// <summary>取消换装（按插槽名）。</summary>
        public bool ClearSlotAttachmentOverride(string slotName)
        {
            EnsureInit();
            return ClearSlotAttachmentOverride(_skel != null ? _skel.FindSlotIndex(slotName) : -1);
        }

        // ------------------------------ 动态改显示下标 ------------------------------

        /// <summary>
        /// 动态修改某插槽显示的附件下标（displayIndex，指向当前皮肤解析出的附件数组）；
        /// <c>-1</c> = 不显示任何附件（插槽仍在，只是没有内容）。
        ///
        /// <paramref name="force"/> = false（默认）：写 setup 显示下标 —— 动画每帧的 SetupTo 不会冲掉它，
        /// 但**当前动画在该插槽有 attachment 轨道时动画优先**（官方语义）；
        /// = true：在动画采样之后重放，**无视动画的 attachment 轨道**，用于播放中强制显示某个附件。
        ///
        /// 插槽下标越界返回 false。取消 force 覆盖用 <see cref="ClearSlotDisplayOverride(int)"/>。
        /// </summary>
        public bool SetSlotDisplayIndex(int slotIndex, int displayIndex, bool force = false)
        {
            EnsureInit();
            if (_skel == null || !_skel.SetSlotDisplayIndex(slotIndex, displayIndex, force)) return false;
            Refresh();
            return true;
        }

        /// <summary>按插槽名版：<see cref="FindSlotIndex"/> + <see cref="SetSlotDisplayIndex(int, int, bool)"/>。</summary>
        public bool SetSlotDisplayIndex(string slotName, int displayIndex, bool force = false)
        {
            EnsureInit();
            return SetSlotDisplayIndex(_skel != null ? _skel.FindSlotIndex(slotName) : -1, displayIndex, force);
        }

        /// <summary>取消「强制显示下标」覆盖（回到 setup 显示下标 = 皮肤默认值 / 非 force 版设置的值）。</summary>
        public bool ClearSlotDisplayOverride(int slotIndex)
        {
            EnsureInit();
            if (_skel == null || !_skel.ClearSlotDisplayOverride(slotIndex)) return false;
            Refresh();
            return true;
        }

        /// <summary>按插槽名版：取消「强制显示下标」覆盖。</summary>
        public bool ClearSlotDisplayOverride(string slotName)
        {
            EnsureInit();
            return ClearSlotDisplayOverride(_skel != null ? _skel.FindSlotIndex(slotName) : -1);
        }

        /// <summary>读某插槽当前生效的显示下标（-1 = 无附件；插槽下标越界同样返回 -1）。</summary>
        public int GetSlotDisplayIndex(int slotIndex)
        {
            EnsureInit();
            return _skel != null ? _skel.GetSlotDisplayIndex(slotIndex) : -1;
        }

        /// <summary>按插槽名读当前生效的显示下标；插槽名不存在返回 -1。</summary>
        public int GetSlotDisplayIndex(string slotName)
        {
            EnsureInit();
            return _skel != null ? _skel.GetSlotDisplayIndex(slotName) : -1;
        }

        // ============================== 嵌套子骨架访问 ==============================

        /// <summary>某父插槽上当前显示的子骨架；没有则返回 null。</summary>
        public IHao2DView GetNested(string slotName)
        {
            EnsureInit();
            return _set != null ? _set.GetNested(slotName) : null;
        }

        /// <summary>按父插槽下标版：<see cref="GetNested(string)"/>。</summary>
        public IHao2DView GetNested(int slotIndex)
        {
            EnsureInit();
            return _set != null ? _set.GetNested(slotIndex) : null;
        }

        public bool HasNested(string slotName) { return GetNested(slotName) != null; }

        /// <summary>当前激活的嵌套子骨架数量（不含停用复用的实例）。</summary>
        public int nestedCount { get { return _set != null ? _set.nestedCount : 0; } }

        /// <summary>
        /// 立即用当前 pose 重建一帧。运行期直接改了 <see cref="skeleton"/> 上的数据之后再调用它生效
        /// （动画在播时每帧本来就会自动重建）。
        /// </summary>
        public void RefreshNow()
        {
            EnsureInit();
            Refresh();
        }

        /// <summary>
        /// 强制丢弃当前运行时状态并重建（含层 Graphic / 嵌套子骨架）。
        /// 编辑器在脚本重编译后（DidReloadScripts）会调用，避免初始化时序导致的空网格 / 子节点缺失。
        /// </summary>
        public void ForceRebuild()
        {
            _inited = false;
            Init();
            RefreshNow();
        }

        /// <summary>提示用：某插槽在当前皮肤里的附件名（最多列 8 个）。</summary>
        string AttachmentNamesOf(string slotName)
        {
            if (_skel == null || _skel.slotAttIndex == null) return "（未初始化）";
            int si = _skel.FindSlotIndex(slotName);
            if (si < 0) return "（没有这个插槽）";
            if (si >= _skel.slotAttIndex.Length || _skel.slotAttIndex[si] == null) return "（该插槽在当前皮肤里没有附件）";
            string s = "";
            int n = 0;
            foreach (var kv in _skel.slotAttIndex[si])
            {
                if (n >= 8) { s += ", …"; break; }
                if (n > 0) s += ", ";
                s += kv.Key;
                ++n;
            }
            return n > 0 ? s : "（无）";
        }

        /// <summary>
        /// 定格到某个动画的指定进度（normalizedTime 为 0..1）：切到该动画、跳到该进度并暂停，时间线不再推进。
        /// 适合静态展示 / 立绘 / 表情姿势；想继续播放用 Play / CrossFade（会自动解除暂停）或设 paused = false。
        /// 动画名为空时用当前选中的动画；都没有则退化为 Stop。
        /// </summary>
        public void SetToPose(string animName, float normalizedTime)
        {
            EnsureInit();
            if (_player == null) return;
            if (string.IsNullOrEmpty(animName)) animName = m_Animation;
            if (string.IsNullOrEmpty(animName)) { Stop(); return; }
            m_Animation = animName;
            _player.Play(animName, loop);
            _player.NormalizedTime = Mathf.Clamp01(normalizedTime);   // 立即重采样（被跳过的事件不补触发）
            _player.Paused = true;
            _needsRefresh = true;
            Refresh();                                               // 立刻重填缓冲并标脏
        }

        /// <summary>定格当前（Inspector 里选中的）动画的指定进度。</summary>
        public void SetToPose(float normalizedTime) { SetToPose(null, normalizedTime); }

        /// <summary>是否已暂停（SetToPose 会置为 true；Play / CrossFade / Stop 会清零）。设为 false 即继续播放。</summary>
        public bool paused
        {
            get { return _player != null && _player.Paused; }
            set
            {
                EnsureInit();
                if (_player == null) return;
                _player.Paused = value;
                _needsRefresh = true;                                 // 恢复播放后立刻推进一帧
            }
        }

        // 跳转前如果当前没有在播的动画，用已选中的动画名自动开播，保证 Seek 生效
        void EnsureSeekTarget()
        {
            if (_player != null && !_player.IsPlaying && !string.IsNullOrEmpty(m_Animation))
                _player.Play(m_Animation, loop);
        }

        void OnPlayerEvent(string name) { if (OnEvent != null) OnEvent(name); }
        void OnPlayerEventData(EventKeyframe e) { if (OnEventData != null) OnEventData(e); }
        void OnPlayerComplete(string name) { if (OnComplete != null) OnComplete(name); }

        Skeleton _skel;
        AnimationPlayer _player;
        MeshBuilder _builder = new MeshBuilder();
        bool _inited;
        bool _needsRefresh = true;      // 只有 pose 变化时才重建缓冲/标脏
        Hao2DAsset _lastAsset;
        string _lastSkin;
        bool _lastShowChildNodes;
        readonly List<string> _derivedNames = new List<string>();
        /// <summary>本组件创建的派生节点（层 Graphic / nest）。域未重置时保留，Init 时按它精确清理。</summary>
        readonly List<GameObject> _derivedNodes = new List<GameObject>();
        bool _warnedSkin;

        // ---- 分层渲染（多材质 / 嵌套子骨架）----
        Hao2DUGUIRenderSet _set;
        bool _lastMultiMaterial;

        protected override void OnEnable()
        {
            EnsureCanvasRenderer();
            base.OnEnable();
            EnsureInit();
            if (_set != null)
            {
                _set.SetActive(true);
                _needsRefresh = true;
                Refresh();
            }

            // 脚本编译后旧派生节点残留：组件重新启用时立刻检测一次（Update 里只有低频兜底）
            if (HasDuplicateDerived()) { DestroyStaleDerived(); Init(); }
        }

        /// <summary>
        /// Graphic 必须挂在带 CanvasRenderer 的物体上。个别人为/模板原因缺了它时，
        /// 表现就是「完全没有图像、Console 也不报错」——这里自动补上并在 Console 说明一次。
        /// </summary>
        void EnsureCanvasRenderer()
        {
            if (GetComponent<CanvasRenderer>() != null) return;
            gameObject.AddComponent<CanvasRenderer>();
            Debug.LogWarning("[Hao2D] Hao2DUGUI「" + name + "」缺少 CanvasRenderer 组件，已自动补上（Graphic 缺了它不会渲染）。", this);
        }

        protected override void OnValidate()
        {
            base.OnValidate();
            _needsRefresh = true;
            if (Application.isPlaying) return;
            // ⚠ 与 Hao2DRenderer 同理：OnValidate 期间 Unity 禁止 SendMessage（引擎内部会派发组件通知），
            // 而 Init 会创建 Mesh / 写 CanvasRenderer，延迟到编辑器下一次空闲执行更安全。
#if UNITY_EDITOR
            UnityEditor.EditorApplication.delayCall -= DelayedInit;   // 去重（OnValidate 可能连续触发）
            UnityEditor.EditorApplication.delayCall += DelayedInit;
#else
            EnsureInit();
#endif
        }

#if UNITY_EDITOR
        void DelayedInit()
        {
            if (this == null) return;      // 延迟期间对象可能已被销毁
            EnsureInit();
        }
#endif

        void EnsureInit()
        {
            // _set 是非序列化的运行时集合：域重载 / 脚本编译后可能丢失，补一次 Init
            if (!_inited || _lastAsset != asset || _set == null) Init();
        }

        /// <summary>
        /// 域重载 / 脚本编译后，DontSave 的层 / nest 节点可能残留（_set 已被重置），
        /// 按名字前缀清理，避免旧对象和新实例重叠。
        /// </summary>
        void DestroyStaleDerived()
        {
            // 1) 先按组件自己登记的引用清理（最准确，能处理名字不匹配的旧节点）
            for (int i = 0; i < _derivedNodes.Count; ++i)
            {
                var go = _derivedNodes[i];
                if (go != null) DestroyDerived(go);
            }
            _derivedNodes.Clear();

            // 2) 再按名字兜底（域未重置导致列表丢失 / 上一版本留下的节点）
            for (int i = transform.childCount - 1; i >= 0; --i)
            {
                var go = transform.GetChild(i).gameObject;
                if ((go.hideFlags & HideFlags.DontSave) == 0) continue;
                string n = go.name;
                if (!n.Contains("_Layer") && !n.StartsWith("nest_")) continue;
                DestroyDerived(go);
            }
        }

        void RegisterDerived(GameObject go)
        {
            if (go != null) _derivedNodes.Add(go);
        }

        static void DestroyDerived(GameObject go)
        {
            if (go == null) return;
            if (Application.isPlaying) Destroy(go);
            else DestroyImmediate(go);
        }

        /// <summary>
        /// 检测直接子对象里是否有同名的派生节点（层 / nest）。
        /// 脚本编译后如果旧的一轮没被清掉、新的一轮又建出来，这里会发现重复。
        /// </summary>
        bool HasDuplicateDerived()
        {
            _derivedNames.Clear();
            for (int i = 0; i < transform.childCount; ++i)
            {
                var go = transform.GetChild(i).gameObject;
                if ((go.hideFlags & HideFlags.DontSave) == 0) continue;
                string n = go.name;
                if (!n.Contains("_Layer") && !n.StartsWith("nest_")) continue;
                if (_derivedNames.Contains(n)) return true;
                _derivedNames.Add(n);
            }
            return false;
        }

        public void Init()
        {
            if (asset == null)
            {
                _inited = false;
                _lastAsset = null;
                if (_set != null) _set.SetActive(false);   // 清空资源后旧层不能继续显示
                return;
            }
            // ⚠ 无条件清理：Unity 的「Script Compilation During Play = Recompile And Continue Playing」
            // 不重置域，_inited / _set 会保留；只在 !_inited 时清理会导致旧层 / nest 残留、新的一组又建出来。
            DestroyStaleDerived();
            _inited = true; // 提前置位，避免 Play→Init 递归
            EnsureCanvasRenderer();

            _skel = new Skeleton();
            _skel.Init(asset);            // FK 方式（矩阵式 / TRS 式）由 asset.dataType 决定
            _player = new AnimationPlayer();
            _player.Init(_skel);
            _player.OnEvent += OnPlayerEvent;
            _player.OnEventData += OnPlayerEventData;
            _player.OnComplete += OnPlayerComplete;
            _builder.Init(asset, skinName);
            // setup 显示下标要用「副本」：换装会写它，不能写穿 MeshBuilder 的内部数组
            _skel.setupDisplayIndex = (int[])_builder.SetupDisplayIndex.Clone();
            _skel.setupDisplayBase = _builder.SetupDisplayIndex;    // 基准（只读）：取消换装时从这里取默认值
            _skel.slotAttIndex = _builder.SlotAttachmentIndex;      // 供 attachment 时间线按附件名解析
            _skel.ApplySetupDisplay();
            _lastSkin = skinName;
            WarnIfSkinMissing();

            raycastTarget = false;
            SetMaterialDirty();   // 让 CanvasRenderer 用上面重写的 mainTexture 重新绑定贴图

            _lastAsset = asset;
            if (asset != null && !string.IsNullOrEmpty(m_Animation)) _player.Play(m_Animation, loop);
            _needsRefresh = true;
            ApplyFlip();
            ApplyUIMaterial();

            // 分层渲染集合：根驱动（层 Graphic / 嵌套子骨架都由它维护）
            if (_set == null) _set = new Hao2DUGUIRenderSet();
            _set.owner = this;
            _set.onDerivedCreated = RegisterDerived;
            _set.parent = null;
            _set.root = (RectTransform)transform;
            _set.depth = 0;
            _set.slotIndex = -1;
            _set.displayIndex = -1;
            _set.armatureName = asset.armatureName;
            _set.asset = asset;
            _set.skel = _skel;
            _set.builder = _builder;
            _set.skinName = skinName;
            _set.uiScale = uiScale;
            _set.useBurst = useBurst;
            _set.showChildNodes = showChildNodes;
            _set.tint = color;
            _lastShowChildNodes = showChildNodes;
            _lastMultiMaterial = multiMaterial;

            SetVerticesDirty();
        }

        // ============================== 材质（Hao2D/UI）==============================
        //
        // UGUI 与 Hao2DRenderer 共用同一份 .mat（Sprites/Default / Hao2D/Sprite），但 UI 需要
        // _ClipRect 与 stencil 才能被 Mask / RectMask2D 正确裁剪，另外还要能开预乘 alpha。
        // 所以这里在运行期把它换成等价的 Hao2D/UI 版本（保留贴图与参数，只换 shader）：
        //   · 只替换「系统默认」的材质（Sprites/Default、Hao2D/Sprite）与「尚未指定材质」的情况；
        //   · 你在组件上手动指定的材质保持不动。

        static readonly Dictionary<Shader, Material> _uiBaseMats = new Dictionary<Shader, Material>();   // shader → 基础材质
        static readonly Dictionary<Material, Material> _uiMatCache = new Dictionary<Material, Material>();

        /// <summary>
        /// UI 版 shader：优先用 Inspector 上指定的 <see cref="uiShader"/>，否则 Shader.Find("Hao2D/UI")。
        /// 注意 Shader.Find 只返回「已加载」的 shader（没被任何材质引用过的会是 null），
        /// 所以留空时如果取不到，就退回材质原本的 shader（旧行为），不会报错。
        /// </summary>
        Shader ResolveUIShader()
        {
            if (uiShader != null) return uiShader;
            return Shader.Find("Hao2D/UI");
        }

        /// <summary>UI 版基础材质（无贴图，贴图由 <see cref="mainTexture"/> 走 CanvasRenderer 绑定）。</summary>
        Material SharedUIMaterial(Shader sh)
        {
            if (sh == null) return null;
            if (_uiBaseMats.TryGetValue(sh, out var cached) && cached != null) return cached;
            var m = new Material(sh) { hideFlags = HideFlags.DontSave, name = "Hao2D " + sh.name + " (Runtime)" };
            _uiBaseMats[sh] = m;
            return m;
        }

        /// <summary>把网格路径的材质转成 Hao2D/UI 版（保留贴图 / 参数），分层子层用。</summary>
        internal Material ToUIMaterial(Material src)
        {
            var sh = ResolveUIShader();
            if (sh == null) return src;                                         // 没有 UI Shader 就用原材质（旧行为）
            if (src == null) return SharedUIMaterial(sh);
            if (src.shader == sh) return src;
            string sn = src.shader != null ? src.shader.name : "";
            if (sn != "Sprites/Default" && sn != "Hao2D/Sprite") return src;    // 用户换过 shader → 不动

            if (_uiMatCache.TryGetValue(src, out var cached) && cached != null) return cached;
            var m = new Material(src) { shader = sh, hideFlags = HideFlags.DontSave };
            _uiMatCache[src] = m;
            return m;
        }

        /// <summary>
        /// 主层材质：只在「没指定材质」或「还在用 Graphic 默认材质」时替换成 Hao2D/UI。
        /// 以资源的并列材质（<c>asset.materials[0]</c>）为克隆源，这样在主 .mat 上调整的参数
        /// （含 Texture Is Premultiplied 开关）能一并继承过来。
        /// </summary>
        void ApplyUIMaterial()
        {
            if (material != null && material != defaultMaterial) return;        // 用户手改过 → 尊重
            var src = (asset != null && asset.materials != null && asset.materials.Length > 0)
                ? asset.materials[0] : null;
            var m = ToUIMaterial(src);
            if (m != null && material != m) material = m;
        }

        void ApplyFlip()
        {
            Vector3 s = transform.localScale;
            float x = flipX ? -Mathf.Abs(s.x) : Mathf.Abs(s.x);
            float y = flipY ? -Mathf.Abs(s.y) : Mathf.Abs(s.y);
            if (s.x != x || s.y != y) { s.x = x; s.y = y; transform.localScale = s; }   // 符号已正确则不写
        }

        void Update()
        {
            EnsureInit();
            if (!_inited || _skel == null) { return; }   // 没初始化就先把原因打出来

            float dt = Application.isPlaying ? Time.deltaTime : Mathf.Min(Time.deltaTime, 1f / 30f);
            _player.Update(dt);
            // 采样会把 slotVisible 重置为全可见，这里重放 SetSlotVisible 的设置；有变化就要重建缓冲
            if (_skel.ApplySlotVisibilityOverrides()) _needsRefresh = true;
            // 同理：采样会按 attachment 轨道写 slotDisplayIndex，这里把「强制显示下标」覆盖压回去
            if (_skel.ApplySlotDisplayOverrides()) _needsRefresh = true;
            // 皮肤变化：只需重建皮肤映射，随后重填一帧
            if (_lastSkin != skinName) { _lastSkin = skinName; ApplySkin(); }
            // 「显示子节点」开关：立刻刷新层 / nest 的 Hierarchy 显隐
            if (_lastShowChildNodes != showChildNodes)
            {
                _lastShowChildNodes = showChildNodes;
                if (_set != null) { _set.showChildNodes = showChildNodes; _set.ApplyShowFlags(); }
            }
            // 多材质开关变化：立刻重建（开启要建子层，关闭要收起子层）
            if (_lastMultiMaterial != multiMaterial) { _lastMultiMaterial = multiMaterial; _needsRefresh = true; }
            // 只有动画真的在推进时才重建缓冲：停止 / 无动画 / 非循环已播完 / 已暂停时整帧跳过重建与标脏
            if (_player.IsPlaying && !_player.IsCompleted && !_player.Paused && dt > 0f) _needsRefresh = true;
            if (_needsRefresh) Refresh();
            ApplyFlip();
        }

        // 用当前 pose 填充缓冲并标脏（Update 按需调用；跳转进度 / 恢复 setup pose 后也会直接调用）
        void Refresh()
        {
            if (!_inited || _skel == null) return;
            _needsRefresh = false;
            _builder.Tint = color;                    // 整体染色：与插槽 / 附件颜色相乘
            _builder.Scale = 1f;                      // UGUI 的骨架单位 → 像素换算在填充层顶点时用 uiScale 做
            _builder.BuildBuffers(_skel, useBurst);   // 只填缓冲；分层时由各层从缓冲里取自己那一段

            if (_set == null) { SetVerticesDirty(); return; }

            _set.asset = asset;
            _set.skel = _skel;
            _set.builder = _builder;
            _set.skinName = skinName;
            _set.uiScale = uiScale;
            _set.useBurst = useBurst;
            _set.showChildNodes = showChildNodes;
            _set.tint = color;

            // 有嵌套 / 多材质 → 几何交给层 Graphic；否则主 Graphic 自己画（零额外对象）
            bool wasLayered = _set.Layered;
            if (_set.Build(true))
            {
                if (!wasLayered) SetVerticesDirty();   // 从单层切到分层：清掉主 Graphic 上一次的几何
                return;
            }
            SetVerticesDirty();
        }

        protected override void OnPopulateMesh(VertexHelper vh)
        {
            vh.Clear();
            if (_set != null && _set.Layered) return;   // 分层模式：主 Graphic 不画几何，全部交给层 Graphic

            var verts = _builder.Vertices;
            var uv = _builder.UV;
            var colors = _builder.Colors;
            var tris = _builder.Triangles;
            // 走到这里说明 Canvas 正在重建：若缓冲是空的，顺手做一次体检把原因打出来
            if (!_inited || verts == null || verts.Count == 0) { return; }

            // 骨架数据以「世界单位」存放（转换期已按 PPU 缩放），直接放进 UI 只有几像素，
            // 用 uiScale 换算成像素（1 单位 ≈ 100 像素时设 100）。
            float s = uiScale > 0f ? uiScale : 1f;
            if (s == 1f)
            {
                for (int i = 0; i < verts.Count; ++i) vh.AddVert(verts[i], colors[i], uv[i]);
            }
            else
            {
                for (int i = 0; i < verts.Count; ++i)
                {
                    var p = verts[i];
                    vh.AddVert(new Vector3(p.x * s, p.y * s, p.z), colors[i], uv[i]);
                }
            }

            int subCount = _builder.SubmeshCount;   // _tris 是复用池，用实际子网格数遍历
            for (int s2 = 0; s2 < subCount; ++s2)
            {
                var t = tris[s2];
                for (int i = 0; i < t.Count; i += 3) vh.AddTriangle(t[i], t[i + 1], t[i + 2]);
            }
        }

        // ============================== 分层渲染（多材质 / 嵌套子骨架）==============================
        //
        // UGUI 的一个 Graphic 只能有一个材质、一组顶点；而 MeshBuilder 是按 (材质, 混合) 分组、
        // 嵌套又要求父骨架在 Armature display 处切成多段。所以当资源有嵌套 display 或开启
        // multiMaterial 时：
        //   · 主组件只负责采样（Skeleton / AnimationPlayer / MeshBuilder），自己画空；
        //   · 每个 (层, 材质组) 交给一个 Hao2DUGUILayer，各自绑定该组的材质与该组的图集页；
        //   · 层的顺序 = plan.items 的 sibling 顺序，嵌套子骨架整体插在它所在插槽的位置。
        // 具体实现见 Hao2DUGUIRenderSet。

        /// <summary>当前启用中的层 Graphic 数量（多材质 / 嵌套模式；供 Inspector 显示）。</summary>
        public int LayerCount
        {
            get { return _set != null ? _set.GroupCount : 0; }
        }

        /// <summary>资源是否有多个图集页（= 需要开启多材质才能正确显示）。</summary>
        public bool HasMultipleMaterials
        {
            get { return asset != null && asset.textureNames != null && asset.textureNames.Length > 1; }
        }

        public void Play(string name, bool loopAnim = true) { EnsureInit(); m_Animation = name; _needsRefresh = true; _player?.Play(name, loopAnim); }
        public void CrossFade(string name, float duration) { EnsureInit(); m_Animation = name; _needsRefresh = true; _player?.CrossFade(name, duration, loop); }
        public void Stop() { m_Animation = ""; _needsRefresh = true; _player?.Stop(); }
        public Skeleton skeleton => _skel;

        /// <summary>
        /// Graphic 默认的 mainTexture 是「白图」，会在材质重建时通过 CanvasRenderer.SetTexture 覆盖掉
        /// 材质上的 _MainTex —— 结果就是「有形状但没贴图」。必须重写它返回骨架的贴图。
        /// </summary>
        public override Texture mainTexture
        {
            get
            {
                var m = material;
                if (m != null && m.mainTexture != null) return m.mainTexture;
                var a = asset;
                if (a != null && a.textures != null)
                    for (int i = 0; i < a.textures.Length; ++i)
                        if (a.textures[i] != null) return a.textures[i];
                return base.mainTexture;   // 兜底：白图
            }
        }

        // 禁用时只让视图（Canvas）注销，数据全部保留：重新启用零重建成本（对象池友好）
        protected override void OnDisable()
        {
            // 层 Graphic 是独立 GameObject，Canvas 不会随主组件禁用而自动注销它们 → 必须显式关掉
            if (_set != null) _set.SetActive(false);
            base.OnDisable();
        }

        protected override void OnDestroy()
        {
            if (_set != null) { _set.Dispose(); _set = null; }
            _builder.Dispose();
            _inited = false;
            base.OnDestroy();
        }

        void OnDrawGizmos()
        {
            if (!drawDebugBones || !_inited || _skel == null || asset == null) return;
            Gizmos.color = new Color(1f, 0.4f, 0.2f, 0.9f);
            var bones = asset.bones;
            var wm = _skel.worldMatrices;
            var rt = transform;
            // 骨骼矩阵是骨架世界单位，而 UGUI 顶点要乘 uiScale 才是像素：
            // Gizmos 也必须用同一尺度，否则骨架点在原点上挤成一团、球半径只有 0.03 像素。
            float s = uiScale > 0f ? uiScale : 1f;
            for (int i = 0; i < bones.Length; ++i)
            {
                Vector3 p = rt.TransformPoint(new Vector3(wm[i].c3.x * s, wm[i].c3.y * s, 0f));
                Gizmos.DrawSphere(p, 0.03f * s);
                int pi = bones[i].parentIndex;
                if (pi >= 0)
                {
                    Vector3 pp = rt.TransformPoint(new Vector3(wm[pi].c3.x * s, wm[pi].c3.y * s, 0f));
                    Gizmos.DrawLine(p, pp);
                }
            }
        }
    }
}
