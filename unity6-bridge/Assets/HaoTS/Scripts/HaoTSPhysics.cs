using System.Collections.Generic;
using System.Globalization;
using System.Text;
using UnityEngine;

#if UNITY_6000_0_OR_NEWER
// Unity 6 把 PhysicMaterial 改名为 PhysicsMaterial（旧名已废弃）
using HaoTSPhysicMaterial = UnityEngine.PhysicsMaterial;
using HaoTSPhysicMaterialCombine = UnityEngine.PhysicsMaterialCombine;
#else
// Unity 2022 及更早仍是旧名
using HaoTSPhysicMaterial = UnityEngine.PhysicMaterial;
using HaoTSPhysicMaterialCombine = UnityEngine.PhysicMaterialCombine;
#endif

namespace HaoTS
{
    /// <summary>
    /// Unity 自带物理（PhysX）桥接。
    ///
    /// 什么时候用：**Unity 端始终使用**（编辑器 / Android / iOS 同一套实现，验证一次即可）。
    /// Web 端仍然是 Rapier WASM —— 两端 API 一致，差别只在数值（PhysX ≠ Rapier），
    /// 所以游戏可以用 `physics.kind` 做分支。
    ///
    /// 坐标约定与 <see cref="SetTransform"/> 完全一致（右手系 three → 左手系 Unity）：
    /// 位置 `(-x, y, z)`，四元数 `(x, -y, -z, w)`。
    /// 所有入参都是 JS 坐标，出参也翻回 JS 坐标，JS 侧不需要再做镜像。
    ///
    /// 为什么读取用「批量字符串」：每帧回写 N 个刚体，如果每个刚体 7 次跨语言调用，
    /// N=50 就是 350 次/帧；`PhysicsReadPoses()` 一次返回全部，跨语言调用固定 1 次。
    /// </summary>
    public partial class HaoTSBridge
    {
        private class PhysicsBodyEntry
        {
            public int Handle;
            public int ObjectId;
            public GameObject Go;
            public Rigidbody Body;
            public bool Dynamic;
        }

        private readonly Dictionary<int, PhysicsBodyEntry> _physicsBodies =
            new Dictionary<int, PhysicsBodyEntry>();

        /// <summary>objectId → handle（用于 SetTransform 跳过、DestroyObject 连带销毁）</summary>
        private readonly Dictionary<int, int> _objectToPhysicsHandle = new Dictionary<int, int>();

        /// <summary>PhysicMaterial 按 (摩擦, 弹性) 缓存，避免每个刚体 new 一个</summary>
        private readonly Dictionary<int, HaoTSPhysicMaterial> _physicMaterials = new Dictionary<int, HaoTSPhysicMaterial>();

        private GameObject _physicsRoot;
        private RaycastHit _physicsHit;
        private int _physicsHitHandle;

        /// <summary>当前存活的刚体/碰撞体数量（诊断用）</summary>
        public int PhysicsBodyCount => _physicsBodies.Count;

        /// <summary>重力（JS 坐标，X 会镜像）</summary>
        public void PhysicsConfigure(float gx, float gy, float gz)
        {
            Physics.gravity = new Vector3(-gx, gy, gz);
        }

        /// <summary>
        /// 创建刚体。shape：`box`(a,b,c=半长) / `sphere`(a=半径) /
        /// `capsule`(a=半径,b=半高) / `plane`。objectId 为 0 表示不绑定实体。
        /// </summary>
        public void PhysicsCreateBody(
            int handle,
            int objectId,
            string shape,
            float a,
            float b,
            float c,
            string bodyType,
            float friction,
            float restitution,
            float linearDamping,
            float angularDamping,
            float mass,
            float px,
            float py,
            float pz,
            float qx,
            float qy,
            float qz,
            float qw)
        {
            if (_physicsBodies.ContainsKey(handle)) PhysicsDestroy(handle);

            GameObject go = null;
            if (objectId != 0 && _objects.TryGetValue(objectId, out var target) && target != null)
            {
                go = target;
            }

            if (go == null)
            {
                if (_physicsRoot == null)
                {
                    // 桥接是纯 C# 单例（不是 MonoBehaviour），这里没有宿主层级，直接放场景根
                    _physicsRoot = new GameObject("HaotsPhysics");
                }

                go = new GameObject("HaotsPhys_" + handle);
                go.transform.SetParent(_physicsRoot.transform, false);
            }

            // 先摆到最终位姿再加碰撞体：新实体此刻还在原点（场景要到下次 update 才同步），
            // 若在这里直接 AddCollider，多个刚体会在同一位置互相穿模，
            // PhysX 会在第一步用分离冲量把它们弹飞（实验台 stack 场景整塔炸开就是这么来的）。
            go.transform.position = new Vector3(-px, py, pz);
            go.transform.rotation = new Quaternion(qx, -qy, -qz, qw);

            var collider = AddCollider(go, shape, a, b, c);
            if (collider != null)
            {
                collider.sharedMaterial = GetPhysicMaterial(friction, restitution);
            }

            var entry = new PhysicsBodyEntry { Handle = handle, ObjectId = objectId, Go = go };

            if (bodyType == "dynamic" || bodyType == "kinematic")
            {
                var body = go.GetComponent<Rigidbody>();
                if (body == null) body = go.AddComponent<Rigidbody>();

                body.useGravity = bodyType == "dynamic";
                body.isKinematic = bodyType == "kinematic";
                SetDamping(body, linearDamping, angularDamping);

                // 显式质量：不设时 PhysX 默认 1kg，而 Rapier 按密度×体积算，跨端对比会差很多
                if (mass > 0f) body.mass = mass;

                entry.Body = body;
                entry.Dynamic = bodyType == "dynamic";
                body.detectCollisions = true;
            }

            _physicsBodies[handle] = entry;
            if (objectId != 0) _objectToPhysicsHandle[objectId] = handle;
        }

        /// <summary>销毁刚体（不移除视觉对象）</summary>
        public void PhysicsDestroy(int handle)
        {
            if (!_physicsBodies.TryGetValue(handle, out var entry)) return;
            _physicsBodies.Remove(handle);

            if (entry.ObjectId != 0 && _objectToPhysicsHandle.TryGetValue(entry.ObjectId, out var mapped) && mapped == handle)
            {
                _objectToPhysicsHandle.Remove(entry.ObjectId);
            }

            // 绑在实体上的：只摘物理组件，别把视觉对象删了。
            // Destroy 是延迟到帧末的，所以先把它们就地失效，避免「先删后加」期间
            // 同一对象上短暂出现两个刚体/碰撞体（会抖一下甚至穿模）。
            if (entry.ObjectId != 0 && entry.Go != null)
            {
                var body = entry.Go.GetComponent<Rigidbody>();
                if (body != null)
                {
                    body.detectCollisions = false;
                    body.isKinematic = true;
                    Object.Destroy(body);
                }

                foreach (var collider in entry.Go.GetComponents<Collider>())
                {
                    if (collider == null) continue;
                    collider.enabled = false;
                    Object.Destroy(collider);
                }

                return;
            }

            if (entry.Go != null) Object.Destroy(entry.Go);
        }

        // ---------------------------------------------------------------- 角色控制器

        /// <summary>
        /// 角色控制器（PhysX 的 CharacterController）。
        ///
        /// 与刚体的区别：位移由 JS 每帧调 <see cref="PhysicsMoveCharacter"/> 驱动，
        /// 不受重力/求解器影响，所以手感和数值都可控；垂直速度由 JS 侧积分。
        /// 胶囊**以实体原点为中心**（与 Rapier 的 capsule 刚体一致）。
        /// </summary>
        private class CharacterEntry
        {
            public int Handle;
            public int ObjectId;
            public GameObject Go;
            public CharacterController Controller;
        }

        private readonly Dictionary<int, CharacterEntry> _characters =
            new Dictionary<int, CharacterEntry>();

        /// <summary>objectId → character handle（SetTransform 跳过 / DestroyObject 连带销毁）</summary>
        private readonly Dictionary<int, int> _objectToCharacterHandle = new Dictionary<int, int>();

        /// <summary>存活的角色控制器数量（诊断用）</summary>
        public int PhysicsCharacterCount => _characters.Count;

        public void PhysicsCreateCharacter(
            int handle,
            int objectId,
            float radius,
            float height,
            float slopeLimit,
            float stepOffset,
            float px,
            float py,
            float pz)
        {
            if (_characters.ContainsKey(handle)) PhysicsDestroyCharacter(handle);

            GameObject go = null;
            if (objectId != 0 && _objects.TryGetValue(objectId, out var target) && target != null)
            {
                go = target;
            }

            if (go == null)
            {
                if (_physicsRoot == null) _physicsRoot = new GameObject("HaotsPhysics");
                go = new GameObject("HaotsChar_" + handle);
                go.transform.SetParent(_physicsRoot.transform, false);
            }
            else
            {
                // 同一对象上不能同时有 Rigidbody / 普通 Collider 与 CharacterController：
                // 先就地失效再删（Destroy 延迟到帧末，不失效会有一帧两个碰撞体）
                foreach (var body in go.GetComponents<Rigidbody>())
                {
                    if (body == null) continue;
                    body.detectCollisions = false;
                    body.isKinematic = true;
                    Object.Destroy(body);
                }

                foreach (var collider in go.GetComponents<Collider>())
                {
                    if (collider == null || collider is CharacterController) continue;
                    collider.enabled = false;
                    Object.Destroy(collider);
                }
            }

            go.transform.position = new Vector3(-px, py, pz);

            var controller = go.GetComponent<CharacterController>();
            if (controller == null) controller = go.AddComponent<CharacterController>();

            controller.enabled = true;
            controller.radius = Mathf.Max(0.05f, radius);
            controller.height = Mathf.Max(controller.radius * 2.05f, height);
            controller.center = Vector3.zero;
            controller.slopeLimit = Mathf.Clamp(slopeLimit, 1f, 89f);
            controller.stepOffset = Mathf.Max(0f, stepOffset);
            controller.skinWidth = 0.02f;
            controller.minMoveDistance = 0f;
            controller.enableOverlapRecovery = true;

            _characters[handle] = new CharacterEntry
            {
                Handle = handle,
                ObjectId = objectId,
                Go = go,
                Controller = controller,
            };

            if (objectId != 0) _objectToCharacterHandle[objectId] = handle;
        }

        /// <summary>
        /// 移动一步，返回位掩码：1 = 踩地，2 = 侧面受阻（墙），4 = 头顶受阻。
        /// 入参是 JS 坐标（X 会镜像）。
        /// </summary>
        public int PhysicsMoveCharacter(int handle, float dx, float dy, float dz)
        {
            if (!_characters.TryGetValue(handle, out var entry) || entry.Controller == null) return 0;

            var flags = entry.Controller.Move(new Vector3(-dx, dy, dz));

            var result = 0;
            if (entry.Controller.isGrounded) result |= 1;
            if ((flags & CollisionFlags.Sides) != 0) result |= 2;
            if ((flags & CollisionFlags.Above) != 0) result |= 4;
            return result;
        }

        /// <summary>
        /// 一次返回角色位置 `x,y,z`（已是 JS 坐标）。
        /// 每帧读位置走这一条：三个 getter 是 3 次跨语言调用，合并成 1 次。
        /// </summary>
        public string PhysicsCharacterPose(int handle)
        {
            var go = GetCharacterGo(handle);
            if (go == null) return string.Empty;

            var p = go.transform.position;
            return string.Concat(Num(-p.x), ",", Num(p.y), ",", Num(p.z));
        }

        /// <summary>
        /// 瞬移。CharacterController 会缓存内部位置，直接改 transform 不生效，
        /// 必须「关掉 → 改位置 → 打开」（同一帧内完成，不会有物理步进）。
        /// </summary>
        public void PhysicsCharacterSetPosition(int handle, float x, float y, float z)
        {
            if (!_characters.TryGetValue(handle, out var entry) || entry.Go == null) return;

            var controller = entry.Controller;
            var wasEnabled = controller != null && controller.enabled;
            if (controller != null) controller.enabled = false;
            entry.Go.transform.position = new Vector3(-x, y, z);
            if (controller != null) controller.enabled = wasEnabled;
        }

        public void PhysicsCharacterSetEnabled(int handle, bool enabled)
        {
            if (_characters.TryGetValue(handle, out var entry) && entry.Controller != null)
            {
                entry.Controller.enabled = enabled;
            }
        }

        public void PhysicsDestroyCharacter(int handle)
        {
            if (!_characters.TryGetValue(handle, out var entry)) return;
            _characters.Remove(handle);

            if (entry.ObjectId != 0 &&
                _objectToCharacterHandle.TryGetValue(entry.ObjectId, out var mapped) &&
                mapped == handle)
            {
                _objectToCharacterHandle.Remove(entry.ObjectId);
            }

            if (entry.Controller != null)
            {
                entry.Controller.enabled = false;
                Object.Destroy(entry.Controller);
            }

            // 绑在实体上的：只摘控制器，别删视觉对象
            if (entry.ObjectId == 0 && entry.Go != null) Object.Destroy(entry.Go);
        }

        private GameObject GetCharacterGo(int handle)
        {
            return _characters.TryGetValue(handle, out var entry) ? entry.Go : null;
        }

        /// <summary>该实体是否挂了角色控制器（此时位姿由 PhysX 决定，JS 的 SetTransform 不该覆盖位置）</summary>
        private bool HasCharacter(int objectId)
        {
            return _objectToCharacterHandle.ContainsKey(objectId);
        }

        // ---------------------------------------------------------------- 姿态

        public void PhysicsSetPosition(int handle, float x, float y, float z)
        {
            if (!_physicsBodies.TryGetValue(handle, out var entry) || entry.Go == null) return;

            var position = new Vector3(-x, y, z);
            if (entry.Body != null) entry.Body.position = position;
            else entry.Go.transform.position = position;
        }

        public void PhysicsSetRotation(int handle, float x, float y, float z, float w)
        {
            if (!_physicsBodies.TryGetValue(handle, out var entry) || entry.Go == null) return;

            var rotation = new Quaternion(x, -y, -z, w);
            if (entry.Body != null) entry.Body.rotation = rotation;
            else entry.Go.transform.rotation = rotation;
        }

        public float PhysicsGetPositionX(int handle) => GetGo(handle)?.transform.position.x * -1f ?? 0f;
        public float PhysicsGetPositionY(int handle) => GetGo(handle)?.transform.position.y ?? 0f;
        public float PhysicsGetPositionZ(int handle) => GetGo(handle)?.transform.position.z ?? 0f;

        public float PhysicsGetRotationX(int handle) => GetRotation(handle).x * -1f;
        public float PhysicsGetRotationY(int handle) => GetRotation(handle).y;
        public float PhysicsGetRotationZ(int handle) => GetRotation(handle).z;
        public float PhysicsGetRotationW(int handle) => GetRotation(handle).w;

        /// <summary>
        /// 一次返回所有刚体位姿：`handle,px,py,pz,qx,qy,qz,qw;...`（已是 JS 坐标）。
        /// 没有刚体时返回空串。
        /// </summary>
        public string PhysicsReadPoses()
        {
            if (_physicsBodies.Count == 0) return string.Empty;

            var builder = new StringBuilder(_physicsBodies.Count * 64);
            foreach (var entry in _physicsBodies.Values)
            {
                if (entry.Go == null) continue;

                var p = entry.Go.transform.position;
                var q = entry.Go.transform.rotation;

                builder
                    .Append(entry.Handle.ToString(CultureInfo.InvariantCulture)).Append(',')
                    .Append(Num(-p.x)).Append(',').Append(Num(p.y)).Append(',').Append(Num(p.z)).Append(',')
                    .Append(Num(-q.x)).Append(',').Append(Num(q.y)).Append(',').Append(Num(q.z)).Append(',')
                    .Append(Num(q.w)).Append(';');
            }

            return builder.ToString();
        }

        // ---------------------------------------------------------------- 速度 / 冲量

        public void PhysicsSetLinearVelocity(int handle, float x, float y, float z)
        {
            var body = GetBody(handle);
            if (body != null) SetLinearVelocity(body, new Vector3(-x, y, z));
        }

        public float PhysicsGetLinearVelocityX(int handle) => GetVelocityX(handle) * -1f;
        public float PhysicsGetLinearVelocityY(int handle) => GetVelocityY(handle);
        public float PhysicsGetLinearVelocityZ(int handle) => GetVelocityZ(handle);

        public void PhysicsSetAngularVelocity(int handle, float x, float y, float z)
        {
            var body = GetBody(handle);
            if (body != null) body.angularVelocity = new Vector3(-x, y, z);
        }

        public void PhysicsApplyImpulse(int handle, float x, float y, float z)
        {
            var body = GetBody(handle);
            if (body != null && !body.isKinematic) body.AddForce(new Vector3(-x, y, z), ForceMode.Impulse);
        }

        // ---------------------------------------------------------------- 射线

        /// <summary>射线检测（入参为 JS 坐标）。命中结果用下面的属性取。</summary>
        public bool PhysicsRaycast(
            float ox, float oy, float oz,
            float dx, float dy, float dz,
            float maxDistance)
        {
            var origin = new Vector3(-ox, oy, oz);
            var direction = new Vector3(-dx, dy, dz);

            if (!Physics.Raycast(origin, direction, out var hit, Mathf.Max(0.0001f, maxDistance)))
            {
                _physicsHitHandle = 0;
                return false;
            }

            _physicsHit = hit;
            _physicsHitHandle = FindHandleByCollider(hit.collider);
            return true;
        }

        public float PhysicsHitDistance => _physicsHit.distance;
        public float PhysicsHitPointX => -_physicsHit.point.x;
        public float PhysicsHitPointY => _physicsHit.point.y;
        public float PhysicsHitPointZ => _physicsHit.point.z;
        public float PhysicsHitNormalX => -_physicsHit.normal.x;
        public float PhysicsHitNormalY => _physicsHit.normal.y;
        public float PhysicsHitNormalZ => _physicsHit.normal.z;
        public int PhysicsHitBodyHandle => _physicsHitHandle;

        /// <summary>该实体是否挂了 dynamic 刚体（此时位姿由 PhysX 决定，JS 的 SetTransform 不该覆盖）</summary>
        private bool HasDynamicBody(int objectId)
        {
            return _objectToPhysicsHandle.TryGetValue(objectId, out var handle) &&
                   _physicsBodies.TryGetValue(handle, out var entry) &&
                   entry.Dynamic;
        }

        /// <summary>DestroyObject 时连带清掉物理（视觉对象已被销毁，这里只清索引）</summary>
        private void DestroyPhysicsForObject(int objectId)
        {
            // 角色控制器不挂在 _physicsBodies 里，单独清
            if (_objectToCharacterHandle.TryGetValue(objectId, out var characterHandle))
            {
                PhysicsDestroyCharacter(characterHandle);
            }

            if (!_objectToPhysicsHandle.TryGetValue(objectId, out var handle)) return;

            // 必须真正销毁刚体/碰撞体：GameObject 的 Destroy 要到帧末才生效，
            // 只删索引的话这一帧的射线与碰撞仍会命中已经「逻辑上销毁」的物体
            //（实验台里表现为：切场景后的射线打到上一个场景的残留物）。
            PhysicsDestroy(handle);
            _objectToPhysicsHandle.Remove(objectId);
        }

        // ---------------------------------------------------------------- 内部

        private Collider AddCollider(GameObject go, string shape, float a, float b, float c)
        {
            // 同一个对象上已有碰撞体就先就地失效再删（Destroy 延迟到帧末，
            // 不失效的话这一帧会有两个碰撞体同时参与模拟）
            foreach (var existing in go.GetComponents<Collider>())
            {
                if (existing == null) continue;
                existing.enabled = false;
                Object.Destroy(existing);
            }

            switch (shape)
            {
                case "sphere":
                {
                    var sphere = go.AddComponent<SphereCollider>();
                    sphere.radius = Mathf.Max(0.001f, a);
                    return sphere;
                }
                case "capsule":
                {
                    var capsule = go.AddComponent<CapsuleCollider>();
                    capsule.radius = Mathf.Max(0.001f, a);
                    capsule.height = Mathf.Max(capsule.radius * 2f, (b + a) * 2f);
                    return capsule;
                }
                case "plane":
                {
                    // 必须与 Rapier 的实现**逐参数**一致：`ColliderDesc.cuboid(100, 0.5, 100)`，
                    // 即全尺寸 200×1×200、中心在原点 → 顶面 y=0.5。
                    // 之前用「薄板 + 顶面贴 y=0」，两端所有静止高度都差 0.5（物理对齐实验台抓到的问题）。
                    var plane = go.AddComponent<BoxCollider>();
                    plane.size = new Vector3(200f, 1f, 200f);
                    plane.center = Vector3.zero;
                    return plane;
                }
                default:
                {
                    var box = go.AddComponent<BoxCollider>();
                    box.size = new Vector3(
                        Mathf.Max(0.001f, a * 2f),
                        Mathf.Max(0.001f, b * 2f),
                        Mathf.Max(0.001f, c * 2f));
                    return box;
                }
            }
        }

        private HaoTSPhysicMaterial GetPhysicMaterial(float friction, float restitution)
        {
            var key = Mathf.RoundToInt(friction * 1000f) * 100000 + Mathf.RoundToInt(restitution * 1000f);
            if (_physicMaterials.TryGetValue(key, out var cached) && cached != null) return cached;

            var material = new HaoTSPhysicMaterial("HaoTSPhys")
            {
                dynamicFriction = Mathf.Max(0f, friction),
                staticFriction = Mathf.Max(0f, friction),
                bounciness = Mathf.Clamp01(restitution),
                // 合并模式必须与 Rapier 的默认一致：两者都是「平均」。
                // 曾经写成 Maximum，地面(0) 与球(0.9) 合并成 0.9，弹跳高度比 Web 高 3 倍。
                frictionCombine = HaoTSPhysicMaterialCombine.Average,
                bounceCombine = HaoTSPhysicMaterialCombine.Average,
            };

            _physicMaterials[key] = material;
            return material;
        }

        private GameObject GetGo(int handle)
        {
            return _physicsBodies.TryGetValue(handle, out var entry) ? entry.Go : null;
        }

        private Rigidbody GetBody(int handle)
        {
            return _physicsBodies.TryGetValue(handle, out var entry) ? entry.Body : null;
        }

        private Quaternion GetRotation(int handle)
        {
            var go = GetGo(handle);
            return go != null ? go.transform.rotation : Quaternion.identity;
        }

        private int FindHandleByCollider(Collider collider)
        {
            if (collider == null) return 0;

            foreach (var pair in _physicsBodies)
            {
                if (pair.Value.Go == null) continue;
                if (pair.Value.Go == collider.gameObject) return pair.Key;
            }

            return 0;
        }

        private static string Num(float value)
        {
            // 必须用 InvariantCulture：某些设备区域设置会输出逗号小数点，JS 侧解析会错
            return value.ToString("R", CultureInfo.InvariantCulture);
        }

        // Unity 6 把 drag/velocity 重命名成了 damping/linearVelocity；
        // 两个工程的 Scripting Backend 都可能用到，这里按版本宏切换，避免任一侧编译失败。
        private static void SetDamping(Rigidbody body, float linear, float angular)
        {
#if UNITY_6000_0_OR_NEWER
            body.linearDamping = Mathf.Max(0f, linear);
            body.angularDamping = Mathf.Max(0f, angular);
#else
            body.drag = Mathf.Max(0f, linear);
            body.angularDrag = Mathf.Max(0f, angular);
#endif
        }

        private static void SetLinearVelocity(Rigidbody body, Vector3 value)
        {
#if UNITY_6000_0_OR_NEWER
            body.linearVelocity = value;
#else
            body.velocity = value;
#endif
        }

        private static Vector3 GetLinearVelocity(Rigidbody body)
        {
#if UNITY_6000_0_OR_NEWER
            return body.linearVelocity;
#else
            return body.velocity;
#endif
        }

        private float GetVelocityX(int handle)
        {
            var body = GetBody(handle);
            return body != null ? GetLinearVelocity(body).x : 0f;
        }

        private float GetVelocityY(int handle)
        {
            var body = GetBody(handle);
            return body != null ? GetLinearVelocity(body).y : 0f;
        }

        private float GetVelocityZ(int handle)
        {
            var body = GetBody(handle);
            return body != null ? GetLinearVelocity(body).z : 0f;
        }
    }
}
