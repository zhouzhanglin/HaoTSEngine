using System;
using System.Collections;
using System.IO;
using Puerts;
using UnityEngine;

namespace HaoTS
{
    /// <summary>
    /// 游戏启动器：初始化 Puerts 运行时、加载打包好的 JS、驱动每帧。
    ///
    /// 使用方式：
    /// 1. 场景里放一个空 GameObject，挂上本脚本
    /// 2. 场景里必须有 UIDocument（声明式 UI 的宿主；缺失时 UI 会被跳过）
    /// 3. 先执行 `npm run build:unity` 生成 Assets/HaoTS/Resources/haots/&lt;包名&gt;.bytes
    ///
    /// 依赖：Packages/core（com.tencent.puerts.core）+ Packages/v8（com.tencent.puerts.v8）。
    /// 本项目全平台统一 V8 后端，不使用 QuickJS / Node.js。
    ///
    /// iOS 的区别只在 JIT：App Store 禁止运行时生成可执行代码，Puerts 官方 V8 的
    /// iOS 静态库用 #if PLATFORM_IOS 关闭 JIT（jitless，Ignition 解释执行）；
    /// Android / 桌面装的是同一个 V8 包，可开 JIT。C# 侧无需按平台切换。
    ///
    /// 物理与后端**无关**：Unity 端一律用自带 PhysX（所有平台同一套实现，验证一次即可）。
    /// </summary>
    public class HaoTSDriver : MonoBehaviour
    {
        [Tooltip("JS 包名（对应 Resources/haots/<包名>.bytes）")]
        [SerializeField] private string bundleFileName = "haotsgame.js";

        [Tooltip("校准模式：额外生成色卡球与镜像标记，用于和 Web 端做像素级比对")]
        [SerializeField] private bool calibrate;

        private ScriptEnv _env;
        private Action<float> _frame;
        private bool _ready;
        private int _frames;
        private bool _uiReported;

        /// <summary>单例守卫：切场景时新场景里如果再有一份 Driver，会把整局游戏和 UI 树重复创建一遍</summary>
        private static HaoTSDriver _instance;

        private void Awake()
        {
            if (_instance != null && _instance != this)
            {
                Debug.LogWarning("[HaoTS] 场景里存在多个 HaoTSDriver，已销毁重复的一份");
                Destroy(gameObject);
                return;
            }
            _instance = this;

            DontDestroyOnLoad(gameObject);
            Application.targetFrameRate = 60;

            // 物理固定步长与 Rapier 的 1/60 对齐：PhysX 只在 FixedUpdate 推进，
            // 用默认 0.02s（50Hz）会让同一段模拟比 Web 端少算 17% 的步数。
            Time.fixedDeltaTime = 1f / 60f;
        }

        /// <summary>
        /// 延迟一帧再启动 JS。
        ///
        /// Unity 的加载顺序是「所有 Awake → 所有 OnEnable」，而 UIDocument 的
        /// rootVisualElement 要到它自己的 OnEnable 才挂进面板。如果在 Awake 里启动游戏，
        /// JS 一次性生成整棵 UI 树时 UIDocument 还没就绪，节点会全部丢掉——
        /// 表现就是「3D 画面正常，UI Toolkit 里一片空白」。
        /// </summary>
        private IEnumerator Start()
        {
            yield return null;

            // 只有一条读取路径：Resources 里的 TextAsset（Assets/HaoTS/Resources/haots/<名>.bytes）。
            // Resources.Load 是同步的，没有 I/O 等待，Android / iOS / 桌面行为一致，
            // 也不依赖 StreamingAssets 与 UnityWebRequest。
            if (!HaoTSBundle.TryLoadTextAsset(bundleFileName, out var code, out var assetError))
            {
                Debug.LogError($"[HaoTS] 读取 JS 包失败：{assetError}（先执行 npm run build:unity）");
                yield break;
            }

            Debug.Log(
                $"[HaoTS] JS 包来源: TextAsset（Resources/haots/{Path.GetFileNameWithoutExtension(bundleFileName)}.bytes）");
            BootWithSource(code);
        }

        /// <summary>拿到（已解密的）JS 源码后再初始化运行时</summary>
        private void BootWithSource(string code)
        {
            var scriptBackend = HaoTSBackendFactory.Create(out var backendName);
            if (scriptBackend == null)
            {
                Debug.LogError(
                    "[HaoTS] 没有可用的 V8 后端。请执行 npm run install:puerts 安装 core + v8");
                return;
            }

            try
            {
                // Puerts 3.x：统一入口 ScriptEnv
                _env = new ScriptEnv(scriptBackend);
            }
            catch (Exception e)
            {
                Debug.LogError(
                    "[HaoTS] Puerts 初始化失败，通常是原生插件未加载（检查 Packages/core 与后端包的 Plugins 目录）：" + e);
                return;
            }

            // 只报告后端能力；物理固定走 PhysX（见 HaoTSPhysics）
            var hasWasm = HaoTSBackendFactory.HasWebAssembly(backendName);
            Debug.Log($"[HaoTS] JS 后端: {backendName}（WebAssembly: {(hasWasm ? "有" : "无")}）");
#if UNITY_IOS && !UNITY_EDITOR
            Debug.Log("[HaoTS] iOS: V8 jitless（Puerts 原生库 PLATFORM_IOS 分支关闭 JIT，解释器与脚本均随包）");
#endif

            // 加密包（.js.bin）在内存里解密，明文不落盘
            _env.Eval(code, bundleFileName);

            // C# → JS 的 UI 点击回调
            HaoTSBridge.OnUIClick = id =>
            {
                _env.Eval($"globalThis.HaoTSOnUIClick && globalThis.HaoTSOnUIClick({id})");
            };

            var start = _env.Eval<Action<object>>("globalThis.HaoTSMainStart");
            _frame = _env.Eval<Action<float>>("globalThis.HaoTSFrame");

            if (start == null || _frame == null)
            {
                Debug.LogError("[HaoTS] JS 包未导出 HaoTSMainStart/HaoTSFrame");
                return;
            }

            // 校准开关必须在启动前写入桥接，JS 侧启动时会读它决定是否生成色卡
            HaoTSBridge.Instance.Calibrate = calibrate;

            // 把桥接对象作为参数传入，避免依赖 JS 侧的 CS 全局约定
            start(HaoTSBridge.Instance);
            _ready = true;
        }

        private void Update()
        {
            if (!_ready) return;

            // 环境光每帧自愈（Unity 会在某些时机回填天空盒环境光，导致画面偏蓝）
            HaoTSBridge.Instance.EnsureAmbient();

            // 音频监听器每帧自愈：重开一局后相机重建有空窗期，缺 listener 会静音并刷警告
            HaoTSBridge.Instance.EnsureAudioListener();

            // 驱动 JS 微任务（Promise / 定时器），否则 engine.boot() 的 await 不会推进
            _env.Tick();

            // 先派发上一帧收集的 UI 点击：此时已经离开 UI Toolkit 的事件派发，
            // 回调里重建整棵树是安全的（回城 / 重开 / 关面板都走这条路）
            HaoTSBridge.Instance.FlushUiClicks();

            _frame(Time.deltaTime);

            // 骨骼动画：按 dt 推进 PlayableGraph（与 Web 端 AnimationMixer 同一算法）
            HaoTSBridge.Instance.TickAnimations(Time.deltaTime);

            // Hao2D（2D 骨骼动画）：推进由 Hao2DRenderer 自身完成，这里只派发积压的帧事件
            HaoTSBridge.Instance.TickHao2d();

            // 实例化（DrawMeshInstanced）是即时绘制：不每帧提交就不显示
            HaoTSBridge.Instance.TickInstances();

            // 公告牌（光晕/光柱）在 JS 帧之后对齐相机，避免被 SetTransform 覆盖
            HaoTSBridge.Instance.TickBillboards();

            // 等异步启动（engine.boot → 建 UI 树）跑完再报一次 UI 统计，方便定位「UI 空白」
            if (!_uiReported && ++_frames >= 30)
            {
                _uiReported = true;
                var ui = HaoTSBridge.Instance;
                var message =
                    $"[HaoTS] 启动完成：UI 请求 {ui.DiagnosticUIRequested} 个节点，实际创建 {ui.DiagnosticUICreated} 个";
                if (ui.DiagnosticUICreated == 0)
                {
                    Debug.LogWarning(message + "（检查场景里的 UIDocument / PanelSettings）");
                }
                else
                {
                    Debug.Log(message);
                }
            }
        }

        private void OnDestroy()
        {
            if (_instance == this) _instance = null;

            // 先让 JS 侧释放（清 UI 树、停物理），再拆运行时；否则切场景会留下孤儿节点
            if (_ready && _env != null)
            {
                try
                {
                    _env.Eval("globalThis.HaoTSDispose && globalThis.HaoTSDispose()");
                }
                catch (Exception e)
                {
                    Debug.LogWarning("[HaoTS] HaoTSDispose 调用失败：" + e.Message);
                }
            }

            HaoTSBridge.OnUIClick = null;
            _env?.Dispose();
            _env = null;
            _ready = false;
        }
    }
}
