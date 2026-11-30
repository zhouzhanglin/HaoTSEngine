using Unity.Mathematics;
using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// 骨骼在**骨架空间**（= 角色本地空间）下的变换快照，用于挂点 / 跟随 / 对接外部系统。
    /// 不含组件所在 Transform 的位移 / 旋转 / 缩放，但三个组件的读取接口会乘上各自的单位换算
    /// （<see cref="Hao2DRenderer.unitScale"/> / <see cref="Hao2DUGUI.uiScale"/> / <see cref="Hao2DGpu.unitScale"/>），
    /// 因此拿到的位置可以直接当「角色子物体的 localPosition」用。
    /// </summary>
    public struct BoneLocalTransform
    {
        /// <summary>骨骼原点的位置（角色本地空间）。</summary>
        public Vector2 position;
        /// <summary>骨骼 X 轴的朝向（度，逆时针为正）：父骨骼与自身旋转的累积。</summary>
        public float rotation;
        /// <summary>累积缩放（X 为负 = 水平镜像）。</summary>
        public Vector2 scale;
    }

    /// <summary>
    /// 运行期骨架：持有纯数据 pose 缓冲（无 GameObject）。
    /// 由 AnimationPlayer 采样填充，UpdateFK 拓扑序单遍递推 worldMatrices，零 GC。
    /// </summary>
    public sealed class Skeleton
    {
        public Hao2DAsset asset;

        // pose 输入
        public float2[] localPos;
        public float[] localRot;
        public float2[] localScale;
        public float2[] localShear;       // Spine 专属：setup 里没有 shear，非 Spine 资源恒为 0

        // FK 输出
        public float4x4[] worldMatrices;
        public float[] worldRot;          // 供 inherit-aware FK 与子骨骼读取
        public float2[] worldScale;

        // 插槽状态
        public Color[] slotColors;
        public int[] slotDisplayIndex;
        public bool[] slotVisible;
        public int[] drawOrder;          // drawOrder[i] = 第 i 个绘制的 slot 索引

        /// <summary>
        /// 每插槽 setup 时的显示下标（工作副本）。默认取 asset.slots[i].defaultDisplayIndex；
        /// 组件在 MeshBuilder.Init 之后会把「当前皮肤解析过的下标」拷一份进来，换装也只改它。
        /// </summary>
        public int[] setupDisplayIndex;

        /// <summary>
        /// 当前皮肤解析出的 setup 显示下标（基准，只读；由组件从 MeshBuilder.SetupDisplayIndex 赋入）。
        /// 换装只改 <see cref="setupDisplayIndex"/>，取消换装时从这里取默认值。
        /// </summary>
        public int[] setupDisplayBase;

        /// <summary>
        /// 每插槽的「附件名 → 下标」表（由组件从 MeshBuilder.SlotAttachmentIndex 赋入，下标指向当前合并皮肤）。
        /// attachment 时间线的关键帧用附件名在这里解析，换皮肤后切到的附件才不是默认皮肤那一份。
        /// </summary>
        public System.Collections.Generic.Dictionary<string, int>[] slotAttIndex;

        // FFD：每插槽的当前顶点偏移（已展开为全长，或 null）
        public float[][] deformOffsets;
        public int[] deformOffsetBase;   // 偏移作用的起始顶点索引，-1 表示无

        int _boneCount;
        int _slotCount;

        // 运行期覆盖（换装 / 隐藏插槽）：换皮肤会重建 setupDisplayIndex，所以额外记下附件名，之后按名字重放
        string[] _slotAttOverrideName;   // 非空 = 该槽位被换装到这个附件名
        bool[] _slotVisOverride;         // 覆盖值（_hasSlotVisOverride[i] 为 true 时有效）
        bool[] _hasSlotVisOverride;
        int[] _slotDisplayOverride;      // 「强制显示下标」覆盖值（_hasSlotDisplayOverride[i] 为 true 时有效）；-1 = 不显示
        bool[] _hasSlotDisplayOverride;

        public void Init(Hao2DAsset a)
        {
            asset = a;
            _boneCount = a.bones != null ? a.bones.Length : 0;
            _slotCount = a.slots != null ? a.slots.Length : 0;

            localPos = new float2[_boneCount];
            localRot = new float[_boneCount];
            localScale = new float2[_boneCount];
            localShear = new float2[_boneCount];
            worldMatrices = new float4x4[_boneCount];
            worldRot = new float[_boneCount];
            worldScale = new float2[_boneCount];

            slotColors = new Color[_slotCount];
            slotDisplayIndex = new int[_slotCount];
            slotVisible = new bool[_slotCount];
            drawOrder = new int[_slotCount];
            deformOffsets = new float[_slotCount][];
            deformOffsetBase = new int[_slotCount];
            setupDisplayIndex = new int[_slotCount];
            for (int i = 0; i < _slotCount; ++i) setupDisplayIndex[i] = a.slots[i].defaultDisplayIndex;
            setupDisplayBase = new int[_slotCount];
            System.Array.Copy(setupDisplayIndex, setupDisplayBase, _slotCount);

            _slotAttOverrideName = new string[_slotCount];
            _slotVisOverride = new bool[_slotCount];
            _hasSlotVisOverride = new bool[_slotCount];
            _slotDisplayOverride = new int[_slotCount];
            _hasSlotDisplayOverride = new bool[_slotCount];

            SetToSetupPose();
        }

        public void SetToSetupPose()
        {
            for (int i = 0; i < _boneCount; ++i)
            {
                localPos[i] = asset.bones[i].localPosition;
                localRot[i] = asset.bones[i].rotation;
                localScale[i] = asset.bones[i].localScale;
                localShear[i] = asset.bones[i].localShear;      // setup 也可能带 shearX/shearY（非 Spine 资源恒为 0）
            }
            for (int i = 0; i < _slotCount; ++i)
            {
                slotColors[i] = asset.slots[i].color;
                slotDisplayIndex[i] = setupDisplayIndex[i];
                slotVisible[i] = SetupVisibleAt(i);     // 尊重 SetSlotVisible 的覆盖，否则 SetToSetupPose 会把隐藏的部件放出来
                deformOffsets[i] = null;
                deformOffsetBase[i] = -1;
            }
            for (int i = 0; i < _slotCount; ++i) drawOrder[i] = i;
            UpdateFK();
        }

        // 拷贝一份 pose（不含 FK 输出）用于 CrossFade 双 pose 混合
        public void CopyPoseTo(float2[] pos, float[] rot, float2[] scale, float2[] shear, Color[] sColor, int[] sDisp, bool[] sVis, int[] dOrder)
        {
            for (int i = 0; i < _boneCount; ++i) { pos[i] = localPos[i]; rot[i] = localRot[i]; scale[i] = localScale[i]; shear[i] = localShear[i]; }
            for (int i = 0; i < _slotCount; ++i) { sColor[i] = slotColors[i]; sDisp[i] = slotDisplayIndex[i]; sVis[i] = slotVisible[i]; dOrder[i] = drawOrder[i]; }
        }

        public void LerpPoseFrom(float2[] posA, float[] rotA, float2[] scaleA, float2[] shearA, Color[] sColA, int[] sDispA, bool[] sVisA, int[] dOrdA,
                                 float2[] posB, float[] rotB, float2[] scaleB, float2[] shearB, Color[] sColB, int[] sDispB, bool[] sVisB, int[] dOrdB,
                                 float t)
        {
            for (int i = 0; i < _boneCount; ++i)
            {
                localPos[i] = math.lerp(posA[i], posB[i], t);
                localRot[i] = Mathf.LerpAngle(rotA[i], rotB[i], t);
                localScale[i] = math.lerp(scaleA[i], scaleB[i], t);
                localShear[i] = new float2(Mathf.LerpAngle(shearA[i].x, shearB[i].x, t),
                                           Mathf.LerpAngle(shearA[i].y, shearB[i].y, t));
            }
            for (int i = 0; i < _slotCount; ++i)
            {
                slotColors[i] = Color.Lerp(sColA[i], sColB[i], t);
                slotDisplayIndex[i] = t < 0.5f ? sDispA[i] : sDispB[i];
                slotVisible[i] = t < 0.5f ? sVisA[i] : sVisB[i];
                drawOrder[i] = t < 0.5f ? dOrdA[i] : dOrdB[i];
            }
        }

        /// <summary>
        /// 把 setup 显示下标写进当前显示（换皮肤后重新解析过 setup 附件时调用）。
        /// 不播放动画、只显示 setup pose 的实例靠它立刻生效；有动画的实例下一帧 SetupTo 也会用同一份数据。
        /// </summary>
        public void ApplySetupDisplay()
        {
            for (int i = 0; i < _slotCount; ++i) slotDisplayIndex[i] = setupDisplayIndex[i];
        }

        // ============================== 运行期换装 / 隐藏插槽 ==============================
        //
        // 换装必须写在 setupDisplayIndex 上：AnimationPlayer 每帧都先 SetupTo（从它重置全部槽位）
        // 再采样动画，直接改 slotDisplayIndex 会在下一帧被冲掉。
        // 这里额外记下「附件名」，换皮肤重建 setupDisplayIndex 之后按名字重新解析（下标会变），
        // 所以换装设置不会被换肤冲掉。

        /// <summary>按名字找插槽下标；找不到返回 -1。</summary>
        public int FindSlotIndex(string slotName)
        {
            if (asset == null || asset.slots == null || string.IsNullOrEmpty(slotName)) return -1;
            for (int i = 0; i < asset.slots.Length; ++i)
                if (asset.slots[i].name == slotName) return i;
            return -1;
        }

        /// <summary>按名字找骨骼下标；找不到返回 -1。</summary>
        public int FindBoneIndex(string boneName)
        {
            if (asset == null || asset.bones == null || string.IsNullOrEmpty(boneName)) return -1;
            for (int i = 0; i < asset.bones.Length; ++i)
                if (asset.bones[i].name == boneName) return i;
            return -1;
        }

        /// <summary>
        /// 读某根骨骼在**骨架空间**下的变换（位置 / 旋转 / 缩放）；下标越界返回 false。
        /// 读的是**最近一次算出的**世界矩阵：组件每帧刷新姿态时都会重算（<see cref="AnimationPlayer"/> 采样后
        /// 调 <see cref="UpdateFK"/>），停止时是最后一次的姿势。
        /// 若你手动改过 pose 缓冲，请先调一次 <see cref="UpdateFK"/> 再读。
        /// </summary>
        public bool TryGetBone(int boneIndex, out BoneLocalTransform t)
        {
            if (worldMatrices == null || boneIndex < 0 || boneIndex >= worldMatrices.Length)
            {
                t = default;
                return false;
            }
            var m = worldMatrices[boneIndex];
            t = new BoneLocalTransform
            {
                // 平移取第 4 列（worldMatrices 是列主序）
                position = new Vector2(m.c3.x, m.c3.y),
                // worldRot 由 FK 填好 = atan2(c0.y, c0.x)，即骨骼 X 轴朝向（有 shear 时取的是实际可视朝向）
                rotation = (worldRot != null && boneIndex < worldRot.Length) ? worldRot[boneIndex] : 0f,
                scale = (worldScale != null && boneIndex < worldScale.Length)
                    ? new Vector2(worldScale[boneIndex].x, worldScale[boneIndex].y)
                    : Vector2.one,
            };
            return true;
        }

        /// <summary>按名字找「当前合并皮肤」里该插槽的附件下标；找不到返回 -1。</summary>
        public int FindAttachmentIndex(int slotIndex, string attachmentName)
        {
            var maps = slotAttIndex;
            if (maps == null || slotIndex < 0 || slotIndex >= maps.Length || string.IsNullOrEmpty(attachmentName)) return -1;
            var map = maps[slotIndex];
            return (map != null && map.TryGetValue(attachmentName, out var idx)) ? idx : -1;
        }

        /// <summary>
        /// 换装（按插槽名）：把该插槽显示的附件切成 <paramref name="attachmentName"/>（名字取自当前皮肤）。
        /// 需要组件初始化过（<c>slotAttIndex</c> 才有值）。插槽或附件名不存在时返回 false。
        /// </summary>
        public bool SetSlotAttachment(string slotName, string attachmentName)
        {
            return SetSlotAttachment(FindSlotIndex(slotName), attachmentName);
        }

        /// <summary>换装（按插槽下标 + 附件名）。</summary>
        public bool SetSlotAttachment(int slotIndex, string attachmentName)
        {
            if (setupDisplayIndex == null || slotIndex < 0 || slotIndex >= setupDisplayIndex.Length) return false;
            int idx = FindAttachmentIndex(slotIndex, attachmentName);
            if (idx < 0) return false;
            setupDisplayIndex[slotIndex] = idx;
            if (slotDisplayIndex != null && slotIndex < slotDisplayIndex.Length) slotDisplayIndex[slotIndex] = idx;   // 当前帧立即生效
            if (_slotAttOverrideName != null) _slotAttOverrideName[slotIndex] = attachmentName;                       // 换肤后按名字重放
            return true;
        }

        /// <summary>
        /// 换装（按附件下标，不做名字校验；下标用 <see cref="FindAttachmentIndex"/> 拿）。
        /// 下标越界时 MeshBuilder 会跳过该插槽（不会崩），但换肤后无法按名字重放。
        /// </summary>
        public bool SetSlotAttachment(int slotIndex, int attachmentIndex)
        {
            if (setupDisplayIndex == null || slotIndex < 0 || slotIndex >= setupDisplayIndex.Length) return false;
            if (attachmentIndex < 0) return false;
            setupDisplayIndex[slotIndex] = attachmentIndex;
            if (slotDisplayIndex != null && slotIndex < slotDisplayIndex.Length) slotDisplayIndex[slotIndex] = attachmentIndex;
            if (_slotAttOverrideName != null) _slotAttOverrideName[slotIndex] = NameOfAttachment(slotIndex, attachmentIndex);
            return true;
        }

        /// <summary>
        /// 取消换装，恢复该插槽在当前皮肤下的默认附件。默认值取 <see cref="setupDisplayBase"/>
        /// （组件换肤时赋入）；拿不到时回落 asset 里的 setup 附件名 / 默认下标。
        /// </summary>
        public bool ClearSlotAttachmentOverride(int slotIndex)
        {
            if (setupDisplayIndex == null || slotIndex < 0 || slotIndex >= setupDisplayIndex.Length) return false;
            if (_slotAttOverrideName != null) _slotAttOverrideName[slotIndex] = null;

            int di = -1;
            if (setupDisplayBase != null && slotIndex < setupDisplayBase.Length) di = setupDisplayBase[slotIndex];
            if (di < 0 && asset != null && asset.slots != null && slotIndex < asset.slots.Length)
            {
                di = asset.slots[slotIndex].defaultDisplayIndex;
                string want = asset.slots[slotIndex].setupAttachment;
                if (!string.IsNullOrEmpty(want))
                {
                    int byName = FindAttachmentIndex(slotIndex, want);
                    if (byName >= 0) di = byName;
                }
            }
            // di == -1 表示「setup 本来就不显示该槽位」（Spine 的特效槽：悬浮板 / 传送门 / 尘土 …），
            // 必须原样保留 —— 旧写法 `if (di < 0) di = 0;` 会把它退化成"显示第一个附件"，
            // 于是取消换装后这些本应隐藏的部件会突然冒出来。
            setupDisplayIndex[slotIndex] = di;
            if (slotDisplayIndex != null && slotIndex < slotDisplayIndex.Length) slotDisplayIndex[slotIndex] = di;
            return true;
        }

        /// <summary>隐藏 / 显示插槽（按名字）。</summary>
        public bool SetSlotVisible(string slotName, bool visible)
        {
            return SetSlotVisible(FindSlotIndex(slotName), visible);
        }

        /// <summary>
        /// 隐藏 / 显示插槽。动画的可见性轨道目前不参与采样，但 AnimationPlayer 采样时会把 slotVisible
        /// 重置为全可见，所以这里记下覆盖值，由组件在采样之后调用
        /// <see cref="ApplySlotVisibilityOverrides"/> 重放。
        /// </summary>
        public bool SetSlotVisible(int slotIndex, bool visible)
        {
            if (slotVisible == null || slotIndex < 0 || slotIndex >= slotVisible.Length) return false;
            if (_slotVisOverride == null || _hasSlotVisOverride == null) return false;
            _slotVisOverride[slotIndex] = visible;
            _hasSlotVisOverride[slotIndex] = true;
            slotVisible[slotIndex] = visible;
            return true;
        }

        /// <summary>取消某插槽的可见性覆盖（恢复为可见）。</summary>
        public void ClearSlotVisibleOverride(int slotIndex)
        {
            if (_hasSlotVisOverride == null || slotIndex < 0 || slotIndex >= _hasSlotVisOverride.Length) return;
            _hasSlotVisOverride[slotIndex] = false;
            if (slotVisible != null && slotIndex < slotVisible.Length) slotVisible[slotIndex] = true;
        }

        /// <summary>该插槽 setup 时的可见性（没有被 SetSlotVisible 覆盖过就是 true）。</summary>
        public bool SetupVisibleAt(int slotIndex)
        {
            if (_hasSlotVisOverride != null && slotIndex >= 0 && slotIndex < _hasSlotVisOverride.Length && _hasSlotVisOverride[slotIndex])
                return _slotVisOverride[slotIndex];
            return true;
        }

        /// <summary>
        /// 采样之后重放可见性覆盖（组件每帧在 AnimationPlayer.Update 之后调用）。
        /// 返回 true 表示有插槽的可见性被改回覆盖值 —— 组件据此标记"需要重建网格"，
        /// 否则动画停止 / 暂停时改动可见性不会重新构建。
        /// </summary>
        public bool ApplySlotVisibilityOverrides()
        {
            if (slotVisible == null || _hasSlotVisOverride == null || _slotVisOverride == null) return false;
            bool changed = false;
            int n = System.Math.Min(slotVisible.Length, _hasSlotVisOverride.Length);
            for (int i = 0; i < n; ++i)
            {
                if (!_hasSlotVisOverride[i]) continue;
                if (slotVisible[i] != _slotVisOverride[i]) { slotVisible[i] = _slotVisOverride[i]; changed = true; }
            }
            return changed;
        }

        /// <summary>
        /// 动态修改某插槽显示的附件下标（displayIndex，指向「当前合并皮肤」解析出的附件数组）；
        /// <c>-1</c> = 不显示任何附件（插槽仍在，只是没有内容）。
        ///
        /// <paramref name="force"/> = <c>false</c>（默认）：写 setup 显示下标 —— 动画每帧的 SetupTo 不会冲掉它，
        /// 但**当前动画在该插槽有 attachment 轨道时动画优先**（官方语义），与
        /// <see cref="SetSlotAttachment(int, int)"/> 走同一条路；区别是这里允许 -1（那条路不接受）。
        ///
        /// <paramref name="force"/> = <c>true</c>：额外记住覆盖值，由组件在动画采样**之后**重放
        /// （<see cref="ApplySlotDisplayOverrides"/>）—— **无视动画的 attachment 轨道**、且立即生效。
        /// 用于「播放中也要强制显示某个附件」（受击换脸、随机部件、装备预览…）。
        /// 取消用 <see cref="ClearSlotDisplayOverride(int)"/>。
        ///
        /// 插槽下标越界返回 false。
        /// </summary>
        public bool SetSlotDisplayIndex(int slotIndex, int displayIndex, bool force = false)
        {
            if (setupDisplayIndex == null || slotIndex < 0 || slotIndex >= setupDisplayIndex.Length) return false;
            setupDisplayIndex[slotIndex] = displayIndex;
            if (slotDisplayIndex != null && slotIndex < slotDisplayIndex.Length) slotDisplayIndex[slotIndex] = displayIndex;   // 当前帧立即生效
            // 换肤后按名字重放；-1 记 null（= 换肤后保持不显示）
            if (_slotAttOverrideName != null)
                _slotAttOverrideName[slotIndex] = displayIndex >= 0 ? NameOfAttachment(slotIndex, displayIndex) : null;
            if (force && _hasSlotDisplayOverride != null && _slotDisplayOverride != null)
            {
                _slotDisplayOverride[slotIndex] = displayIndex;
                _hasSlotDisplayOverride[slotIndex] = true;
            }
            return true;
        }

        /// <summary>按插槽名版：<see cref="FindSlotIndex"/> + <see cref="SetSlotDisplayIndex(int, int, bool)"/>。</summary>
        public bool SetSlotDisplayIndex(string slotName, int displayIndex, bool force = false)
        {
            return SetSlotDisplayIndex(FindSlotIndex(slotName), displayIndex, force);
        }

        /// <summary>取消「强制显示下标」覆盖（回到 setup 显示下标 = 皮肤默认值 / 非 force 版设置的值）。</summary>
        public bool ClearSlotDisplayOverride(int slotIndex)
        {
            if (_hasSlotDisplayOverride == null || slotIndex < 0 || slotIndex >= _hasSlotDisplayOverride.Length) return false;
            if (!_hasSlotDisplayOverride[slotIndex]) return false;
            _hasSlotDisplayOverride[slotIndex] = false;
            if (setupDisplayIndex != null && slotIndex < setupDisplayIndex.Length &&
                slotDisplayIndex != null && slotIndex < slotDisplayIndex.Length)
                slotDisplayIndex[slotIndex] = setupDisplayIndex[slotIndex];
            return true;
        }

        /// <summary>按插槽名版：取消「强制显示下标」覆盖。</summary>
        public bool ClearSlotDisplayOverride(string slotName)
        {
            return ClearSlotDisplayOverride(FindSlotIndex(slotName));
        }

        /// <summary>该插槽当前是否处于「强制显示下标」覆盖状态。</summary>
        public bool HasSlotDisplayOverride(int slotIndex)
        {
            return _hasSlotDisplayOverride != null && slotIndex >= 0 && slotIndex < _hasSlotDisplayOverride.Length
                && _hasSlotDisplayOverride[slotIndex];
        }

        /// <summary>读某插槽当前生效的显示下标（-1 = 无附件；插槽下标越界同样返回 -1）。</summary>
        public int GetSlotDisplayIndex(int slotIndex)
        {
            if (slotDisplayIndex == null || slotIndex < 0 || slotIndex >= slotDisplayIndex.Length) return -1;
            return slotDisplayIndex[slotIndex];
        }

        /// <summary>按插槽名读当前生效的显示下标；插槽名不存在返回 -1。</summary>
        public int GetSlotDisplayIndex(string slotName)
        {
            return GetSlotDisplayIndex(FindSlotIndex(slotName));
        }

        /// <summary>
        /// 采样之后重放「强制显示下标」覆盖（组件每帧在 AnimationPlayer.Update 之后调用）。
        /// 返回 true 表示有插槽的显示下标被改回覆盖值 —— 组件据此标记「需要重建网格」，
        /// 否则动画停止 / 暂停时改 displayIndex 不会重新构建。
        /// </summary>
        public bool ApplySlotDisplayOverrides()
        {
            if (slotDisplayIndex == null || _hasSlotDisplayOverride == null || _slotDisplayOverride == null) return false;
            bool changed = false;
            int n = System.Math.Min(slotDisplayIndex.Length, _hasSlotDisplayOverride.Length);
            for (int i = 0; i < n; ++i)
            {
                if (!_hasSlotDisplayOverride[i]) continue;
                if (slotDisplayIndex[i] != _slotDisplayOverride[i])
                {
                    slotDisplayIndex[i] = _slotDisplayOverride[i];
                    changed = true;
                }
            }
            return changed;
        }

        /// <summary>
        /// 换皮肤重建了 setupDisplayIndex / slotAttIndex 之后调用：按附件名在新皮肤里重新解析换装。
        /// 新皮肤里暂时没有该附件名时**保留记录**（换回有它的皮肤时会自动恢复），这一轮先回落成 setup 附件。
        /// </summary>
        public void ReapplySlotAttachmentOverrides()
        {
            if (_slotAttOverrideName == null || setupDisplayIndex == null) return;
            int n = System.Math.Min(_slotAttOverrideName.Length, setupDisplayIndex.Length);
            for (int i = 0; i < n; ++i)
            {
                string attName = _slotAttOverrideName[i];
                if (string.IsNullOrEmpty(attName)) continue;
                int idx = FindAttachmentIndex(i, attName);
                if (idx < 0) continue;      // 当前皮肤没有这个附件：保留记录，本轮用 setup 附件
                setupDisplayIndex[i] = idx;
                if (slotDisplayIndex != null && i < slotDisplayIndex.Length) slotDisplayIndex[i] = idx;
            }
            ApplySlotDisplayOverrides();    // 换肤重放会写 slotDisplayIndex，让「强制显示下标」覆盖重新压回去
        }

        /// <summary>反查附件名（拿不到名字表时返回 null，只影响换肤后的重放）。</summary>
        string NameOfAttachment(int slotIndex, int attachmentIndex)
        {
            var maps = slotAttIndex;
            if (maps == null || slotIndex < 0 || slotIndex >= maps.Length) return null;
            var map = maps[slotIndex];
            if (map == null) return null;
            foreach (var kv in map)
                if (kv.Value == attachmentIndex) return kv.Key;
            return null;
        }

        public void UpdateFK()
        {
            Hao2DMath.FK(asset.bones, localPos, localRot, localScale, localShear, worldMatrices, worldRot, worldScale);
        }

        /// <summary>
        /// 只重算 [startBone, 末尾) 的世界矩阵（拓扑序保证祖先下标更小，结果与全量 FK 相同）。
        /// IK 每旋转一根骨骼后调用它，避免每次都全量重算。
        /// </summary>
        public void UpdateFKFrom(int startBone)
        {
            if (startBone <= 0) { UpdateFK(); return; }
            Hao2DMath.FK(asset.bones, localPos, localRot, localScale, localShear, worldMatrices, worldRot, worldScale, startBone);
        }
    }
}
