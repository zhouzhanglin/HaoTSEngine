using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;

// 对象标识类型：Unity 6.5+ 是 64 位 EntityId，2022.3 / 6.0~6.4 是 32 位 InstanceID（见 Hao2DCompat）
#if UNITY_6000_5_OR_NEWER
using Hao2DAssetId = UnityEngine.EntityId;
#else
using Hao2DAssetId = System.Int32;
#endif

namespace Hao2D
{
    /// <summary>
    /// GPU Instancing 渲染路径（VAT：顶点动画纹理）。
    ///
    /// 与 <see cref="Hao2DRenderer"/> / <see cref="Hao2DUGUI"/> **完全独立并存**：
    /// 运行期不做骨骼运算、不上传 Mesh，只维护播放状态并把逐实例参数交给渲染后端。
    ///
    /// 数据来自 <see cref="Hao2DGpuAsset"/>（由 Hao2DGpuSampler 在编辑期烘焙）。
    /// 该类不修改任何既有类型的行为，既有渲染路径不受影响。
    ///
    /// 两条渲染路径（<see cref="renderMode"/>）：
    /// - **Renderer（默认）**：每个实例一个 MeshRenderer + MaterialPropertyBlock。排序 / 视锥剔除 /
    ///   自动 GPU Instancing 全部交给 Unity —— Sorting Layer / Sorting Order / position 的行为与
    ///   SpriteRenderer 一致，能和 Sprite 等其它透明物体正确穿插。
    /// - **InstancedBatch**：由 <see cref="Hao2DGpuBatch"/> 每帧一次 <c>Graphics.DrawMeshInstanced</c>
    ///   提交，CPU 开销最低。但 draw call 的实际执行顺序由 Unity 决定，跨材质 / 跨资产的层叠顺序不受
    ///   排序键控制；同一资产内部仍按 Sorting Layer → Sorting Order（数值越大越靠前）→ 深度
    ///   （相机的 Transparency Sort 设置：Perspective 用距离，Orthographic/CustomAxis 沿排序轴投影）精确排序。
    /// - 不支持运行期换皮肤 / 换附件（烘焙时已固定）。
    /// - drawOrder（层序）动画按烘焙时的固定层序绘制，可能与 Hao2DRenderer 略有差异。
    /// - 顶点阶段采样位置纹理要求 Shader Model 3.0 / ES 3.0。
    ///
    /// 使用步骤：
    ///  1) 在 Project 窗口选中 .hao2d → 右键 <c>Assets/Hao2D/GPU Instancing/烘焙 GPU 资产…</c>
    ///     （可挑选动画、设置烘焙帧率、是否烘焙颜色动画），生成 &lt;名称&gt;_Gpu.asset 与材质变体；
    ///  2) 场景对象上添加 <c>Hao2D GPU (Instanced)</c> 组件，把烘焙产物拖到 asset 字段；
    ///  3) 运行时用 <see cref="Play"/> / <see cref="CrossFade"/> 控制播放；同屏实例越多越省。
    ///     内存约 = 模板顶点数 × 总帧数 × (8B 位置 + 4B 颜色)，降帧率可线性压缩。
    /// </summary>
    /// <summary>Hao2DGpu 的渲染路径。</summary>
    public enum GpuRenderMode
    {
        /// <summary>
        /// 每个实例一个 MeshRenderer + MaterialPropertyBlock：排序、剔除、自动 GPU Instancing 全部交给 Unity。
        /// Sorting Layer / Sorting Order / position 与 Sprite 等其它透明物体一致地参与排序，可以正确穿插。
        /// </summary>
        Renderer = 0,

        /// <summary>
        /// 由 <see cref="Hao2DGpuBatch"/> 每帧一次 <c>Graphics.DrawMeshInstanced</c> 提交：CPU 开销最低，
        /// 但 draw call 的执行顺序由 Unity 决定，跨材质 / 跨资产的层叠顺序不受排序键控制
        /// （同一资产内部的 Sorting Layer / Sorting Order / 深度仍然精确）。
        /// </summary>
        InstancedBatch = 1,
    }

    [ExecuteAlways]
    [DisallowMultipleComponent]
    [AddComponentMenu("Hao2D/Hao2D GPU (Instanced)")]
    public class Hao2DGpu : MonoBehaviour
    {
        [Header("数据")]
        [Tooltip("GPU 烘焙产物（由 Hao2D/GpuInstanced 的烘焙入口生成）")]
        public Hao2DGpuAsset asset;

        [Header("播放")]
        [Tooltip("初始动画名（Inspector 下拉）；空 = 不播放")]
        [SerializeField] string m_Animation = "";
        public bool loop = true;
        [Tooltip("时间缩放；0 = 定格")]
        public float timeScale = 1f;
        [Tooltip("顶点阶段在相邻两帧之间插值（观感平滑，采样次数翻倍）")]
        public bool interpolate = false;

        [Header("渲染")]
        [Tooltip("Renderer：每个实例用 MeshRenderer + MaterialPropertyBlock，排序 / 剔除 / 自动 Instancing 全交给 Unity，" +
                 "能与 Sprite 等其它透明物体正确穿插（推荐）。\n" +
                 "InstancedBatch：Hao2DGpuBatch 每帧一次 DrawMeshInstanced，CPU 最省，" +
                 "但跨材质 / 跨资产的层叠顺序不受排序键控制。")]
        public GpuRenderMode renderMode = GpuRenderMode.Renderer;
        [Tooltip("骨架单位 → 目标单位换算（默认 1 = 1:1，与 Hao2DRenderer 的 unitScale 同义）")]
        public float unitScale = 1f;
        [Tooltip("整体染色：与烘焙的顶点色相乘，用于整体着色 / 淡入淡出")]
        public Color color = Color.white;
        public bool flipX = false;
        public bool flipY = false;
        public string sortingLayerName = "Default";
        public int sortingOrder = 0;
        [Tooltip("只对该相机渲染；留空 = 所有相机。仅 InstancedBatch 模式生效（Renderer 模式用 layer + 相机 Culling Mask 控制）")]
        public Camera targetCamera;

        // ---- 动画事件 ----
        public event Action<string> OnEvent;
        public event Action<EventKeyframe> OnEventData;
        public event Action<string> OnComplete;

        // ---- 播放状态 ----
        int _cur = -1;              // 当前动画下标（-1 = 停止）
        int _prev = -1;             // 淡出中的上一个动画下标
        float _time;                // 当前动画时间（秒）
        float _lastTime;
        float _fadeDur, _fadeT;
        bool _completed;
        bool _paused;
        Hao2DGpuAsset _lastAsset;       // 检测产物变化 / 进入播放模式后的重新绑定

        // ---- Renderer 模式的状态（批量模式完全不使用）----
        MeshFilter _meshFilter;
        MeshRenderer _meshRenderer;
        MaterialPropertyBlock _mpb;
        Material[] _subMeshMats;        // submesh → 材质（由产物里的材质槽表展开，只建一次）
        string _checkedSortLayer;       // 排序层名有效性缓存（SortingLayer.layers 每次访问都要 native 拷贝）
        bool _sortLayerValid;

        static readonly int AnimAId = Shader.PropertyToID("_AnimA");
        static readonly int AnimBId = Shader.PropertyToID("_AnimB");
        static readonly int TintId = Shader.PropertyToID("_Tint");
        static readonly int ParamsId = Shader.PropertyToID("_Params");

        /// <summary>当前动画名；无则空串。</summary>
        public string currentAnimation
        {
            get { return asset != null && _cur >= 0 && asset.animations != null && _cur < asset.animations.Length ? asset.animations[_cur].name : ""; }
        }

        /// <summary>当前动画时长（秒）。</summary>
        public float duration
        {
            get { return asset != null && _cur >= 0 && asset.animations != null && _cur < asset.animations.Length ? asset.animations[_cur].duration : 0f; }
        }

        public bool isPlaying { get { return _cur >= 0; } }
        public bool isCompleted { get { return _completed; } }

        /// <summary>暂停：时间线不推进（姿势保持不动）。</summary>
        public bool paused
        {
            get { return _paused; }
            set { _paused = value; }
        }

        /// <summary>当前播放时间（秒）。赋值即跳转（不补触发被跳过的事件）。</summary>
        public float time
        {
            get { return _time; }
            set { Seek(value); }
        }

        /// <summary>播放进度 0..1。赋值即跳转。</summary>
        public float normalizedTime
        {
            get { float d = duration; return d > 0f ? Mathf.Clamp01(_time / d) : 0f; }
            set { float d = duration; if (d > 0f) Seek(value * d); }
        }

        /// <summary>
        /// 当前动画名（Inspector 下拉 / 脚本赋值都立即切换；空串 = 停止）。
        /// </summary>
        public new string animation
        {
            get { return m_Animation; }
            set
            {
                if (m_Animation == value) return;
                m_Animation = value;
                if (string.IsNullOrEmpty(value)) Stop();
                else Play(value, loop);
            }
        }

        /// <summary>实际生效的 unitScale（&lt;= 0 时按 1 处理）。</summary>
        public float EffectiveUnitScale() { return unitScale > 0f ? unitScale : 1f; }

        // SortingLayer 的「显示顺序值」缓存在组件上（避免每个实例每帧都做 native 查询）
        int _sortLayerValue = int.MinValue;
        string _lastSortLayerName;

        internal int SortingLayerValue
        {
            get
            {
                if (_lastSortLayerName != sortingLayerName)
                {
                    _lastSortLayerName = sortingLayerName;
                    _sortLayerValue = string.IsNullOrEmpty(sortingLayerName)
                        ? 0
                        : SortingLayer.GetLayerValueFromName(sortingLayerName);
                }
                return _sortLayerValue;
            }
        }

        // ============================== 播放控制 ==============================

        public void Play(string name, bool loopAnim = true)
        {
            int idx = AssetFind(name);
            if (idx < 0) { Debug.LogWarning("[Hao2D] GPU 资源里没有动画：" + name, this); return; }
            m_Animation = name;
            _cur = idx; _prev = -1;
            _time = 0f; _lastTime = 0f;
            _fadeDur = 0f; _fadeT = 0f;
            loop = loopAnim; _completed = false; _paused = false;
        }

        public void CrossFade(string name, float fadeDuration)
        {
            int idx = AssetFind(name);
            if (idx < 0) { Debug.LogWarning("[Hao2D] GPU 资源里没有动画：" + name, this); return; }
            if (_cur < 0 || fadeDuration <= 0f) { Play(name, loop); return; }

            m_Animation = name;
            _prev = _cur;                 // 旧动画淡出
            _cur = idx;
            _time = 0f; _lastTime = 0f;
            _fadeDur = fadeDuration; _fadeT = 0f;
            _completed = false; _paused = false;
        }

        public void Stop()
        {
            _cur = -1; _prev = -1; _fadeDur = 0f; _fadeT = 0f;
            _completed = false; _paused = false;
            m_Animation = "";
        }

        /// <summary>跳转到指定时间（秒）。</summary>
        public void Seek(float seconds)
        {
            if (_cur < 0) return;
            float d = duration > 0f ? duration : 1f;
            _time = loop ? Mathf.Repeat(seconds, d) : Mathf.Clamp(seconds, 0f, d);
            _lastTime = _time;            // 视为已在此处：不补触发被跳过的事件
            _completed = !loop && _time >= d;
        }

        /// <summary>
        /// 定格到某个动画的指定进度并暂停。
        /// 空动画名 = 当前动画；都没有则退化为 Stop。
        /// </summary>
        public void SetToPose(string animName, float normalized)
        {
            if (string.IsNullOrEmpty(animName)) animName = m_Animation;
            if (string.IsNullOrEmpty(animName)) { Stop(); return; }
            Play(animName, loop);
            normalizedTime = Mathf.Clamp01(normalized);
            _paused = true;
        }

        public void SetToPose(float normalized) { SetToPose(null, normalized); }

        /// <summary>
        /// GPU 路径没有独立的 setup pose 数据（位置只存在于烘焙的动画帧里），
        /// 因此这里等价于 <see cref="Stop"/>（停止并隐藏）。需要初始姿势请 Play 某个动画后 Seek(0)。
        /// </summary>
        public void SetToSetupPose() { Stop(); }

        // ============================== 骨骼查询（按需解算） ==============================

        // 这条路径运行期不做骨骼运算（只维护播放状态），所以查询时**按需**用烘焙产物的 source 现场解算一帧。
        // 懒创建：没调用过 TryGetBone 就一直是 null，平时零开销。
        Skeleton _querySkel;
        AnimationPlayer _queryPlayer;

        /// <summary>按名字找骨骼下标；找不到（或产物没有 source）返回 -1。</summary>
        public int FindBoneIndex(string boneName)
        {
            var bones = asset != null && asset.source != null ? asset.source.bones : null;
            if (bones == null || string.IsNullOrEmpty(boneName)) return -1;
            for (int i = 0; i < bones.Length; ++i)
                if (bones[i].name == boneName) return i;
            return -1;
        }

        /// <summary>
        /// 读某根骨骼**相对本角色**的变换（位置 / 旋转 / 缩放）；下标越界或产物没有
        /// <see cref="Hao2DGpuAsset.source"/> 时返回 false。位置与缩放已乘 <see cref="unitScale"/>。
        ///
        /// 这条路径**运行期不做骨骼运算**，这里是按需用 source 现场解算：
        /// 姿态 = **当前主动画 + 当前播放时间**（停止时是 setup pose）。两点注意：
        /// ① crossfade 过渡期内不做双动画混合，与画面会有约一个淡入时长的偏差；
        /// ② 每次调用都要跑一遍采样 + FK，别对大量实例做每帧高频查询 —— 那等于放弃了这条路径的性能优势
        /// （只想要挂点，建议用 <see cref="Hao2DRenderer"/> / <see cref="BoneProxy"/> 那种由渲染组件驱动的方案）。
        /// </summary>
        public bool TryGetBone(int boneIndex, out BoneLocalTransform t)
        {
            t = default;
            var src = asset != null ? asset.source : null;
            if (src == null || src.bones == null || boneIndex < 0 || boneIndex >= src.bones.Length) return false;
            EnsureQuerySkeleton();
            if (_querySkel == null) return false;

            // 把查询骨架对齐到 GPU 的播放状态（Seek 会立即重采样并算好 FK）
            string anim = currentAnimation;
            if (_cur >= 0 && !string.IsNullOrEmpty(anim))
            {
                if (_queryPlayer.CurrentAnimation != anim) _queryPlayer.Play(anim, loop);
                if (_queryPlayer.IsPlaying) _queryPlayer.Seek(_time);
            }
            else if (_queryPlayer.IsPlaying)
            {
                _queryPlayer.Stop();
                _querySkel.SetToSetupPose();
                _querySkel.UpdateFK();      // SetToSetupPose 只改 pose 缓冲，世界矩阵要自己重算
            }

            if (!_querySkel.TryGetBone(boneIndex, out t)) return false;
            float s = EffectiveUnitScale();
            if (!Mathf.Approximately(s, 1f)) { t.position *= s; t.scale *= s; }
            return true;
        }

        /// <summary>按名字版：<see cref="FindBoneIndex"/> + <see cref="TryGetBone(int, out BoneLocalTransform)"/>。</summary>
        public bool TryGetBone(string boneName, out BoneLocalTransform t)
        {
            return TryGetBone(FindBoneIndex(boneName), out t);
        }

        void EnsureQuerySkeleton()
        {
            var src = asset != null ? asset.source : null;
            if (src == null) return;
            if (_querySkel != null && _querySkel.asset == src) return;
            _querySkel = new Skeleton();
            _querySkel.Init(src);           // Init 内部会算好 setup pose 的世界矩阵
            _queryPlayer = new AnimationPlayer();
            _queryPlayer.Init(_querySkel);
        }

        int AssetFind(string name)
        {
            if (asset == null || string.IsNullOrEmpty(name)) return -1;
            return asset.FindAnimation(name);
        }

        // ============================== 生命周期 ==============================

        void OnEnable()
        {
            Hao2DGpuBatch.Register(this);
            ApplyFlip();
            _lastAsset = null;             // 强制重新绑定：重新启用 / 进播放模式后按 m_Animation 恢复播放
            EnsureAsset();
        }

        void OnDisable()
        {
            Hao2DGpuBatch.Unregister(this);
            DisableRenderer();
        }

        void OnValidate()
        {
            if (!Application.isPlaying && asset != null && !string.IsNullOrEmpty(m_Animation) && _cur < 0)
                Play(m_Animation, loop);      // 编辑期改下拉立即看到结果
        }

        void Update()
        {
            EnsureAsset();
            ApplyFlip();
            float dt = Application.isPlaying ? Time.deltaTime : Mathf.Min(Time.deltaTime, 1f / 30f);
            Advance(dt * timeScale);
            UpdatePresentation();
        }

        /// <summary>
        /// 产物变化（含「进入播放模式后对象被重建」这一次）时重建绑定：播放状态里存的是动画下标，
        /// 换了产物必须复位，并按 <c>m_Animation</c> 恢复播放。
        ///
        /// 少了这一步就会出现「编辑器里能看到，一按运行就没图像」：进播放模式时组件被重建，
        /// <c>_cur</c> 是私有字段（不参与序列化）会回到 -1，而 <see cref="Advance"/> 与
        /// <see cref="Collect"/> 都以 <c>_cur &lt; 0</c> 为「停止」直接返回，于是不提交任何实例。
        /// </summary>
        void EnsureAsset()
        {
            if (_lastAsset == asset) return;
            _lastAsset = asset;
            _cur = -1; _prev = -1;
            _fadeDur = 0f; _fadeT = 0f;
            _completed = false; _paused = false;
            _time = 0f; _lastTime = 0f;
            _subMeshMats = null;            // 产物变了：子网格材质映射要重建
            _checkedSortLayer = null;
            if (asset != null && !string.IsNullOrEmpty(m_Animation)) Play(m_Animation, loop);
        }

        /// <summary>翻转通过 Transform 的缩放符号实现，与 Hao2DRenderer 一致。</summary>
        void ApplyFlip()
        {
            Vector3 s = transform.localScale;
            float x = flipX ? -Mathf.Abs(s.x) : Mathf.Abs(s.x);
            float y = flipY ? -Mathf.Abs(s.y) : Mathf.Abs(s.y);
            if (s.x != x || s.y != y) { s.x = x; s.y = y; transform.localScale = s; }
        }

        /// <summary>推进时间线、维护 crossfade 权重并触发事件。</summary>
        void Advance(float dt)
        {
            if (_cur < 0 || asset == null || asset.animations == null || _cur >= asset.animations.Length) return;
            if (_paused) dt = 0f;
            if (dt == 0f && _fadeDur <= 0f) { _lastTime = _time; return; }

            var info = asset.animations[_cur];
            float d = info.duration > 0f ? info.duration : 1f;
            float before = _time;

            _time += dt;
            bool reachedEnd = false;
            if (_time > d)
            {
                if (loop) _time = Mathf.Repeat(_time, d);
                else { _time = d; reachedEnd = true; }
            }
            else if (!loop && _time >= d && before < d) reachedEnd = true;

            if (_prev >= 0)
            {
                _fadeT += dt;
                if (_fadeT >= _fadeDur) { _prev = -1; _fadeT = 0f; _fadeDur = 0f; }
            }

            FireEvents(info, _lastTime, _time);
            _lastTime = _time;

            if (reachedEnd && !_completed)
            {
                _completed = true;
                if (OnComplete != null) OnComplete(info.name);
            }
        }

        /// <summary>与 AnimationPlayer.FireEvents 同语义；只触发当前（非淡出）动画的事件。</summary>
        void FireEvents(GpuAnimInfo info, float last, float cur)
        {
            var evts = info.events;
            if (evts == null || evts.Length == 0) return;
            bool looped = cur < last;
            for (int i = 0; i < evts.Length; ++i)
            {
                float t = evts[i].time;
                bool fire = (!looped && last < t && t <= cur) || (looped && (t > last || t <= cur));
                if (!fire) continue;
                if (OnEvent != null) OnEvent(evts[i].name);
                if (OnEventData != null) OnEventData(evts[i]);
            }
        }

        // ============================== 逐实例参数 ==============================

        /// <summary>
        /// 本帧的逐实例参数（Renderer 与 InstancedBatch 两条路径共用）。
        /// animA = 当前动画 (起始帧, 帧数, 相位, 1)；animB = 淡出中的旧动画 (…, 权重 1→0)。
        /// </summary>
        void ComputeParams(out Vector4 animA, out Vector4 animB, out Vector4 tint, out Vector4 prm)
        {
            var infos = asset.animations;
            var infoA = infos[_cur];
            animA = new Vector4(infoA.startFrame, infoA.frameCount, PhaseOf(infoA, _time), 1f);

            // 判据只能用「是否有淡出」而不是「相位是否 > 0」——旧动画相位恰好为 0 时也要混合。
            animB = Vector4.zero;
            if (_prev >= 0 && _prev < infos.Length && _fadeDur > 0f)
            {
                var infoB = infos[_prev];
                float weightB = 1f - Mathf.Clamp01(_fadeT / _fadeDur);   // 淡出动画的权重 1 → 0
                animB = new Vector4(infoB.startFrame, infoB.frameCount, PhaseOf(infoB, _time), weightB);
            }

            tint = new Vector4(color.r, color.g, color.b, color.a);
            prm = new Vector4(EffectiveUnitScale(), interpolate ? 1f : 0f, 0f, 0f);
        }

        /// <summary>当前是否处于该绘制的状态（两条渲染路径共用）。</summary>
        bool CanDraw()
        {
            return asset != null && asset.IsValid && _cur >= 0
                && asset.animations != null && _cur < asset.animations.Length;
        }

        /// <summary>
        /// 把本实例的「矩阵 + 逐实例参数」登记到批次里（由 Hao2DGpuBatch 在渲染前调用）。
        /// 只有 InstancedBatch 模式会走到这里；每帧零分配。
        /// </summary>
        internal void Collect(Camera cam, Hao2DGpuBatch.Collector collector)
        {
            if (renderMode != GpuRenderMode.InstancedBatch) return;   // Renderer 模式由 MeshRenderer 自己渲染
            if (!CanDraw()) return;
            if (targetCamera != null && targetCamera != cam) return;

            ComputeParams(out var animA, out var animB, out var tint, out var prm);
            collector.Add(this, transform.localToWorldMatrix, animA, animB, tint, prm, gameObject.layer);
        }

        // ============================== Renderer 模式 ==============================

        /// <summary>按当前模式把这一帧的呈现提交出去。</summary>
        void UpdatePresentation()
        {
            if (renderMode == GpuRenderMode.Renderer) UpdateRenderer();
            else DisableRenderer();
        }

        /// <summary>
        /// Renderer 模式：模板 Mesh + 按子网格展开的材质 + MaterialPropertyBlock 里的逐实例参数。
        /// 实例因此就是一个普通 MeshRenderer —— 排序层 / order / 距离排序、视锥剔除、与 Sprite 等
        /// 其它透明物体穿插、以及同 mesh+材质的自动 GPU Instancing 全部由 Unity 负责。
        /// </summary>
        void UpdateRenderer()
        {
            var r = EnsureRenderer();
            if (r == null) return;

            bool ready = CanDraw() && _meshFilter != null;
            if (r.enabled != ready) r.enabled = ready;
            if (!ready) return;

            if (_meshFilter.sharedMesh != asset.templateMesh) _meshFilter.sharedMesh = asset.templateMesh;
            ApplyMaterials(r);
            ApplySorting(r);

            ComputeParams(out var animA, out var animB, out var tint, out var prm);
            if (_mpb == null) _mpb = new MaterialPropertyBlock();
            _mpb.SetVector(AnimAId, animA);
            _mpb.SetVector(AnimBId, animB);
            _mpb.SetVector(TintId, tint);
            _mpb.SetVector(ParamsId, prm);
            r.SetPropertyBlock(_mpb);
        }

        /// <summary>取（必要时创建）渲染组件；Renderer 模式才会创建，批量模式不会污染 GameObject。</summary>
        MeshRenderer EnsureRenderer()
        {
            if (_meshRenderer == null) _meshRenderer = GetComponent<MeshRenderer>();
            if (_meshFilter == null) _meshFilter = GetComponent<MeshFilter>();
            if (_meshRenderer == null || _meshFilter == null)
            {
                if (_meshFilter == null) _meshFilter = gameObject.AddComponent<MeshFilter>();
                if (_meshRenderer == null) _meshRenderer = gameObject.AddComponent<MeshRenderer>();
                _meshRenderer.shadowCastingMode = ShadowCastingMode.Off;
                _meshRenderer.receiveShadows = false;
                _meshRenderer.lightProbeUsage = LightProbeUsage.Off;
                _meshRenderer.reflectionProbeUsage = ReflectionProbeUsage.Off;
            }
            return _meshRenderer;
        }

        void DisableRenderer()
        {
            if (_meshRenderer != null && _meshRenderer.enabled) _meshRenderer.enabled = false;
        }

        /// <summary>
        /// MeshRenderer 要求「每个子网格一个材质」，而产物里是按 (图集, blend) 去重的材质槽表，
        /// 这里展开成子网格顺序并只做一次（产物变化时由 EnsureAsset 清空缓存重来）。
        /// </summary>
        void ApplyMaterials(MeshRenderer r)
        {
            if (_subMeshMats != null || asset.subMeshes == null || asset.materials == null) return;

            var subs = asset.subMeshes;
            var slots = asset.materials;
            _subMeshMats = new Material[subs.Length];
            for (int i = 0; i < subs.Length; ++i)
            {
                int mi = subs[i].materialIndex;
                _subMeshMats[i] = (mi >= 0 && mi < slots.Length) ? slots[mi] : null;
            }
            r.sharedMaterials = _subMeshMats;
        }

        void ApplySorting(MeshRenderer r)
        {
            if (r.sortingOrder != sortingOrder) r.sortingOrder = sortingOrder;

            if (_checkedSortLayer != sortingLayerName)
            {
                _checkedSortLayer = sortingLayerName;
                _sortLayerValid = IsSortingLayerValid(sortingLayerName);
            }
            if (_sortLayerValid && r.sortingLayerName != sortingLayerName) r.sortingLayerName = sortingLayerName;
        }

        static bool IsSortingLayerValid(string name)
        {
            if (string.IsNullOrEmpty(name)) return false;
            var layers = SortingLayer.layers;
            for (int i = 0; i < layers.Length; ++i)
                if (layers[i].name == name) return true;
            return false;
        }

        /// <summary>把播放时间换算成 0..1 相位（shader 用它在 [起始帧, 起始帧+帧数-1] 里取行）。</summary>
        static float PhaseOf(GpuAnimInfo info, float t)
        {
            if (info.frameCount <= 1) return 0f;
            float d = info.duration > 1e-6f ? info.duration : 1e-6f;
            float p = t / d;
            return Mathf.Repeat(p, 1f);          // 循环动画；非循环时 Time 已被 clamp 到 duration
        }

        void OnDrawGizmosSelected()
        {
            if (asset == null) return;
            var b = asset.bounds;
            float s = EffectiveUnitScale();
            Gizmos.matrix = transform.localToWorldMatrix;
            Gizmos.color = new Color(0.2f, 0.9f, 0.5f, 0.35f);
            Gizmos.DrawWireCube(new Vector3(b.center.x * s, b.center.y * s, 0f),
                new Vector3(b.size.x * s, b.size.y * s, 0f));
        }
    }

    /// <summary>
    /// GPU 批处理管理器：**仅供 <c>renderMode = InstancedBatch</c> 的实例使用**
    /// （<see cref="GpuRenderMode.Renderer"/> 模式下实例是普通 MeshRenderer，由 Unity 自己渲染，不进批次）。
    /// 每帧把启用中的批次实例按 (资产, 子网格, layer) 分组。
    ///
    /// **排序靠批次内部的实例顺序表达**（① 排序层 ② sortingOrder，数值越大越靠前 ③ 同层同 order 时
    /// 按相机的 Transparency Sort 设置比深度，远的先画）：因为跨多次 <c>DrawMeshInstanced</c> 调用的
    /// 执行顺序由 Unity 自己决定，把排序拆成多个 draw call 是不生效的；而同一批次内的实例顺序可靠。
    /// 因此同一资产的实例尽量并进同一批（一次提交），每组超过 1023 个实例时自动分批。
    ///
    /// 提交时机用 <c>Camera.onPreCull</c>（Built-in 管线）：它在所有 Update/LateUpdate 之后、
    /// 该相机渲染之前触发，是绘制命令生效的正确时机；每个相机各提交一次（layer/剔除按相机）。
    /// 全程复用缓冲，零 GC。
    /// </summary>
    internal static class Hao2DGpuBatch
    {
        /// <summary>单次 DrawMeshInstanced 的实例上限（Unity 默认上限）。</summary>
        const int MaxInstancesPerCall = 1023;

        static readonly List<Hao2DGpu> _active = new List<Hao2DGpu>();
        static readonly Dictionary<BatchKey, BatchGroup> _pool = new Dictionary<BatchKey, BatchGroup>();
        static readonly Dictionary<BatchKey, BatchGroup> _live = new Dictionary<BatchKey, BatchGroup>();
        static readonly List<BatchGroup> _order = new List<BatchGroup>();
        static readonly Collector _collector = new Collector();
        static readonly Comparison<BatchGroup> _comparison = Compare;
        static readonly MaterialPropertyBlock _mpb = new MaterialPropertyBlock();

        static readonly Matrix4x4[] _drawMatrices = new Matrix4x4[MaxInstancesPerCall];
        static readonly Vector4[] _drawA = new Vector4[MaxInstancesPerCall];
        static readonly Vector4[] _drawB = new Vector4[MaxInstancesPerCall];
        static readonly Vector4[] _drawTint = new Vector4[MaxInstancesPerCall];
        static readonly Vector4[] _drawPrm = new Vector4[MaxInstancesPerCall];

        static readonly int AnimAId = Shader.PropertyToID("_AnimA");
        static readonly int AnimBId = Shader.PropertyToID("_AnimB");
        static readonly int TintId = Shader.PropertyToID("_Tint");
        static readonly int ParamsId = Shader.PropertyToID("_Params");

        static int _seqCounter;
        static bool _installed;

        // 第 3 级排序（同层同 order 内）的参数：与 Unity 的 Transparency Sort 设置保持一致
        static Vector3 _camPos;                       // 相机位置
        static Vector3 _sortAxis = Vector3.forward;   // Orthographic / CustomAxis 时的排序轴
        static bool _sortByDistance = true;           // true = Perspective（按到相机距离）

        static Hao2DGpuBatch() { Install(); }

        /// <summary>注册渲染回调（幂等；静态构造 + 组件 OnEnable 双保险）。</summary>
        public static void Install()
        {
            if (_installed) return;
            _installed = true;
            Camera.onPreCull -= OnPreCullAll;
            Camera.onPreCull += OnPreCullAll;
        }

        public static void Register(Hao2DGpu c)
        {
            Install();
            if (!_active.Contains(c)) _active.Add(c);
        }

        public static void Unregister(Hao2DGpu c) { _active.Remove(c); }

        static void OnPreCullAll(Camera cam)
        {
            if (cam == null || _active.Count == 0) return;

            _live.Clear();
            _order.Clear();

            // 半透明物体之间不靠深度测试分层（材质是 ZWrite Off + 透明队列），
            // 因此这里在 CPU 侧按「相机的透明度排序设置」排序，让 position.z 参与前后关系。
            PrepareSort(cam);

            for (int i = _active.Count - 1; i >= 0; --i)
            {
                var c = _active[i];
                if (c == null) { _active.RemoveAt(i); continue; }   // 被销毁的实例顺手清理
                if (!c.isActiveAndEnabled) continue;
                c.Collect(cam, _collector);
            }

            if (_order.Count == 0) return;

            // 先排批次内部（远 → 近），再排批次之间
            for (int i = 0; i < _order.Count; ++i) _order[i].Finish();
            _order.Sort(_comparison);

            for (int i = 0; i < _order.Count; ++i) Draw(_order[i], cam);
        }

        /// <summary>
        /// 解析本相机的透明排序设置（与 Unity 的 <c>Camera.transparencySortMode</c> /
        /// <c>transparencySortAxis</c> 规则一致，<c>Default</c> 时回落到 <c>GraphicsSettings</c>，
        /// 仍为 Default 就按相机是否正交自动决定）：
        ///  - Perspective → 按「到相机位置的距离」排序；
        ///  - Orthographic / CustomAxis → 沿「排序轴」投影排序（2D 常见轴是 (0,0,1)，即 world z）。
        /// 每帧每相机只解析一次，避免逐实例重复判断。
        /// </summary>
        static void PrepareSort(Camera cam)
        {
            _camPos = cam.transform.position;

            var mode = cam.transparencySortMode;
            if (mode == TransparencySortMode.Default) mode = GraphicsSettings.transparencySortMode;
            if (mode == TransparencySortMode.Default) mode = cam.orthographic
                ? TransparencySortMode.Orthographic
                : TransparencySortMode.Perspective;

            _sortByDistance = mode == TransparencySortMode.Perspective;
            if (_sortByDistance) return;

            // 轴：相机显式指定了轴相关的模式就用相机上的，否则用全局（Graphics Settings）
            bool camOwnAxis = cam.transparencySortMode == TransparencySortMode.Orthographic
                           || cam.transparencySortMode == TransparencySortMode.CustomAxis;
            Vector3 axis = camOwnAxis ? cam.transparencySortAxis : GraphicsSettings.transparencySortAxis;
            if (axis == Vector3.zero) axis = Vector3.forward;   // 零轴会让所有实例同深度，兜底
            _sortAxis = axis;
        }

        /// <summary>第 3 级排序用的深度（越小 = 越近）；提交时按它降序，远的先画。</summary>
        static float SortDepth(Vector3 pos)
        {
            return _sortByDistance ? Vector3.Distance(pos, _camPos) : Vector3.Dot(_sortAxis, pos);
        }

        /// <summary>
        /// 批次之间（不同资产 / 子网格 / layer）的先后。**注意：多次 DrawMeshInstanced 的实际执行顺序
        /// 由 Unity 决定，我们不能完全掌控**，所以这里只是"尽力而为"：取批次内最小的 排序层 / sortingOrder
        /// 作为代表键，尽量让跨批次的相对层级正确。
        /// 同一资产内部的前后关系由 <see cref="BatchGroup.CompareInst"/> 的实例顺序精确保证。
        /// </summary>
        static int Compare(BatchGroup x, BatchGroup y)
        {
            int c = x.minSortingLayerValue.CompareTo(y.minSortingLayerValue);
            if (c != 0) return c;
            c = x.minSortingOrder.CompareTo(y.minSortingOrder);
            if (c != 0) return c;
            c = y.avgDepth.CompareTo(x.avgDepth);   // 深度降序：远的批次先画
            if (c != 0) return c;
            return x.seq.CompareTo(y.seq);          // 稳定：同一键内按提交顺序
        }

        static void Draw(BatchGroup g, Camera cam)
        {
            int total = g.items.Count;
            if (g.mesh == null || g.material == null || total == 0) return;

            for (int start = 0; start < total; start += MaxInstancesPerCall)
            {
                int n = Mathf.Min(MaxInstancesPerCall, total - start);
                for (int i = 0; i < n; ++i)
                {
                    var it = g.items[start + i];
                    _drawMatrices[i] = it.matrix;
                    _drawA[i] = it.animA;
                    _drawB[i] = it.animB;
                    _drawTint[i] = it.tint;
                    _drawPrm[i] = it.prm;
                }

                _mpb.Clear();
                _mpb.SetVectorArray(AnimAId, _drawA);
                _mpb.SetVectorArray(AnimBId, _drawB);
                _mpb.SetVectorArray(TintId, _drawTint);
                _mpb.SetVectorArray(ParamsId, _drawPrm);

                Graphics.DrawMeshInstanced(g.mesh, g.subMesh, g.material, _drawMatrices, n, _mpb,
                    ShadowCastingMode.Off, false, g.layer, cam);
            }
        }

        /// <summary>
        /// 批次键：键相同的实例合并进一次 <c>DrawMeshInstanced</c>。
        ///
        /// 键里**故意不含**排序层 / sortingOrder —— 因为跨多次 DrawMeshInstanced 调用的执行顺序
        /// 并不由我们决定（透明队列里 Unity 会自行按材质与距离重排动态绘制），
        /// 把排序拆到不同 draw call 上是不生效的。排序必须靠「同一次提交内部的实例顺序」表达，
        /// 所以同一资产 + 子网格 + layer 的实例全部合并成一批，再在批内按排序键排列（见 CompareInst）。
        /// layer 必须留在键里：DrawMeshInstanced 的 layer 参数一次只能给一个值。
        /// </summary>
        struct BatchKey : IEquatable<BatchKey>
        {
            // assetId 用完整标识比较（EntityId.GetHashCode 只取部分位，折叠成 int 会把不同资产错并成一批）
            public Hao2DAssetId assetId;
            public int subMesh;
            public int layer;

            public BatchKey(Hao2DAssetId assetId, int subMesh, int layer)
            {
                this.assetId = assetId;
                this.subMesh = subMesh;
                this.layer = layer;
            }

            public bool Equals(BatchKey o)
            {
                return assetId.Equals(o.assetId) && subMesh == o.subMesh && layer == o.layer;
            }

            public override bool Equals(object o) { return o is BatchKey k && Equals(k); }

            public override int GetHashCode()
            {
                unchecked
                {
                    int h = assetId.GetHashCode();
                    h = (h * 397) ^ subMesh;
                    h = (h * 397) ^ layer;
                    return h;
                }
            }
        }

        /// <summary>单个实例：绘制所需的全部数据 + 排序键（顺序 = 提交顺序 = 覆盖顺序）。</summary>
        struct Inst
        {
            public Matrix4x4 matrix;
            public Vector4 animA, animB, tint, prm;
            public int sortingLayerValue;   // ① 排序层（小 → 先画）
            public int sortingOrder;        // ② sortingOrder（小 → 先画，即数值越大越靠前）
            public float depth;             // ③ 同层同 order 时的深度（大 = 远 = 先画）
            public int seq;                 // 加入顺序：完全同键时保持稳定，避免抖动
        }

        /// <summary>一个绘制批次：(资产, 子网格, layer) 相同的一批实例；批内顺序即绘制顺序。</summary>
        sealed class BatchGroup
        {
            public Mesh mesh;
            public int subMesh;
            public Material material;
            public int layer;
            public int seq;
            public int minSortingLayerValue;    // 批次代表排序键（批次之间比较用）
            public int minSortingOrder;
            public float avgDepth;

            public readonly List<Inst> items = new List<Inst>();
            float _depthSum;

            static readonly Comparison<Inst> _instComparison = CompareInst;

            /// <summary>复用时只重置容量与键，不重新分配列表。</summary>
            public void Reset(Mesh m, int sm, Material mat, int layerId, int sequence)
            {
                mesh = m;
                subMesh = sm;
                material = mat;
                layer = layerId;
                seq = sequence;
                minSortingLayerValue = 0;
                minSortingOrder = 0;
                avgDepth = 0f;
                _depthSum = 0f;
                items.Clear();
            }

            public void Add(Matrix4x4 m, Vector4 a, Vector4 b, Vector4 t, Vector4 p,
                int sortingLayerValue, int sortingOrder, float depth)
            {
                items.Add(new Inst
                {
                    matrix = m,
                    animA = a,
                    animB = b,
                    tint = t,
                    prm = p,
                    sortingLayerValue = sortingLayerValue,
                    sortingOrder = sortingOrder,
                    depth = depth,
                    seq = items.Count,
                });
                _depthSum += depth;
            }

            /// <summary>
            /// 收集结束后调用：算出批次代表键（供批次之间排序），并把批内实例按排序键排好
            /// —— 这个顺序就是提交顺序，直接决定谁盖住谁。已经有序时用一次 O(n) 扫描跳过排序。
            /// </summary>
            public void Finish()
            {
                if (items.Count == 0) { avgDepth = 0f; return; }
                avgDepth = _depthSum / items.Count;

                int minLayer = int.MaxValue, minOrder = int.MaxValue;
                for (int i = 0; i < items.Count; ++i)
                {
                    if (items[i].sortingLayerValue < minLayer) minLayer = items[i].sortingLayerValue;
                    if (items[i].sortingOrder < minOrder) minOrder = items[i].sortingOrder;
                }
                minSortingLayerValue = minLayer == int.MaxValue ? 0 : minLayer;
                minSortingOrder = minOrder == int.MaxValue ? 0 : minOrder;

                if (!IsSorted()) items.Sort(_instComparison);
            }

            bool IsSorted()
            {
                for (int i = 1; i < items.Count; ++i)
                    if (CompareInst(items[i - 1], items[i]) > 0) return false;
                return true;
            }

            /// <summary>
            /// 排序键（顺序 = 绘制顺序 = 覆盖顺序）：
            /// ① Sorting Layer（小 → 先画）② sortingOrder（小 → 先画，即数值越大越靠前）
            /// ③ 同层同 order 时按深度：远的先画 ④ 完全同键时按加入顺序保持稳定。
            /// </summary>
            static int CompareInst(Inst x, Inst y)
            {
                int c = x.sortingLayerValue.CompareTo(y.sortingLayerValue);
                if (c != 0) return c;
                c = x.sortingOrder.CompareTo(y.sortingOrder);
                if (c != 0) return c;
                c = y.depth.CompareTo(x.depth);
                return c != 0 ? c : x.seq.CompareTo(y.seq);
            }
        }

        /// <summary>收集器：把实例登记进 (资产, 子网格, layer) 对应的批次（由组件回调）。</summary>
        internal sealed class Collector
        {
            public void Add(Hao2DGpu comp, Matrix4x4 matrix, Vector4 animA, Vector4 animB,
                Vector4 tint, Vector4 prm, int layer)
            {
                var a = comp.asset;
                if (a.materials == null || a.subMeshes == null) return;

                int sortValue = comp.SortingLayerValue;
                int sortOrder = comp.sortingOrder;
                Hao2DAssetId assetId = Hao2DCompat.IdOf(a);

                // 第 3 级排序深度：与 Unity 的 Transparency Sort 设置一致（见 PrepareSort）
                float depth = SortDepth(new Vector3(matrix.m03, matrix.m13, matrix.m23));

                for (int i = 0; i < a.subMeshes.Length; ++i)
                {
                    int mi = a.subMeshes[i].materialIndex;
                    Material mat = (mi >= 0 && mi < a.materials.Length) ? a.materials[mi] : null;
                    if (mat == null) continue;

                    var key = new BatchKey(assetId, i, layer);
                    if (!_live.TryGetValue(key, out var g))
                    {
                        if (!_pool.TryGetValue(key, out g))
                        {
                            g = new BatchGroup();
                            _pool[key] = g;
                        }
                        g.Reset(a.templateMesh, i, mat, layer, ++_seqCounter);
                        _live[key] = g;
                        _order.Add(g);
                    }
                    g.Add(matrix, animA, animB, tint, prm, sortValue, sortOrder, depth);
                }
            }
        }
    }
}
