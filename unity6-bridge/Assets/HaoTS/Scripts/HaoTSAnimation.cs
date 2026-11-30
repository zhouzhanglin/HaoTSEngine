using System;
using System.Collections.Generic;
using System.Globalization;
using UnityEngine;
using UnityEngine.Animations;
using UnityEngine.Playables;

namespace HaoTS
{
    /// <summary>
    /// 骨骼动画播放（partial HaoTSBridge）。
    ///
    /// 为什么用 Playables 而不是 AnimatorController：
    /// 片段来自导入的 glTF（运行时才确定有哪些），而 AnimatorController 是**编辑器资产** ——
    /// 要么为每个模型预生成一个 controller（构建期多一步，且片段一变就得重生成），
    /// 要么用 PlayableGraph 直接播 `AnimationClip`。这里选后者：零资产、运行时任意片段。
    ///
    /// 片段从哪来：模型资产自身的子资产。
    /// - 单份模式（默认）：`Resources/haots/models/&lt;模型名&gt;.glb` 就是模型资产，
    ///   片段直接 `Resources.LoadAll&lt;AnimationClip&gt;("haots/models/&lt;模型名&gt;")`；
    /// - Prefab 模式（`--models=prefab`）：片段在源副本里，路径 `haots/models/src/&lt;模型名&gt;`。
    ///
    /// 多层混合用 `AnimationMixerPlayable`：每层一个 `AnimationClipPlayable` 作为输入，
    /// 权重由我们逐帧逼近（与 Web 端 `approachWeight` 同一套算法）。
    /// 时间也由我们自己 `SetTime` + `Evaluate(0)` 推进，这样「循环 / 暂停 / 变速 / 事件」
    /// 完全可控，且与 Web 端 `AnimationMixer` 的表现对齐。
    /// </summary>
    public partial class HaoTSBridge
    {
        /** 层之间、字段之间、事件之间的分隔符（与 TS 侧 animation-payload.ts 一致） */
        private const char AnimationLayerSeparator = '\u001e';
        private const char AnimationFieldSeparator = '\u001f';
        private const char AnimationEventSeparator = '\u001d';

        /// <summary>一层的运行时状态。`CurrentWeight` 逐帧逼近 `TargetWeight`</summary>
        private sealed class AnimationLayerState
        {
            public string ClipName;
            public AnimationClip Clip;
            public AnimationClipPlayable Playable;
            public float TargetWeight;
            public float CurrentWeight;
            public float Speed;
            public float Offset;
            public float Time;
            public bool Loop;
            public bool Removing;
            public string[] EventNames;
            public float[] EventTimes;
        }

        private sealed class AnimationEntry
        {
            public Animator Animator;
            public PlayableGraph Graph;
            public AnimationMixerPlayable Mixer;
            public AnimationPlayableOutput Output;
            public readonly List<AnimationLayerState> Layers = new List<AnimationLayerState>();
            public string StructureKey;
            public float Fade;
            public bool Playing;
        }

        private struct PendingAnimationEvent
        {
            public int Id;
            public string Clip;
            public string Name;
        }

        private readonly Dictionary<int, AnimationEntry> _animations = new Dictionary<int, AnimationEntry>();
        private readonly Dictionary<string, Dictionary<string, AnimationClip>> _animationClips =
            new Dictionary<string, Dictionary<string, AnimationClip>>();

        /// <summary>同一个实体+片段只警告一次，避免每帧刷屏</summary>
        private readonly HashSet<string> _animationWarnings = new HashSet<string>();

        /// <summary>事件先入队，等 Tick 走完再回调 JS：回调里可能 play() 别的片段</summary>
        private readonly List<PendingAnimationEvent> _pendingAnimationEvents = new List<PendingAnimationEvent>();

        private Action<int, string, string> _animationEventListener;

        /// <summary>
        /// 注册动画事件回调：`(实体 id, 片段名, 事件名)`。
        /// 事件名为空串表示「非循环片段播放结束」。
        /// </summary>
        public void SetAnimationEventCallback(Action<int, string, string> callback)
        {
            _animationEventListener = callback;
        }

        /// <summary>
        /// 下发动画状态（层列表、权重、淡化时长、是否播放）。
        ///
        /// `packed` 由 TS 侧 `encodeAnimationPayload` 生成，格式见 `animation-payload.ts`。
        /// 同一 id 重复调用时，若结构（片段/循环/速度）没变就只更新目标权重，不重建 graph。
        /// </summary>
        public void SetAnimation(int id, string asset, string packed, float fade, bool playing)
        {
            if (!_objects.TryGetValue(id, out var go) || go == null) return;

            var spec = ParseAnimationLayers(packed);
            if (spec.Count == 0) return;

            var resolved = new List<AnimationLayerState>(spec.Count);
            foreach (var layer in spec)
            {
                var clip = FindClip(asset, layer.ClipName);
                if (clip == null)
                {
                    if (_animationWarnings.Add(id + "|" + layer.ClipName))
                    {
                        Debug.LogWarning(
                            $"[HaoTS] 找不到动画片段 {layer.ClipName}（模型 {asset}）。确认模型走的是 Prefab / glb 路线" +
                            "（npm run build:unity 默认），且片段名与 glTF 里的一致。");
                    }

                    continue;
                }

                layer.Clip = clip;
                resolved.Add(layer);
            }

            if (resolved.Count == 0) return;

            if (!_animations.TryGetValue(id, out var entry))
            {
                entry = new AnimationEntry();
                _animations[id] = entry;
            }

            var structureKey = BuildStructureKey(resolved);
            if (entry.StructureKey != structureKey || entry.Graph.IsValid() == false)
            {
                RebuildAnimation(id, go, entry, resolved, structureKey);
            }
            else
            {
                // 结构没变：只改目标，播放进度与 graph 都留着
                for (var i = 0; i < entry.Layers.Count && i < resolved.Count; i++)
                {
                    var source = resolved[i];
                    var layer = entry.Layers[i];
                    layer.TargetWeight = source.TargetWeight;
                    layer.Removing = source.Removing;
                    layer.Loop = source.Loop;
                    layer.Speed = source.Speed;
                    layer.EventNames = source.EventNames;
                    layer.EventTimes = source.EventTimes;
                }
            }

            entry.Fade = Mathf.Max(0f, fade);
            entry.Playing = playing;
        }

        /// <summary>实体摘掉 Animation 组件时停掉 graph（DestroyObject 也会调）</summary>
        public void ClearAnimation(int id)
        {
            DestroyAnimationForObject(id);
        }

        /// <summary>
        /// 由 `HaoTSDriver.Update` 每帧调用：推进时间、逼近权重、派发事件。
        ///
        /// 不用 `graph.Evaluate(dt)` 让 Playables 自己走时间，是因为「循环 / 暂停 / 变速」
        /// 在 PlayableGraph 里的语义受 clip 的 wrapMode 影响，不如自己 SetTime 可控 ——
        /// 这也保证与 Web 端按 dt 推进的算法一致。
        /// </summary>
        public void TickAnimations(float deltaTime)
        {
            if (_animations.Count == 0) return;

            foreach (var pair in _animations)
            {
                var entry = pair.Value;
                if (entry == null || entry.Graph.IsValid() == false || entry.Layers.Count == 0) continue;

                var fade = entry.Fade;
                var total = 0f;

                for (var i = 0; i < entry.Layers.Count; i++)
                {
                    var layer = entry.Layers[i];

                    // 淡出完成的旧层不再推进时间：否则它会在权重 0 的情况下继续触发片段事件
                    var inert = layer.Removing && layer.CurrentWeight <= 0f;
                    if (entry.Playing && deltaTime > 0f && !inert && layer.Speed != 0f && layer.Clip != null)
                    {
                        var length = layer.Clip.length;
                        if (length > 0f)
                        {
                            var previous = layer.Time;
                            layer.Time = AdvanceAnimationTime(layer.Time, deltaTime * layer.Speed, length, layer.Loop);
                            layer.Playable.SetTime(layer.Time);
                            FireAnimationEvents(pair.Key, layer, previous, length);
                        }
                    }

                    if (fade > 0f)
                    {
                        // 暂停帧（dt <= 0）不推进过渡，否则一停就瞬间完成淡化
                        if (deltaTime > 0f)
                        {
                            layer.CurrentWeight = Mathf.MoveTowards(
                                layer.CurrentWeight, layer.TargetWeight, deltaTime / fade);
                        }
                    }
                    else
                    {
                        layer.CurrentWeight = layer.TargetWeight;
                    }

                    total += layer.CurrentWeight;
                }

                // 归一化：两端都把权重解释成相对值（单层 weight=0.5 与 weight=1 等价）
                for (var i = 0; i < entry.Layers.Count; i++)
                {
                    var weight = total > 1e-5f ? entry.Layers[i].CurrentWeight / total : 0f;
                    entry.Mixer.SetInputWeight(i, weight);
                }

                entry.Graph.Evaluate(0f);
            }

            FlushAnimationEvents();
        }

        /// <summary>销毁实体时回收 graph（DestroyObject 会调）</summary>
        private void DestroyAnimationForObject(int id)
        {
            if (!_animations.TryGetValue(id, out var entry)) return;
            _animations.Remove(id);

            if (entry.Graph.IsValid()) entry.Graph.Destroy();
        }

        private void RebuildAnimation(
            int id,
            GameObject go,
            AnimationEntry entry,
            List<AnimationLayerState> spec,
            string structureKey)
        {
            // 重建 graph 会丢播放进度：按片段名把时间与当前权重接回来
            var previousTime = new Dictionary<string, float>();
            var previousWeight = new Dictionary<string, float>();
            foreach (var layer in entry.Layers)
            {
                previousTime[layer.ClipName] = layer.Time;
                previousWeight[layer.ClipName] = layer.CurrentWeight;
            }

            if (entry.Graph.IsValid()) entry.Graph.Destroy();
            entry.Layers.Clear();

            var animator = entry.Animator != null ? entry.Animator : go.GetComponentInChildren<Animator>();
            if (animator == null) animator = go.AddComponent<Animator>();
            entry.Animator = animator;

            var hasOutgoing = false;
            foreach (var layer in spec)
            {
                if (layer.Removing) hasOutgoing = true;
            }

            var graph = PlayableGraph.Create("HaoTSAnim_" + id);
            graph.SetTimeUpdateMode(DirectorUpdateMode.Manual);

            var mixer = AnimationMixerPlayable.Create(graph, spec.Count);
            var output = AnimationPlayableOutput.Create(graph, "anim", animator);
            output.SetSourcePlayable(mixer);

            for (var i = 0; i < spec.Count; i++)
            {
                var source = spec[i];
                var playable = AnimationClipPlayable.Create(graph, source.Clip);
                playable.SetApplyFootIK(false);
                mixer.ConnectInput(i, playable, 0);

                var layer = new AnimationLayerState
                {
                    ClipName = source.ClipName,
                    Clip = source.Clip,
                    Playable = playable,
                    TargetWeight = source.TargetWeight,
                    Speed = source.Speed,
                    Offset = source.Offset,
                    Loop = source.Loop,
                    Removing = source.Removing,
                    EventNames = source.EventNames,
                    EventTimes = source.EventTimes,
                };

                layer.Time = previousTime.TryGetValue(layer.ClipName, out var time) ? time : layer.Offset;
                // 淡出中的旧层从它当前权重开始降；没有淡出层时新层直接给目标权重（首帧不该看到 T-pose）
                layer.CurrentWeight = previousWeight.TryGetValue(layer.ClipName, out var weight)
                    ? weight
                    : (hasOutgoing && !source.Removing ? 0f : source.TargetWeight);

                playable.SetTime(layer.Time);
                mixer.SetInputWeight(i, layer.CurrentWeight);
                entry.Layers.Add(layer);
            }

            entry.Graph = graph;
            entry.Mixer = mixer;
            entry.Output = output;
            entry.StructureKey = structureKey;
            graph.Play();
        }

        /// <summary>与 TS 侧 `advanceClipTime` 逐行对应</summary>
        private static float AdvanceAnimationTime(float time, float delta, float length, bool loop)
        {
            if (length <= 0f) return 0f;

            var next = time + delta;
            if (loop)
            {
                next %= length;
                if (next < 0f) next += length;
                return next;
            }

            return next < 0f ? 0f : Mathf.Min(next, length);
        }

        /// <summary>与 TS 侧 `eventsCrossed` 逐行对应（左开右闭，循环时拆成两段）</summary>
        private void FireAnimationEvents(int id, AnimationLayerState layer, float from, float length)
        {
            var to = layer.Time;
            var names = layer.EventNames;
            var times = layer.EventTimes;

            if (names != null && times != null)
            {
                var wrapped = layer.Loop && to < from;
                for (var i = 0; i < times.Length && i < names.Length; i++)
                {
                    var time = times[i];
                    var hit = wrapped
                        ? (time > from && time <= length) || (time >= 0f && time <= to)
                        : time > from && time <= to;

                    if (hit) QueueAnimationEvent(id, layer.ClipName, names[i]);
                }
            }

            // 非循环片段走到末尾：事件名传空串
            if (!layer.Loop && from < length && to >= length)
            {
                QueueAnimationEvent(id, layer.ClipName, string.Empty);
            }
        }

        private void QueueAnimationEvent(int id, string clip, string name)
        {
            _pendingAnimationEvents.Add(new PendingAnimationEvent { Id = id, Clip = clip, Name = name });
        }

        private void FlushAnimationEvents()
        {
            if (_pendingAnimationEvents.Count == 0) return;

            var callback = _animationEventListener;
            if (callback == null)
            {
                _pendingAnimationEvents.Clear();
                return;
            }

            var batch = _pendingAnimationEvents.ToArray();
            _pendingAnimationEvents.Clear();

            foreach (var evt in batch)
            {
                try
                {
                    callback(evt.Id, evt.Clip, evt.Name);
                }
                catch (Exception e)
                {
                    Debug.LogError("[HaoTS] 动画事件回调异常：" + e);
                }
            }
        }

        /// <summary>结构签名：只含「重建 graph 才需要」的字段，权重变化不进这里</summary>
        private static string BuildStructureKey(List<AnimationLayerState> layers)
        {
            var parts = new string[layers.Count];
            for (var i = 0; i < layers.Count; i++)
            {
                var layer = layers[i];
                parts[i] = layer.ClipName + "|" + (layer.Loop ? "1" : "0") + "|" +
                           layer.Speed.ToString("F4", CultureInfo.InvariantCulture);
            }

            return string.Join("~", parts);
        }

        private static List<AnimationLayerState> ParseAnimationLayers(string packed)
        {
            var layers = new List<AnimationLayerState>();
            if (string.IsNullOrEmpty(packed)) return layers;

            var records = packed.Split(new[] { AnimationLayerSeparator }, StringSplitOptions.RemoveEmptyEntries);
            foreach (var record in records)
            {
                var fields = record.Split(new[] { AnimationFieldSeparator }, StringSplitOptions.None);
                if (fields.Length < 7) continue;

                var layer = new AnimationLayerState
                {
                    ClipName = fields[0],
                    TargetWeight = ParseAnimationFloat(fields[1], 1f),
                    Loop = fields[2] == "1",
                    Speed = ParseAnimationFloat(fields[3], 1f),
                    Offset = ParseAnimationFloat(fields[4], 0f),
                    Removing = fields[5] == "1",
                };

                ParseAnimationEvents(fields[6], layer);
                layers.Add(layer);
            }

            return layers;
        }

        private static void ParseAnimationEvents(string packed, AnimationLayerState layer)
        {
            if (string.IsNullOrEmpty(packed)) return;

            var items = packed.Split(new[] { AnimationEventSeparator }, StringSplitOptions.RemoveEmptyEntries);
            if (items.Length == 0) return;

            var names = new List<string>(items.Length);
            var times = new List<float>(items.Length);

            foreach (var item in items)
            {
                // 事件名里不允许出现 '@'（TS 侧写入前已替换），所以取最后一个 '@' 分隔时间
                var at = item.LastIndexOf('@');
                if (at <= 0 || at >= item.Length - 1) continue;

                var time = ParseAnimationFloat(item.Substring(at + 1), -1f);
                if (time < 0f) continue;

                names.Add(item.Substring(0, at));
                times.Add(time);
            }

            if (names.Count == 0) return;
            layer.EventNames = names.ToArray();
            layer.EventTimes = times.ToArray();
        }

        private static float ParseAnimationFloat(string value, float fallback)
        {
            return float.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed)
                ? parsed
                : fallback;
        }

        /// <summary>按「模型 → 片段名」查片段，结果缓存（Resources.LoadAll 不便宜）</summary>
        private AnimationClip FindClip(string asset, string clipName)
        {
            if (string.IsNullOrEmpty(asset)) return null;

            if (!_animationClips.TryGetValue(asset, out var clips))
            {
                clips = new Dictionary<string, AnimationClip>();

                // 去掉虚拟路径前缀，只留文件名（Path 会顺带丢掉目录）
                var normalized = asset.StartsWith("res:") ? asset.Substring(4).TrimStart('/') : asset;
                var baseName = System.IO.Path.GetFileNameWithoutExtension(normalized);

                // 单份模式优先：glb 自己就是模型资产，片段是它的子资产；
                // Prefab 模式退回 src 副本。切换模式不需要改游戏代码。
                foreach (var path in new[] { "haots/models/" + baseName, "haots/models/src/" + baseName })
                {
                    foreach (var clip in Resources.LoadAll<AnimationClip>(path))
                    {
                        if (clip != null && !clips.ContainsKey(clip.name)) clips[clip.name] = clip;
                    }

                    if (clips.Count > 0) break;
                }

                _animationClips[asset] = clips;
            }

            if (clips.TryGetValue(clipName, out var found)) return found;

            // 名字对不上时退回第一个片段（glTF 里常带 "Armature|Idle" 这类前缀）
            foreach (var pair in clips)
            {
                if (pair.Key.EndsWith("|" + clipName) || pair.Key.EndsWith("_" + clipName)) return pair.Value;
            }

            foreach (var pair in clips) return pair.Value;

            return null;
        }
    }
}
