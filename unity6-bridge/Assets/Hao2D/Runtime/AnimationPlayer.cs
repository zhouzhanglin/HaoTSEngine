using System;
using Unity.Mathematics;
using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// 动画播放器：Play/Stop/循环、CrossFade 双 pose 线性插值、关键帧事件回调。
    /// 用动画索引（int）表示当前/上一个动画，不依赖 AnimData 的引用语义，struct/class 均可。
    /// 时间线采样二分查找；CrossFade 采样两份绝对 pose 再 lerp。零 GC（缓冲预分配）。
    /// </summary>
    public sealed class AnimationPlayer
    {
        Skeleton _skel;
        int _curIdx = -1;          // 当前动画在 asset.animations 中的下标，-1 表示无
        int _prevIdx = -1;         // crossfade 的上一个动画
        float _time;
        /// <summary>不随循环回卷的绝对时间（秒）：嵌套子骨架的循环相位用它，父动画 loop 时子骨架继续走。</summary>
        float _elapsed;
        bool _loop;
        float _lastTime;

        // ---- 物理约束（.hao2d v10）----
        readonly PhysicsSolver _physics = new PhysicsSolver();
        /// <summary>长度 = 物理约束数 × 7 的轨道覆盖值（NaN = 用静态值）。</summary>
        float[] _physicsOverrides;
        /// <summary>全局物理轨道值（7 条，NaN = 没有全局轨道）。</summary>
        float[] _physicsGlobal;
        float _physicsLastTime;
        bool _replaying;
        /// <summary>下一次 ApplyPhysics 前把仿真基准对齐到当前姿态（重播 / 切动画用，避免位置突变变成冲量）</summary>
        bool _reseedPhysics;

        /// <summary>每个插槽当前生效的「子骨架」控制状态（无关键帧时 hasKey = false，由渲染层用附件 setup 值兜底）。</summary>
        SubArmatureState[] _subStates;

        bool _fading;
        float _fadeDur;
        float _fadeElapsed;

        // scratch pose buffers：只有 CrossFade 才用得到，改成首次淡入淡出时才分配
        // （不用淡入淡出的实例不再白白常驻两份完整 pose）
        float2[] _pA, _pB; float[] _rA, _rB; float2[] _sA, _sB; float2[] _shA, _shB;
        Color[] _cA, _cB; int[] _dA, _dB; bool[] _vA, _vB; int[] _oA, _oB;
        float[][] _deformBuf;      // 每插槽 FFD 插值缓冲
        int[][] _deformNeedTable;  // [动画下标][FFD 轨道] = 需要的 float 数（-1 未计算）；内容跨实例共享
        bool _deformApplied;       // 上一帧是否写过 deformOffsets（避免每帧无谓清空）

        // FFD「需要的 float 数」只与 asset 的轨道数据有关（与实例无关）→ 全工程共享一份，
        // 用 ConditionalWeakTable 挂在 asset 上，asset 被回收时自动释放，无需引用计数。
        static readonly System.Runtime.CompilerServices.ConditionalWeakTable<Hao2DAsset, int[][]> _deformNeedCache
            = new System.Runtime.CompilerServices.ConditionalWeakTable<Hao2DAsset, int[][]>();
        static readonly System.Runtime.CompilerServices.ConditionalWeakTable<Hao2DAsset, int[][]>.CreateValueCallback _createDeformNeedTable
            = CreateDeformNeedTable;

        static int[][] CreateDeformNeedTable(Hao2DAsset a)
        {
            return new int[a.animations != null ? a.animations.Length : 0][];
        }

        /// <summary>帧事件（最常用，参数为事件名）。</summary>
        public event Action<string> OnEvent;
        /// <summary>帧事件完整数据（含 string/int/float 参数，来自 AnimData.EventKeyframe）。</summary>
        public event Action<EventKeyframe> OnEventData;
        /// <summary>非循环动画播放完毕（参数为动画名，每个动画只触发一次）。</summary>
        public event Action<string> OnComplete;

        public bool IsPlaying => _curIdx >= 0;

        /// <summary>非循环动画是否已播到末尾（Play/CrossFade/Seek 会重置）。</summary>
        public bool IsCompleted { get; private set; }

        /// <summary>当前动画名；无动画时为 null。</summary>
        public string CurrentAnimation
        {
            get
            {
                if (_curIdx < 0 || _skel == null || _skel.asset.animations == null) return null;
                return _skel.asset.animations[_curIdx].name;
            }
        }

        /// <summary>当前动画时长（秒）；无动画时为 0。</summary>
        public float Duration { get { return _curIdx >= 0 ? DurOf(_skel.asset.animations[_curIdx]) : 0f; } }

        /// <summary>当前播放时间（秒）。赋值即跳转并立即重采样（不补触发被跳过的事件）。</summary>
        public float Time { get { return _time; } set { Seek(value); } }

        /// <summary>绝对播放时间（秒，不回卷）：循环时持续累加，Seek 时跟到目标时间。</summary>
        public float Elapsed { get { return _elapsed; } }

        /// <summary>只把绝对时钟挪到指定值（不动姿态）：洋葱皮等临时 seek 后恢复用。</summary>
        public void RestoreElapsed(float seconds) { _elapsed = seconds; }

        /// <summary>是否循环（运行期可改，嵌套子骨架按 playTimes 设置）。</summary>
        public bool Loop { get { return _loop; } set { _loop = value; } }

        /// <summary>播放进度 0..1。赋值即跳转（循环动画按取模处理）。</summary>
        public float NormalizedTime
        {
            get { float d = Duration; return d > 0f ? Mathf.Clamp01(_time / d) : 0f; }
            set { float d = Duration; if (d > 0f) Seek(value * d); }
        }

        static float DurOf(AnimData a) { return a != null && a.duration > 0f ? a.duration : 1f; }

        /// <summary>跳转到指定时间（秒）并立即重采样；会自动结束正在进行的 CrossFade 混合。</summary>
        public void Seek(float seconds)
        {
            if (_curIdx < 0 || _skel == null) return;
            float d = Duration;
            float target = _loop ? Mathf.Repeat(seconds, d) : Mathf.Clamp(seconds, 0f, d);
            bool physics = _skel.asset != null && _skel.asset.runtimePhysics && HasPhysics();

            /*
             * 小步前进 / 循环回卷：**不清物理状态**，直接从上次时间推进到目标。
             *
             * 宿主常见的循环写法是「播到末尾再 Seek(0)」，或者每帧按进度写 normalizedTime。
             * 这两种都是「时间连续地往前走」，如果每次都 ResetPhysics + 从 0 重放，
             * 头发 / 裙摆就会在循环点被拉回去一次 —— 看起来正是「重置感」。
             * 只有真正的时间跳变（后退、大跨度、换动画）才需要清状态重放。
             */
            if (physics && _physicsLastTime > 0f && !_fading)
            {
                float from = _physicsLastTime;
                float advance = target - from;
                bool sameCycle = advance >= -1e-4f && advance <= 0.5f;
                bool wrapCycle = _loop && from > d - 0.25f && target < 0.25f;
                float total = wrapCycle ? (d - from) + target : advance;
                if ((sameCycle || wrapCycle) && total >= 0f && total <= 0.5f)
                {
                    AdvancePhysics(total, seconds, target);
                    return;
                }
            }

            // 绝对时钟跟手：拖进度时子骨架按目标时间确定性定位
            _elapsed = seconds;
            _time = target;
            _lastTime = _time;                 // 视为“已在此处”，不补触发被跳过的事件
            _fading = false; _prevIdx = -1;
            IsCompleted = !_loop && _time >= d;
            ResetPhysics();
            if (physics)
            {
                // 真正的时间跳变：从动画起点按固定步长重放，保证同一时间点的结果可复现
                ReplayPhysics(seconds);
                return;
            }
            Step(0f);
        }

        /// <summary>时间连续前进（含循环回卷）时的物理推进：不清状态，只补算这一段。</summary>
        void AdvancePhysics(float total, float seconds, float target)
        {
            _fading = false;
            _prevIdx = -1;
            _replaying = true;
            float t = 0f;
            while (t < total - 1e-6f)
            {
                float dt = Mathf.Min(1f / 60f, total - t);
                Step(dt);                      // Step 自己处理 _time 回卷与循环
                t += dt;
            }
            _replaying = false;
            _time = target;
            _lastTime = target;
            _elapsed = seconds;
            IsCompleted = !_loop && target >= Duration;
        }

        bool HasPhysics()
        {
            var data = _skel.asset.physics;
            return data != null && data.Length > 0;
        }

        /// <summary>
        /// 固定步长重放：从 0 秒推进到目标时间（含循环的跨圈推进）。
        /// 重放期间不派发事件 / 完成回调，结束后把时间轴定位到目标。
        /// </summary>
        void ReplayPhysics(float target)
        {
            const float step = 1f / 60f;
            float dur = Duration;
            _time = 0f;
            _elapsed = 0f;
            _lastTime = 0f;
            _fading = false; _prevIdx = -1;
            _replaying = true;
            Step(0f);
            float limit = _loop ? Mathf.Max(0f, target) : Mathf.Min(Mathf.Max(0f, target), dur);
            float t = 0f;
            while (t < limit - 1e-6f)
            {
                float dt = Mathf.Min(step, limit - t);
                Step(dt);
                t += dt;
            }
            _replaying = false;
            _time = _loop ? Mathf.Repeat(target, dur) : Mathf.Min(Mathf.Max(0f, target), dur);
            _lastTime = _time;
            _elapsed = target;
            IsCompleted = !_loop && _time >= dur;
        }

        /// <summary>恢复为 setup pose（Stop 后想回到初始姿势时用）。</summary>
        public void SetToSetupPose()
        {
            if (_skel == null) return;
            _skel.SetToSetupPose();
        }

        public void Init(Skeleton skel)
        {
            _skel = skel;
            int sn = skel.asset.slots != null ? skel.asset.slots.Length : 0;
            _deformBuf = new float[sn][];
            // 淡入淡出缓冲延迟到首次 CrossFade 再分配（先释放上一份）
            _pA = _pB = null; _rA = _rB = null; _sA = _sB = null;
            _cA = _cB = null; _dA = _dB = null; _vA = _vB = null; _oA = _oB = null;
            _deformNeedTable = skel.asset != null ? _deformNeedCache.GetValue(skel.asset, _createDeformNeedTable) : null;
            _subStates = new SubArmatureState[sn];
            _physics.Init(skel.asset);
            int pn = skel.asset != null && skel.asset.physics != null ? skel.asset.physics.Length : 0;
            _physicsOverrides = new float[pn * 7];
            _physicsGlobal = new float[7];
            ResetPhysics();
            // 播放状态一并复位（避免复用同一个 player 时把 _fading 带到「缓冲已被释放」的状态）
            _curIdx = -1; _prevIdx = -1; _fading = false; _time = 0f; _elapsed = 0f; _lastTime = 0f; IsCompleted = false;
        }

        /// <summary>
        /// 切动画 / 重播时是否清空物理状态（默认 <c>false</c>）。
        ///
        /// 与 Spine 一致：物理是**持续仿真**，重播同一动画、循环回卷、切到别的动画都不该把
        /// 头发 / 裙摆瞬间拉回 setup，否则循环点会看到一次「重置感」的抽搐。
        /// <c>Stop()</c> / <c>Seek()</c>（时间跳变，会从起点重放）/ 换皮肤仍会清状态；
        /// 需要「每次 Play 都从头甩」的旧行为时把这个置 true。
        /// </summary>
        public bool ResetPhysicsOnPlay { get; set; }

        /// <summary>清空全部物理状态（Stop / Seek / 回 setup / 换皮肤时调用）。</summary>
        public void ResetPhysics()
        {
            _physics.Reset();
            _physicsLastTime = 0f;
            if (_physicsOverrides != null)
                for (int i = 0; i < _physicsOverrides.Length; ++i) _physicsOverrides[i] = float.NaN;
            if (_physicsGlobal != null)
                for (int i = 0; i < _physicsGlobal.Length; ++i) _physicsGlobal[i] = float.NaN;
        }

        /// <summary>首次淡入淡出时才分配两份 pose 缓冲。</summary>
        void EnsureFadeBuffers()
        {
            if (_pA != null) return;
            int bn = _skel.asset.bones != null ? _skel.asset.bones.Length : 0;
            int sn = _skel.asset.slots != null ? _skel.asset.slots.Length : 0;
            _pA = new float2[bn]; _pB = new float2[bn];
            _rA = new float[bn]; _rB = new float[bn];
            _sA = new float2[bn]; _sB = new float2[bn];
            _shA = new float2[bn]; _shB = new float2[bn];
            _cA = new Color[sn]; _cB = new Color[sn];
            _dA = new int[sn]; _dB = new int[sn];
            _vA = new bool[sn]; _vB = new bool[sn];
            _oA = new int[sn]; _oB = new int[sn];
        }

        public void Play(string name, bool loop = true)
        {
            int idx = FindAnimIndex(name);
            if (idx < 0) { Debug.LogWarning("[Hao2D] 动画不存在：" + name); return; }
            _curIdx = idx; _loop = loop; _time = 0f; _elapsed = 0f; _lastTime = 0f;
            _fading = false; _prevIdx = -1; IsCompleted = false; Paused = false;
            // 默认**不**清物理状态：与 Spine 一致 —— 头发 / 裙摆的动量要跨动画、跨循环延续，
            // 否则同一动画重播（或非循环动画播完再 Play）会看到「物理被瞬间拉回 setup」的抽搐。
            // 但姿态会瞬间跳到第 0 帧：要把仿真基准（上一帧位置 / 末端方向）重新对齐，
            // 否则那个位置突变会被当成一次巨大运动，甩出一下（看起来同样像重置）。
            if (ResetPhysicsOnPlay) ResetPhysics();
            else _reseedPhysics = true;
            Step(0f);   // 立即应用第 0 帧，无需等下一次 Update
        }

        public void CrossFade(string name, float duration, bool loop = true)
        {
            int idx = FindAnimIndex(name);
            if (idx < 0) { Debug.LogWarning("[Hao2D] 动画不存在：" + name); return; }
            if (_curIdx < 0 || duration <= 0f) { Play(name, loop); return; }
            EnsureFadeBuffers();
            _prevIdx = _curIdx; _curIdx = idx; _loop = loop;
            _fadeDur = duration; _fadeElapsed = 0f; _fading = true;
            _time = 0f; _elapsed = 0f; _lastTime = 0f; IsCompleted = false; Paused = false;
            if (ResetPhysicsOnPlay) ResetPhysics();
            else _reseedPhysics = true;
            Step(0f);   // 立即应用混合起点
        }

        public void Stop()
        {
            _curIdx = -1; _fading = false; _prevIdx = -1; IsCompleted = false; Paused = false;
            _time = 0f; _elapsed = 0f;
            ResetPhysics();
            ClearDeform();
            ClearSubArmatureStates();
        }

        int FindAnimIndex(string name)
        {
            var anims = _skel.asset.animations;
            if (anims == null) return -1;
            for (int i = 0; i < anims.Length; ++i)
                if (anims[i] != null && anims[i].name == name) return i;
            return -1;
        }

        /// <summary>暂停时时间线不推进（姿势保持不动）；Play / CrossFade / Stop 会自动解除暂停。</summary>
        public bool Paused { get; set; }

        public void Update(float dt) { if (Paused) return; Step(dt); }

        /// <summary>推进时间线并重采样；dt=0 表示“原地重采样”（Seek 用，不推进时间）。</summary>
        void Step(float dt)
        {
            if (_skel == null) return;
            if (_curIdx < 0) { ClearSubArmatureStates(); _skel.UpdateFK(); return; }

            var anims = _skel.asset.animations;
            var cur = anims[_curIdx];

            _time += dt;
            _elapsed += dt;
            _fadeElapsed += dt;
            float dur = DurOf(cur);
            bool reachedEnd = false;
            if (_time > dur) { if (_loop) _time = _time % dur; else { _time = dur; reachedEnd = true; } }
            else if (!_loop && _time >= dur && _lastTime < dur) reachedEnd = true;

            if (_fading && _prevIdx >= 0)
            {
                var prev = anims[_prevIdx];
                ResetPose(_pA, _rA, _sA, _shA, _cA, _dA, _vA, _oA); SetupTo(_pA, _rA, _sA, _shA, _cA, _dA, _vA, _oA);
                SampleInto(prev, _lastTime, _pA, _rA, _sA, _shA, _cA, _dA, _vA, _oA);

                ResetPose(_pB, _rB, _sB, _shB, _cB, _dB, _vB, _oB); SetupTo(_pB, _rB, _sB, _shB, _cB, _dB, _vB, _oB);
                SampleInto(cur, _time, _pB, _rB, _sB, _shB, _cB, _dB, _vB, _oB);

                float k = Mathf.Clamp01(_fadeElapsed / _fadeDur);
                _skel.LerpPoseFrom(_pA, _rA, _sA, _shA, _cA, _dA, _vA, _oA, _pB, _rB, _sB, _shB, _cB, _dB, _vB, _oB, k);

                if (k >= 1f) { _fading = false; _prevIdx = -1; }
            }
            else
            {
                SetupTo(_skel.localPos, _skel.localRot, _skel.localScale, _skel.localShear, _skel.slotColors, _skel.slotDisplayIndex, _skel.slotVisible, _skel.drawOrder);
                SampleInto(cur, _time, _skel.localPos, _skel.localRot, _skel.localScale, _skel.localShear, _skel.slotColors, _skel.slotDisplayIndex, _skel.slotVisible, _skel.drawOrder);
            }

            ApplyDeform(cur, _time);
            SampleSubArmature(cur, _time);
            if (!_replaying) FireEvents(cur, _lastTime, _time);
            _lastTime = _time;

            _skel.UpdateFK();
            // 采样烘焙的资源（runtimeIK=false）：IK/约束已由官方运行库反算进 localRot，不能再跑 Hao2D 的 IkSolver
            // （会用不同实现覆盖采样值，attack 的腿就是被这个搞乱的）。
            if (_skel.asset.runtimeIK) IkSolver.Solve(_skel);
            // 物理放最后：它直接改骨骼世界姿态，改完只对受影响骨骼及其后代续算 FK
            if (_skel.asset.runtimePhysics && HasPhysics()) ApplyPhysics(cur, dt);

            // 非循环动画到达末尾：只通知一次（Stop/Play/CrossFade/Seek 会重置）
            if (reachedEnd && !IsCompleted && !_replaying)
            {
                IsCompleted = true;
                if (OnComplete != null) OnComplete(cur.name);
            }
        }

        void ResetPose(float2[] p, float[] r, float2[] s, float2[] sh, Color[] c, int[] d, bool[] v, int[] o)
        {
            int bn = _skel.asset.bones != null ? _skel.asset.bones.Length : 0, sn = _skel.asset.slots != null ? _skel.asset.slots.Length : 0;
            for (int i = 0; i < bn; ++i) { p[i] = float2.zero; r[i] = 0f; s[i] = new float2(1f, 1f); sh[i] = float2.zero; }
            for (int i = 0; i < sn; ++i) { c[i] = Color.white; d[i] = 0; v[i] = true; o[i] = i; }
        }

        void SetupTo(float2[] p, float[] r, float2[] s, float2[] sh, Color[] c, int[] d, bool[] v, int[] o)
        {
            var a = _skel.asset;
            // setup 里的 shearX/shearY 必须带进来（Spine 的斜切骨骼很常见，例如躯干 / 腿部）。
            // 之前这里写死 float2.zero，等于把 setup 的 shear 丢掉：没有 shear 轨道的骨骼会以「无斜切」
            // 的姿态参与 FK，整个骨架从第一帧起就偏（有 shear 轨道的骨骼又被动画覆盖，所以只在部分骨骼上显形）。
            for (int i = 0; i < a.bones.Length; ++i) { p[i] = a.bones[i].localPosition; r[i] = a.bones[i].rotation; s[i] = a.bones[i].localScale; sh[i] = a.bones[i].localShear; }
            var setupDisp = _skel != null ? _skel.setupDisplayIndex : null;   // 按当前皮肤解析过的槽位默认附件
            for (int i = 0; i < a.slots.Length; ++i)
            {
                c[i] = a.slots[i].color;
                d[i] = setupDisp != null && i < setupDisp.Length ? setupDisp[i] : a.slots[i].defaultDisplayIndex;
                // 可见性也要尊重运行期的 SetSlotVisible 覆盖：直接写覆盖值，组件就不用每帧再"重放"一次
                // （否则非循环动画播完停住时会因为「重置成 true → 重放回 false」的差异每帧重建网格）
                v[i] = _skel != null ? _skel.SetupVisibleAt(i) : true;
                o[i] = i;
            }
        }

        void SampleInto(AnimData anim, float time,
            float2[] pos, float[] rot, float2[] scale, float2[] shear, Color[] sCol, int[] sDisp, bool[] sVis, int[] dOrder)
        {
            if (anim.bones != null) for (int i = 0; i < anim.bones.Length; ++i)
                {
                    var b = anim.bones[i];
                    if (b.translate != null && b.translate.Length > 0 && !BeforeFirst(b.translate[0].time, time)) pos[b.boneIndex] = Sample2(b.translate, time);
                    if (b.rotate != null && b.rotate.Length > 0 && !BeforeFirst(b.rotate[0].time, time)) rot[b.boneIndex] = SampleAngle(b.rotate, time);
                    if (b.scale != null && b.scale.Length > 0 && !BeforeFirst(b.scale[0].time, time)) scale[b.boneIndex] = Sample2(b.scale, time);
                    if (b.shear != null && b.shear.Length > 0 && !BeforeFirst(b.shear[0].time, time)) shear[b.boneIndex] = Sample2(b.shear, time);
                }
            if (anim.slots != null) for (int i = 0; i < anim.slots.Length; ++i)
                {
                    var s = anim.slots[i];
                    if (s.color != null && s.color.Length > 0 && !BeforeFirst(s.color[0].time, time)) sCol[s.slotIndex] = SampleColor(s.color, time);
                    if (s.displayIndex != null && s.displayIndex.Length > 0) sDisp[s.slotIndex] = ResolveDisplay(s, time);
                }
            if (anim.drawOrder != null && anim.drawOrder.Length > 0)
            {
                // 层级是阶跃的：取「最后一个 time <= 当前时间」的关键帧。
                // k == 0 表示尚未到首个关键帧，此时保持 SetupTo 写入的默认顺序，不能提前套用首帧。
                int k = LowerBoundDo(anim.drawOrder, time);
                // t 恰好等于首个关键帧时间时也要套用首帧（官方 drawOrder 时间线在 time >= frames[0] 时就生效），
                // 原来的 k > 0 写法会让首帧晚一帧才生效。
                if (k == 0 && anim.drawOrder[0].time <= time) k = 1;
                if (k > 0)
                {
                    if (k > anim.drawOrder.Length) k = anim.drawOrder.Length;
                    var dk = anim.drawOrder[k - 1];
                    if (dk.order != null) for (int i = 0; i < dk.order.Length && i < dOrder.Length; ++i) dOrder[i] = dk.order[i];
                }
            }
        }

        // ---- FFD 网格变形：逐帧在相邻关键帧间插值（不同 vertexOffset 基址自动对齐到全顶点数组） ----
        void ClearDeform()
        {
            // 上一帧没写过变形就不必遍历所有插槽（没有 FFD 的动画每帧都能省掉这次遍历）
            if (!_deformApplied || _skel == null || _skel.deformOffsets == null) return;
            _deformApplied = false;
            var defs = _skel.deformOffsets; var bases = _skel.deformOffsetBase;
            for (int i = 0; i < defs.Length; ++i) { defs[i] = null; if (bases != null) bases[i] = -1; }
        }

        void ApplyDeform(AnimData anim, float time)
        {
            ClearDeform();
            if (anim.deforms == null || anim.deforms.Length == 0) return;

            int[] needs = null;
            if (_deformNeedTable != null && _curIdx >= 0 && _curIdx < _deformNeedTable.Length)
            {
                needs = _deformNeedTable[_curIdx];
                if (needs == null || needs.Length != anim.deforms.Length)
                {
                    needs = new int[anim.deforms.Length];
                    for (int k = 0; k < needs.Length; ++k) needs[k] = -1;
                    _deformNeedTable[_curIdx] = needs;   // 同一 asset 的实例共享（内容一致，重复写无害）
                }
            }

            for (int i = 0; i < anim.deforms.Length; ++i)
            {
                var d = anim.deforms[i];
                if (d.frames == null || d.frames.Length == 0) continue;
                if (d.slotIndex < 0 || d.slotIndex >= _deformBuf.Length) continue;

                // 官方 DeformTimeline 只在「当前显示的附件 == 该轨道的附件」时才施加偏移（否则跳过）。
                // 名字拿不到（例如 DragonBones 没有名字表）时维持原行为，避免影响既有资源。
                if (!string.IsNullOrEmpty(d.attachmentName) && _skel.slotAttIndex != null)
                {
                    var maps = _skel.slotAttIndex;
                    if (d.slotIndex < maps.Length && maps[d.slotIndex] != null
                        && maps[d.slotIndex].TryGetValue(d.attachmentName, out var wantName)
                        && _skel.slotDisplayIndex[d.slotIndex] != wantName) continue;   // 当前显示的不是这个附件 → 不施加
                }
                // Spine：时间早于 FFD 轨道首帧时保持 setup（不施加偏移）
                if (BeforeFirst(d.frames[0].time, time)) continue;

                var kf = d.frames;
                // 需要覆盖的 float 数 = max(起始顶点*2 + 本帧偏移数)。
                // 只与轨道数据有关，首次算完缓存（否则每帧都要扫一遍全部关键帧）。
                int need = needs != null ? needs[i] : -1;
                if (need < 0)
                {
                    need = 0;
                    for (int k = 0; k < kf.Length; ++k)
                    {
                        int n = kf[k].vertexOffset * 2 + (kf[k].offsets != null ? kf[k].offsets.Length : 0);
                        if (n > need) need = n;
                    }
                    if (needs != null) needs[i] = need;
                }
                if (need <= 0) continue;

                var buf = _deformBuf[d.slotIndex];
                if (buf == null || buf.Length != need) { buf = new float[need]; _deformBuf[d.slotIndex] = buf; }

                int idx = LowerBoundD(kf, time);
                if (idx <= 0) FillFrame(kf[0], buf, need);
                else if (idx >= kf.Length) FillFrame(kf[kf.Length - 1], buf, need);
                else
                {
                    var a = kf[idx - 1]; var b = kf[idx];
                    float f = CurvePercent(a.easing, a.curve, b.time > a.time ? (time - a.time) / (b.time - a.time) : 0f);
                    for (int k = 0; k < need; ++k)
                    {
                        float av = FrameOffset(a, k);
                        float bv = FrameOffset(b, k);
                        buf[k] = av + (bv - av) * f;
                    }
                }

                _skel.deformOffsets[d.slotIndex] = buf;
                _skel.deformOffsetBase[d.slotIndex] = 0;
                _deformApplied = true;
            }
        }

        static void FillFrame(DeformKeyframe fr, float[] buf, int need)
        {
            for (int k = 0; k < need; ++k) buf[k] = FrameOffset(fr, k);
        }

        // 取第 k 个 float（k/2 为顶点下标）；落在本帧覆盖区间外则为 0
        static float FrameOffset(DeformKeyframe fr, int k)
        {
            if (fr.offsets == null) return 0f;
            int idx = k - fr.vertexOffset * 2;
            return (idx >= 0 && idx < fr.offsets.Length) ? fr.offsets[idx] : 0f;
        }

        void FireEvents(AnimData anim, float last, float cur)
        {
            if (anim.events == null || anim.events.Length == 0) return;
            bool looped = cur < last;
            for (int i = 0; i < anim.events.Length; ++i)
            {
                float t = anim.events[i].time;
                bool fire = (!looped && last < t && t <= cur) || (looped && (t > last || t <= cur));
                if (fire)
                {
                    var ev = anim.events[i];
                    if (OnEvent != null) OnEvent(ev.name);
                    if (OnEventData != null) OnEventData(ev);
                }
            }
        }

        // ---- 缓动曲线 ----
        /// <summary>
        /// 官方 <c>CurveTimeline.GetCurvePercent</c> 的等价实现：把 0..1 的原始百分比按三次贝塞尔
        /// (cx1,cy1)-(cx2,cy2)（端点固定 0,0 → 1,1）映射成曲线百分比；Stepped 恒返回 0（= 保持前一帧值）。
        /// 官方是把贝塞尔预采样成 10 段查找表再线性插值（为性能），这里直接解 x(t) = percent 再取 y(t)，
        /// 结果与查表法相差 1e-3 量级（肉眼不可见），但不需要在资源里额外存表。
        /// </summary>
        static float CurvePercent(Easing easing, float[] curve, float percent)
        {
            if (easing == Easing.Stepped) return 0f;
            if (easing != Easing.Bezier || curve == null || curve.Length < 4) return Mathf.Clamp01(percent);

            percent = Mathf.Clamp01(percent);
            float cx1 = curve[0], cy1 = curve[1], cx2 = curve[2], cy2 = curve[3];

            // x(t) 在 [0,1] 上单调递增 → 二分求 t
            float lo = 0f, hi = 1f, t = percent;
            for (int i = 0; i < 12; ++i)
            {
                t = (lo + hi) * 0.5f;
                float mt = 1f - t;
                float x = 3f * mt * mt * t * cx1 + 3f * mt * t * t * cx2 + t * t * t;
                if (x < percent) lo = t; else hi = t;
            }
            float u = 1f - t;
            return 3f * u * u * t * cy1 + 3f * u * t * t * cy2 + t * t * t;
        }

        // ---- 采样器 ----
        // ---------------- 子骨架（嵌套）控制轨道 ----------------

        /// <summary>某插槽当前生效的子骨架控制状态。</summary>
        public bool TryGetSubArmature(int slotIndex, out SubArmatureState state)
        {
            if (_subStates == null || slotIndex < 0 || slotIndex >= _subStates.Length) { state = default; return false; }
            state = _subStates[slotIndex];
            return state.hasKey;
        }

        void ClearSubArmatureStates()
        {
            if (_subStates == null) return;
            for (int i = 0; i < _subStates.Length; ++i) _subStates[i] = default;
        }

        /// <summary>
        /// 阶跃采样「子骨架」通道：离散量（动画名 / 次数）不插值，取 time 之前最后一个关键帧。
        /// 首个关键帧之前保持 hasKey = false（渲染层用附件 setup 值）。
        /// </summary>
        void SampleSubArmature(AnimData anim, float time)
        {
            if (_subStates == null) return;
            ClearSubArmatureStates();
            if (anim == null || anim.slots == null) return;
            for (int i = 0; i < anim.slots.Length; ++i)
            {
                var track = anim.slots[i];
                var keys = track.subArmature;
                if (keys == null || keys.Length == 0) continue;
                if (track.slotIndex < 0 || track.slotIndex >= _subStates.Length) continue;
                int k = -1;
                for (int j = 0; j < keys.Length; ++j)
                {
                    if (keys[j].time <= time + 1e-5f) k = j;
                    else break;
                }
                if (k < 0) continue;
                var key = keys[k];
                _subStates[track.slotIndex] = new SubArmatureState
                {
                    animation = key.animation ?? string.Empty,
                    playTimes = key.playTimes,
                    offset = key.offset,
                    speed = key.speed,
                    keyTime = key.time,
                    hasKey = true
                };
            }
        }

        /// <summary>采样物理轨道并推进仿真（每帧在 IK 之后调用）。</summary>
        void ApplyPhysics(AnimData anim, float dt)
        {
            var data = _skel.asset.physics;
            if (data == null || _physicsOverrides == null || _physicsGlobal == null) return;

            // 姿态刚发生跳变（Play / CrossFade 的第 0 帧）：先把仿真基准对齐，避免把跳变当冲量
            if (_reseedPhysics)
            {
                _physics.Reseed(_skel);
                _reseedPhysics = false;
            }

            for (int i = 0; i < _physicsOverrides.Length; ++i) _physicsOverrides[i] = float.NaN;
            for (int i = 0; i < _physicsGlobal.Length; ++i) _physicsGlobal[i] = float.NaN;

            if (anim != null && anim.physics != null)
            {
                for (int t = 0; t < anim.physics.Length; ++t)
                {
                    var track = anim.physics[t];
                    int index = track.physicsIndex;
                    if (index < 0 || index >= data.Length) continue;

                    // 跨过「重置」帧：清空该约束的状态（循环回卷时不判定）
                    if (track.reset != null && _time >= _physicsLastTime - 1e-5f)
                    {
                        for (int r = 0; r < track.reset.Length; ++r)
                        {
                            if (track.reset[r] > _physicsLastTime + 1e-5f && track.reset[r] <= _time + 1e-5f)
                            {
                                _physics.ResetAt(index);
                                break;
                            }
                        }
                    }

                    int b = index * 7;
                    if (b + 6 >= _physicsOverrides.Length) continue;
                    _physicsOverrides[b + 0] = SampleOrNaN(track.inertia, _time);
                    _physicsOverrides[b + 1] = SampleOrNaN(track.strength, _time);
                    _physicsOverrides[b + 2] = SampleOrNaN(track.damping, _time);
                    _physicsOverrides[b + 3] = SampleOrNaN(track.mass, _time);
                    _physicsOverrides[b + 4] = SampleOrNaN(track.wind, _time);
                    _physicsOverrides[b + 5] = SampleOrNaN(track.gravity, _time);
                    _physicsOverrides[b + 6] = SampleOrNaN(track.mix, _time);
                }
            }

            var g = anim != null ? anim.physicsGlobal : default(PhysicsGlobalAnim);
            _physicsGlobal[0] = SampleOrNaN(g.inertia, _time);
            _physicsGlobal[1] = SampleOrNaN(g.strength, _time);
            _physicsGlobal[2] = SampleOrNaN(g.damping, _time);
            _physicsGlobal[3] = SampleOrNaN(g.mass, _time);
            _physicsGlobal[4] = SampleOrNaN(g.wind, _time);
            _physicsGlobal[5] = SampleOrNaN(g.gravity, _time);
            _physicsGlobal[6] = SampleOrNaN(g.mix, _time);

            _physics.Step(_skel, dt, _physicsOverrides, _physicsGlobal);
            _physicsLastTime = _time;
        }

        static float SampleOrNaN(FloatKeyframe[] kf, float time)
        {
            return kf == null || kf.Length == 0 ? float.NaN : SampleFloat(kf, time);
        }

        static float SampleFloat(FloatKeyframe[] kf, float time)
        {
            int i = LowerBoundF(kf, time);
            if (i <= 0) return kf[0].value;
            if (i >= kf.Length) return kf[kf.Length - 1].value;
            var a = kf[i - 1]; var b = kf[i];
            float f = CurvePercent(a.easing, a.curve, b.time > a.time ? (time - a.time) / (b.time - a.time) : 0f);
            return Mathf.Lerp(a.value, b.value, f);
        }

        static float2 Sample2(Float2Keyframe[] kf, float time)
        {
            int i = LowerBound2(kf, time);
            if (i <= 0) return kf[0].value;
            if (i >= kf.Length) return kf[kf.Length - 1].value;
            var a = kf[i - 1]; var b = kf[i];
            float f = CurvePercent(a.easing, a.curve, b.time > a.time ? (time - a.time) / (b.time - a.time) : 0f);
            return math.lerp(a.value, b.value, f);
        }
        static int LowerBound2(Float2Keyframe[] kf, float time)
        {
            int lo = 0, hi = kf.Length;
            while (lo < hi) { int mid = (lo + hi) >> 1; if (kf[mid].time < time) lo = mid + 1; else hi = mid; }
            return lo;
        }

        static float SampleAngle(FloatKeyframe[] kf, float time)
        {
            int i = LowerBoundF(kf, time);
            if (i <= 0) return kf[0].value;
            if (i >= kf.Length) return kf[kf.Length - 1].value;
            var a = kf[i - 1]; var b = kf[i];
            float f = CurvePercent(a.easing, a.curve, b.time > a.time ? (time - a.time) / (b.time - a.time) : 0f);
            return Mathf.LerpAngle(a.value, b.value, f);
        }
        static int LowerBoundF(FloatKeyframe[] kf, float time)
        {
            int lo = 0, hi = kf.Length;
            while (lo < hi) { int mid = (lo + hi) >> 1; if (kf[mid].time < time) lo = mid + 1; else hi = mid; }
            return lo;
        }

        static Color SampleColor(ColorKeyframe[] kf, float time)
        {
            int i = LowerBoundC(kf, time);
            if (i <= 0) return kf[0].value;
            if (i >= kf.Length) return kf[kf.Length - 1].value;
            var a = kf[i - 1]; var b = kf[i];
            float f = CurvePercent(a.easing, a.curve, b.time > a.time ? (time - a.time) / (b.time - a.time) : 0f);
            return Color.Lerp(a.value, b.value, f);
        }
        static int LowerBoundC(ColorKeyframe[] kf, float time)
        {
            int lo = 0, hi = kf.Length;
            while (lo < hi) { int mid = (lo + hi) >> 1; if (kf[mid].time < time) lo = mid + 1; else hi = mid; }
            return lo;
        }

        /// <summary>
        /// 该时刻应显示的附件下标：优先用「关键帧里的附件名 + 当前合并皮肤」解析
        /// （这样换皮肤后 attachment 时间线切到的附件才不是默认皮肤那一份），
        /// 名字为空 / 表里查不到时退回转换期按默认皮肤烘焙的下标。
        /// </summary>
        int ResolveDisplay(SlotAnim s, float time)
        {
            int idx = SampleInt(s.displayIndex, time);
            var names = s.displayAttachment;
            if (names == null || names.Length == 0) return idx;

            int k = KeyIndex(s.displayIndex, time);
            if (k < 0 || k >= names.Length) return idx;
            string n = names[k];
            if (string.IsNullOrEmpty(n)) return idx;

            var maps = _skel != null ? _skel.slotAttIndex : null;
            int si = s.slotIndex;
            if (maps != null && si >= 0 && si < maps.Length && maps[si] != null && maps[si].TryGetValue(n, out var v)) return v;
            return idx;
        }

        /// <summary>
        /// Spine 语义：时间早于轨道首帧时保持当前值（= SetupTo 写入的 setup / 上一姿势）。
        /// 官方各 timeline 在 <c>time &lt; frames[0]</c> 时按 MixBlend 分支处理，Setup pose（我们的常态）下就是"不动"；
        /// 我们原来会立刻套用首帧值。DragonBones 保持原有行为（首帧前取首帧值），避免影响既有资源。
        /// </summary>
        bool BeforeFirst(float firstTime, float time)
        {
            return time < firstTime;
        }

        /// <summary>SampleInt 实际取的是哪个关键帧（用来取同一帧的附件名）。</summary>
        static int KeyIndex(IntKeyframe[] kf, float time)
        {
            int i = LowerBoundI(kf, time);
            if (i <= 0) return 0;
            if (i >= kf.Length) return kf.Length - 1;
            return i - 1;
        }

        static int SampleInt(IntKeyframe[] kf, float time)
        {
            int i = LowerBoundI(kf, time);
            if (i <= 0) return kf[0].value;
            if (i >= kf.Length) return kf[kf.Length - 1].value;
            return kf[i - 1].value;
        }
        static int LowerBoundI(IntKeyframe[] kf, float time)
        {
            int lo = 0, hi = kf.Length;
            while (lo < hi) { int mid = (lo + hi) >> 1; if (kf[mid].time < time) lo = mid + 1; else hi = mid; }
            return lo;
        }

        static int LowerBoundD(DeformKeyframe[] kf, float time)
        {
            int lo = 0, hi = kf.Length;
            while (lo < hi) { int mid = (lo + hi) >> 1; if (kf[mid].time < time) lo = mid + 1; else hi = mid; }
            return lo;
        }

        static int LowerBoundDo(DrawOrderKeyframe[] arr, float time)
        {
            int lo = 0, hi = arr.Length;
            while (lo < hi) { int mid = (lo + hi) >> 1; if (arr[mid].time < time) lo = mid + 1; else hi = mid; }
            return lo;
        }
    }
}
