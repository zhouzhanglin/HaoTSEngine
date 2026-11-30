using Unity.Mathematics;
using UnityEngine;

namespace Hao2D
{
    /// <summary>
    /// 物理约束求解器（Spine 4.3 同构）。
    ///
    /// 与编辑器 `src/core/constraints/physicsSolver.ts` 逐行对应：每帧先把「骨骼相对上一帧的位移」
    /// 按 inertia 注入偏移（受 limit 限制），再以 `step`（秒）为固定子步推进弹簧-阻尼系统，
    /// 不足一步的部分用 lag 线性回放，因此与渲染帧率无关。
    ///
    /// 与 Spine 的差别只有一处：Spine 直接改骨骼**世界矩阵**，这里把结果换算回 local 姿态
    /// （位置 / 旋转 / 缩放）后 `UpdateFKFrom` 续算后代 —— Hao2D 的骨骼是 TRS + shear，没有
    /// 可自由回写的 2x3 世界矩阵。对位移 / 旋转 / 缩放通道等价；`shearX` 近似折算成旋转。
    ///
    /// 状态是持久的：切动画 / Seek / 回 setup 时必须调用 <see cref="Reset"/>。
    /// </summary>
    public sealed class PhysicsSolver
    {
        struct State
        {
            public float remaining;
            public bool reset;
            public float ux, uy, cx, cy, tx, ty;
            public float xOffset, xLag, xVelocity;
            public float yOffset, yLag, yVelocity;
            public float rotateOffset, rotateLag, rotateVelocity;
            public float scaleOffset, scaleLag, scaleVelocity;
        }

        /// <summary>单帧累积的仿真时间上限（秒）：卡顿后不要一次补算成千上万个子步。</summary>
        public const float MaxDelta = 0.5f;

        PhysicsData[] _data;
        State[] _states;

        public int Count { get { return _data != null ? _data.Length : 0; } }

        /// <summary>绑定资源（可在资源变化后重复调用；会清空全部状态）。</summary>
        public void Init(Hao2DAsset asset)
        {
            _data = asset != null && asset.physics != null ? asset.physics : System.Array.Empty<PhysicsData>();
            _states = new State[_data.Length];
            Reset();
        }

        /// <summary>清空全部仿真状态（切动画 / Seek / 回 setup / 换皮肤时调用）。</summary>
        public void Reset()
        {
            if (_states == null) return;
            for (int i = 0; i < _states.Length; ++i)
            {
                _states[i].reset = true;
                _states[i].remaining = 0f;
            }
        }

        /// <summary>
        /// 重播 / 跳转后**重新对齐**仿真基准，但不丢弃已有偏移。
        ///
        /// 为什么需要：物理的旋转通道靠「上一帧的骨骼末端方向」推断当前速度。动画重播时骨骼姿态会
        /// 瞬间跳到第 0 帧，如果沿用旧的末端缓存，这个差值会被当成一次巨大的运动，于是头发 / 裙摆
        /// 被瞬间甩一下 —— 看起来就是「重置感」。这里把缓存刷到新姿态、清掉速度与余量，
        /// 偏移（已经甩开的量）保留，于是重播是连续的，而不是把物理状态清零。
        /// </summary>
        public void Reseed(Skeleton skel)
        {
            if (_states == null || _data == null || skel == null || skel.asset == null || skel.asset.bones == null) return;
            int boneCount = skel.asset.bones.Length;
            for (int i = 0; i < _data.Length; ++i)
            {
                int bone = _data[i].boneIndex;
                if (bone < 0 || bone >= boneCount) continue;
                var st = _states[i];
                float x = skel.worldMatrices[bone].c3.x;
                float y = skel.worldMatrices[bone].c3.y;
                st.ux = x;
                st.uy = y;
                st.cx = x;
                st.cy = y;
                st.tx = skel.asset.bones[bone].length * skel.worldMatrices[bone].c0.x;
                st.ty = skel.asset.bones[bone].length * skel.worldMatrices[bone].c0.y;
                // 位置突变不该变成冲量：速度与子步余量清零，偏移保留
                st.xVelocity = 0f;
                st.yVelocity = 0f;
                st.rotateVelocity = 0f;
                st.scaleVelocity = 0f;
                st.remaining = 0f;
                _states[i] = st;
            }
        }

        /// <summary>只清空某一条约束（动画里的「重置」帧用）。</summary>
        public void ResetAt(int index)
        {
            if (_states == null || index < 0 || index >= _states.Length) return;
            _states[index].reset = true;
            _states[index].remaining = 0f;
        }

        /// <summary>
        /// 推进一帧。
        /// </summary>
        /// <param name="overrides">长度 = Count × 7 的轨道覆盖值（NaN = 用约束静态值），
        /// 参数顺序 inertia / strength / damping / mass / wind / gravity / mix。</param>
        /// <param name="global">长度 7 的全局轨道值（NaN = 没有全局轨道）。</param>
        public void Step(Skeleton skel, float dt, float[] overrides, float[] global)
        {
            if (skel == null || _states == null || _states.Length == 0) return;
            if (!(dt > 0f)) dt = 0f;
            if (dt > MaxDelta) dt = MaxDelta;

            float windX = 1f, windY = 0f, gravityX = 0f, gravityY = 1f;
            if (skel.asset != null)
            {
                windX = skel.asset.windX;
                windY = skel.asset.windY;
                gravityX = skel.asset.gravityX;
                gravityY = skel.asset.gravityY;
            }

            int boneCount = skel.asset != null && skel.asset.bones != null ? skel.asset.bones.Length : 0;
            for (int i = 0; i < _data.Length; ++i)
            {
                var data = _data[i];
                if (data.boneIndex < 0 || data.boneIndex >= boneCount) continue;
                StepOne(skel, ref data, ref _states[i], i, overrides, global, dt, windX, windY, gravityX, gravityY);
            }
        }

        void StepOne(
            Skeleton skel,
            ref PhysicsData data,
            ref State state,
            int index,
            float[] overrides,
            float[] global,
            float delta,
            float windX,
            float windY,
            float gravityX,
            float gravityY)
        {
            var p = ResolveParams(ref data, index, overrides, global);
            float mix = p.mix;
            if (mix == 0f) return;

            bool useX = data.x > 0f;
            bool useY = data.y > 0f;
            bool rotateOrShearX = data.rotate > 0f || data.shearX > 0f;
            bool useScaleX = data.scaleX > 0f;
            float step = Mathf.Max(1e-4f, data.step);
            float limit = Mathf.Max(0f, data.limit);
            float massInverse = 1f / (p.mass > 0f ? p.mass : 1f);

            int bone = data.boneIndex;
            int o = bone * 16;
            float bx = skel.worldMatrices[bone].c3.x;
            float by = skel.worldMatrices[bone].c3.y;
            float m00 = skel.worldMatrices[bone].c0.x;
            float m10 = skel.worldMatrices[bone].c0.y;
            float boneAngle = Mathf.Atan2(m10, m00);
            float worldScaleX = Mathf.Sqrt(skel.worldMatrices[bone].c0.x * skel.worldMatrices[bone].c0.x +
                                           skel.worldMatrices[bone].c0.y * skel.worldMatrices[bone].c0.y);
            float worldScaleY = Mathf.Sqrt(skel.worldMatrices[bone].c1.x * skel.worldMatrices[bone].c1.x +
                                           skel.worldMatrices[bone].c1.y * skel.worldMatrices[bone].c1.y);
            if (worldScaleX <= 0f) worldScaleX = 1f;
            if (worldScaleY <= 0f) worldScaleY = 1f;

            float boneLength = skel.asset.bones[bone].length;

            if (state.reset)
            {
                state.reset = false;
                state.ux = bx;
                state.uy = by;
                state.cx = bx;
                state.cy = by;
                state.tx = boneLength * m00;
                state.ty = boneLength * m10;
                return;
            }

            float aa = state.remaining;
            state.remaining += delta;

            float qx = limit * delta * Mathf.Abs(worldScaleX);
            float qy = limit * delta * Mathf.Abs(worldScaleY);
            float inertia = p.inertia;
            const float f = 1f;   // referenceScale：Hao2D 没有骨架级缩放

            float a = state.remaining;
            float dampingFactor = -1f;
            float massTerm = 0f;
            float strengthTerm = 0f;
            float z = 0f;
            float angle = boneAngle;
            float cos = Mathf.Cos(angle);
            float sin = Mathf.Sin(angle);

            if (useX || useY)
            {
                if (useX)
                {
                    float u = (state.ux - bx) * inertia;
                    state.xOffset += u > qx ? qx : u < -qx ? -qx : u;
                    state.ux = bx;
                }
                if (useY)
                {
                    float u = (state.uy - by) * inertia;
                    state.yOffset += u > qy ? qy : u < -qy ? -qy : u;
                    state.uy = by;
                }
                if (a >= step)
                {
                    float xs = state.xOffset;
                    float ys = state.yOffset;
                    dampingFactor = Mathf.Pow(p.damping, 60f * step);
                    massTerm = step * massInverse;
                    strengthTerm = p.strength;
                    float w = f * p.wind;
                    float g = f * p.gravity;
                    float ax = w * windX + g * gravityX;
                    float ay = w * windY + g * gravityY;
                    do
                    {
                        if (useX)
                        {
                            state.xVelocity += (ax - state.xOffset * strengthTerm) * massTerm;
                            state.xOffset += state.xVelocity * step;
                            state.xVelocity *= dampingFactor;
                        }
                        if (useY)
                        {
                            state.yVelocity -= (ay + state.yOffset * strengthTerm) * massTerm;
                            state.yOffset += state.yVelocity * step;
                            state.yVelocity *= dampingFactor;
                        }
                        a -= step;
                    } while (a >= step);
                    state.xLag = state.xOffset - xs;
                    state.yLag = state.yOffset - ys;
                }
                z = Mathf.Max(0f, 1f - a / step);
                if (useX) ApplyWorldTranslate(skel, bone, (state.xOffset - state.xLag * z) * mix * data.x, 0f);
                if (useY) ApplyWorldTranslate(skel, bone, 0f, (state.yOffset - state.yLag * z) * mix * data.y);
            }

            if (rotateOrShearX || useScaleX)
            {
                float dx = state.cx - skel.worldMatrices[bone].c3.x;
                float dy = state.cy - skel.worldMatrices[bone].c3.y;
                dx = dx > qx ? qx : dx < -qx ? -qx : dx;
                dy = dy > qy ? qy : dy < -qy ? -qy : dy;

                a = state.remaining;
                float rotateMix = 0f;
                if (rotateOrShearX)
                {
                    rotateMix = (data.rotate + data.shearX) * mix;
                    z = state.rotateLag * Mathf.Max(0f, 1f - aa / step);
                    float r = Mathf.Atan2(dy + state.ty, dx + state.tx) - angle - (state.rotateOffset - z) * rotateMix;
                    const float invPi2 = 1f / (Mathf.PI * 2f);
                    r -= Mathf.Ceil(r * invPi2 - 0.5f) * Mathf.PI * 2f;
                    state.rotateOffset += r * inertia;
                    r = (state.rotateOffset - z) * rotateMix + angle;
                    cos = Mathf.Cos(r);
                    sin = Mathf.Sin(r);
                    if (useScaleX)
                    {
                        float len = boneLength * worldScaleX;
                        if (len > 0f) state.scaleOffset += (dx * cos + dy * sin) * inertia / len;
                    }
                }
                else
                {
                    cos = Mathf.Cos(angle);
                    sin = Mathf.Sin(angle);
                    float len = boneLength * worldScaleX - state.scaleLag * Mathf.Max(0f, 1f - aa / step);
                    if (len > 0f) state.scaleOffset += (dx * cos + dy * sin) * inertia / len;
                }

                if (a >= step)
                {
                    if (dampingFactor == -1f)
                    {
                        dampingFactor = Mathf.Pow(p.damping, 60f * step);
                        massTerm = step * massInverse;
                        strengthTerm = p.strength;
                    }
                    float ax = p.wind * windX + p.gravity * gravityX;
                    float ay = p.wind * windY + p.gravity * gravityY;
                    float rs = state.rotateOffset;
                    float ss = state.scaleOffset;
                    float h = boneLength / f;
                    while (true)
                    {
                        a -= step;
                        if (useScaleX)
                        {
                            state.scaleVelocity += (ax * cos - ay * sin - state.scaleOffset * strengthTerm) * massTerm;
                            state.scaleOffset += state.scaleVelocity * step;
                            state.scaleVelocity *= dampingFactor;
                        }
                        if (rotateOrShearX)
                        {
                            state.rotateVelocity -= ((ax * sin + ay * cos) * h + state.rotateOffset * strengthTerm) * massTerm;
                            state.rotateOffset += state.rotateVelocity * step;
                            state.rotateVelocity *= dampingFactor;
                            if (a < step) break;
                            float r = state.rotateOffset * rotateMix + angle;
                            cos = Mathf.Cos(r);
                            sin = Mathf.Sin(r);
                        }
                        else if (a < step) break;
                    }
                    state.rotateLag = state.rotateOffset - rs;
                    state.scaleLag = state.scaleOffset - ss;
                }
                z = Mathf.Max(0f, 1f - a / step);
            }

            state.remaining = a;

            if (rotateOrShearX)
            {
                float offset = (state.rotateOffset - state.rotateLag * z) * mix;
                ApplyWorldRotate(skel, bone, offset * data.rotate);
                if (data.shearX > 0f) ApplyWorldRotate(skel, bone, offset * data.shearX);
            }
            if (useScaleX)
            {
                float s = 1f + (state.scaleOffset - state.scaleLag * z) * mix * data.scaleX;
                if (data.scaleYMode == 2)
                {
                    float abs = Mathf.Abs(s);
                    s = abs >= 0.7f ? 1f / abs : 4f - 3.67347f * abs;
                }
                var scale = skel.localScale[bone];
                scale.x *= s;
                if (data.scaleYMode != 0) scale.y *= s;
                skel.localScale[bone] = scale;
            }

            int oo = bone * 16;
            state.cx = skel.worldMatrices[bone].c3.x;
            state.cy = skel.worldMatrices[bone].c3.y;
            state.tx = boneLength * skel.worldMatrices[bone].c0.x;
            state.ty = boneLength * skel.worldMatrices[bone].c0.y;
        }

        static PhysicsParams ResolveParams(ref PhysicsData data, int index, float[] overrides, float[] global)
        {
            var p = PhysicsParams.From(data);
            if (overrides != null)
            {
                int b = index * 7;
                if (b + 6 < overrides.Length)
                {
                    if (!float.IsNaN(overrides[b + 0])) p.inertia = overrides[b + 0];
                    if (!float.IsNaN(overrides[b + 1])) p.strength = overrides[b + 1];
                    if (!float.IsNaN(overrides[b + 2])) p.damping = overrides[b + 2];
                    if (!float.IsNaN(overrides[b + 3])) p.mass = overrides[b + 3];
                    if (!float.IsNaN(overrides[b + 4])) p.wind = overrides[b + 4];
                    if (!float.IsNaN(overrides[b + 5])) p.gravity = overrides[b + 5];
                    if (!float.IsNaN(overrides[b + 6])) p.mix = overrides[b + 6];
                }
            }
            if (global != null && global.Length >= 7)
            {
                if (data.inertiaGlobal && !float.IsNaN(global[0])) p.inertia = global[0];
                if (data.strengthGlobal && !float.IsNaN(global[1])) p.strength = global[1];
                if (data.dampingGlobal && !float.IsNaN(global[2])) p.damping = global[2];
                if (data.massGlobal && !float.IsNaN(global[3])) p.mass = global[3];
                if (data.windGlobal && !float.IsNaN(global[4])) p.wind = global[4];
                if (data.gravityGlobal && !float.IsNaN(global[5])) p.gravity = global[5];
                if (data.mixGlobal && !float.IsNaN(global[6])) p.mix = global[6];
            }
            return p;
        }

        /// <summary>世界位移 → 父空间位移写回 localPos。</summary>
        static void ApplyWorldTranslate(Skeleton skel, int bone, float dx, float dy)
        {
            if (dx == 0f && dy == 0f) return;
            int parent = skel.asset.bones[bone].parentIndex;
            float lx = dx;
            float ly = dy;
            if (parent >= 0)
            {
                var pm = skel.worldMatrices[parent];
                float pa = pm.c0.x, pb = pm.c1.x, pc = pm.c0.y, pd = pm.c1.y;
                float det = pa * pd - pb * pc;
                if (Mathf.Abs(det) > 1e-8f)
                {
                    lx = (pd * dx - pb * dy) / det;
                    ly = (-pc * dx + pa * dy) / det;
                }
            }
            skel.localPos[bone] += new float2(lx, ly);
            skel.UpdateFKFrom(bone);
        }

        /// <summary>世界旋转增量（弧度）→ localRot（均匀缩放时等价）。</summary>
        static void ApplyWorldRotate(Skeleton skel, int bone, float deltaRad)
        {
            if (deltaRad == 0f) return;
            skel.localRot[bone] += deltaRad * Mathf.Rad2Deg;
            skel.UpdateFKFrom(bone);
        }
    }
}
