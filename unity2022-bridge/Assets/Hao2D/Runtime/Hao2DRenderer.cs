using System;
using System.Collections.Generic;
using Unity.Mathematics;
using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// 非 UGUI 渲染：MeshRenderer + MeshFilter，每帧由 MeshBuilder 重建单 Mesh。
    /// asset 变化（Inspector 或脚本）会立即重建骨架与材质。
    /// </summary>
    [ExecuteAlways]
    [RequireComponent(typeof(MeshFilter))]
    [RequireComponent(typeof(MeshRenderer))]
    public class Hao2DRenderer : MonoBehaviour, IHao2DView
    {
        public Hao2DAsset asset;
        [Tooltip("皮肤名：留空 = 只用基底皮肤；指定其它皮肤时会与基底皮肤**叠加**" +
                 "（同名附件覆盖、新附件追加），例如 goblins 的 goblin / goblingirl。皮肤数据已在资源里，切换不需要重新转换")]
        public string skinName = "";
        [SerializeField] string m_Animation = "";
        public bool loop = true;
        [Tooltip("整体颜色：与每个插槽（含动画中的颜色 / 透明度）相乘后作用于最终显示，用于整体染色、淡入淡出")]
        [SerializeField] Color m_Color = Color.white;
        [Tooltip("骨架单位 → 世界单位的换算（默认 1 = 1:1）。骨架数据是世界单位（1 单位 ≈ 原始 100 像素），" +
                 "想让数值直接当像素用时设 100；只影响本组件渲染的网格与 Gizmos，不会改写 Transform.localScale")]
        public float unitScale = 1f;
        public bool drawDebugBones = false;
        [Tooltip("是否在 Hierarchy 中显示分层渲染的派生节点（主骨架的网格段层 / nest 子骨架）。\n" +
                 "默认关闭；开启后可在 Hierarchy 里展开查看，仅用于调试。")]
        public bool showChildNodes = false;
        [Tooltip("使用 Burst + IJobParallelFor 加速加权网格蒙皮（需安装 com.unity.burst）")]
        public bool useBurst = false;
        public string sortingLayerName = "Default";
        public int sortingOrder = 0;
        [Tooltip("用 Z 深度代替 sortingOrder 递增，决定「父网格段 / 子骨架」之间的前后顺序。\n" +
                 "开启（默认）：所有层共用同一个 sortingOrder，靠 depthStep 的 z 微偏移分前后 —— " +
                 "多个角色之间、角色与 Sprite / 粒子之间都能按深度正确穿插。\n" +
                 "前提：① 需要互相穿插的角色用同一 Sorting Layer / sortingOrder；" +
                 "② 每个角色的世界 z 不要完全相同（完全相同的 z 会退化成不稳定排序）；" +
                 "③ 相机默认朝 +Z 看；相机在 +Z 看向 -Z 时把 depthStep 设为负数。\n" +
                 "关闭：恢复旧行为（每段递增占一个 sortingOrder，号段会和相邻角色重叠）。")]
        public bool useDepthSorting = true;
        [Tooltip("深度排序时相邻层之间的 z 间距（世界单位）。必须远小于角色之间的 z 差。")]
        [Range(0f, 0.1f)]
        public float depthStep = 0.02f;
        // 由父骨架驱动（嵌套子骨架用）：不自己推进时间、不碰 Transform.localScale，只渲染父级设定好的姿态。
        // 由 CreateNested 自动设置，Inspector 里隐藏，避免主骨架被误勾后 Update 直接 return（不播动画 / 换肤无效 / ShowChildNodes 无反应）。
        [HideInInspector] public bool externallyDriven = false;
        /// <summary>嵌套层号（父级渲染器写入）：用于挡掉数据异常造成的无限递归。</summary>
        [HideInInspector] public int nestedDepth = 0;
        // 转换器已把 DB/Spine 数据翻成 y-up，默认不翻转；仅手动用于特殊数据
        public bool flipY = false;   // 垂直镜像
        public bool flipX = false;   // 水平镜像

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
            }
        }

        public bool isPlaying { get { return _player != null && _player.IsPlaying; } }

        /// <summary>
        /// 整体颜色（默认白 = 不变色）：与每个插槽（含动画）的颜色相乘后作用于最终显示，用于整体染色 / 淡入淡出。
        /// 赋值立即生效（自动重建网格）。
        /// </summary>
        public Color color
        {
            get { return m_Color; }
            set
            {
                if (m_Color == value) return;
                m_Color = value;
                _needsRefresh = true;
                EnsureInit();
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

        /// <summary>实际生效的 unitScale（≤ 0 时按 1 处理，避免网格塌缩）。</summary>
        public float EffectiveUnitScale()
        {
            return unitScale > 0f ? unitScale : 1f;
        }

        /// <summary>皮肤变化：重建皮肤映射并重画一帧（骨骼 / 动画状态不受影响）。</summary>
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
            // 换肤会重建姿态：物理从干净状态重新开始，否则会「抖一下」
            if (_player != null) _player.ResetPhysics();
            WarnIfSkinMissing();
            _needsRefresh = true;
        }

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
        /// 位置与缩放已乘 <see cref="unitScale"/>（与网格同尺度），但**不含**本 Transform 的位移 / 旋转 / 缩放
        /// —— 要世界坐标请再走一次 <c>transform.TransformPoint</c>（旋转同理叠上 <c>transform.rotation</c>）。
        /// 姿态取自骨架最近一次刷新（动画在播时每帧更新；停止时是 setup pose）。
        /// </summary>
        public bool TryGetBone(int boneIndex, out BoneLocalTransform t)
        {
            EnsureInit();
            t = default;
            if (_skel == null || !_skel.TryGetBone(boneIndex, out t)) return false;
            float s = EffectiveUnitScale();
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
            return GetNested(FindSlotIndex(slotName));
        }

        /// <summary>按父插槽下标版：<see cref="GetNested(string)"/>。</summary>
        public IHao2DView GetNested(int slotIndex)
        {
            if (_skel == null || _skel.slotDisplayIndex == null || slotIndex < 0 || slotIndex >= _skel.slotDisplayIndex.Length) return null;
            Hao2DRenderer child;
            if (_nested.TryGetValue(NestKey(slotIndex, _skel.slotDisplayIndex[slotIndex]), out child) && child != null && child.gameObject.activeSelf)
                return child;
            return null;
        }

        public bool HasNested(string slotName) { return GetNested(slotName) != null; }

        /// <summary>当前激活的嵌套子骨架数量（不含停用复用的实例）。</summary>
        public int nestedCount
        {
            get
            {
                int n = 0;
                foreach (var kv in _nested)
                    if (kv.Value != null && kv.Value.gameObject.activeSelf) ++n;
                return n;
            }
        }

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
        /// 强制丢弃当前运行时状态并重建（含层槽 / 嵌套子骨架）。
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
            Refresh();                                               // 编辑模式 / 非播放状态也立刻看到结果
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

        // ---- 嵌套骨架（type == Armature 的 display）----
        /// <summary>嵌套层数上限：与编辑器一致，超过基本可断定是数据异常（环）。</summary>
        const int MaxNestedDepth = 8;
        // 嵌套实例用整数键（slot << 32 | display）：每帧不再拼接字符串
        readonly Dictionary<long, Hao2DRenderer> _nested = new Dictionary<long, Hao2DRenderer>();
        readonly List<long> _nestedActive = new List<long>();
        readonly HashSet<long> _warnedNested = new HashSet<long>();
        /// <summary>子骨架缺动画的告警去重（字符串键，与嵌套实例的整数键分开）</summary>
        readonly HashSet<string> _warnedClips = new HashSet<string>();

        // ---- 分层渲染（有嵌套时才启用）----
        readonly Hao2DLayerPlan _plan = new Hao2DLayerPlan();
        readonly Hao2DLayerMesher _mesher = new Hao2DLayerMesher();
        readonly List<LayerSlot> _layerSlots = new List<LayerSlot>();
        Mesh[] _layerMeshes = System.Array.Empty<Mesh>();
        Material[] _layerMatCache = System.Array.Empty<Material>();
        bool _layerMatsDirty = true;
        Mesh _mesh;
        bool _inited;
        bool _needsRefresh = true;      // 只有 pose 变化时才重建网格/上传
        Hao2DAsset _lastAsset;

        // 缓存组件与已应用状态，避免每帧 GetComponent / 重复写入 Renderer
        MeshRenderer _mr;
        MeshFilter _mf;
        Material[] _mats = System.Array.Empty<Material>();
        bool _matsApplied;
        string _sortLayer;
        int _sortOrder = int.MinValue;
        float _lastUnitScale = float.NaN;
        string _lastSkin;
        bool _lastShowChildNodes;
        string _lastChildSkinParent;
        readonly List<string> _derivedNames = new List<string>();
        /// <summary>本组件创建的派生节点（层渲染器 / nest）。域未重置时保留，Init 时按它精确清理。</summary>
        readonly List<GameObject> _derivedNodes = new List<GameObject>();
        bool _warnedSkin;

        void OnEnable()
        {
            if (externallyDriven && nestedDepth == 0) externallyDriven = false;   // 根骨架永远自己驱动
            EnsureInit();
            if (_mr != null) _mr.enabled = true;   // OnDisable 只是把它关掉，这里恢复显示
            // 立刻按当前 layer plan 重建：否则从禁用恢复时会先显示上一帧的层序 / 显隐
            // （子骨架的显隐仍由 SyncNested 按 plan.items 判定，不会把不需要的 display 显示出来）
            _needsRefresh = true;
            if (_inited) Refresh();

            // 脚本编译后旧派生节点残留：组件重新启用时立刻检测一次（Update 里只有低频兜底）
            if (HasDuplicateDerived()) { DestroyStaleDerived(); Init(); }
        }
        void OnValidate()
        {
            // 根骨架（nestedDepth == 0）被误设成 externallyDriven 时自动纠正：
            // 否则 Update 会直接 return，表现为不播放动画 / 切皮肤无效 / ShowChildNodes 没反应。
            if (externallyDriven && nestedDepth == 0) externallyDriven = false;
            if (externallyDriven) return;   // 子骨架由父级统一管理，编辑期不要自己重启初始化
            _needsRefresh = true;
            if (Application.isPlaying) return;
            // ⚠ OnValidate 期间 Unity 禁止 SendMessage，而 Init() 里给 MeshFilter.sharedMesh 赋值会触发
            // 引擎内部的 OnMeshFilterChanged 通知，直接调用会报
            //   "SendMessage cannot be called during Awake, CheckConsistency, or OnValidate"
            // 所以延到编辑器下一次空闲时再初始化。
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
            // _mesh 是 HideFlags.DontSave* 的运行时对象：脚本编译 / 域重载后会被 Unity 销毁，
            // 但 _inited 这类私有字段在某些重载路径下可能仍为 true → 角色一直空着，直到进 Play 重新 Init。
            if (!_inited || _lastAsset != asset || _mesh == null) Init();
        }

        /// <summary>
        /// 域重载 / 脚本编译后，DontSave 的层渲染器 / nest 节点可能残留
        /// （_layerSlots / _nested 这些私有容器已经被重置），按名字前缀清理，避免新旧实例重叠。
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
                if (!n.StartsWith("hao2d_layer_") && !n.StartsWith("nest_")) continue;
                DestroyDerived(go);
            }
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
                if (!n.StartsWith("hao2d_layer_") && !n.StartsWith("nest_")) continue;
                if (_derivedNames.Contains(n)) return true;
                _derivedNames.Add(n);
            }
            return false;
        }

        public void Init()
        {
            // 根骨架（nestedDepth == 0）不应处于 externallyDriven：复制子骨架 / 旧数据可能把它带成 true
            if (externallyDriven && nestedDepth == 0) externallyDriven = false;
            if (asset == null) { _inited = false; _lastAsset = null; return; }
            // ⚠ 无条件清理：Unity 的「Script Compilation During Play = Recompile And Continue Playing」
            // 不重置域，_inited 会保留 true；只在 !_inited 时清理会导致旧层 / nest 残留、新的一组又建出来。
            DestroyStaleDerived();
            _inited = true; // 提前置位，避免 Play→Init 递归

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

            if (_mf == null) _mf = GetComponent<MeshFilter>();
            if (_mr == null) _mr = GetComponent<MeshRenderer>();

            if (_mesh == null)
            {
                _mesh = new Mesh { name = "Hao2D", hideFlags = HideFlags.DontSaveInEditor | HideFlags.DontSaveInBuild };
                _mesh.MarkDynamic();
            }
            // 只在真正变化时赋值：给 sharedMesh 赋值会触发引擎内部的 OnMeshFilterChanged 通知，
            // 重复赋同一个 Mesh 没有意义（Editor 下还会产生无谓的消息派发）。
            if (_mf != null && _mf.sharedMesh != _mesh) _mf.sharedMesh = _mesh;

            // 层槽每次 Init 重置：槽 0 用组件自带的 MeshFilter/MeshRenderer，其余销毁后按需重建。
            // 因为 DestroyStaleDerived 已经把旧的 hao2d_layer_* 一起清掉，留着空槽引用没有意义。
            for (int i = _layerSlots.Count - 1; i >= 1; --i)
            {
                DestroyLayerSlot(_layerSlots[i]);
                _layerSlots.RemoveAt(i);
            }
            _layerSlots.Clear();
            _layerSlots.Add(new LayerSlot { filter = _mf, renderer = _mr, mesh = _mesh });
            _plan.Clear();
            _plan.hash = 0;
            _layerMeshes = System.Array.Empty<Mesh>();
            _layerMatCache = System.Array.Empty<Material>();
            _layerMatsDirty = true;

            if (_mr != null)
            {
                _mr.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
                _mr.receiveShadows = false;
                _matsApplied = false;      // 初始化时强制写一次
                _sortLayer = null;
                _sortOrder = int.MinValue;
                ApplyMaterials();
                ApplySorting();
            }

            _lastAsset = asset;
            ClearNested();
            _lastChildSkinParent = skinName; // 新实例在 CreateNested 里已按当前皮肤初始化
            _lastShowChildNodes = showChildNodes;
            ApplyShowFlags(transform);       // 层槽 / 旧派生节点按当前开关刷新 Hierarchy 显隐
            _warnedNested.Clear();
            _warnedClips.Clear();
            if (asset != null && !string.IsNullOrEmpty(m_Animation)) _player.Play(m_Animation, loop);
            _needsRefresh = true;
            // 嵌套子骨架的 localScale 由父级按骨骼矩阵写入（可能为负 = 镜像），别在这里取绝对值
            if (!externallyDriven) ApplyFlip();
        }

        void ApplyFlip()
        {
            Vector3 s = transform.localScale;
            float x = flipX ? -Mathf.Abs(s.x) : Mathf.Abs(s.x);
            float y = flipY ? -Mathf.Abs(s.y) : Mathf.Abs(s.y);
            if (s.x != x || s.y != y) { s.x = x; s.y = y; transform.localScale = s; }   // 符号已正确则不写，避免脏 Transform
        }

        // 材料/排序仅在变化时写入 Renderer，避免每帧数组分配与脏标记
        void ApplyMaterials()
        {
            if (_plan.hasNested)
            {
                ApplyLayerMaterials();
                return;
            }
            if (_mr == null) return;
            var src = _builder.Materials;
            int n = src != null ? src.Count : 0;
            bool changed = !_matsApplied || _mats.Length != n;
            if (_mats.Length != n) _mats = new Material[n];
            for (int i = 0; i < n; ++i)
            {
                var m = src[i];
                if (!ReferenceEquals(_mats[i], m)) { _mats[i] = m; changed = true; }
            }
            if (changed) { _mr.sharedMaterials = _mats; _matsApplied = true; }
        }

        void ApplySorting()
        {
            if (externallyDriven) return;   // 嵌套子骨架的排序号由父级递归分配
            if (_mr == null) return;
            if (_plan.hasNested)
            {
                // 外层参数变了才重算（递归里逐项比较，不会重复写 Renderer）
                if (_sortLayer != sortingLayerName) _sortLayer = sortingLayerName;
                if (_sortOrder != sortingOrder) _sortOrder = sortingOrder;
                ApplySortingRecursive(sortingOrder);
                return;
            }
            if (_sortLayer != sortingLayerName) { _mr.sortingLayerName = sortingLayerName; _sortLayer = sortingLayerName; }
            if (_sortOrder != sortingOrder) { _mr.sortingOrder = sortingOrder; _sortOrder = sortingOrder; }
        }

        void Update()
        {
            EnsureInit();
            if (!_inited || _skel == null) return;

            if (externallyDriven)
            {
                // 嵌套子骨架：时间 / 动画 / 变换都由父骨架（DriveNested）写入，
                // 这里只同步材质与排序；不推进时间、不重建、不碰 localScale（否则会抹掉镜像缩放）。
                ApplyMaterials();
                ApplySorting();
                return;
            }

            // Inspector 切换「显示子节点」：重新写一遍派生节点的 HideFlags
            if (_lastShowChildNodes != showChildNodes)
            {
                _lastShowChildNodes = showChildNodes;
                ApplyShowFlags(transform);
            }

            float dt = Application.isPlaying ? Time.deltaTime : Mathf.Min(Time.deltaTime, 1f / 30f);
            _player.Update(dt);
            // 采样会把 slotVisible 重置为全可见，这里重放 SetSlotVisible 的设置；有变化就要重建网格
            if (_skel.ApplySlotVisibilityOverrides()) _needsRefresh = true;
            // 同理：采样会按 attachment 轨道写 slotDisplayIndex，这里把「强制显示下标」覆盖压回去
            if (_skel.ApplySlotDisplayOverrides()) _needsRefresh = true;
            // unitScale 变化（Inspector 或脚本）也要立刻重建：顶点是按它缩放的
            if (!Mathf.Approximately(_lastUnitScale, unitScale)) { _lastUnitScale = unitScale; _needsRefresh = true; }
            // 皮肤变化：只需重建皮肤映射（骨骼 / 动画状态不受影响），随后重画一帧
            if (_lastSkin != skinName) { _lastSkin = skinName; ApplySkin(); }
            // 只有动画真的在推进时才重建网格：停止 / 无动画 / 非循环已播完 / 已暂停时整帧跳过重建与 4 次上传
            if (_player.IsPlaying && !_player.IsCompleted && !_player.Paused && dt > 0f) _needsRefresh = true;
            if (_needsRefresh) Refresh();
            ApplyMaterials();
            ApplySorting();
            ApplyFlip();
        }

        // 用当前 pose 重建网格（Update 按需调用；跳转进度 / 恢复 setup pose 后也会直接调用）
        void Refresh()
        {
            if (!_inited || _skel == null || _mesh == null || asset == null) return;
            _needsRefresh = false;
            _builder.Tint = m_Color;                 // 整体染色：与插槽 / 附件颜色相乘
            _builder.Scale = EffectiveUnitScale();   // 骨架单位 → 世界单位（顶点与包围盒等比缩放）

            // 层计划只在结构变化时重建；无嵌套时保持原来的单 Mesh 快路径（零额外开销）
            int hash = Hao2DLayerPlan.ComputeHash(asset, _skel, _builder, skinName, Hao2DCompat.IdOf(asset));
            _plan.Rebuild(asset, _skel, _builder, hash);

            if (!_plan.hasNested)
            {
                _builder.Build(_skel, _mesh, useBurst);
                DisableLayersFrom(1);
                DisableNested();                     // 换肤 / 换资源后可能不再有嵌套：旧子骨架必须停用
                if (_mr != null && !_mr.enabled) _mr.enabled = true;
                _matsApplied = false;                // 让 ApplyMaterials 重新写一次（组数可能变了）
                ApplyMaterials();
                return;
            }

            // 分层路径：只构建一次缓冲（蒙皮总量不变），再按层拆 Mesh
            _builder.BuildBuffers(_skel, useBurst);
            EnsureLayerMeshes();
            _mesher.Build(_builder, _plan, _layerMeshes);
            ApplyLayerMaterials();
            SyncNested();
            // 子骨架内部也分层：父级给出基序号，递归分配（被父级驱动的子骨架等父级来分配）
            if (!externallyDriven) ApplySortingRecursive(sortingOrder);
        }

        // ============================== 嵌套骨架 ==============================

        // ------------------------------ 分层渲染 ------------------------------

        /// <summary>层渲染器槽：0 = 组件自带的 MeshFilter/MeshRenderer，其余按需创建子物体并复用。</summary>
        sealed class LayerSlot
        {
            public MeshFilter filter;
            public MeshRenderer renderer;
            public Mesh mesh;
            public int sortingOrder = int.MinValue;
            public string sortingLayer;
        }

        static long NestKey(int slot, int display)
        {
            return ((long)slot << 32) | (uint)display;
        }

        void EnsureLayerSlots(int count)
        {
            if (_layerSlots.Count == 0)
            {
                _layerSlots.Add(new LayerSlot { filter = _mf, renderer = _mr, mesh = _mesh });
            }
            for (int i = _layerSlots.Count; i < count; ++i) _layerSlots.Add(CreateLayerSlot(i));
        }

        /// <summary>派生节点的 HideFlags：默认 DontSave + 不在 Hierarchy 显示；打开 showChildNodes 后可见。</summary>
        HideFlags DerivedHideFlags()
        {
            return HideFlags.DontSave | (showChildNodes ? HideFlags.None : HideFlags.HideInHierarchy);
        }

        /// <summary>递归刷新所有派生节点的 Hierarchy 显隐（Inspector 改 showChildNodes 后立即生效）。</summary>
        void ApplyShowFlags(Transform t)
        {
            HideFlags f = DerivedHideFlags();
            for (int i = 0; i < t.childCount; ++i)
            {
                var child = t.GetChild(i);
                var go = child.gameObject;
                if ((go.hideFlags & HideFlags.DontSave) != 0 && go.hideFlags != f) go.hideFlags = f;
                ApplyShowFlags(child);
            }
        }

        LayerSlot CreateLayerSlot(int index)
        {
            // 派生对象：不写入场景；默认不在 Hierarchy 里显示，可用 showChildNodes 打开
            var go = new GameObject("hao2d_layer_" + index) { hideFlags = DerivedHideFlags() };
            go.layer = gameObject.layer;
            _derivedNodes.Add(go);
            go.transform.SetParent(transform, false);
            var mf = go.AddComponent<MeshFilter>();
            var mr = go.AddComponent<MeshRenderer>();
            mr.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            mr.receiveShadows = false;
            mr.enabled = false;
            var mesh = new Mesh
            {
                name = "Hao2D_layer_" + index,
                hideFlags = HideFlags.DontSaveInEditor | HideFlags.DontSaveInBuild
            };
            mesh.MarkDynamic();
            mf.sharedMesh = mesh;
            return new LayerSlot { filter = mf, renderer = mr, mesh = mesh };
        }

        static void DestroyLayerSlot(LayerSlot slot)
        {
            if (slot == null) return;
            if (slot.mesh != null)
            {
                if (Application.isPlaying) Destroy(slot.mesh);
                else DestroyImmediate(slot.mesh);
                slot.mesh = null;
            }
            if (slot.renderer != null && slot.renderer.gameObject != null)
            {
                if (Application.isPlaying) Destroy(slot.renderer.gameObject);
                else DestroyImmediate(slot.renderer.gameObject);
            }
            slot.renderer = null;
            slot.filter = null;
        }

        void DisableLayersFrom(int keep)
        {
            for (int i = keep; i < _layerSlots.Count; ++i)
            {
                var slot = _layerSlots[i];
                if (slot.renderer != null && slot.renderer.enabled) slot.renderer.enabled = false;
            }
        }

        void EnsureLayerMeshes()
        {
            int count = _plan.meshLayerCount;
            EnsureLayerSlots(count);
            if (_layerMeshes.Length < count) _layerMeshes = new Mesh[count];
            for (int i = 0; i < count; ++i) _layerMeshes[i] = _layerSlots[i].mesh;
        }

        /// <summary>分层路径的材质：所有层共用同一份材质表（没有三角形的子网格不会产生绘制）。</summary>
        void ApplyLayerMaterials()
        {
            var src = _builder.Materials;
            int n = src != null ? src.Count : 0;
            if (_layerMatCache.Length != n)
            {
                _layerMatCache = new Material[n];
                _layerMatsDirty = true;
            }
            for (int i = 0; i < n; ++i)
            {
                if (!ReferenceEquals(_layerMatCache[i], src[i]))
                {
                    _layerMatCache[i] = src[i];
                    _layerMatsDirty = true;
                }
            }
            if (!_layerMatsDirty) return;
            for (int i = 0; i < _layerSlots.Count; ++i)
            {
                var slot = _layerSlots[i];
                if (slot.renderer != null) slot.renderer.sharedMaterials = _layerMatCache;
            }
            _layerMatsDirty = false;
        }

        /// <summary>
        /// 递归分配绘制顺序：父骨架的网格段与嵌套子骨架按绘制顺序依次排，
        /// 子骨架内部再递归排（A → B → C 也正确）。
        /// 返回值 = 本渲染器（含其子骨架）占用的「绘制序号」个数。
        ///
        /// 两种模式：
        ///   · `useDepthSorting = true`（默认）：所有段共用同一个 sortingOrder，靠 z 微偏移分出前后
        ///     —— 多个角色之间、角色与 Sprite 之间也能按深度正确穿插；
        ///   · `useDepthSorting = false`：旧行为，每段递增占一个 sortingOrder（号段会和相邻角色重叠）。
        /// </summary>
        int ApplySortingRecursive(int baseOrder)
        {
            // 没有嵌套的子骨架：整块单 Mesh 占一个序号（父级给多少就是多少；z 由父级的 nest 节点负责）
            if (!_plan.hasNested)
            {
                if (_mr != null)
                {
                    if (_sortLayer != sortingLayerName)
                    {
                        _mr.sortingLayerName = sortingLayerName;
                        _sortLayer = sortingLayerName;
                    }
                    if (_sortOrder != baseOrder)
                    {
                        _mr.sortingOrder = baseOrder;
                        _sortOrder = baseOrder;
                    }
                    if (!_mr.enabled) _mr.enabled = true;
                }
                DisableLayersFrom(1);
                return 1;
            }

            EnsureLayerSlots(_plan.meshLayerCount);
            int cur = baseOrder;   // sortingOrder 模式的游标
            int ord = 0;           // 深度模式：本段在绘制序列里的序号（0 = 最靠后）
            // 先全部关掉：没有几何的网格段不能在上一帧“遗留”为可见
            for (int i = 0; i < _plan.meshLayerCount && i < _layerSlots.Count; ++i)
            {
                var slot = _layerSlots[i];
                if (slot.renderer != null && slot.renderer.enabled) slot.renderer.enabled = false;
            }
            for (int i = 0; i < _plan.items.Count; ++i)
            {
                var item = _plan.items[i];
                // 深度模式：所有段同一个 order，前后只由 z 决定；否则每段递增占号
                item.sortingOrder = useDepthSorting ? baseOrder : cur;
                item.depthZ = useDepthSorting ? -ord * depthStep : 0f;
                ++ord;

                if (item.kind == Hao2DLayerKind.Mesh)
                {
                    ++cur;
                    if (item.layerIndex < 0 || item.layerIndex >= _layerSlots.Count) continue;
                    var slot = _layerSlots[item.layerIndex];
                    if (slot.renderer == null) continue;
                    bool visible = _mesher.HasGeometry(item.layerIndex);
                    if (slot.renderer.enabled != visible) slot.renderer.enabled = visible;
                    if (slot.sortingLayer != sortingLayerName)
                    {
                        slot.renderer.sortingLayerName = sortingLayerName;
                        slot.sortingLayer = sortingLayerName;
                    }
                    if (slot.sortingOrder != item.sortingOrder)
                    {
                        slot.renderer.sortingOrder = item.sortingOrder;
                        slot.sortingOrder = item.sortingOrder;
                    }
                    SetLayerDepth(item.layerIndex, item.depthZ);
                }
                else
                {
                    Hao2DRenderer child;
                    if (_nested.TryGetValue(NestKey(item.slotIndex, item.displayIndex), out child) && child != null)
                    {
                        int span = child.ApplySortingRecursive(item.sortingOrder);
                        if (span <= 0) span = 1;
                        // nest 节点整体挪 z：子骨架的所有层都是它的子物体，随它一起前后移动
                        SetTransformDepth(child.transform, item.depthZ);
                        cur += span;
                        ord += span - 1;
                    }
                    else
                    {
                        ++cur;
                    }
                }
            }
            DisableLayersFrom(_plan.meshLayerCount);
            return ord;
        }

        /// <summary>
        /// 给网格层设置深度。层 0 在组件自己的 Transform 上：根角色不能挪（那是角色世界位置），
        /// 子骨架的层 0 由父级设置的 nest 节点负责。
        /// </summary>
        void SetLayerDepth(int layerIndex, float z)
        {
            if (layerIndex <= 0 || layerIndex >= _layerSlots.Count) return;
            var slot = _layerSlots[layerIndex];
            if (slot == null || slot.renderer == null) return;
            SetTransformDepth(slot.renderer.transform, z);
        }

        static void SetTransformDepth(Transform t, float z)
        {
            if (t == null) return;
            Vector3 p = t.localPosition;
            if (Mathf.Approximately(p.z, z)) return;
            p.z = z;
            t.localPosition = p;
        }

        /// <summary>
        /// 同步嵌套骨架（按层计划，不再遍历 drawOrder）。
        /// 子骨架整体作为一个层插在锚点插槽的绘制位置；子骨架内部按它自己的层计划递归。
        /// </summary>
        void SyncNested()
        {
            if (!_inited || _skel == null || asset == null) { ClearNested(); return; }
            // 数据异常（A↔B 互相引用）时挡掉无限递归：编辑器加载时也会断开环
            if (nestedDepth >= MaxNestedDepth) { DisableNested(); return; }

            // 父皮肤变化时才同步子骨架皮肤（避免每帧覆盖用户对子骨架单独 SetSkin 的结果）
            bool skinChanged = _lastChildSkinParent != skinName;
            if (skinChanged) _lastChildSkinParent = skinName;

            _nestedActive.Clear();
            for (int i = 0; i < _plan.items.Count; ++i)
            {
                var item = _plan.items[i];
                if (item.kind != Hao2DLayerKind.Nested) continue;

                long key = NestKey(item.slotIndex, item.displayIndex);
                var childAsset = asset.FindNested(item.armatureName);
                if (childAsset == null)
                {
                    if (_warnedNested.Add(key))
                    {
                        Debug.LogWarning("[Hao2D] 「" + name + "」找不到嵌套骨架资源「" + item.armatureName +
                            "」：把对应的 .hao2d 一起导入（导入器会自动填 nestedAssets），或手动拖进 nestedAssets。", this);
                    }
                    continue;
                }

                _nestedActive.Add(key);
                Hao2DRenderer child;
                if (!_nested.TryGetValue(key, out child) || child == null || child.asset != childAsset)
                {
                    if (child != null) DestroyNested(child);
                    child = CreateNested(item.armatureName, childAsset, item.slotIndex, item.displayIndex);
                    _nested[key] = child;
                }

                // 之前被停用复用的实例：重新显示
                if (!child.gameObject.activeSelf) child.gameObject.SetActive(true);

                // 子骨架皮肤跟随父骨架：只在父皮肤变化时同步一次，
                // 避免每帧覆盖用户通过 GetNested(...).SetSkin(...) 做的独立换肤
                if (skinChanged)
                {
                    string wantSkin = PickChildSkin(childAsset);
                    if (child.skinName != wantSkin) child.SetSkin(wantSkin);
                }

                // 变换 = 父骨骼世界矩阵 × 附件 TRS，再乘 unitScale（与父网格同尺度）
                int boneIndex = asset.slots[item.slotIndex].boneIndex;
                float4x4 bone = boneIndex >= 0 ? _skel.worldMatrices[boneIndex] : float4x4.identity;
                float4x4 m = math.mul(bone, AttachmentMatrix(item.attachment));
                float s = EffectiveUnitScale();
                var t = child.transform;
                // z 保留原值：深度排序由 ApplySortingRecursive 按绘制序号写入（这里写 0 会把它抹掉）
                t.localPosition = new Vector3(m.c3.x * s, m.c3.y * s, t.localPosition.z);
                // 旋转取矩阵第一列（X 轴）的方向：Atan2(c0.y, c0.x)。
                // ⚠ 之前用 Atan2(c1.x, c0.x) 得到的是 -θ（第二列 x / 第一列 x），
                // 结果是运行期子骨架的旋转方向与编辑器预览相反 —— 预览直接乘矩阵，不受影响。
                t.localRotation = Quaternion.Euler(0f, 0f, Mathf.Atan2(m.c0.y, m.c0.x) * Mathf.Rad2Deg);
                float sx = math.length(new float2(m.c0.x, m.c0.y)) * s;
                float sy = math.length(new float2(m.c1.x, m.c1.y)) * s;
                // 负行列式 = 镜像：把 Y 取负（X 保持正、旋转角不变），
                // 这样 R(θ)·S(sx, -sy) 的两列才与 m 的 c0 / c1 一致；把 X 取负会让旋转再多偏 180°。
                if (m.c0.x * m.c1.y - m.c0.y * m.c1.x < 0f) sy = -sy;
                t.localScale = new Vector3(sx, sy, 1f);
                child.unitScale = 1f;                  // 缩放已烘进 localScale，别二次缩放
                child.sortingLayerName = sortingLayerName;

                Color tint = _skel.slotColors[item.slotIndex] * item.attachment.color * m_Color;
                if (child.color != tint) child.color = tint;

                // 控制参数：时间轴「子骨架」通道优先，没有关键帧时用附件 setup 值
                string anim = item.attachment.subAnimation;
                int playTimes = item.attachment.subPlayTimes;
                float offset = item.attachment.subOffset;
                float speed = item.attachment.subSpeed > 0f ? item.attachment.subSpeed : 1f;
                float keyTime = 0f;
                SubArmatureState st;
                if (_player != null && _player.TryGetSubArmature(item.slotIndex, out st))
                {
                    anim = st.animation;
                    playTimes = st.playTimes;
                    offset = st.offset;
                    speed = st.speed;
                    keyTime = st.keyTime;
                }
                float parentClock = 0f;
                if (_player != null) parentClock = playTimes <= 0 ? _player.Elapsed : _player.Time;
                child.DriveNested(anim, playTimes <= 0, parentClock, keyTime, offset, speed, playTimes);
            }

            // 不再显示的实例：只停用、保留复用（换 display 来回切时不重建）；Init / OnDestroy 才真正销毁
            foreach (var kv in _nested)
            {
                if (_nestedActive.Contains(kv.Key)) continue;
                var child = kv.Value;
                if (child != null && child.gameObject.activeSelf) child.gameObject.SetActive(false);
            }
        }

        Hao2DRenderer CreateNested(string armatureName, Hao2DAsset childAsset, int slotIndex, int displayIndex)
        {
            // 名字带上插槽 / display：同一骨架可能被多个插槽引用，名字必须唯一，
            // 否则「重复节点检测」和按名字清理都会把两个不同实例误判成同一个。
            string nodeName = "nest_" + armatureName + "_s" + slotIndex + "_d" + displayIndex;
            // 派生对象：不写入场景；默认不在 Hierarchy 里显示，可用 showChildNodes 打开
            var go = new GameObject(nodeName) { hideFlags = DerivedHideFlags() };
            go.layer = gameObject.layer;
            _derivedNodes.Add(go);
            go.transform.SetParent(transform, false);
            var r = go.AddComponent<Hao2DRenderer>();
            r.asset = childAsset;
            r.externallyDriven = true;
            r.nestedDepth = nestedDepth + 1;
            r.unitScale = 1f;
            r.loop = true;
            r.sortingLayerName = sortingLayerName;
            r.useDepthSorting = useDepthSorting;      // 深度排序设置贯穿整条嵌套链
            r.depthStep = depthStep;
            r.drawDebugBones = false;
            r.showChildNodes = showChildNodes;        // 子骨架后续新建的层槽沿用父级开关
            r.skinName = PickChildSkin(childAsset);   // 子骨架皮肤跟随父骨架（同名优先，否则基底）
            return r;
        }

        /// <summary>子骨架皮肤：父骨架的 skinName 在子骨架里存在就沿用，否则用子骨架自己的基底皮肤。</summary>
        string PickChildSkin(Hao2DAsset childAsset)
        {
            if (childAsset == null) return "";
            if (!string.IsNullOrEmpty(skinName) && AssetHasSkin(childAsset, skinName)) return skinName;
            return "";
        }

        static bool AssetHasSkin(Hao2DAsset a, string n)
        {
            if (string.IsNullOrEmpty(n) || a == null || a.skins == null) return true;
            for (int i = 0; i < a.skins.Length; ++i)
                if (a.skins[i].name == n) return true;
            return false;
        }

        /// <summary>停用所有嵌套实例（保留复用，不销毁）。换肤 / 切换到没有嵌套的 display 时用。</summary>
        void DisableNested()
        {
            foreach (var child in _nested.Values)
                if (child != null && child.gameObject.activeSelf) child.gameObject.SetActive(false);
        }

        static void DestroyNested(Hao2DRenderer child)
        {
            if (child == null) return;
            if (Application.isPlaying) Destroy(child.gameObject);
            else DestroyImmediate(child.gameObject);
        }

        void ClearNested()
        {
            foreach (var child in _nested.Values) DestroyNested(child);
            _nested.Clear();
            _nestedActive.Clear();
        }

        public void DriveNested(string animName, bool loopAnim, float parentClock, float keyTime, float offset, float speed, int playTimes)
        {
            EnsureInit();
            if (_player == null) return;

            if (string.IsNullOrEmpty(animName))
            {
                if (_player.IsPlaying || !string.IsNullOrEmpty(m_Animation))
                {
                    m_Animation = "";
                    _player.Stop();
                    _needsRefresh = true;
                    Refresh();
                }
                return;
            }

            if (_player.CurrentAnimation != animName)
            {
                m_Animation = animName;
                _player.Play(animName, loopAnim);      // Play 会重置时间与循环标志

                // 子骨架里没有这个动画（改名 / 数据对不上）：别继续拿上一个动画的时间轴硬 seek
                if (_player.CurrentAnimation != animName)
                {
                    if (_warnedClips.Add(animName))
                    {
                        Debug.LogWarning("[Hao2D] 嵌套骨架「" + name + "」里没有动画「" + animName +
                            "」：这个子骨架 display 会停在 setup 姿态。", this);
                    }
                    _player.Stop();
                    _needsRefresh = true;
                    Refresh();
                    return;
                }
            }
            if (_player.Loop != loopAnim) _player.Loop = loopAnim;
            _player.Paused = true;
            _player.Time = ChildClock(parentClock, keyTime, offset, speed, playTimes, duration);
            // 递归嵌套：把「未回卷的绝对子时间」也给下一层，保证更深的循环同样不被上层 loop 打断
            if (playTimes <= 0) _player.RestoreElapsed((parentClock - keyTime) * speed + offset);
            _needsRefresh = true;
            Refresh();                                  // 子骨架自带嵌套时这里会继续递归
        }

        /// <summary>
        /// 子骨架时钟（与编辑器 `childClock` 同一套语义）：
        /// playTimes &lt;= 0 时循环区间是 [offset, duration)，每轮都从 offset 起播。
        /// </summary>
        static float ChildClock(float parentTime, float keyTime, float offset, float speed, int playTimes, float duration)
        {
            if (!(duration > 1e-6f)) return 0f;
            float local = (parentTime - keyTime) * speed;
            if (playTimes <= 0)
            {
                float start = Mathf.Repeat(offset, duration);
                float span = duration - start;
                if (!(span > 1e-6f)) return 0f;
                return start + Mathf.Repeat(local, span);
            }
            float elapsed = local + offset;
            float limit = duration * Mathf.Max(1, playTimes);
            return Mathf.Clamp(elapsed, 0f, Mathf.Max(0f, limit - 1e-6f));
        }

        static float4x4 AttachmentMatrix(AttachmentData att)
        {
            return float4x4.TRS(
                new float3(att.position.x, att.position.y, 0f),
                quaternion.RotateZ(math.radians(att.rotation)),
                new float3(att.scale.x, att.scale.y, 1f));
        }

        public void Play(string name, bool loopAnim = true) { EnsureInit(); m_Animation = name; _needsRefresh = true; _player?.Play(name, loopAnim); }
        public void CrossFade(string name, float duration) { EnsureInit(); m_Animation = name; _needsRefresh = true; _player?.CrossFade(name, duration, loop); }
        public void Stop() { m_Animation = ""; _needsRefresh = true; _player?.Stop(); }
        public Skeleton skeleton => _skel;

        // 禁用时不释放：只把 MeshRenderer 关掉（保持"禁用即不显示"的语义），
        // 数据（Mesh / NativeArray / 共享静态数据引用）全部保留，重新启用即可继续播放，零重建成本（对象池友好）。
        void OnDisable()
        {
            if (_mr != null) _mr.enabled = false;
            for (int i = 0; i < _layerSlots.Count; ++i)
            {
                var slot = _layerSlots[i];
                if (slot.renderer != null) slot.renderer.enabled = false;
            }
            foreach (var child in _nested.Values) if (child != null) child.gameObject.SetActive(false);
        }

        void OnDestroy()
        {
            for (int i = 1; i < _layerSlots.Count; ++i) DestroyLayerSlot(_layerSlots[i]);
            _layerSlots.Clear();
            ClearNested();
            if (_mesh != null) { if (Application.isPlaying) Destroy(_mesh); else DestroyImmediate(_mesh); _mesh = null; }
            _builder.Dispose();
            _inited = false;
        }

        void OnDrawGizmos()
        {
            if (!drawDebugBones || !_inited || _skel == null || asset == null) return;
            Gizmos.color = new Color(1f, 0.4f, 0.2f, 0.9f);
            var bones = asset.bones;
            var wm = _skel.worldMatrices;
            float s = EffectiveUnitScale();        // 顶点已按 unitScale 缩放，Gizmos 要跟上
            var t = transform;
            for (int i = 0; i < bones.Length; ++i)
            {
                Vector3 p = t.TransformPoint(new Vector3(wm[i].c3.x * s, wm[i].c3.y * s, 0f));
                Gizmos.DrawSphere(p, 0.03f * s);
                int pi = bones[i].parentIndex;
                if (pi >= 0) Gizmos.DrawLine(p, t.TransformPoint(new Vector3(wm[pi].c3.x * s, wm[pi].c3.y * s, 0f)));
            }
        }
    }
}
