using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

namespace HaoTS
{
    /// <summary>
    /// TS ↔ C# 桥接层（场景/输入/资源/音频部分）。
    ///
    /// 设计原则：
    /// 1. 每个实体对应一个根 GameObject（承接 transform），视觉网格放在子节点 Visual 上，
    ///    这样"模型尺寸"与"实体缩放"互不干扰。
    /// 2. 所有方法都是标量参数，避免数组/结构体编组开销。
    /// 3. 相机朝向做 180° 偏航补偿（框架约定 -Z 为前方，Unity 为 +Z）。
    /// </summary>
    public partial class HaoTSBridge
    {
        public static HaoTSBridge Instance { get; } = new HaoTSBridge();

        static HaoTSBridge()
        {
            // 与 three 的 renderer.toneMappingExposure 对齐（three 侧为 1.0）
            Shader.SetGlobalFloat("_HaoTSExposure", 1f);
        }

        /// <summary>
        /// three.js 的漫反射 BRDF 含 1/π（BRDF_Lambert = albedo/π），
        /// 而 URP 的 LightingLambert 是 lightColor * NdotL（无 1/π）。
        /// 因此同一个 intensity 数值，Unity 会亮 π 倍。这里统一换算，保证两端光照量级一致。
        /// </summary>
        private const float ThreeToUnityLightScale = 1f / Mathf.PI;

        /// <summary>由 HaoTSDriver 注入：C# 点击 UI 时回调 JS</summary>
        public static Action<int> OnUIClick;

        /// <summary>
        /// 「渲染进 UI 的 3D 模型」专用层（与 TS 侧 core 的 UI_MODEL_PREVIEW_LAYER 一致，
        /// ProjectSettings 里命名为 HaoTSUIModelPreview）。缺省剔除掩码排除它，
        /// 预览模型只被显式要求该层的相机看到。
        /// </summary>
        private const int UiModelPreviewLayer = 30;

        private readonly Dictionary<int, GameObject> _objects = new Dictionary<int, GameObject>();
        private readonly Dictionary<string, KeyCode> _keyMap = new Dictionary<string, KeyCode>();
        private readonly Dictionary<int, AudioSource> _audioHandles = new Dictionary<int, AudioSource>();

        /// <summary>相机实体 id → 离屏 RenderTexture（RawImage 以 rt://<id> 引用）</summary>
        private readonly Dictionary<int, RenderTexture> _renderTextures = new Dictionary<int, RenderTexture>();

        /// <summary>
        /// AudioClip 缓存：PlayAudio 每帧可能被调用多次，Resources.Load 每次都走一遍资源系统太贵。
        /// 音效资源随包体常驻，缓存不释放；停止播放只销毁临时 AudioSource。
        /// </summary>
        private readonly Dictionary<string, AudioClip> _clipCache = new Dictionary<string, AudioClip>();

        private Material _baseMaterial;
        private Transform _audioRoot;
        private int _nextAudioHandle = 1;
        private float _masterVolume = 1f;

        private float _lastMouseX;
        private float _lastMouseY;
        private float _deltaX;
        private float _deltaY;
        /// <summary>是否已有鼠标位置基准（第一帧不算增量）</summary>
        private bool _hasLastMouse;

        private Vector2 _pointerPosition;
        private Vector2 _pointerDownPosition;
        /// <summary>上次记录的 UI 面板尺寸（用于分辨率变化的诊断日志）</summary>
        private Vector2 _lastPanelSize;
        private int _panelSizeLogs;
        /// <summary>指针换算的诊断日志条数（只打前几次）</summary>
        private int _pointerLogs;
        private bool _pointerPressed;
        private bool _pointerReleased;
        /// <summary>按下的帧号（-1 表示没有待确认的按下）</summary>
        private int _pendingPressFrame = -1;
        private Vector2 _pendingDownPosition;
        /// <summary>本帧触摸列表（fingerId 透传给 UGUI 事件流）</summary>
        private readonly List<Touch> _touches = new List<Touch>();

        private bool _hasAmbient;
        private Color _ambientColor;
        private SphericalHarmonicsL2 _ambientProbe;
        private float _lastAmbientFix = -10f;
        private float _ambientForceUntil;
        private int _ambientLogCount;

        private Camera _camera;
        private AudioListener _audioListener;
        private float _lastAudioFix = -10f;

        private void EnsureInitialized()
        {
            if (_baseMaterial != null) return;

            // 用一个临时内置立方体取得当前渲染管线（内置管线 / URP）的默认材质
            var probe = GameObject.CreatePrimitive(PrimitiveType.Cube);
            _baseMaterial = probe.GetComponent<Renderer>().sharedMaterial;
            UnityEngine.Object.Destroy(probe);

            BuildKeyMap();
        }

        private void BuildKeyMap()
        {
            for (var i = 0; i < 26; i++)
            {
                _keyMap["Key" + (char)('A' + i)] = (KeyCode)((int)KeyCode.A + i);
            }
            for (var i = 0; i < 10; i++)
            {
                _keyMap["Digit" + i] = (KeyCode)((int)KeyCode.Alpha0 + i);
            }
            _keyMap["Space"] = KeyCode.Space;
            _keyMap["Enter"] = KeyCode.Return;
            _keyMap["Escape"] = KeyCode.Escape;
            _keyMap["Tab"] = KeyCode.Tab;
            _keyMap["ShiftLeft"] = KeyCode.LeftShift;
            _keyMap["ControlLeft"] = KeyCode.LeftControl;
            _keyMap["AltLeft"] = KeyCode.LeftAlt;
            _keyMap["ArrowUp"] = KeyCode.UpArrow;
            _keyMap["ArrowDown"] = KeyCode.DownArrow;
            _keyMap["ArrowLeft"] = KeyCode.LeftArrow;
            _keyMap["ArrowRight"] = KeyCode.RightArrow;
            _keyMap["Backspace"] = KeyCode.Backspace;
            _keyMap["Delete"] = KeyCode.Delete;
            _keyMap["Home"] = KeyCode.Home;
            _keyMap["End"] = KeyCode.End;
        }

        public void Log(string message)
        {
            Debug.Log("[HaoTS] " + message);
        }

        // ---------------------------------------------------------------- 场景

        public void CreateObject(int id, string kind, string assetPath, float sizeX, float sizeY, float sizeZ)
        {
            EnsureInitialized();

            if (!_objects.TryGetValue(id, out var go) || go == null)
            {
                go = new GameObject("Haots_" + id);
                _objects[id] = go;
            }

            var visual = EnsureVisual(go);
            var size = new Vector3(
                Mathf.Max(sizeX, 0.001f),
                Mathf.Max(sizeY, 0.001f),
                Mathf.Max(sizeZ, 0.001f));

            switch (kind)
            {
                case "box":
                    ApplyPrimitive(visual, PrimitiveType.Cube, size);
                    break;
                case "sphere":
                    ApplyPrimitive(visual, PrimitiveType.Sphere, size.x * Vector3.one);
                    break;
                case "cylinder":
                    // Unity 圆柱高 2、直径 1
                    ApplyPrimitive(visual, PrimitiveType.Cylinder,
                        new Vector3(size.x, size.y * 0.5f, size.x));
                    break;
                case "capsule":
                    ApplyPrimitive(visual, PrimitiveType.Capsule,
                        new Vector3(size.x, size.y * 0.5f, size.x));
                    break;
                case "quad":
                    // XY 平面（朝向 +Z），配合公告牌朝向相机
                    ApplyPrimitive(visual, PrimitiveType.Quad, new Vector3(size.x, size.y, 1f));
                    break;
                case "plane":
                    // Unity 内置 Plane 为 10x10，位于 XZ 平面
                    ApplyPrimitive(visual, PrimitiveType.Plane,
                        new Vector3(size.x / 10f, 1f, size.z / 10f));
                    break;
                case "cone":
                    ApplyCone(visual, size);
                    break;
                case "model":
                    ApplyModel(visual, assetPath);
                    break;
                default:
                    var emptyFilter = visual.GetComponent<MeshFilter>();
                    if (emptyFilter != null) emptyFilter.sharedMesh = null;
                    break;
            }
        }

        public void DestroyObject(int id)
        {
            if (!_objects.TryGetValue(id, out var go)) return;
            _objects.Remove(id);
            _unlitObjects.Remove(id);
            _vertexColorObjects.Remove(id);
            // 线段子节点随父节点一起销毁；实例化是即时绘制，清索引即可
            _lineObjects.Remove(id);
            _instances.Remove(id);
            ReleaseRenderTexture(id);
            DestroyAnimationForObject(id);
            // Hao2D 渲染组件的索引也要跟着清（组件随 GameObject 一起销毁）
            DestroyHao2dForObject(id);
            // 物理索引也要跟着清：handle 已随 GameObject 一起没了，留着会残留到下一局
            DestroyPhysicsForObject(id);
            if (go != null) UnityEngine.Object.Destroy(go);
        }

        public void SetActive(int id, bool active)
        {
            if (_objects.TryGetValue(id, out var go) && go != null) go.SetActive(active);
        }

        public void SetTransform(int id, float px, float py, float pz,
            float rx, float ry, float rz, float rw,
            float sx, float sy, float sz)
        {
            if (!_objects.TryGetValue(id, out var go) || go == null) return;

            var t = go.transform;

            // 挂了 dynamic 刚体 / 角色控制器的实体，位姿由 PhysX 决定：JS 每帧回写的是物理结果，
            // 若再写回 transform 会与 Rigidbody / CharacterController 抢控制权（抖动 / 瞬移），只同步缩放即可。
            if (HasDynamicBody(id) || HasCharacter(id))
            {
                t.localScale = new Vector3(sx, sy, sz);
                return;
            }

            // ---- 世界镜像映射：右手系(three) → 左手系(Unity) ----
            //
            // Unity 相机前方是 +Z 而框架约定 -Z，桥接只能靠 180° 偏航补偿，
            // 其结果会让相机 right 反号 —— 画面整体左右镜像（两端的树会长在相反侧）。
            // 这里对「位置」和「旋转」统一做一次 X 轴镜像，把画面翻回来：
            //   位置:  (x, y, z) → (-x, y, z)
            //   旋转:  (x, y, z, w) → (x, -y, -z, w)   // 等价于 M·R·M，M = diag(-1,1,1)
            //
            // 注意这是「挪位置」而不是「镜像几何体」，所以三角形绕序不变，
            // 不需要改背面剔除；本项目所有图元（box/sphere/capsule/cylinder/cone）都是对称体，镜像无副作用。
            t.localPosition = new Vector3(-px, py, pz);

            var rotation = new Quaternion(rx, -ry, -rz, rw);

            // 相机：框架前方为 -Z，Unity 相机前方为 +Z，再补偿 180° 偏航
            if (go.GetComponent<Camera>() != null)
            {
                rotation *= Quaternion.Euler(0f, 180f, 0f);
            }

            t.localRotation = rotation;
            t.localScale = new Vector3(sx, sy, sz);
        }

        public void SetParent(int id, int parentId)
        {
            if (!_objects.TryGetValue(id, out var go) || go == null) return;

            if (parentId < 0)
            {
                go.transform.SetParent(null, false);
                return;
            }
            if (_objects.TryGetValue(parentId, out var parent) && parent != null)
            {
                go.transform.SetParent(parent.transform, false);
            }
        }

        public void SetMeshColor(int id, int color, float metalness, float roughness, float opacity)
        {
            var renderer = GetRenderer(id);
            if (renderer == null) return;

            // 重要：材质颜色要传 sRGB 原值。
            // Unity 在把 Color 属性上传到 shader 时会自己做一次 gamma→linear，
            // 如果这里再手动转一次，就是双重转换（实测暗部颜色会掉到 1/10，色相不变）。
            var c = ToSrgbColor(color, Mathf.Clamp01(opacity));

            var material = renderer.material;

            // 统一换成与 three.js MeshStandardMaterial 对齐的自定义 shader（URP Lit 的环境镜面会让金属发脏）
            // 但 unlit（光晕 / 光柱）必须保持自己的 shader
            if (!_unlitObjects.Contains(id))
            {
                var shader = GetStandardShader();
                if (shader != null && material.shader != shader) material.shader = shader;
            }

            if (material.HasProperty("_BaseColor")) material.SetColor("_BaseColor", c);
            if (material.HasProperty("_Color")) material.SetColor("_Color", c);
            if (material.HasProperty("_Metallic")) material.SetFloat("_Metallic", metalness);
            if (material.HasProperty("_Glossiness")) material.SetFloat("_Glossiness", 1f - roughness);
            if (material.HasProperty("_Smoothness")) material.SetFloat("_Smoothness", 1f - roughness);
            if (material.HasProperty("_Cull")) material.SetFloat("_Cull", 2f);

            // 顶点色关键字：只有布料这类网格开启，避免所有物体都多一次 COLOR 采样
            if (_vertexColorObjects.Contains(id)) material.EnableKeyword("_HAOTS_VERTEX_COLOR");
            else material.DisableKeyword("_HAOTS_VERTEX_COLOR");

            // 实例化绘制持有材质引用：材质实例变过之后要指过去，否则画的是旧材质
            if (_instances.TryGetValue(id, out var instanceEntry)) instanceEntry.Material = material;

            // PBR 参数只走材质属性（上面那段 SetFloat），shader 里 rough = 1 - _Smoothness。
            // 这两个字段声明在 shader 的 UnityPerMaterial CBUFFER 里 —— SRP Batcher 要求
            // 所有材质属性都在同一个 CBUFFER，所以不能用全局 uniform 承载它们。
            // 也不再用全局 _HaoTSParams：SetVector 一旦漏调用就是静默失效（roughness 变 0 →
            // 白色高光尖点），而且材质面板上的 Metallic/Smoothness 会变成改不动的假旋钮。

            if (Verbose && _shaderLogCount < 30)
            {
                _shaderLogCount++;
                var readBack = material.HasProperty("_BaseColor") ? material.GetColor("_BaseColor") : Color.black;
                var cam = Camera.main;
                Debug.Log(
                    $"[HaoTS] 材质 #{_shaderLogCount}: shader={material.shader.name} " +
                    $"输入=({c.r:F3}, {c.g:F3}, {c.b:F3}) 材质内=({readBack.r:F3}, {readBack.g:F3}, {readBack.b:F3}) " +
                    $"metal={metalness:F2} smooth={1f - roughness:F2} colorSpace={QualitySettings.activeColorSpace}");
            }
        }

        private static int _shaderLogCount;

        /// <summary>调试着色模式：0 正常 / 1 albedo / 2 diffuseColor / 3 环境光 / 4 主光</summary>
        public static void SetDebugMode(int mode)
        {
            Shader.SetGlobalFloat("_HaoTSDebug", mode);

            // 调试分支由关键字在编译期裁剪：只有非 0 模式才开启，正式运行零开销
            if (mode > 0) Shader.EnableKeyword("HAOTS_DEBUG_VIEW");
            else Shader.DisableKeyword("HAOTS_DEBUG_VIEW");

            Debug.Log($"[HaoTS] 调试着色模式 = {mode}");
        }

        /// <summary>开启后输出材质/环境光等逐项日志（排查用，默认关闭）</summary>
        public static bool Verbose { get; set; }

        /// <summary>
        /// 校准模式（由 HaoTSDriver 的 Inspector 开关写入）。
        /// 开启后游戏会额外生成色卡球与镜像标记，用于和 Web 端做像素级比对。
        /// </summary>
        public bool Calibrate { get; set; }

        private static Shader _standardShader;
        private static Shader _unlitShader;

        /// <summary>贴图缓存（res:// → Texture2D），避免每次 SetMeshTexture 都走 Resources.Load</summary>
        private readonly Dictionary<string, Texture2D> _textureCache = new Dictionary<string, Texture2D>();

        /// <summary>公告牌对象：每帧由 TickBillboards 朝向相机</summary>
        private readonly HashSet<int> _billboards = new HashSet<int>();

        /// <summary>使用 HaoTS/Unlit 的对象：SetMeshColor 不再强制换回 Standard</summary>
        private readonly HashSet<int> _unlitObjects = new HashSet<int>();

        /// <summary>带顶点色的对象（布料披风）：材质上开 _HAOTS_VERTEX_COLOR 关键字</summary>
        private readonly HashSet<int> _vertexColorObjects = new HashSet<int>();

        /// <summary>附加光模式不符合预期时只提醒一次</summary>
        private bool _additionalLightWarned;

        /// <summary>
        /// 出包时自定义 shader 没进 Always Included Shaders 就会被 strip，真机 Shader.Find 返回 null。
        /// 逐级退回内置 shader：宁可画面不够准，也别 new Material(null) 变一屏洋红。
        /// </summary>
        private static Shader ResolveShader(string primary, params string[] fallbacks)
        {
            var shader = Shader.Find(primary);
            if (shader != null) return shader;

            foreach (var name in fallbacks)
            {
                shader = Shader.Find(name);
                if (shader == null) continue;
                Debug.LogError(
                    $"[HaoTS] 打包缺 Shader \"{primary}\"（没进 Always Included Shaders），" +
                    $"已临时回退到 \"{name}\"。跑菜单 HaoTSGame/配置 URP 渲染管线 后重新出包才能恢复正确画面。");
                return shader;
            }

            Debug.LogError($"[HaoTS] Shader \"{primary}\" 及所有回退项都找不到，请检查 Always Included Shaders");
            return null;
        }

        /// <summary>与 three SpriteMaterial / AdditiveBlending 对齐的 shader</summary>
        private static Shader GetUnlitShader()
        {
            if (_unlitShader != null) return _unlitShader;
            _unlitShader = ResolveShader(
                "HaoTS/Unlit",
                "HaoTS/Standard",
                "Universal Render Pipeline/Unlit",
                "Sprites/Default");
            return _unlitShader;
        }

        private static Shader GetStandardShader()
        {
            if (_standardShader != null) return _standardShader;
            _standardShader = ResolveShader(
                "HaoTS/Standard",
                "Universal Render Pipeline/Lit",
                "Sprites/Default");
            return _standardShader;
        }

        /// <summary>贴图：res:// 路径，空字符串表示清除；scaleX/scaleY 为平铺次数（对应 textureRepeat）</summary>
        public void SetMeshTexture(int id, string path, float scaleX = 1f, float scaleY = 1f)
        {
            var renderer = GetRenderer(id);
            if (renderer == null) return;

            var texture = LoadTexture(path);
            var material = renderer.material;

            if (material.HasProperty("_MainTex")) material.SetTexture("_MainTex", texture);
            if (material.HasProperty("_BaseMap")) material.SetTexture("_BaseMap", texture);
            material.mainTexture = texture;

            // 平铺：写 _MainTex_ST（shader 里四个槽位共用这套 UV）。
            // 必须无条件写一次：从 repeat=3 换成 1 时，不写会残留上一次的缩放。
            if (texture != null) texture.wrapMode = TextureWrapMode.Repeat;
            if (material.HasProperty("_MainTex"))
            {
                material.SetTextureScale("_MainTex", new Vector2(scaleX, scaleY));
            }
        }

        /// <summary>法线贴图（切线空间）；空路径表示清除</summary>
        public void SetMeshNormalMap(int id, string path, float scale = 1f)
        {
            var renderer = GetRenderer(id);
            if (renderer == null) return;

            var material = renderer.material;
            if (material.HasProperty("_BumpMap")) material.SetTexture("_BumpMap", LoadTexture(path));
            if (material.HasProperty("_NormalScale")) material.SetFloat("_NormalScale", Mathf.Max(0f, scale));
        }

        /// <summary>ORM 打包贴图：R=AO，G=粗糙度，B=金属度（glTF 约定）</summary>
        public void SetMeshOrmMap(int id, string path)
        {
            var renderer = GetRenderer(id);
            if (renderer == null) return;

            var material = renderer.material;
            if (material.HasProperty("_OrmMap")) material.SetTexture("_OrmMap", LoadTexture(path));
        }

        /// <summary>自发光：颜色（sRGB）与可选贴图；颜色传 0 表示不发光</summary>
        public void SetMeshEmission(int id, int color, string path)
        {
            var renderer = GetRenderer(id);
            if (renderer == null) return;

            var material = renderer.material;
            // _EmissionColor 在 shader 里标了 [HDR]：Unity 对 HDR 颜色属性不做 gamma→linear
            // 自动转换，传进去的值会被直接当线性值用。因此必须传线性值（与 three 的
            // THREE.Color(hex) 一致）；若传 sRGB 原值，emissive 会被放大约 2.7 倍，
            // 金币这类「只有数值自发光」的物件会亮成荧光黄。
            if (material.HasProperty("_EmissionColor")) material.SetColor("_EmissionColor", ToColor(color, 1f));
            // 没有 emissiveMap 时必须显式绑白图：shader 里 emissive 会乘 _EmissionMap 采样值，
            // 直接 SetTexture(..., null) 会落回属性默认值 "black"，把纯色自发光整项乘成 0
            // （three 端 emissiveMap 为 null 时 emissive 直接生效）。金币/徽记这类只有数值发光的物件
            // 在 Unity 端会因此明显偏暗。
            if (material.HasProperty("_EmissionMap"))
                material.SetTexture("_EmissionMap", LoadTexture(path) ?? Texture2D.whiteTexture);
        }

        /// <summary>贴图缓存：Resources.Load 每次都走一遍资源系统太贵（同路径可能在多个物体上）</summary>
        private Texture2D LoadTexture(string path)
        {
            if (string.IsNullOrEmpty(path)) return null;

            if (_textureCache.TryGetValue(path, out var cached) && cached != null) return cached;

            var texture = Resources.Load<Texture2D>(ToResourcePath(path));
            if (texture != null) _textureCache[path] = texture;
            else Debug.LogWarning("[HaoTS] 贴图未找到: " + path);
            return texture;
        }

        /// <summary>
        /// 自建几何（静态合批）：四段 base64，分别是 Float32 顶点 / 法线 / UV 与 UInt32 索引。
        ///
        /// TS 侧已经做过「X 轴镜像 + 反绕序」，这里只负责解码建 Mesh，
        /// 这样合并后的岩石和逐个图元的物体在同一套坐标映射下位置一致。
        /// </summary>
        public void SetMeshGeometry(
            int id,
            string positions,
            string normals,
            string uvs,
            string indices,
            string colors = null)
        {
            if (!_objects.TryGetValue(id, out var go) || go == null) return;

            var visual = EnsureVisual(go);
            EnsureVisualComponents(visual);

            var vertices = DecodeVectors(positions);
            if (vertices.Length == 0)
            {
                Debug.LogWarning("[HaoTS] SetMeshGeometry 收到空顶点: " + id);
                return;
            }

            var mesh = new Mesh { name = "HaotsMerged_" + id };
            // 合批后顶点数很容易超过 65535，必须开 32 位索引
            if (vertices.Length > 65000) mesh.indexFormat = IndexFormat.UInt32;
            mesh.SetVertices(vertices);

            var decodedNormals = DecodeVectors(normals);
            if (decodedNormals.Length == vertices.Length) mesh.SetNormals(decodedNormals);

            var decodedUvs = DecodeUvs(uvs);
            if (decodedUvs.Length == vertices.Length) mesh.SetUVs(0, decodedUvs);

            // 顶点色：布料披风靠它上色（材质基色是白色）
            var decodedColors = DecodeColors(colors);
            var hasVertexColors = decodedColors.Length == vertices.Length;
            if (hasVertexColors) mesh.colors32 = decodedColors;
            if (hasVertexColors) _vertexColorObjects.Add(id);
            else _vertexColorObjects.Remove(id);

            var triangles = DecodeIndices(indices);
            if (triangles.Length == 0)
            {
                Debug.LogWarning("[HaoTS] SetMeshGeometry 收到空索引: " + id);
                return;
            }
            mesh.SetTriangles(triangles, 0, true);
            mesh.RecalculateBounds();

            var filter = visual.GetComponent<MeshFilter>();
            if (filter == null)
            {
                Debug.LogWarning("[HaoTS] SetMeshGeometry 找不到 MeshFilter: " + id);
                return;
            }
            var previous = filter.sharedMesh;
            filter.sharedMesh = mesh;
            visual.transform.localScale = Vector3.one;
            visual.SetActive(true);

            // 上一份合批网格是我们自己 new 出来的，换掉后要手动销毁，避免泄漏
            if (previous != null && previous.name.StartsWith("HaotsMerged")) UnityEngine.Object.Destroy(previous);
        }

        /// <summary>
        /// 动态几何（布料）的逐帧更新：复用已有 Mesh，只换顶点与法线。
        /// 顶点数变化时退回完整重建（<see cref="SetMeshGeometry"/> 才是创建入口）。
        /// </summary>
        public void UpdateMeshGeometry(int id, string positions, string normals, string colors = null)
        {
            if (!_objects.TryGetValue(id, out var go) || go == null) return;

            var visual = EnsureVisual(go);
            var filter = visual.GetComponent<MeshFilter>();
            if (filter == null || filter.sharedMesh == null)
            {
                // 还没建过网格：这种情况说明调用顺序不对，交给首帧的 SetMeshGeometry
                return;
            }

            var mesh = filter.sharedMesh;
            var vertices = DecodeVectors(positions);
            if (vertices.Length != mesh.vertexCount) return;

            mesh.SetVertices(vertices);
            var decodedNormals = DecodeVectors(normals);
            if (decodedNormals.Length == vertices.Length) mesh.SetNormals(decodedNormals);

            // 粒子的颜色逐帧变化：顶点色只带 RGB（alpha 已由 TS 预乘），顺带打开材质关键字。
            // 不传 colors 时保持原样（拖尾 / 布料不需要重复上传颜色）。
            if (!string.IsNullOrEmpty(colors))
            {
                var decodedColors = DecodeColors(colors);
                if (decodedColors.Length == vertices.Length)
                {
                    mesh.colors32 = decodedColors;
                    _vertexColorObjects.Add(id);
                    var visualRenderer = visual.GetComponent<Renderer>();
                    if (visualRenderer != null && visualRenderer.material != null)
                        visualRenderer.material.EnableKeyword("_HAOTS_VERTEX_COLOR");
                }
            }
            mesh.RecalculateBounds();
        }

        private static Vector3[] DecodeVectors(string base64)
        {
            if (string.IsNullOrEmpty(base64)) return Array.Empty<Vector3>();
            var bytes = Convert.FromBase64String(base64);
            var count = bytes.Length / 12;
            var result = new Vector3[count];
            for (var i = 0; i < count; i++)
            {
                result[i] = new Vector3(
                    BitConverter.ToSingle(bytes, i * 12),
                    BitConverter.ToSingle(bytes, i * 12 + 4),
                    BitConverter.ToSingle(bytes, i * 12 + 8));
            }
            return result;
        }

        private static Vector2[] DecodeUvs(string base64)
        {
            if (string.IsNullOrEmpty(base64)) return Array.Empty<Vector2>();
            var bytes = Convert.FromBase64String(base64);
            var count = bytes.Length / 8;
            var result = new Vector2[count];
            for (var i = 0; i < count; i++)
            {
                result[i] = new Vector2(
                    BitConverter.ToSingle(bytes, i * 8),
                    BitConverter.ToSingle(bytes, i * 8 + 4));
            }
            return result;
        }

        /// <summary>顶点色：线性 RGB float（12 字节/顶点）→ Color32，A 固定 255</summary>
        private static Color32[] DecodeColors(string base64)
        {
            if (string.IsNullOrEmpty(base64)) return Array.Empty<Color32>();

            var bytes = Convert.FromBase64String(base64);
            var count = bytes.Length / 12;
            var result = new Color32[count];
            for (var i = 0; i < count; i++)
            {
                result[i] = new Color32(
                    ToByte(BitConverter.ToSingle(bytes, i * 12)),
                    ToByte(BitConverter.ToSingle(bytes, i * 12 + 4)),
                    ToByte(BitConverter.ToSingle(bytes, i * 12 + 8)),
                    255);
            }
            return result;
        }

        private static byte ToByte(float value)
        {
            return (byte)Mathf.Clamp(Mathf.RoundToInt(value * 255f), 0, 255);
        }

        private static int[] DecodeIndices(string base64)
        {
            if (string.IsNullOrEmpty(base64)) return Array.Empty<int>();
            var bytes = Convert.FromBase64String(base64);
            var count = bytes.Length / 4;
            var result = new int[count];
            for (var i = 0; i < count; i++) result[i] = BitConverter.ToInt32(bytes, i * 4);
            return result;
        }

        /// <summary>混合模式 + 是否无光照（unlit 走 HaoTS/Unlit，其余走 Standard）</summary>
        public void SetMeshRenderMode(int id, string blending, bool unlit)
        {
            var renderer = GetRenderer(id);
            if (renderer == null) return;

            var material = renderer.material;
            var target = unlit ? GetUnlitShader() : GetStandardShader();
            if (target != null && material.shader != target)
            {
                material.shader = target;
            }

            if (unlit) _unlitObjects.Add(id);
            else _unlitObjects.Remove(id);

            ApplyBlend(material, blending);
        }

        private static void ApplyBlend(Material material, string blending)
        {
            var transparent = blending == "alpha" || blending == "additive";
            var additive = blending == "additive";

            if (material.HasProperty("_SrcBlend")) material.SetFloat("_SrcBlend", (float)BlendMode.SrcAlpha);
            if (material.HasProperty("_DstBlend"))
                material.SetFloat("_DstBlend", (float)(additive ? BlendMode.One : BlendMode.OneMinusSrcAlpha));
            if (material.HasProperty("_ZWrite")) material.SetFloat("_ZWrite", transparent ? 0f : 1f);

            material.SetOverrideTag("RenderType", transparent ? "Transparent" : "Opaque");
            material.renderQueue = transparent ? (int)RenderQueue.Transparent : (int)RenderQueue.Geometry;
        }

        public void SetMeshBillboard(int id, bool enabled)
        {
            if (enabled) _billboards.Add(id);
            else _billboards.Remove(id);
        }

        /// <summary>
        /// 逐网格阴影开关（对应 TS 的 MeshDesc.castShadow / receiveShadow）。
        ///
        /// 之前这里没有入口：Unity 侧建网格时一律 ShadowCastingMode.On，而 three 端是
        /// `castShadow = desc.castShadow ?? true`，游戏里绝大多数场景物件都显式写了
        /// castShadow:false —— 结果 web 端几乎没有投影，Unity 端大门/墙体/守护兽全在投影，
        /// 地面被影子盖住，看起来像"光从另一个方向照过来"。
        /// </summary>
        public void SetMeshShadows(int id, bool cast, bool receive)
        {
            var renderer = GetRenderer(id);
            if (renderer == null) return;

            // 「又大又薄」的地面保持不投影：64 米的地面投进阴影图会把自己糊成大片暗斑。
            // 与 ApplyPrimitive 的自动规则保持一致，避免每次推送又把它打开。
            if (cast)
            {
                var filter = renderer.GetComponent<MeshFilter>();
                if (filter != null && filter.sharedMesh != null)
                {
                    var worldSize = Vector3.Scale(filter.sharedMesh.bounds.size, renderer.transform.lossyScale);
                    if (worldSize.y <= 0.5f && Mathf.Max(worldSize.x, worldSize.z) >= 8f) cast = false;
                }
            }

            renderer.shadowCastingMode = cast ? ShadowCastingMode.On : ShadowCastingMode.Off;
            renderer.receiveShadows = receive;
        }

        /// <summary>由 HaoTSDriver 每帧调用：公告牌朝向主相机</summary>
        public void TickBillboards()
        {
            // UI 布局自检的延时调度（重建后两帧才可信）
            TickLayoutCheck();

            if (_billboards.Count == 0) return;
            var camera = Camera.main;
            if (camera == null) return;

            var rotation = camera.transform.rotation;
            foreach (var id in _billboards)
            {
                if (!_objects.TryGetValue(id, out var go) || go == null) continue;
                var visual = go.transform.Find("Visual");
                if (visual != null) visual.rotation = rotation;
                else go.transform.rotation = rotation;
            }
        }

        public void SetMeshVisible(int id, bool visible)
        {
            // 实例化的实体：本体 Renderer 一直是关的，可见性交给 TickInstances 判断
            if (_instances.TryGetValue(id, out var entry))
            {
                entry.Visible = visible;
                return;
            }

            var renderer = GetRenderer(id);
            if (renderer != null) renderer.enabled = visible;
        }

        // ---------------------------------------------------------------- 相机 / 灯光

        public void SetCamera(int id, float fov, float near, float far, bool orthographic, int clearColor)
        {
            if (!_objects.TryGetValue(id, out var go) || go == null) return;

            var camera = go.GetComponent<Camera>();
            if (camera == null)
            {
                camera = go.AddComponent<Camera>();
                go.tag = "MainCamera";
                camera.clearFlags = CameraClearFlags.SolidColor;
                camera.nearClipPlane = near;
                camera.farClipPlane = far;
                camera.fieldOfView = fov;
                camera.orthographic = orthographic;
                // 缺省剔除掩码排除模型预览层：与 three 端一致，
                // 预览层的模型只有显式要求该层的相机才能看到
                camera.cullingMask &= ~(1 << UiModelPreviewLayer);
            }

            camera.fieldOfView = fov;
            camera.nearClipPlane = near;
            camera.farClipPlane = far;
            camera.orthographic = orthographic;
            // 清屏色不走 HaoTS/Standard 的逐像素 tonemap，也不是普通材质颜色：
            // three 端它是「线性 HDR 清屏 → Neutral 色调映射 → sRGB 编码」，
            // 而 Camera.backgroundColor 会被原样写屏，所以这里必须直接送最终显示值。
            camera.backgroundColor = ToClearColor(clearColor);

            // 色调映射已由 HaoTS/Standard 在 shader 内部完成（与 three 完全同一条曲线），
            // 因此关闭相机后处理，避免 Volume 再次 tonemap 造成二次压缩。
            var cameraData = camera.GetComponent<UniversalAdditionalCameraData>();
            if (cameraData == null) cameraData = camera.gameObject.AddComponent<UniversalAdditionalCameraData>();
            cameraData.renderPostProcessing = false;

            AttachAudioListener(camera);
        }

        /// <summary>把实体（含 Visual 子树 / 模型 Prefab 子物体 / 灯光）整体挪到指定渲染层</summary>
        public void SetObjectLayer(int id, int layer)
        {
            if (!_objects.TryGetValue(id, out var go) || go == null) return;

            var clamped = Mathf.Clamp(layer, 0, 31);
            go.layer = clamped;

            // 灯光：同步 cullingMask（只照这一层），与 MeshDesc.layer 的语义配套
            var light = go.GetComponent<Light>();
            if (light != null) light.cullingMask = 1 << clamped;

            // 视觉子树：几何在 Visual 子节点上，模型 Prefab 是它的子物体，一起 traverse
            var visual = go.transform.Find("Visual");
            var root = visual != null ? visual : go.transform;
            foreach (var t in root.GetComponentsInChildren<Transform>(true))
            {
                t.gameObject.layer = clamped;
            }
        }

        /// <summary>相机的剔除掩码（bitmask，bit n = layer n）</summary>
        public void SetCameraLayerMask(int id, int cullingMask)
        {
            var camera = GetBridgeCamera(id);
            if (camera != null) camera.cullingMask = cullingMask;
        }

        /// <summary>
        /// 设置相机透明物体排序模式：0=Default, 1=Perspective, 2=Orthographic。
        /// 透视相机下画 2D 透明棋盘时设为 Orthographic，可按相机深度排序避免边缘前景被底板反盖。
        /// </summary>
        public void SetCameraTransparencySortMode(int id, int mode)
        {
            var camera = GetBridgeCamera(id);
            if (camera == null) return;
            camera.transparencySortMode = mode switch
            {
                1 => TransparencySortMode.Perspective,
                2 => TransparencySortMode.Orthographic,
                _ => TransparencySortMode.Default,
            };
        }

        /// <summary>
        /// 相机渲染到离屏 RenderTexture；RawImage 以 `rt://<相机实体 id>` 引用。
        /// 尺寸变化时重建；width/height 传 0 表示清除（回到直接渲屏）。
        /// </summary>
        public void SetCameraRenderTarget(int id, int width, int height)
        {
            var camera = GetBridgeCamera(id);
            if (camera == null) return;

            if (width <= 0 || height <= 0)
            {
                ReleaseRenderTexture(id);
                camera.targetTexture = null;
                return;
            }

            var key = width + "x" + height;
            var existing = _renderTextures.TryGetValue(id, out var current) ? current : null;
            if (existing != null && existing.width == width && existing.height == height) return;

            ReleaseRenderTexture(id);

            // sRGB 读写与普通 UI 贴图（TextureImporter sRGB=true）一致，
            // RawImage 采样与静态贴图走同一条色彩管线。
            // RenderTexture.sRGB 是只读属性，色彩空间只能从构造函数指定。
            var target = new RenderTexture(
                width, height, 24,
                RenderTextureFormat.ARGB32,
                RenderTextureReadWrite.sRGB)
            {
                name = "HaoTS_RT_" + id,
            };
            target.Create();
            _renderTextures[id] = target;
            camera.targetTexture = target;
        }

        private Camera GetBridgeCamera(int id)
        {
            return _objects.TryGetValue(id, out var go) && go != null ? go.GetComponent<Camera>() : null;
        }

        /// <summary>释放实体的离屏 RenderTexture（相机销毁 / 尺寸重建时调用）</summary>
        private void ReleaseRenderTexture(int id)
        {
            if (!_renderTextures.TryGetValue(id, out var target)) return;
            _renderTextures.Remove(id);
            if (target == null) return;
            var camera = GetBridgeCamera(id);
            if (camera != null && camera.targetTexture == target) camera.targetTexture = null;
            target.Release();
            UnityEngine.Object.Destroy(target);
        }

        // ---------------------------------------------------------------- 音频监听器

        /// <summary>
        /// 保证场景里恰好有一个 AudioListener，且挂在本框架的相机上。
        ///
        /// 旧实现是「场景里没有 listener 才补一个」，重开一局时必然踩坑：
        /// 旧相机是 Object.Destroy 标记后**本帧末尾**才真正销毁的，而新相机在同一帧创建，
        /// FindAnyObjectByType 仍能查到旧相机上的 listener，于是新相机不再补；
        /// 等旧相机销毁完，场景里就一个 listener 都没有了 —— 所有音效静音并刷
        /// "There are no audio listeners in the scene"。
        ///
        /// 现在改成：自己持有 listener 的引用并跟随相机，同时清掉残留的旧 listener
        /// （否则会反过来刷 "There are 2 audio listeners in the scene"）。
        /// </summary>
        private void AttachAudioListener(Camera camera)
        {
            _camera = camera;

            if (_audioListener == null || _audioListener.gameObject != camera.gameObject)
            {
                _audioListener = camera.GetComponent<AudioListener>();
                if (_audioListener == null) _audioListener = camera.gameObject.AddComponent<AudioListener>();
            }

            if (!_audioListener.enabled) _audioListener.enabled = true;

            foreach (var other in HaoTSObjectQuery.FindAllIncludingInactive<AudioListener>())
            {
                if (other == null || other == _audioListener) continue;

                // 只清自己场景图里的（框架相机 / 框架对象），不动用户自带相机上的 listener
                var otherGo = other.gameObject;
                if (!otherGo.CompareTag("MainCamera") && !_objects.ContainsValue(otherGo)) continue;

                // 先关掉再销毁：Destroy 要到本帧末尾才生效，这期间两个 listener 同时启用
                // 会刷 "There are 2 audio listeners in the scene"。disable 是立刻生效的。
                other.enabled = false;
                UnityEngine.Object.Destroy(other);
            }
        }

        /// <summary>
        /// 每帧自愈：重开一局后相机可能被销毁重建，中间有空窗期没有 listener，
        /// 这段时间内 Unity 会把音效打成静音。节流到 0.5 秒一次，避免每帧查场景。
        /// </summary>
        public void EnsureAudioListener()
        {
            if (_camera == null) return;
            if (Time.unscaledTime - _lastAudioFix < 0.5f) return;

            foreach (var listener in HaoTSObjectQuery.FindAll<AudioListener>())
            {
                if (listener != null && listener.enabled) return;
            }

            _lastAudioFix = Time.unscaledTime;
            AttachAudioListener(_camera);
        }

        public void SetLight(int id, string type, int color, float intensity, float range, bool castShadow)
        {
            if (!_objects.TryGetValue(id, out var go) || go == null) return;

            // Light.color 走 URP 的 VisibleLight.finalColor 时不再做额外 gamma→linear，
            // 因此这里传的必须是线性值（与 three 的 THREE.Color(hex) 一致）。
            // 注意与 SetMeshColor 不同：材质 Color 属性上传时 Unity 会自己转一次，那边才用 sRGB 原值。
            var c = ToColor(color);

            if (type == "ambient")
            {
                var ambientIntensity = intensity * ThreeToUnityLightScale;
                var ambientColor = new Color(
                    c.r * ambientIntensity,
                    c.g * ambientIntensity,
                    c.b * ambientIntensity,
                    1f);

                // 显式构造常量 SH 探针并交给 Custom 模式。
                // 之前用 AmbientMode.Flat + DynamicGI.UpdateEnvironment()，在 URP 下会回落到天空盒环境光（偏蓝），
                // 导致暗部发灰发黑、地面偏色。Custom + 常量探针是确定性的，不受 Lighting Settings / 天空盒影响。
                var probe = new SphericalHarmonicsL2();
                probe.AddAmbientLight(ambientColor);

                _ambientColor = ambientColor;
                _ambientProbe = probe;
                _hasAmbient = true;
                // 启动后 5 秒内持续重推，确保 URP 的 SH 常量真正落地
                _ambientForceUntil = Time.unscaledTime + 5f;
                ApplyAmbient();
                return;
            }

            // 灯光放在子节点上：框架约定光线沿实体 -Z，
            // 而 Unity 的平行光/聚光灯沿自身 forward(+Z) 发光，需要补 180° 偏航。
            var lightTransform = go.transform.Find("Light");
            GameObject lightGo;
            if (lightTransform == null)
            {
                lightGo = new GameObject("Light");
                lightGo.transform.SetParent(go.transform, false);
            }
            else
            {
                lightGo = lightTransform.gameObject;
            }

            var light = lightGo.GetComponent<Light>();
            if (light == null) light = lightGo.AddComponent<Light>();

            // 清掉历史上误加在根节点上的 Light 组件
            var stale = go.GetComponent<Light>();
            if (stale != null) UnityEngine.Object.Destroy(stale);

            var aimed = type == "directional" || type == "spot";
            lightGo.transform.localPosition = Vector3.zero;
            lightGo.transform.localRotation = aimed ? Quaternion.Euler(0f, 180f, 0f) : Quaternion.identity;

            light.color = c;
            light.intensity = intensity * ThreeToUnityLightScale;
            light.range = range;
            light.shadows = castShadow ? LightShadows.Soft : LightShadows.None;

            // 提示一次：管线把附加光设成 Per Vertex / Disabled 时，点光源（营地火光）几乎看不见
            if (!_additionalLightWarned && type == "point")
            {
                _additionalLightWarned = true;
                var pipeline = UnityEngine.Rendering.GraphicsSettings.currentRenderPipeline
                    as UniversalRenderPipelineAsset;
                if (pipeline != null && pipeline.additionalLightsRenderingMode != LightRenderingMode.PerPixel)
                {
                    Debug.LogWarning(
                        "[HaoTS] 当前 URP 管线的附加光模式是 " + pipeline.additionalLightsRenderingMode +
                        "，点光源会几乎不可见；菜单 HaoTSGame/配置 URP 渲染管线 可自动改为 Per Pixel");
                }
            }

            switch (type)
            {
                case "point":
                    light.type = LightType.Point;
                    break;
                case "spot":
                    light.type = LightType.Spot;
                    break;
                default:
                    light.type = LightType.Directional;
                    break;
            }
        }

        // ---------------------------------------------------------------- 输入

        public bool IsKeyDown(string code) =>
            _keyMap.TryGetValue(code, out var key) && Input.GetKey(key);

        public bool IsKeyPressed(string code) =>
            _keyMap.TryGetValue(code, out var key) && Input.GetKeyDown(key);

        public bool IsKeyReleased(string code) =>
            _keyMap.TryGetValue(code, out var key) && Input.GetKeyUp(key);

        /// <summary>本帧键入的字符（含退格 '\b'），供 InputField 使用</summary>
        public string GetInputString() => Input.inputString;

        public float GetMouseX()
        {
            var p = Input.mousePosition;

            // 第一帧没有“上一次位置”，直接算会产生一个巨大的假增量（进游戏镜头猛甩一下）
            if (!_hasLastMouse)
            {
                _hasLastMouse = true;
                _lastMouseX = p.x;
                _lastMouseY = p.y;
                return p.x;
            }

            _deltaX = p.x - _lastMouseX;
            // Unity 屏幕坐标是 Y-up，而 Web（DOM/面板像素）是 Y-down：
            // 桥接统一用 Web 语义（dy > 0 = 鼠标向下）。不取反的话，
            // 第一人称视角的 pitch 在两端方向相反（Web 抬头、Unity 低头）。
            _deltaY = -(p.y - _lastMouseY);
            _lastMouseX = p.x;
            _lastMouseY = p.y;
            return p.x;
        }

        public float GetMouseY() => Input.mousePosition.y;

        public float GetMouseDeltaX() => _deltaX;

        public float GetMouseDeltaY() => _deltaY;

        /// <summary>滚轮：统一成 Web 约定（正数 = 向下滚动），与 three 端 deltaY 同号</summary>
        public float GetMouseWheel() => -Input.mouseScrollDelta.y * 100f;

        public int GetMouseButtons()
        {
            var mask = 0;
            if (Input.GetMouseButton(0)) mask |= 1;
            if (Input.GetMouseButton(1)) mask |= 2;
            if (Input.GetMouseButton(2)) mask |= 4;
            return mask;
        }

        // ---------------------------------------------------------------- 环境光

        /// <summary>
        /// 每帧自愈：运行时设置的 ambientProbe 会被场景 Lighting Settings / 天空盒回填覆盖，
        /// 一旦发现被改回就重新应用（实测：不刷新时 Unity 会回落到天空盒环境光，画面整体偏蓝）。
        /// </summary>
        public void EnsureAmbient()
        {
            // 环境贴图接管了环境光与反射：走它自己的自愈路径
            if (_hasEnvironment)
            {
                EnsureEnvironment();
                return;
            }

            if (!_hasAmbient) return;

            // 限频：DynamicGI.UpdateEnvironment 较重，最多每 0.25 秒执行一次
            if (Time.unscaledTime - _lastAmbientFix < 0.25f) return;

            // 启动后强制重推一段时间：RenderSettings 读回来的值可能是对的，
            // 但 GPU 侧 SH 常量（unity_SHAr 等）未必刷新过，只看回读值会漏掉这种情况。
            var forcing = Time.unscaledTime < _ambientForceUntil;

            var probe = RenderSettings.ambientProbe;
            var same =
                RenderSettings.ambientMode == AmbientMode.Custom &&
                RenderSettings.skybox == null &&
                Mathf.Abs(probe[0, 0] - _ambientProbe[0, 0]) < 1e-4f &&
                Mathf.Abs(probe[1, 0] - _ambientProbe[1, 0]) < 1e-4f &&
                Mathf.Abs(probe[2, 0] - _ambientProbe[2, 0]) < 1e-4f;

            if (same && !forcing) return;

            _lastAmbientFix = Time.unscaledTime;
            ApplyAmbient();
        }

        private void ApplyAmbient()
        {
            // 直接推给自定义 shader 的全局常量（不依赖 Unity 的 SH 探针，避免被场景 Lighting Settings 覆盖）
            Shader.SetGlobalVector("_HaoTSAmbient", new Vector4(_ambientColor.r, _ambientColor.g, _ambientColor.b, 0f));

            // 环境贴图开启时，RenderSettings 的环境光/反射由 ApplyEnvironment 负责，
            // 这里只保留上面的全局常量（shader 里与环境贴图相加，显式环境光仍然生效）
            if (_hasEnvironment) return;

            RenderSettings.ambientMode = AmbientMode.Custom;
            RenderSettings.ambientProbe = _ambientProbe;
            RenderSettings.ambientLight = _ambientColor;

            // 天空盒既影响环境光也影响反射，本作不需要，全部切断
            RenderSettings.skybox = null;
            RenderSettings.defaultReflectionMode = DefaultReflectionMode.Custom;
            RenderSettings.customReflectionTexture = null;

            // 关键：不调用它，URP 的 SH 常量不会刷新，环境光等于没设
            DynamicGI.UpdateEnvironment();

            if (Verbose && _ambientLogCount < 3)
            {
                _ambientLogCount++;
                Debug.Log(
                    $"[HaoTS] 环境光应用 #{_ambientLogCount}: mode={RenderSettings.ambientMode} " +
                    $"color=({_ambientColor.r:F3}, {_ambientColor.g:F3}, {_ambientColor.b:F3}) " +
                    $"probe0=({_ambientProbe[0, 0]:F3}, {_ambientProbe[1, 0]:F3}, {_ambientProbe[2, 0]:F3})");
            }
        }

        // ---------------------------------------------------------------- 指针（虚拟摇杆）

        /// <summary>
        /// 屏幕像素（左下原点）→ UI 面板像素（左上原点）。
        ///
        /// 游戏侧把指针当 UI 坐标用（虚拟摇杆要画在手指下面），而面板缩放随
        /// Game 视图分辨率 / 设备分辨率变化（系数由 PanelSettings 的参考分辨率与匹配模式决定），
        /// 直接用屏幕像素会导致「改了分辨率摇杆就偏」。UI 没起来时退回屏幕像素。
        /// </summary>
        private Vector2 ScreenToUiPoint(Vector3 screenPosition)
        {
            // 不用 RuntimePanelUtils.ScreenToPanel：它在不同版本里对入参是否已翻转 y 的约定不一致
            // （传 Input.mousePosition 会再翻一次，表现就是「点上面、摇杆跑下面」）。
            // 这里直接按面板缩放自己算，语义明确：屏幕左上角 = 面板左上角。
            var panelHeight = _uiRoot != null ? _uiRoot.resolvedStyle.height : float.NaN;
            if (float.IsNaN(panelHeight) || panelHeight <= 1f)
            {
                // UI 还没起来：退回屏幕像素（左上原点）
                return new Vector2(screenPosition.x, Screen.height - screenPosition.y);
            }

            var scale = Screen.height / panelHeight; // 1 面板单位 = 多少屏幕像素
            return new Vector2(
                screenPosition.x / scale,
                (Screen.height - screenPosition.y) / scale);
        }

        /// <summary>每帧刷新一次：Unity 会把触摸模拟成鼠标左键，因此这里统一用鼠标 API</summary>
        public void PollPointer()
        {
            // 屏幕像素 → 面板像素（左上原点），与 Web 的 CSS 像素语义对齐
            _pointerPosition = ScreenToUiPoint(Input.mousePosition);
            LogPanelSizeIfChanged();

            var down = Input.GetMouseButtonDown(0);
            if (down && _pendingPressFrame < 0)
            {
                _pendingPressFrame = Time.frameCount;
                _pendingDownPosition = _pointerPosition;

                // 前几次按下打一行坐标换算，便于核对 y 轴方向（点上面 y 应该小）
                if (_pointerLogs < 3)
                {
                    _pointerLogs++;
                    var screen = Input.mousePosition;
                    Debug.Log(
                        $"[HaoTS] 指针 屏幕({screen.x:0},{screen.y:0}) → UI({_pointerPosition.x:0.#}," +
                        $"{_pointerPosition.y:0.#}) / 面板({GetScreenWidth():0.#}x{GetScreenHeight():0.#})");
                }
            }

            // 按在按钮上时不能同时生成虚拟摇杆。
            //
            // 不能在本帧立刻判定：UI Toolkit 的 PointerDown 可能在本次 Update 之后才派发，
            // 那样会漏掉「点在按钮上」的那一下。所以按下先挂起，下一帧再看
            // 「UI 有没有收到 PointerDown」或「坐标是否落在按钮上」，两者任一成立就吞掉这次按下。
            _pointerPressed = false;
            if (_pendingPressFrame >= 0 && Time.frameCount > _pendingPressFrame)
            {
                var overUI = IsPointerOverUI() || UiReceivedPress(_pendingPressFrame);
                // 极快的点击（按下与抬起在同一帧）不算拖动，避免摇杆残留一帧
                _pointerPressed = !overUI && Input.GetMouseButton(0);
                if (_pointerPressed) _pointerDownPosition = _pendingDownPosition;
                _pendingPressFrame = -1;
            }

            _pointerReleased = Input.GetMouseButtonUp(0);
        }

        public bool GetPointerPressed() => _pointerPressed;

        public bool GetPointerReleased() => _pointerReleased;

        public float GetPointerX() => _pointerPosition.x;

        public float GetPointerY() => _pointerPosition.y;

        public float GetPointerDownX() => _pointerDownPosition.x;

        public float GetPointerDownY() => _pointerDownPosition.y;

        // ---------------------------------------------------------------- 多点触摸

        /// <summary>
        /// 每帧刷新触摸列表。
        /// fingerId 与 phase 原样透传给 TS，由 UGUI EventSystem 按 pointerId 分派；
        /// 触摸抬起后仍会在本帧出现一次（Ended/Canceled），TS 侧据此派发 PointerUp。
        /// </summary>
        public void PollTouches()
        {
            _touches.Clear();
            var count = Input.touchCount;
            for (var i = 0; i < count; i++) _touches.Add(Input.GetTouch(i));
        }

        public int GetTouchCount() => _touches.Count;

        public int GetTouchId(int index) => _touches[index].fingerId;

        /// <summary>触摸位置（面板像素，左上原点，与 GetPointerX/Y 同一坐标系）</summary>
        public float GetTouchX(int index) => ScreenToUiPoint(_touches[index].position).x;

        public float GetTouchY(int index) => ScreenToUiPoint(_touches[index].position).y;

        public bool GetTouchPressed(int index) => _touches[index].phase == TouchPhase.Began;

        public bool GetTouchReleased(int index)
        {
            var phase = _touches[index].phase;
            return phase == TouchPhase.Ended || phase == TouchPhase.Canceled;
        }

        // ---------------------------------------------------------------- 资源

        public void LoadAsset(string path, Action<bool, int> callback)
        {
            var resourcePath = ToResourcePath(path);
            var asset = Resources.Load(resourcePath);
            callback?.Invoke(asset != null, asset != null ? resourcePath.GetHashCode() : -1);
        }

        public string LoadText(string path)
        {
            var resourcePath = ToResourcePath(path);
            var asset = Resources.Load<UnityEngine.TextAsset>(resourcePath);
            if (asset == null)
            {
                var rawPath = path.StartsWith("res://", StringComparison.Ordinal)
                    ? "haots/" + path.Substring(6)
                    : "haots/" + path;
                asset = Resources.Load<UnityEngine.TextAsset>(rawPath);
            }
            return asset != null ? asset.text : null;
        }

        /// <summary>
        /// res:// 虚拟路径 → Unity Resources 路径。
        /// 约定：所有 HaoTS 资产都放在某个 Resources/haots/ 目录下，且不带扩展名。
        /// </summary>
        private static string ToResourcePath(string virtualPath)
        {
            var path = virtualPath.StartsWith("res://", StringComparison.Ordinal)
                ? virtualPath.Substring(6)
                : virtualPath;
            path = System.IO.Path.ChangeExtension(path, null);
            return "haots/" + path;
        }

        // ---------------------------------------------------------------- 音频

        public int PlayAudio(string path, bool loop, float volume)
        {
            var resourcePath = ToResourcePath(path);
            if (!_clipCache.TryGetValue(resourcePath, out var clip) || clip == null)
            {
                clip = Resources.Load<AudioClip>(resourcePath);
                if (clip == null) return -1;
                _clipCache[resourcePath] = clip;
            }

            if (_audioRoot == null)
            {
                var root = new GameObject("HaotsAudio");
                UnityEngine.Object.DontDestroyOnLoad(root);
                _audioRoot = root.transform;
            }

            var go = new GameObject("Audio_" + clip.name);
            go.transform.SetParent(_audioRoot, false);
            var source = go.AddComponent<AudioSource>();
            source.clip = clip;
            source.loop = loop;
            source.volume = volume * _masterVolume;
            source.Play();

            var handle = _nextAudioHandle++;
            _audioHandles[handle] = source;

            if (!loop)
            {
                UnityEngine.Object.Destroy(go, clip.length + 0.1f);
            }
            return handle;
        }

        public void StopAudio(int handle)
        {
            if (!_audioHandles.TryGetValue(handle, out var source)) return;
            _audioHandles.Remove(handle);
            if (source != null)
            {
                source.Stop();
                UnityEngine.Object.Destroy(source.gameObject);
            }
        }

        public void StopAllAudio()
        {
            foreach (var pair in _audioHandles)
            {
                if (pair.Value != null)
                {
                    pair.Value.Stop();
                    UnityEngine.Object.Destroy(pair.Value.gameObject);
                }
            }
            _audioHandles.Clear();
        }

        public void SetMasterVolume(float volume)
        {
            _masterVolume = Mathf.Clamp01(volume);
        }

        // ---------------------------------------------------------------- 环境

        /// <summary>
        /// UI 面板尺寸（面板像素）。
        ///
        /// 游戏侧拿它当「UI 空间尺寸」用（指针、调试信息），与指针坐标同一坐标系；
        /// 返回屏幕像素的话，改分辨率后面板缩放变了，两者就对不上。
        /// </summary>
        public float GetScreenWidth()
        {
            var width = _uiRoot != null ? _uiRoot.resolvedStyle.width : float.NaN;
            return !float.IsNaN(width) && width > 1f ? width : Screen.width;
        }

        public float GetScreenHeight()
        {
            var height = _uiRoot != null ? _uiRoot.resolvedStyle.height : float.NaN;
            return !float.IsNaN(height) && height > 1f ? height : Screen.height;
        }

        /// <summary>
        /// 设备屏幕密度（pixels per inch），CanvasScaler 的 ConstantPhysicalSize 模式
        /// 靠它把物理单位（厘米等）换算成像素。Screen.dpi 在未知设备上可能返回 0
        /// （Unity 官方 fallbackScreenDPI 默认也是 96），这里统一兜底，
        /// 避免 TS 侧拿到 0 后物理尺寸换算失真。
        /// </summary>
        public float GetDeviceDPI() => Screen.dpi > 0f ? Screen.dpi : 96f;

        /// <summary>面板尺寸变化时打一次日志（最多 5 次）：改分辨率后能直接看到换算基准</summary>
        private void LogPanelSizeIfChanged()
        {
            if (_panelSizeLogs >= 5) return;

            var size = new Vector2(GetScreenWidth(), GetScreenHeight());
            if (Mathf.Approximately(size.x, _lastPanelSize.x) && Mathf.Approximately(size.y, _lastPanelSize.y))
            {
                return;
            }

            _lastPanelSize = size;
            _panelSizeLogs++;
            Debug.Log(
                $"[HaoTS] UI 面板 {size.x:0.#}x{size.y:0.#} / 屏幕 {Screen.width}x{Screen.height}" +
                $"（缩放 {Screen.height / Mathf.Max(size.y, 1f):0.###}）");
        }

        // ---------------------------------------------------------------- 内部

        /// <summary>
        /// 0xRRGGBB → Color，并做 sRGB → Linear 转换。
        ///
        /// three.js 的颜色管理会把十六进制按 sRGB 解释并转成线性参与光照，
        /// Unity 在 Linear 色彩空间下材质/灯光颜色本来就要线性值，
        /// 所以这里必须显式转换，否则两端亮度必然不一致（差约 2 倍）。
        /// </summary>
        /// <summary>0xRRGGBB → Color（保持 sRGB 原值，不做转换；材质颜色用这个）</summary>
        private static Color ToSrgbColor(int hex, float alpha = 1f)
        {
            return new Color(
                ((hex >> 16) & 0xFF) / 255f,
                ((hex >> 8) & 0xFF) / 255f,
                (hex & 0xFF) / 255f,
                alpha);
        }

        private static Color ToColor(int hex, float alpha = 1f)
        {
            var r = ((hex >> 16) & 0xFF) / 255f;
            var g = ((hex >> 8) & 0xFF) / 255f;
            var b = (hex & 0xFF) / 255f;

            if (QualitySettings.activeColorSpace == ColorSpace.Linear)
            {
                r = Mathf.GammaToLinearSpace(r);
                g = Mathf.GammaToLinearSpace(g);
                b = Mathf.GammaToLinearSpace(b);
            }

            return new Color(r, g, b, alpha);
        }

        /// <summary>
        /// 相机清屏色专用：0xRRGGBB → 最终显示值。
        ///
        /// three 端把 clearColor 渲进线性 HDR RT，最后和场景一起过 Neutral 色调映射 +
        /// sRGB 编码；Unity 的 Camera.backgroundColor 是原样写屏的（不经过 shader 里的
        /// HaoTSNeutralToneMapping，也不参与输出编码）。实测传 ToColor(0x3b526b) 时
        /// 屏幕上是 (14,22,34)，正好等于线性值直接写屏；Web 同场景是 (27,57,84)。
        /// 所以这里在线性空间跑一遍与 HaoTSStandard.shader 同一条 Neutral 曲线，
        /// 再编码回 sRGB 交给 Camera。
        /// </summary>
        private static Color ToClearColor(int hex)
        {
            var c = ToColor(hex);
            const float startCompression = 0.8f - 0.04f;
            const float desaturation = 0.15f;

            var x = Mathf.Min(c.r, Mathf.Min(c.g, c.b));
            var offset = x < 0.08f ? x - 6.25f * x * x : 0.04f;
            c = new Color(c.r - offset, c.g - offset, c.b - offset, 1f);

            var peak = Mathf.Max(c.r, Mathf.Max(c.g, c.b));
            if (peak >= startCompression)
            {
                var d = 1f - startCompression;
                var newPeak = 1f - d * d / (peak + d - startCompression);
                var scale = newPeak / peak;
                c = new Color(c.r * scale, c.g * scale, c.b * scale, 1f);
                var g = 1f - 1f / (desaturation * (peak - newPeak) + 1f);
                c = Color.Lerp(c, new Color(newPeak, newPeak, newPeak, 1f), g);
            }

            return new Color(SrgbEncode(c.r), SrgbEncode(c.g), SrgbEncode(c.b), 1f);
        }

        private static float SrgbEncode(float c)
        {
            c = Mathf.Clamp01(c);
            return c <= 0.0031308f ? c * 12.92f : 1.055f * Mathf.Pow(c, 1f / 2.4f) - 0.055f;
        }

        private GameObject EnsureVisual(GameObject root)
        {
            var existing = root.transform.Find("Visual");
            if (existing != null) return existing.gameObject;

            var visual = new GameObject("Visual");
            visual.transform.SetParent(root.transform, false);
            return visual;
        }

        /// <summary>
        /// 懒加载 MeshFilter / MeshRenderer。
        /// 只有真正需要绘制时才加组件：否则纯逻辑实体（树根、相机、灯光）也会挂一个
        /// 默认灰材质的空渲染器，污染颜色审计与场景统计。
        /// </summary>
        private void EnsureVisualComponents(GameObject visual)
        {
            if (visual.GetComponent<MeshFilter>() == null) visual.AddComponent<MeshFilter>();

            var renderer = visual.GetComponent<MeshRenderer>();
            if (renderer != null) return;

            renderer = visual.AddComponent<MeshRenderer>();
            renderer.shadowCastingMode = ShadowCastingMode.On;
            renderer.receiveShadows = true;
            if (_baseMaterial != null) renderer.sharedMaterial = new Material(_baseMaterial);
        }

        private void ApplyPrimitive(GameObject visual, PrimitiveType type, Vector3 scale)
        {
            EnsureVisualComponents(visual);

            var mesh = PrimitiveMeshCache.Get(type);
            var filter = visual.GetComponent<MeshFilter>();
            filter.sharedMesh = mesh;
            visual.transform.localScale = scale;

            // 大平面（地面）不参与投影：64 米的地面投进阴影图里，每个纹素覆盖好几厘米，
            // 会把自己投成一大片暗斑（shadow acne），表现为"地面比树还暗"。
            //
            // 注意不能只判断 PrimitiveType.Plane：RPG 的地面是 64×0.2×64 的 box，
            // 原来那条分支对它从未生效。改成按世界尺寸判断"又大又薄"。
            var renderer = visual.GetComponent<Renderer>();
            if (renderer != null)
            {
                var worldSize = Vector3.Scale(mesh.bounds.size, scale);
                var hugeAndFlat = worldSize.y <= 0.5f && Mathf.Max(worldSize.x, worldSize.z) >= 8f;
                renderer.shadowCastingMode = type == PrimitiveType.Plane || hugeAndFlat
                    ? ShadowCastingMode.Off
                    : ShadowCastingMode.On;
            }

            visual.SetActive(true);
        }

        private void ApplyCone(GameObject visual, Vector3 size)
        {
            EnsureVisualComponents(visual);

            var filter = visual.GetComponent<MeshFilter>();
            filter.sharedMesh = ConeMeshProvider.Get();
            visual.transform.localScale = new Vector3(size.x, size.y, size.x);
            // 圆锥绕序已按 Unity「顺时针为正面」校正，保持默认背面剔除即可
            visual.SetActive(true);
        }

        private void ApplyModel(GameObject visual, string assetPath)
        {
            if (string.IsNullOrEmpty(assetPath)) return;
            var path = ToResourcePath(assetPath);

            var prefab = Resources.Load<GameObject>(path);
            if (prefab == null)
            {
                Debug.LogWarning("[HaoTS] 未找到模型 Prefab: " + path);
                return;
            }

            var instance = UnityEngine.Object.Instantiate(prefab, visual.transform);
            instance.name = "Model";
            instance.transform.localPosition = Vector3.zero;
            instance.transform.localRotation = Quaternion.identity;
        }

        private Renderer GetRenderer(int id)
        {
            if (!_objects.TryGetValue(id, out var go) || go == null) return null;

            // 几何统一挂在 Visual 子节点；但 Visual 可能在还没建网格时就存在（CreateObject 无条件建），
            // 此时它没有 Renderer —— 直接退回根节点，否则 SetMeshVisible / SetMeshColor 这类调用会静默失效。
            var visual = go.transform.Find("Visual");
            if (visual != null)
            {
                var renderer = visual.GetComponent<Renderer>();
                if (renderer != null) return renderer;
            }

            return go.GetComponent<Renderer>();
        }
    }

    /// <summary>程序化圆锥网格（Unity 没有内置 cone）：底面直径 1、高 1、中心在原点</summary>
    public static class ConeMeshProvider
    {
        private static Mesh _mesh;

        public static Mesh Get()
        {
            if (_mesh != null) return _mesh;

            const int segments = 20;
            var vertices = new List<Vector3>(segments + 1);
            var normals = new List<Vector3>(segments + 1);
            var uvs = new List<Vector2>(segments + 1);
            var triangles = new List<int>(segments * 3);

            for (var i = 0; i < segments; i++)
            {
                var angle = i / (float)segments * Mathf.PI * 2f;
                var x = Mathf.Cos(angle) * 0.5f;
                var z = Mathf.Sin(angle) * 0.5f;
                vertices.Add(new Vector3(x, -0.5f, z));
                normals.Add(new Vector3(x, 0.5f, z).normalized);
                uvs.Add(new Vector2(i / (float)segments, 0f));
            }

            var apex = vertices.Count;
            vertices.Add(new Vector3(0f, 0.5f, 0f));
            normals.Add(Vector3.up);
            uvs.Add(new Vector2(0.5f, 1f));

            for (var i = 0; i < segments; i++)
            {
                var next = (i + 1) % segments;
                triangles.Add(i);
                triangles.Add(apex);
                triangles.Add(next);
            }

            _mesh = new Mesh { name = "HaotsCone" };
            _mesh.SetVertices(vertices);
            _mesh.SetNormals(normals);
            _mesh.SetUVs(0, uvs);
            _mesh.SetTriangles(triangles, 0);
            _mesh.RecalculateBounds();
            return _mesh;
        }
    }

    /// <summary>内置几何体网格缓存（避免每次创建临时物体）</summary>
    internal static class PrimitiveMeshCache
    {
        private static readonly Dictionary<PrimitiveType, Mesh> Cache = new Dictionary<PrimitiveType, Mesh>();

        public static Mesh Get(PrimitiveType type)
        {
            if (Cache.TryGetValue(type, out var mesh) && mesh != null) return mesh;

            var probe = GameObject.CreatePrimitive(type);
            mesh = probe.GetComponent<MeshFilter>().sharedMesh;
            UnityEngine.Object.Destroy(probe);
            Cache[type] = mesh;
            return mesh;
        }
    }
}
