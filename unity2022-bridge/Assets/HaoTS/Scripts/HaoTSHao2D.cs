using System;
using System.Collections.Generic;
using UnityEngine;
using Hao2D;

namespace HaoTS
{
    /// <summary>
    /// Hao2D（2D 骨骼动画）桥（partial HaoTSBridge）。
    ///
    /// 数据：Hao2DEditor「导出运行时」→ assets/hao2d/&lt;项目名&gt;/ → npm run assets 同步 →
    /// npm run hao2d:convert 转成 .hao2d（Resources/haots/hao2d/&lt;项目名&gt;/）。
    /// 游戏统一用 res://hao2d/&lt;项目名&gt;/&lt;骨架名&gt; 引用（Web 端解析为 *_ske.json）。
    ///
    /// 与 HaoTSAnimation（3D 骨骼）同一套哲学：播放推进由端内完成（Hao2DRenderer 自带 Update），
    /// 桥只下发离散命令（切动画 / 换装 / 显隐 / 跳转），没有逐帧跨语言调用。
    ///
    /// 渲染走世界空间路径（Hao2DRenderer = MeshRenderer + 每帧重建网格），挂在实体的
    /// `Visual` 子节点上（几何宿主，与网格 / 模型 / 精灵一致），根节点的 Transform 由既有同步机制驱动。
    /// </summary>
    public partial class HaoTSBridge
    {
        private sealed class Hao2dEntry
        {
            public Hao2DRenderer Renderer;
        }

        private readonly Dictionary<int, Hao2dEntry> _hao2dViews = new Dictionary<int, Hao2dEntry>();

        private struct PendingHao2dEvent
        {
            public int Id;
            public string Clip;
            public string Name;
        }

        /// <summary>事件先入队，等 Tick 再回调 JS：回调里可能 play() 切动画，避免在播放状态机中途重入</summary>
        private readonly List<PendingHao2dEvent> _pendingHao2dEvents = new List<PendingHao2dEvent>();

        private Action<int, string, string> _hao2dEventListener;

        /// <summary>
        /// 注册 Hao2D 事件回调：`(实体 id, 动画名, 事件名)`。
        /// 事件名为空串表示「非循环动画播放结束」。
        /// </summary>
        public void SetHao2dEventCallback(Action<int, string, string> callback)
        {
            _hao2dEventListener = callback;
        }

        /// <summary>
        /// 创建 Hao2D 渲染组件并加载资源。
        /// `path` 是去掉 res:// 前缀的虚拟路径（hao2d/&lt;项目名&gt;/&lt;骨架名&gt;），
        /// `clip` 为空串时不自动播放（只显示 setup pose）。
        /// </summary>
        public void Hao2DCreate(int id, string path, string clip, bool loop, string skin, float unitScale)
        {
            Hao2DClear(id);
            if (!_objects.TryGetValue(id, out var go) || go == null) return;
            if (string.IsNullOrEmpty(path)) return;

            // path 是 res:// 去掉前缀的虚拟路径（hao2d/<项目名>/<骨架名>，已含 hao2d/ 段），
            // Unity 侧资源固定在 Resources/haots/ 下 → "haots/" + path（不要重复拼 hao2d/）
            var resourcePath = "haots/" + path;
            var asset = Resources.Load<Hao2DAsset>(resourcePath);
            if (asset == null)
            {
                Debug.LogWarning(
                    "[HaoTS] 找不到 Hao2D 资源 " + resourcePath +
                    "。确认 assets/hao2d/ 里有对应数据，且跑过 npm run assets + npm run hao2d:convert。");
                return;
            }

            // 渲染器挂在 Visual 子节点（实体的几何宿主）上，与网格 / 模型 / 精灵一致：
            // 根节点只承载 TS 同步过来的 Transform；GetRenderer() / 公告牌 / SetMeshVisible 都按 Visual 查找。
            var visual = EnsureVisual(go);
            var stale = go.GetComponent<Hao2DRenderer>();
            if (stale != null) UnityEngine.Object.Destroy(stale);

            var renderer = visual.GetComponent<Hao2DRenderer>() ?? visual.AddComponent<Hao2DRenderer>();
            renderer.asset = asset;
            renderer.skinName = skin ?? string.Empty;
            renderer.loop = loop;
            if (unitScale > 0f) renderer.unitScale = unitScale;

            // 帧事件 / 非循环播完（事件名用空串表达"播完"，与 SetAnimationEventCallback 一致）
            var capturedId = id;
            renderer.OnEvent += name => QueueHao2dEvent(capturedId, renderer.currentAnimation, name);
            renderer.OnComplete += anim => QueueHao2dEvent(capturedId, anim, string.Empty);

            _hao2dViews[id] = new Hao2dEntry { Renderer = renderer };

            if (!string.IsNullOrEmpty(clip)) renderer.animation = clip;

            // 创建成功打一条日志：Play 后 Console 里能确认「资源是否加载、材质 Shader 是什么」，
            // 方便区分「没创建」和「创建了但看不见（被 UI 遮挡 / 相机外 / shader 不兼容染粉）」
            var material = asset.materials != null && asset.materials.Length > 0 ? asset.materials[0] : null;
            Debug.Log(
                "[HaoTS] Hao2D 创建：" + path +
                "，骨骼 " + (asset.bones != null ? asset.bones.Length : 0) +
                "，插槽 " + (asset.slots != null ? asset.slots.Length : 0) +
                "，动画 " + (asset.animations != null ? asset.animations.Length : 0) +
                "，Shader " + (material != null && material.shader != null ? material.shader.name : "无") +
                "，位置 " + go.transform.position);
        }

        /// <summary>播放指定动画；同名重复调用只恢复播放，不重置进度。</summary>
        public void Hao2DPlay(int id, string clip, bool loop)
        {
            if (!_hao2dViews.TryGetValue(id, out var entry) || entry.Renderer == null) return;
            var renderer = entry.Renderer;

            if (renderer.animation == clip)
            {
                var player = renderer.player;
                if (player == null) return;
                player.Paused = false;
                if (!player.IsPlaying) player.Play(clip, loop);
                return;
            }

            renderer.loop = loop;
            renderer.animation = clip;
        }

        /// <summary>交叉淡化到目标动画。</summary>
        public void Hao2DCrossFade(int id, string clip, float duration, bool loop)
        {
            if (!_hao2dViews.TryGetValue(id, out var entry) || entry.Renderer == null) return;
            var renderer = entry.Renderer;
            var player = renderer.player;
            if (player == null) return;

            renderer.loop = loop;
            player.Paused = false;
            player.CrossFade(clip, Mathf.Max(0f, duration), loop);
        }

        /// <summary>暂停 / 继续（不重置进度）。</summary>
        public void Hao2DSetPaused(int id, bool paused)
        {
            if (!_hao2dViews.TryGetValue(id, out var entry) || entry.Renderer == null) return;
            var player = entry.Renderer.player;
            if (player != null) player.Paused = paused;
        }

        /// <summary>跳转到指定秒数并立即刷新显示。</summary>
        public void Hao2DSeek(int id, float seconds)
        {
            if (!_hao2dViews.TryGetValue(id, out var entry) || entry.Renderer == null) return;
            entry.Renderer.time = Mathf.Max(0f, seconds);
        }

        /// <summary>切换皮肤（名字不存在时 Hao2DRenderer 返回 false 并保持当前皮肤）。</summary>
        public void Hao2DSetSkin(int id, string skin)
        {
            if (!_hao2dViews.TryGetValue(id, out var entry) || entry.Renderer == null) return;
            entry.Renderer.SetSkin(skin ?? string.Empty);
        }

        /// <summary>换装（插槽 / 附件都传名字，与 IHao2DView 的名字重载一致）。</summary>
        public void Hao2DSetSlotAttachment(int id, string slot, string attachment)
        {
            if (!_hao2dViews.TryGetValue(id, out var entry) || entry.Renderer == null) return;
            entry.Renderer.SetSlotAttachment(slot, attachment);
        }

        /// <summary>插槽显隐。</summary>
        public void Hao2DSetSlotVisible(int id, string slot, bool visible)
        {
            if (!_hao2dViews.TryGetValue(id, out var entry) || entry.Renderer == null) return;
            entry.Renderer.SetSlotVisible(slot, visible);
        }

        /// <summary>插槽显示下标（-1 = 不显示；force = 压过动画的 attachment 轨道）。</summary>
        public void Hao2DSetSlotDisplayIndex(int id, string slot, int displayIndex, bool force)
        {
            if (!_hao2dViews.TryGetValue(id, out var entry) || entry.Renderer == null) return;
            entry.Renderer.SetSlotDisplayIndex(slot, displayIndex, force);
        }

        /// <summary>移除 Hao2D 渲染组件（GameObject 保留，与 ClearAnimation 同模式）。</summary>
        public void Hao2DClear(int id)
        {
            if (!_hao2dViews.TryGetValue(id, out var entry)) return;
            _hao2dViews.Remove(id);
            if (entry.Renderer != null) UnityEngine.Object.Destroy(entry.Renderer);
        }

        /// <summary>销毁实体时回收（DestroyObject 会调）。</summary>
        private void DestroyHao2dForObject(int id)
        {
            if (!_hao2dViews.TryGetValue(id, out var entry)) return;
            _hao2dViews.Remove(id);
            // Renderer 随 GameObject 一起销毁，这里只清索引
        }

        private void QueueHao2dEvent(int id, string clip, string name)
        {
            _pendingHao2dEvents.Add(new PendingHao2dEvent { Id = id, Clip = clip, Name = name });
        }

        /// <summary>派发积压的 Hao2D 事件（HaoTSDriver 每帧调一次）。</summary>
        public void TickHao2d()
        {
            if (_pendingHao2dEvents.Count == 0) return;

            var callback = _hao2dEventListener;
            if (callback == null)
            {
                _pendingHao2dEvents.Clear();
                return;
            }

            var batch = _pendingHao2dEvents.ToArray();
            _pendingHao2dEvents.Clear();

            foreach (var evt in batch)
            {
                try
                {
                    callback(evt.Id, evt.Clip, evt.Name);
                }
                catch (Exception e)
                {
                    Debug.LogError("[HaoTS] Hao2D 事件回调异常：" + e);
                }
            }
        }
    }
}
