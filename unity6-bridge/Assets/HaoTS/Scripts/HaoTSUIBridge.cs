using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using UnityEngine;
using UnityEngine.TextCore.Text;
using UnityEngine.UIElements;

namespace HaoTS
{
    /// <summary>
    /// 声明式 UI 的 UI Toolkit 实现。
    ///
    /// 设计目标：让 **绝大多数 HTML + div + CSS 写法**能直接转换过来。
    /// 规则参考 OneJS（Unity 的 JS/TS UI 方案）：
    ///
    ///   1. 裸数字 = 像素（`width: 100` ≡ `width: "100px"`）
    ///   2. 字符串用于百分比 / 关键字 / 显式单位（`"50%"`、`"auto"`、`"16px"`）
    ///   3. 颜色支持 #RGB、#RRGGBB、#RRGGBBAA、rgb()、rgba()、hsl()、命名色、transparent
    ///   4. 简写自动展开（margin / padding / borderWidth / borderRadius / border / flex）
    ///   5. 枚举接受 CSS 写法（`text-align: center`、`font-weight: 700`、`display: block`）
    ///   6. 无法表达时**告警一次并忽略**，绝不抛异常
    ///
    /// 同时补偿 UI Toolkit 与 CSS 的默认值差异（见 ApplyCssDefaults）。
    /// </summary>
    public partial class HaoTSBridge
    {
        private readonly Dictionary<int, VisualElement> _uiNodes = new Dictionary<int, VisualElement>();
        private VisualElement _uiRoot;

        // ------------------------------------------------------------ 设计分辨率标准

        /// <summary>
        /// 设计分辨率标准（新游戏一律按这个排版）：**1080×1920 + Expand**。
        ///
        /// Expand = 缩放系数取 `min(屏宽 / 1080, 屏高 / 1920)`：短边撑满，长边多出来的空间补到
        /// 画布上，设计稿整块永远完整可见（UGUI 的 `CanvasScaler.ScreenMatchMode.Expand`，
        /// UI Toolkit 同名 <see cref="PanelScreenMatchMode.Expand"/>，Unity 2022.3+ 都有）。
        ///
        /// 千万别写成 Shrink：UI Toolkit 的 Shrink 是**裁切**（系数取 max，面板不大于参考分辨率），
        /// 与 Expand 正好相反；枚举值 0=MatchWidthOrHeight / 1=Shrink / 2=Expand。
        ///
        /// 场景里**已有**的 PanelSettings 资产保持它自己的设计稿尺寸不动（那是各游戏的设计稿，
        /// 不是全局开关）；只有「新建 PanelSettings」和编辑器菜单
        /// 「HaoTSGame/UI/应用标准设计分辨率」会用下面这组值。
        /// </summary>
        public const int DesignWidth = 1080;

        /// <summary>设计稿高度，与 <see cref="DesignWidth"/> 成对使用</summary>
        public const int DesignHeight = 1920;

        /// <summary>屏幕匹配模式：Expand（面板不小于参考分辨率，与 Web 端 min 系数一致）</summary>
        public const PanelScreenMatchMode DesignScreenMatchMode = PanelScreenMatchMode.Expand;

        /// <summary>诊断用：TS 侧请求创建的 UI 节点数量（即使场景里没有 UIDocument 也会累加）</summary>
        public int DiagnosticUIRequested { get; private set; }

        /// <summary>诊断用：真正创建成功的 UI 节点数量</summary>
        public int DiagnosticUICreated { get; private set; }

        private bool _uiRootMissingLogged;

        /// <summary>不支持的属性只告警一次，避免每帧刷屏</summary>
        private static readonly HashSet<string> WarnedStyleKeys = new HashSet<string>();

        /// <summary>
        /// 记录每个节点「CSS 语义」的尺寸与内边距/边框，用于模拟 content-box。
        ///
        /// UI Toolkit 是 border-box（width 含 padding+border），CSS 默认是 content-box。
        /// 例：`width: 300; padding: 22` 在 Web 上外框是 344，Unity 只有 300 —— 直接导致
        /// 居中偏移（marginLeft 按 300 算）看起来"对不齐"。
        /// </summary>
        private sealed class BoxMetrics
        {
            public string WidthSpec;
            public string HeightSpec;
            public float PadLeft;
            public float PadRight;
            public float PadTop;
            public float PadBottom;
            public float BorderLeft;
            public float BorderRight;
            public float BorderTop;
            public float BorderBottom;
        }

        private readonly Dictionary<int, BoxMetrics> _uiBoxes = new Dictionary<int, BoxMetrics>();

        /// <summary>样式表：styleId → 打包好的样式串（同一份样式只解析一次）</summary>
        private readonly Dictionary<int, string> _styleClasses = new Dictionary<int, string>();

        /// <summary>节点当前使用的样式表 id（相同则整条跳过）</summary>
        private readonly Dictionary<int, int> _nodeStyleIds = new Dictionary<int, int>();

        private BoxMetrics GetBox(int id)
        {
            if (_uiBoxes.TryGetValue(id, out var box)) return box;
            box = new BoxMetrics();
            _uiBoxes[id] = box;
            return box;
        }

        // ---------------------------------------------------------------- 节点

        private VisualElement GetUIRoot()
        {
            // 只有「已经挂进面板」的根节点才算数：UIDocument 在 OnEnable 之前拿到的
            // rootVisualElement 没有 panel，往里加节点等于石沉大海
            if (_uiRoot != null && _uiRoot.panel != null) return _uiRoot;

            // 优先用场景里已有的（包括被禁用的），没有再运行时建一个
            var documents = UnityEngine.Object.FindObjectsByType<UIDocument>(
                FindObjectsInactive.Include, FindObjectsSortMode.None);
            var document = documents.Length > 0 ? documents[0] : null;
            if (document == null)
            {
                var host = new GameObject("HaoTSRuntimeUI");
                document = host.AddComponent<UIDocument>();
                document.panelSettings = CreateRuntimePanelSettings();
                Debug.LogWarning(
                    "[HaoTS] 场景中没有 UIDocument，已运行时创建 HaoTSRuntimeUI（"
                    + DesignWidth + "×" + DesignHeight + "，Expand）");
            }
            else if (!document.isActiveAndEnabled)
            {
                document.gameObject.SetActive(true);
                document.enabled = true;
            }

            // 没有 PanelSettings 时 rootVisualElement 不会挂到任何面板上
            if (document.panelSettings == null)
            {
                document.panelSettings = CreateRuntimePanelSettings();
                Debug.LogWarning(
                    "[HaoTS] UIDocument 缺少 PanelSettings，已自动创建（"
                    + DesignWidth + "×" + DesignHeight + "，Expand）");
            }

            var previousRoot = _uiRoot;
            var candidate = document.rootVisualElement;

            // 只在「第一次引导」时强制 Disable/Enable 把面板建出来。
            // 运行期再反复开关文档会让 rootVisualElement 整个被替换，旧节点变成孤儿（表现为 UI 全空）。
            if (!_uiRootBootstrapped && (candidate == null || candidate.panel == null))
            {
                document.enabled = false;
                document.enabled = true;
                candidate = document.rootVisualElement;
            }

            if (candidate == null || candidate.panel == null)
            {
                LogUiRootMissing("UIDocument 存在但 rootVisualElement 未挂进面板，声明式 UI 将被跳过");
                return null;
            }

            _uiRoot = candidate;
            _uiRootBootstrapped = true;

            // 根被换掉了：把旧根上的节点摘干净，避免两棵树叠在一起
            if (previousRoot != null && previousRoot != _uiRoot)
            {
                for (var i = previousRoot.childCount - 1; i >= 0; i--) previousRoot[i].RemoveFromHierarchy();
                _uiNodes.Clear();
                _pendingClicks.Clear();
            }

            // 面板根默认就撑满屏幕，这里再显式拉满一次：
            // 切换场景 / 换 UIDocument 之后，绝对定位的弹窗层如果拿不到父级尺寸就会退化成按内容撑开
            _uiRoot.style.position = Position.Absolute;
            _uiRoot.style.left = 0;
            _uiRoot.style.top = 0;
            _uiRoot.style.right = 0;
            _uiRoot.style.bottom = 0;

            _uiRoot.pickingMode = PickingMode.Ignore;
            // 字体只写在根节点上，让子节点像 CSS 一样继承；逐节点强制 Regular 会把
            // 父级的粗体继承打断（Web 端是继承的，两端就对不上了）
            ApplyRootFont(_uiRoot);
            HookPointerEvents(_uiRoot);
            _uiRootMissingLogged = false;
            return _uiRoot;
        }

        /// <summary>是否已经成功拿到过一次根节点（之后不再强制开关 UIDocument）</summary>
        private bool _uiRootBootstrapped;

        private void LogUiRootMissing(string message)
        {
            if (_uiRootMissingLogged) return;
            _uiRootMissingLogged = true;
            Debug.LogWarning("[HaoTS] " + message);
        }

        private bool _uiPointerHooked;

        /// <summary>
        /// 监听 UI 根节点的 PointerDown（trickle-down）：
        /// 只要点到可拾取元素（我们的按钮），这个回调就会在事件派发时触发，
        /// 记下帧号供 `IsPointerOverUI` 判断，不需要自己算坐标。
        /// </summary>
        private void HookPointerEvents(VisualElement root)
        {
            if (_uiPointerHooked) return;
            _uiPointerHooked = true;
            root.RegisterCallback<PointerDownEvent>(
                _ => { _uiPointerDownFrame = Time.frameCount; },
                TrickleDown.TrickleDown);
        }

        /// <summary>UI 最近一次收到 PointerDown 的帧号（-1 表示还没收到过）</summary>
        private int _uiPointerDownFrame = -1;

        /// <summary>屏蔽摇杆只打一次日志，避免刷屏</summary>
        private bool _pointerBlockLogged;

        /// <summary>
        /// 指针是否落在可点击的 UI 上（用于屏蔽虚拟摇杆）。
        ///
        /// Web 端的语义是「只有按钮 / 带 onClick 的节点接管指针」，其余一律穿透给画布；
        /// 这里用两道判据保持同样的语义：
        ///   1. UI Toolkit 自己派发的 PointerDown（trickle-down 到 UI 根）：只要点到可拾取元素就会有，
        ///      完全不依赖坐标换算，最可靠；
        ///   2. 兜底的几何命中测试：把鼠标屏幕坐标转成面板坐标后测按钮的 worldBound。
        /// </summary>
        public bool IsPointerOverUI()
        {
            var root = _uiRoot;
            if (root == null || root.panel == null) return false;

            if (_uiPointerDownFrame >= 0 && Mathf.Abs(Time.frameCount - _uiPointerDownFrame) <= 1)
            {
                LogPointerBlocked("UI 事件");
                return true;
            }

            // 与 PollPointer 用同一个换算（屏幕上左 = 面板上左），避免两处 y 轴约定不一致
            var panelPosition = ScreenToUiPoint(Input.mousePosition);

            foreach (var element in _uiNodes.Values)
            {
                if (element == null || !element.visible) continue;
                if (element is not Button && element.pickingMode != PickingMode.Position) continue;
                if (element.worldBound.Contains(panelPosition))
                {
                    LogPointerBlocked("命中按钮 " + element.name);
                    return true;
                }
            }
            return false;
        }

        /// <summary>UI 是否在指定帧或之后收到过 PointerDown（用于延迟一帧确认按下归属）</summary>
        public bool UiReceivedPress(int frame)
        {
            return _uiPointerDownFrame >= 0 && _uiPointerDownFrame >= frame;
        }

        private void LogPointerBlocked(string reason)
        {
            if (_pointerBlockLogged) return;
            _pointerBlockLogged = true;
            Debug.Log("[HaoTS] 指针落在 UI 上，已屏蔽虚拟摇杆（" + reason + "）");
        }

        /// <summary>
        /// 场景里没配 PanelSettings 时的兜底：按**设计分辨率标准**建一份
        /// （1080×1920 + PanelScreenMatchMode.Expand，与 Web 端 min 系数同一套算法）。
        ///
        /// 现有 demo 的场景里都有 PanelSettings 资产，走不到这里；这里只服务新工程。
        /// </summary>
        private static PanelSettings CreateRuntimePanelSettings()
        {
            var settings = ScriptableObject.CreateInstance<PanelSettings>();
            settings.name = "HaoTSRuntimePanelSettings";
            settings.scaleMode = PanelScaleMode.ScaleWithScreenSize;
            settings.referenceResolution = new Vector2Int(DesignWidth, DesignHeight);
            settings.screenMatchMode = DesignScreenMatchMode;
            settings.match = 0f; // Expand 模式下被忽略，与 Inspector 里的默认值保持一致
            return settings;
        }

        public void UICreateNode(int id, int parentId, string type)
        {
            DiagnosticUIRequested++;
            var root = GetUIRoot();
            if (root == null) return;

            VisualElement element;
            switch (type)
            {
                case "text":
                    element = new Label { pickingMode = PickingMode.Ignore };
                    break;
                case "panel":
                    // 面板只是布局容器，不参与拾取（与 Web 端 pointer-events:none 对齐）：
                    // 否则 HUD 的全屏容器会挡住 UI Toolkit 之外/之内的交互
                    element = new VisualElement { pickingMode = PickingMode.Ignore };
                    break;
                case "button":
                    element = new Button();
                    break;
                case "image":
                    element = new Image { scaleMode = ScaleMode.ScaleToFit, pickingMode = PickingMode.Ignore };
                    break;
                case "scroll":
                {
                    // 可滚动容器：UI Toolkit 只有 ScrollView 能滚动（普通 VisualElement 设 overflow 只会裁切）
                    // 竖向滚动条按需显示（与 Web 端 `overflow-y: auto` 的原生滚动条对齐）；
                    // 横向永远不滚，避免出现横向条抢占高度。
                    //
                    // pickingMode 必须是 Position（默认值）：设成 Ignore 就拿不到命中测试，
                    // 滚轮和指针拖动全都收不到 —— 表现就是「滚不动」。
                    var scroll = new ScrollView(ScrollViewMode.Vertical)
                    {
                        horizontalScrollerVisibility = ScrollerVisibility.Hidden,
                        verticalScrollerVisibility = ScrollerVisibility.Auto,
                        pickingMode = PickingMode.Position,
                    };
                    scroll.contentContainer.style.flexGrow = 0;
                    scroll.style.backgroundColor = Color.clear;
                    EnableDragScroll(scroll);
                    // 子节点通过 Add 进 contentContainer（ScrollView 重写了 Add）
                    element = scroll;
                    break;
                }
                default:
                    element = new VisualElement { pickingMode = PickingMode.Ignore };
                    break;
            }

            element.name = "haots-" + id;
            // 同 id 可能在上一次挂载里是别的节点，清掉它的尺寸规格
            _uiBoxes.Remove(id);
            ApplyCssDefaults(element);

            if (element is Button button)
            {
                button.style.backgroundColor = new Color(0.18f, 0.42f, 1f, 1f);
                button.style.color = Color.white;
                button.style.fontSize = 14;
                button.style.paddingLeft = 16;
                button.style.paddingRight = 16;
                button.style.paddingTop = 8;
                button.style.paddingBottom = 8;
                SetRadius(button, new Length(8, LengthUnit.Pixel));
                // 点击回调延迟到本帧 UI 事件派发结束之后再执行：
                // 回调里通常会 rebuildUi()（回城 / 重开 / 关面板），而整树销毁如果发生在
                // UI Toolkit 的事件派发过程中，会留下失效的捕获元素，后续布局/点击全乱。
                button.clicked += () => _pendingClicks.Enqueue(id);
            }

            var parent = parentId < 0 || !_uiNodes.TryGetValue(parentId, out var parentElement)
                ? root
                : parentElement;
            parent.Add(element);
            _uiNodes[id] = element;
            DiagnosticUICreated++;
        }

        /// <summary>
        /// 补偿 UI Toolkit 与 Web 的默认值差异。
        ///
        /// **以我们自己的 Web 渲染器为准**（`packages/backend-three/src/ui-dom.ts` 的
        /// `createNode`：`panel`/`text` 写 `flex-direction: column`，`button` 写 `row`），
        /// 而不是浏览器裸 div 的 row 默认值 —— 否则没写方向的 panel 会两端不一样：
        /// Web 竖排、Unity 横排。
        ///
        ///   | 项 | UI Toolkit 默认 | 这里显式写成 |
        ///   | flex-direction（panel） | row | **column**（与 Web 的 panel 一致） |
        ///   | flex-direction（button） | row | row（写明，不依赖主题） |
        ///   | margin | Button 等主题自带 | **0**（CSS 默认无 margin） |
        ///   | box-sizing | border-box | 两端一致（Web 渲染器也显式设了 border-box） |
        /// </summary>
        private static void ApplyCssDefaults(VisualElement element)
        {
            // CSS 普通块元素 / div 的默认 margin 是 0，
            // 而 Unity 的 Button 等控件主题自带 margin，会把布局挤偏
            element.style.marginTop = 0;
            element.style.marginRight = 0;
            element.style.marginBottom = 0;
            element.style.marginLeft = 0;

            // CSS 的 flex-shrink 默认是 1，UI Toolkit（Yoga）默认是 0。
            // 但不给文本元素加：文本被压缩时高度会塌掉，行与行互相叠在一起
            //（表现为「UI 全乱 / 文字重叠、按钮竖排」）。容器类才需要收缩。
            var isText = element is UnityEngine.UIElements.TextElement;
            element.style.flexShrink = isText ? 0f : 1f;

            if (isText)
            {
                // 显式写 Normal：部分 Unity 版本的运行时主题给 Label 带的是 nowrap，
                // 表现为「长文本一路冲出屏幕、不换行」（Web 端是 CSS 默认的 normal）。
                element.style.whiteSpace = WhiteSpace.Normal;

                // Yoga 和 CSS 一样有「自动最小尺寸」：文本必须能缩到内容宽度以下才会换行。
                // 按钮例外 —— 它们靠内容撑宽，允许缩小会被压成多行。
                if (!(element is Button)) element.style.minWidth = 0;
            }

            // 按钮不换行：否则宽度被压到最小内容时会竖排（「关/闭」两行）。
            // 注意 Button 也继承自 TextElement，所以这条必须放在上面那条之后。
            if (element is Button) element.style.whiteSpace = WhiteSpace.NoWrap;

            // 主题给文本元素自带 padding（实测 Label 左右 1~2px，上下也有），
            // 会把每一行撑高一点，累积起来就是「Unity 的行距比 Web 大」。
            // Web 的 div/span 默认 padding 是 0，这里对齐。
            if (isText)
            {
                element.style.paddingTop = 0;
                element.style.paddingRight = 0;
                element.style.paddingBottom = 0;
                element.style.paddingLeft = 0;
            }

            if (element is Label) return; // 单文本节点，方向无意义

            if (element is Button)
            {
                element.style.flexDirection = FlexDirection.Row; // Web 的 button 是 row + 居中
                return;
            }

            if (element is Image)
            {
                element.style.flexDirection = FlexDirection.Row; // Web 的 img 不设方向（默认 row）
                return;
            }

            // 其余都是 panel：Web 侧 div 显式写了 column
            element.style.flexDirection = FlexDirection.Column;
        }

        /// <summary>
        /// 鼠标拖拽滚动。
        ///
        /// UI Toolkit 的 ScrollView 只处理滚轮与触屏（`touchScrollBehavior` 的惯性滚动），
        /// 桌面鼠标按住拖动不会滚 —— 与浏览器 `overflow:auto` 的默认行为一致。
        /// 这里补一段最小实现：按下捕获指针，移动时按 delta 改 `scrollOffset`。
        ///
        /// 刻意不接管触屏（`pointerType == touch`）：交给 ScrollView 自带的惯性滚动，
        /// 否则两套实现会叠加成双倍滚动。
        /// </summary>
        private static void EnableDragScroll(ScrollView scroll)
        {
            var dragging = false;
            var pointerId = -1;
            var startY = 0f;
            var startOffset = 0f;

            scroll.RegisterCallback<PointerDownEvent>(evt =>
            {
                // 写全限定名：UnityEngine 里也有一个 PointerType（鼠标/触摸/笔），不限定会 CS0104
                if (evt.pointerType == UnityEngine.UIElements.PointerType.touch || evt.button != 0) return;
                // 起点落在子交互元素（按钮等）上时不抢事件，否则按钮按不动。
                // 文本是 PickingMode.Ignore，事件目标是滚动容器本身。
                if (evt.target as VisualElement != scroll) return;
                // 内容没超出就别拖
                if (scroll.verticalScroller == null || scroll.verticalScroller.highValue <= 0f) return;

                dragging = true;
                pointerId = evt.pointerId;
                startY = evt.position.y;
                startOffset = scroll.scrollOffset.y;
                scroll.CapturePointer(evt.pointerId);
                evt.StopPropagation();
            });

            scroll.RegisterCallback<PointerMoveEvent>(evt =>
            {
                if (!dragging || evt.pointerId != pointerId) return;
                var delta = evt.position.y - startY;
                scroll.scrollOffset = new Vector2(scroll.scrollOffset.x, startOffset - delta);
                evt.StopPropagation();
            });

            scroll.RegisterCallback<PointerUpEvent>(evt =>
            {
                if (!dragging || evt.pointerId != pointerId) return;
                dragging = false;
                if (scroll.HasPointerCapture(evt.pointerId)) scroll.ReleasePointer(evt.pointerId);
            });

            // 指针被别处抢走（比如窗口失焦）时兜底复位，否则下一次移动会带着旧的 startY 跳一下
            scroll.RegisterCallback<PointerCaptureOutEvent>(_ =>
            {
                dragging = false;
                pointerId = -1;
            });
        }

        private static Font _uiFontRegular;
        private static Font _uiFontBold;
        /// <summary>持久化的 SDF 字体资产（由菜单生成），有它就不需要运行期 Font → FontAsset 转换</summary>
        private static FontAsset _uiFontAssetRegular;
        private static FontAsset _uiFontAssetBold;
        private static bool _uiFontLoaded;

        /// <summary>
        /// 统一字体：与 Web 用的是同一份 OTF（由 asset-pipeline 同步到 Resources）。
        /// 不指定的话 UI Toolkit 用内置字体，字形宽度与浏览器不同，字间距/行距看起来就会有差异。
        /// </summary>
        /// <summary>
        /// 根节点只设一次 Regular，子节点继承（等价于 CSS 的 body { font-family }）。
        /// 显式写了 font-weight / font-style 的节点再走 ApplyFontStyle 覆盖。
        /// </summary>
        private static void ApplyRootFont(VisualElement root)
        {
            SetElementFont(root, _uiFontRegular);
        }

        // 字体定义必须缓存：`FontDefinition.FromFont(Font)` 每次调用都会让 TextCore
        // 现场造一个 FontAsset（连同图集纹理）。几百个节点 × 每次挂载都造一遍时，
        // 旧 FontAsset 会被回收，UI 侧还留着引用 —— 于是报
        // 「m_AtlasTextures of FontAsset doesn't exist anymore」并卡住布局测量。
        private static bool _fontDefinitionsReady;
        private static bool _hasRegularDefinition;
        private static bool _hasBoldDefinition;
        private static FontDefinition _regularDefinition;
        private static FontDefinition _boldDefinition;

        /// <summary>
        /// SDF 资产在打包后可能只剩空壳（构建期清空动态数据 / 图集子资产丢失）。
        /// 直接 FromSDFFont 会让文字全空甚至抛 m_AtlasTextures 异常，先确认图集纹理真的在。
        /// </summary>
        private static bool IsFontAssetUsable(FontAsset asset)
        {
            if (asset == null) return false;
            var atlases = asset.atlasTextures;
            if (atlases == null || atlases.Length == 0) return false;
            for (var i = 0; i < atlases.Length; i++)
            {
                if (atlases[i] == null) return false;
            }
            return true;
        }

        private static void EnsureFontDefinitions()
        {
            if (_fontDefinitionsReady) return;
            _fontDefinitionsReady = true;

            LoadUiFonts();

            // 优先用持久化 FontAsset：TextCore 直接吃现成的图集，
            // 不会在排版时现场造临时 FontAsset（那正是 m_AtlasTextures 报错的来源）
            if (IsFontAssetUsable(_uiFontAssetRegular))
            {
                _regularDefinition = FontDefinition.FromSDFFont(_uiFontAssetRegular);
                _hasRegularDefinition = true;
            }
            else if (_uiFontRegular != null)
            {
                // 全局只做一次 FromFont（同一个 FontDefinition 复用），不会逐节点造临时 FontAsset
                if (_uiFontAssetRegular != null)
                {
                    Debug.LogError(
                        "[HaoTS] Regular SDF 字体资产的图集不可用（打包时被清空？），已退回原始 OTF。" +
                        "跑菜单 HaoTSGame/资源/生成 UI 字体资产 后重新出包。");
                }
                _regularDefinition = FontDefinition.FromFont(_uiFontRegular);
                _hasRegularDefinition = true;
            }

            if (IsFontAssetUsable(_uiFontAssetBold))
            {
                _boldDefinition = FontDefinition.FromSDFFont(_uiFontAssetBold);
                _hasBoldDefinition = true;
            }
            else if (_uiFontBold != null)
            {
                if (_uiFontAssetBold != null)
                {
                    Debug.LogError(
                        "[HaoTS] Bold SDF 字体资产的图集不可用，已退回原始 OTF。" +
                        "跑菜单 HaoTSGame/资源/生成 UI 字体资产 后重新出包。");
                }
                _boldDefinition = FontDefinition.FromFont(_uiFontBold);
                _hasBoldDefinition = true;
            }

            if (!_hasRegularDefinition)
            {
                Debug.LogError(
                    "[HaoTS] UI 字体完全不可用，文字将不显示：先跑 npm run assets，" +
                    "再执行菜单 HaoTSGame/资源/生成 UI 字体资产（FontAsset SDF）。");
            }
        }

        /// <summary>
        /// 给元素指定字体。
        ///
        /// Unity 2022.2 起 `IStyle.unityFont` 标记为过时并被 TextCore 忽略（表现为回退到系统字体：
        /// 中文能显示、但字重/字宽和 Web 不一致，粗体完全丢失），必须用 `unityFontDefinition`。
        /// 定义对象全程复用（见 EnsureFontDefinitions），不要再逐元素 FromFont。
        /// </summary>
        private static void SetElementFont(VisualElement element, Font font)
        {
            EnsureFontDefinitions();
            // Regular 的 OTF 没打进包时，仍把可用的 SDF 定义挂到根节点上，
            // 否则整棵树退回主题默认字体，中文会全部变空白
            if (font == null && !_hasRegularDefinition) return;

#if UNITY_2022_2_OR_NEWER
            if (font == _uiFontBold && _hasBoldDefinition)
            {
                element.style.unityFontDefinition = new StyleFontDefinition(_boldDefinition);
                return;
            }
            if (_hasRegularDefinition)
            {
                element.style.unityFontDefinition = new StyleFontDefinition(_regularDefinition);
                return;
            }
#endif
            element.style.unityFont = font;
        }

        private static void LoadUiFonts()
        {
            if (_uiFontLoaded) return;
            _uiFontLoaded = true;

            _uiFontRegular = Resources.Load<Font>("haots/fonts/NotoSansSC-Regular");
            _uiFontBold = Resources.Load<Font>("haots/fonts/NotoSansSC-Bold");

            // 优先用「持久化的 SDF 字体资产」：TextCore 直接吃 FontAsset，
            // 不会在运行期现场造临时图集（后者会被回收并抛 MissingReferenceException）
            _uiFontAssetRegular = Resources.Load<FontAsset>("haots/fonts/NotoSansSC-Regular SDF");
            _uiFontAssetBold = Resources.Load<FontAsset>("haots/fonts/NotoSansSC-Bold SDF");

            if (_uiFontRegular == null)
            {
                Debug.LogWarning(
                    "[HaoTS] 未找到 UI 字体 Resources/haots/fonts/NotoSansSC-Regular，" +
                    "两端字形会不一致（执行 npm run assets 可同步）");
            }

            if (_uiFontBold == null)
            {
                Debug.LogWarning(
                    "[HaoTS] 未找到 UI 粗体 Resources/haots/fonts/NotoSansSC-Bold，" +
                    "粗体将退化为合成加粗，与 Web 端会有可见差异（执行 npm run assets 可同步）");
            }

            if (_uiFontAssetRegular == null || _uiFontAssetBold == null)
            {
                Debug.LogWarning(
                    "[HaoTS] 没有找到 FontAsset（haots/fonts/NotoSansSC-* SDF），" +
                    "将退回 Font 现场转换，可能出现 m_AtlasTextures 报错；" +
                    "菜单 HaoTSGame/资源/生成 UI 字体资产（FontAsset SDF） 可一键生成");
            }

            if (_uiFontRegular != null && _uiFontBold != null)
            {
                Debug.Log(
                    "[HaoTS] UI 字体：NotoSansSC Regular + Bold（" +
                    (_uiFontAssetRegular != null && _uiFontAssetBold != null ? "FontAsset SDF" : "Font 现场转换") +
                    "，粗体走真实 Bold 字形）");
            }
        }

        /// <summary>
        /// 按字重/字形应用字体。粗体优先用真实 Bold 字体资产（与 Web 端 700 字重同一份字形），
        /// 只有缺资产时才退回合成加粗；斜体没有对应字体，仍靠 UI Toolkit 的倾斜合成。
        /// </summary>
        private static void ApplyFontStyle(VisualElement element, FontStyle fontStyle)
        {
            LoadUiFonts();

            var bold = fontStyle == FontStyle.Bold || fontStyle == FontStyle.BoldAndItalic;
            var italic = fontStyle == FontStyle.Italic || fontStyle == FontStyle.BoldAndItalic;

            var font = bold && _uiFontBold != null ? _uiFontBold : _uiFontRegular;
            SetElementFont(element, font);

            // 已经用真实 Bold 字形时不能再叠合成加粗，否则会比 Web 端明显更黑
            var syntheticBold = bold && _uiFontBold == null;
            element.style.unityFontStyleAndWeight = syntheticBold
                ? (italic ? FontStyle.BoldAndItalic : FontStyle.Bold)
                : (italic ? FontStyle.Italic : FontStyle.Normal);
        }

        // ---------------------------------------------------------------- 样式

        public void UISetStyle(int id, string property, string value)
        {
            ApplyStyleKey(id, property, value);
        }

        /// <summary>
        /// 批量设置样式：一次跨语言调用下发整份样式。
        ///
        /// 每次挂载 UI 都是「销毁整棵树 + 逐节点创建」，单节点 8～10 个属性时，
        /// 三百多个节点会放大成三千多次编组调用；合并成一条后每节点只剩一次。
        /// 格式：`key=value`，用 U+001F 分隔（值里不会出现这个字符）。
        /// </summary>
        /// <summary>
        /// 直接下发样式串（动态样式走这条：摇杆旋钮这类每帧都在变的值没必要进样式表）。
        /// </summary>
        public void UISetStyles(int id, string packed)
        {
            if (string.IsNullOrEmpty(packed)) return;

            // 直接写入后，节点与样式表的对应关系失效，下次比对必须重新应用
            _nodeStyleIds.Remove(id);
            ApplyStyleEntries(id, packed);
        }

        /// <summary>
        /// 登记一份样式表（同一份样式只发一次，之后只发 styleId）。
        ///
        /// 为什么要这层：UI 里大量节点样式完全相同（卡片、按钮、列表行），
        /// 早期每个节点每次都要把整串 `key=value` 送过桥；现在首次登记一次，
        /// 之后每帧只批量送 `id:styleId`，跨语言调用量从「节点数」降到「1 次/帧」。
        /// </summary>
        public void UISetStyleClass(int styleId, string packed)
        {
            _styleClasses[styleId] = packed ?? string.Empty;
        }

        /// <summary>批量应用样式表：`id:styleId` 用 U+001F 分隔</summary>
        public void UISetStyleIds(string packed)
        {
            if (string.IsNullOrEmpty(packed)) return;

            foreach (var entry in packed.Split(StyleEntrySeparator))
            {
                if (entry.Length == 0) continue;
                var index = entry.IndexOf(':');
                if (index <= 0) continue;

                if (!int.TryParse(entry.Substring(0, index), out var id)) continue;
                if (!int.TryParse(entry.Substring(index + 1), out var styleId)) continue;

                // 同一节点重复应用同一份样式：整条跳过
                if (_nodeStyleIds.TryGetValue(id, out var current) && current == styleId) continue;
                if (!_styleClasses.TryGetValue(styleId, out var classPacked)) continue;

                ApplyStyleEntries(id, classPacked);
                _nodeStyleIds[id] = styleId;
            }
        }

        private void ApplyStyleEntries(int id, string packed)
        {
            // 样式是「全量」下发的：上一份里有、这一份里没有的变换必须复位。
            // Web 端每次都会重写整条 transform（KEY_TO_CSS 里三个键都指向 transform），
            // 而 UI Toolkit 是分属性赋值 —— 不清就会残留上一帧的位移/旋转/缩放。
            //
            // 刻意不碰 display：它由 UISetVisible 管理，复位会把 setVisible(false) 的节点显示出来。
            if (_uiNodes.TryGetValue(id, out var styleTarget) && styleTarget != null)
            {
                ResetVolatileStyle(styleTarget.style);
            }

            // fontSize 最后再应用：设置 unityFontDefinition 可能触发 TextElement 重置字号，
            // 一旦顺序是「先 fontSize 后 fontWeight」，字号就会被吃回主题默认值（行高随之变大）
            string fontSize = null;

            foreach (var entry in packed.Split(StyleEntrySeparator))
            {
                if (entry.Length == 0) continue;
                var index = entry.IndexOf('=');
                if (index <= 0) continue;

                var key = entry.Substring(0, index);
                var value = entry.Substring(index + 1);

                if (key == "fontSize")
                {
                    fontSize = value;
                    continue;
                }

                ApplyStyleKey(id, key, value);
            }

            if (fontSize != null) ApplyStyleKey(id, "fontSize", fontSize);
        }

        /// <summary>
        /// 把「可能被动画驱动、又可能从样式里消失」的属性复位成中性值。
        ///
        /// 只做幂等赋值（0 位移 / 0 度 / 1 倍 / 全不透明），不用 StyleKeyword，
        /// 免得踩不同 Unity 版本上隐式转换的差异。
        /// </summary>
        private static void ResetVolatileStyle(IStyle style)
        {
            style.translate = new Translate(
                new Length(0f, LengthUnit.Pixel),
                new Length(0f, LengthUnit.Pixel));
            style.rotate = new Rotate(Angle.Degrees(0f));
            style.scale = new Scale(Vector3.one);
            style.opacity = 1f;
            style.visibility = Visibility.Visible;
        }

        private const char StyleEntrySeparator = '\u001f';

        /// <summary>
        /// 按钮文字的光学居中补偿（按 em 计）。
        ///
        /// TextCore 的 MiddleCenter 居中的是**行盒**，而行盒高度由字体度量决定（本项目的
        /// SDF 是 1.489em）；汉字墨迹只占 em 的中下部（capLine≈0.733em，下方几乎没有留白），
        /// 行盒居中后墨迹中心天然比几何中心低约 0.13em —— 看起来就是「逻辑居中但视觉偏下」。
        /// 这里把内容框从底部收窄 0.18em，文字随之上移 0.09em。
        ///
        /// **只补偿 Unity**：Web 端同样的文字用 flex 居中，实测视觉位置正常；
        /// 浏览器和 TextCore 对行盒内 leading 的处理不同，只有 UI Toolkit 偏得明显。
        /// </summary>
        private const float ButtonTextOpticalPaddingEm = 0.18f;

        /// <summary>用户原本设置的按钮 paddingBottom（补偿前），用于避免每次样式更新重复累加</summary>
        private static readonly Dictionary<int, float> _buttonBasePaddingBottom =
            new Dictionary<int, float>();

        private void ApplyStyleKey(int id, string property, string value)
        {
            if (!_uiNodes.TryGetValue(id, out var element) || element == null) return;
            if (string.IsNullOrWhiteSpace(property)) return;

            var style = element.style;
            var key = property.Trim();
            var raw = (value ?? string.Empty).Trim();

            switch (key)
            {
                // ---- 盒模型 / 尺寸 ----
                case "width": SetSizeSpec(id, element, true, raw); break;
                case "height": SetSizeSpec(id, element, false, raw); break;
                case "minWidth": ApplyLength(v => style.minWidth = v, raw, element); break;
                case "minHeight": ApplyLength(v => style.minHeight = v, raw, element); break;
                case "maxWidth": ApplyLength(v => style.maxWidth = v, raw, element); break;
                case "maxHeight": ApplyLength(v => style.maxHeight = v, raw, element); break;
                case "flexBasis": ApplyLength(v => style.flexBasis = v, raw, element); break;

                // ---- 定位 ----
                case "position": style.position = ParsePosition(raw); break;
                case "left": ApplyLength(v => style.left = v, raw, element); break;
                case "top": ApplyLength(v => style.top = v, raw, element); break;
                case "right": ApplyLength(v => style.right = v, raw, element); break;
                case "bottom": ApplyLength(v => style.bottom = v, raw, element); break;

                // ---- Flex ----
                case "flexDirection": style.flexDirection = ParseFlexDirection(raw); break;
                case "justifyContent": style.justifyContent = ParseJustify(raw); break;
                case "alignItems": style.alignItems = ParseAlign(raw); break;
                case "alignSelf": style.alignSelf = ParseAlign(raw); break;
                case "alignContent": style.alignContent = ParseAlign(raw); break;
                case "flexWrap": style.flexWrap = ParseWrap(raw); break;
                case "flexGrow": style.flexGrow = ToFloat(raw, 0f); break;
                case "flexShrink": style.flexShrink = ToFloat(raw, 1f); break;
                case "flex": ApplyFlexShorthand(style, raw); break;

                // ---- 间距（支持 1~4 值简写）----
                case "padding":
                    ApplyEdgeShorthand(raw, (top, right, bottom, left) =>
                    {
                        ApplyLength(v => style.paddingTop = v, top, element);
                        ApplyLength(v => style.paddingRight = v, right, element);
                        ApplyLength(v => style.paddingBottom = v, bottom, element);
                        ApplyLength(v => style.paddingLeft = v, left, element);

                        var box = GetBox(id);
                        box.PadTop = ToLength(top, element).value;
                        box.PadRight = ToLength(right, element).value;
                        box.PadBottom = ToLength(bottom, element).value;
                        box.PadLeft = ToLength(left, element).value;
                        RefreshBoxSize(id, element);
                    });
                    RememberButtonPaddingBottom(id, element);
                    ApplyButtonOpticalCenter(id, element);
                    break;
                // CSS 简写：Web 端映射成左右/上下两条，Unity 侧必须同样展开，
                // 否则按钮会丢掉内边距、退回主题默认值（尺寸与 Web 对不上）
                case "paddingHorizontal":
                    ApplyLength(v => style.paddingLeft = v, raw, element);
                    ApplyLength(v => style.paddingRight = v, raw, element);
                    GetBox(id).PadLeft = ToLength(raw, element).value;
                    GetBox(id).PadRight = ToLength(raw, element).value;
                    RefreshBoxSize(id, element);
                    break;
                case "paddingVertical":
                    ApplyLength(v => style.paddingTop = v, raw, element);
                    ApplyLength(v => style.paddingBottom = v, raw, element);
                    GetBox(id).PadTop = ToLength(raw, element).value;
                    GetBox(id).PadBottom = ToLength(raw, element).value;
                    RefreshBoxSize(id, element);
                    RememberButtonPaddingBottom(id, element);
                    ApplyButtonOpticalCenter(id, element);
                    break;
                case "paddingTop":
                    ApplyLength(v => style.paddingTop = v, raw, element);
                    GetBox(id).PadTop = ToLength(raw, element).value;
                    RefreshBoxSize(id, element);
                    break;
                case "paddingRight":
                    ApplyLength(v => style.paddingRight = v, raw, element);
                    GetBox(id).PadRight = ToLength(raw, element).value;
                    RefreshBoxSize(id, element);
                    break;
                case "paddingBottom":
                    ApplyLength(v => style.paddingBottom = v, raw, element);
                    GetBox(id).PadBottom = ToLength(raw, element).value;
                    RefreshBoxSize(id, element);
                    RememberButtonPaddingBottom(id, element);
                    ApplyButtonOpticalCenter(id, element);
                    break;
                case "paddingLeft":
                    ApplyLength(v => style.paddingLeft = v, raw, element);
                    GetBox(id).PadLeft = ToLength(raw, element).value;
                    RefreshBoxSize(id, element);
                    break;

                case "margin": ApplyEdgeShorthand(raw, (top, right, bottom, left) =>
                {
                    ApplyLength(v => style.marginTop = v, top, element, allowAuto: true);
                    ApplyLength(v => style.marginRight = v, right, element, allowAuto: true);
                    ApplyLength(v => style.marginBottom = v, bottom, element, allowAuto: true);
                    ApplyLength(v => style.marginLeft = v, left, element, allowAuto: true);
                }); break;
                case "marginHorizontal":
                    ApplyLength(v => style.marginLeft = v, raw, element, allowAuto: true);
                    ApplyLength(v => style.marginRight = v, raw, element, allowAuto: true);
                    break;
                case "marginVertical":
                    ApplyLength(v => style.marginTop = v, raw, element, allowAuto: true);
                    ApplyLength(v => style.marginBottom = v, raw, element, allowAuto: true);
                    break;
                case "marginTop": ApplyLength(v => style.marginTop = v, raw, element, allowAuto: true); break;
                case "marginRight": ApplyLength(v => style.marginRight = v, raw, element, allowAuto: true); break;
                case "marginBottom": ApplyLength(v => style.marginBottom = v, raw, element, allowAuto: true); break;
                case "marginLeft": ApplyLength(v => style.marginLeft = v, raw, element, allowAuto: true); break;

                // ---- 边框 ----
                case "border": ApplyBorderShorthand(element, raw); RecordBorder(id, element); break;
                case "borderWidth":
                    ApplyEdgeShorthand(raw, (t, r, b, l) => SetBorderWidth(element, t, r, b, l));
                    RecordBorder(id, element);
                    break;
                case "borderTopWidth":
                    style.borderTopWidth = ToLength(raw, element).value;
                    RecordBorder(id, element);
                    break;
                case "borderRightWidth":
                    style.borderRightWidth = ToLength(raw, element).value;
                    RecordBorder(id, element);
                    break;
                case "borderBottomWidth":
                    style.borderBottomWidth = ToLength(raw, element).value;
                    RecordBorder(id, element);
                    break;
                case "borderLeftWidth":
                    style.borderLeftWidth = ToLength(raw, element).value;
                    RecordBorder(id, element);
                    break;

                case "borderColor": ApplyEdgeShorthand(raw, (t, r, b, l) =>
                {
                    style.borderTopColor = ToColor(t);
                    style.borderRightColor = ToColor(r);
                    style.borderBottomColor = ToColor(b);
                    style.borderLeftColor = ToColor(l);
                }); break;
                case "borderTopColor": style.borderTopColor = ToColor(raw); break;
                case "borderRightColor": style.borderRightColor = ToColor(raw); break;
                case "borderBottomColor": style.borderBottomColor = ToColor(raw); break;
                case "borderLeftColor": style.borderLeftColor = ToColor(raw); break;

                case "borderRadius": ApplyEdgeShorthand(raw, (tl, tr, br, bl) =>
                {
                    ApplyLength(v => style.borderTopLeftRadius = v, tl, element);
                    ApplyLength(v => style.borderTopRightRadius = v, tr, element);
                    ApplyLength(v => style.borderBottomRightRadius = v, br, element);
                    ApplyLength(v => style.borderBottomLeftRadius = v, bl, element);
                }); break;
                case "borderTopLeftRadius": ApplyLength(v => style.borderTopLeftRadius = v, raw, element); break;
                case "borderTopRightRadius": ApplyLength(v => style.borderTopRightRadius = v, raw, element); break;
                case "borderBottomLeftRadius": ApplyLength(v => style.borderBottomLeftRadius = v, raw, element); break;
                case "borderBottomRightRadius": ApplyLength(v => style.borderBottomRightRadius = v, raw, element); break;

                // ---- 外观 ----
                case "backgroundColor": style.backgroundColor = ToColor(raw); break;
                case "color": style.color = ToColor(raw); break;
                case "opacity": style.opacity = Mathf.Clamp01(ToFloat(raw, 1f)); break;
                case "display": style.display = ParseDisplay(raw); break;
                case "visibility": style.visibility = ParseVisibility(raw); break;
                case "overflow": style.overflow = ParseOverflow(raw); break;

                // ---- 文本 ----
                case "fontSize":
                    ApplyLength(v => style.fontSize = v, raw, element);
                    ApplyButtonOpticalCenter(id, element);
                    break;
                case "fontWeight": ApplyFontStyle(element, ParseFontWeight(raw)); break;
                case "fontStyle": ApplyFontStyle(element, ParseFontStyle(raw)); break;
                case "textAlign":
                    style.unityTextAlign = ParseTextAlign(raw);
                    ApplyButtonOpticalCenter(id, element);
                    break;
                case "whiteSpace": style.whiteSpace = ParseWhiteSpace(raw); break;
                case "textOverflow": style.textOverflow = ParseTextOverflow(raw); break;
                case "letterSpacing":
                    // UI Toolkit 以「1/100 em」为单位，这里按 em 换算
                    style.letterSpacing = new Length(ToFloat(raw, 0f), LengthUnit.Percent);
                    break;

                // ---- 变换（CSS transform 的友好简写）----
                case "translate": ApplyTranslate(style, raw); break;
                case "rotate": ApplyRotate(style, raw); break;
                case "scale": ApplyScale(style, raw); break;

                default:
                    // 无法表达（gap / boxShadow / zIndex / aspectRatio ...）：
                    // 只告警一次并忽略，绝不中断整个 UI 的构建
                    if (WarnedStyleKeys.Add(key))
                    {
                        Debug.LogWarning($"[HaoTS] UI 样式 `{key}` 在 UI Toolkit 中不受支持，已忽略（仅告警一次）");
                    }
                    break;
            }
        }

        /// <summary>记录用户设置的 paddingBottom（补偿前），避免每次样式更新重复累加</summary>
        private static void RememberButtonPaddingBottom(int id, VisualElement element)
        {
            if (!(element is Button)) return;
            var pad = element.style.paddingBottom;
            if (pad.keyword == StyleKeyword.Undefined && pad.value.unit == LengthUnit.Pixel)
            {
                _buttonBasePaddingBottom[id] = pad.value.value;
            }
        }

        /// <summary>
        /// 按钮文字光学居中：只对「显式垂直居中 + 有像素字号」的 Button 生效。
        /// 通过收窄内容框底部让文字上移，背景/边框不受影响。
        /// </summary>
        private void ApplyButtonOpticalCenter(int id, VisualElement element)
        {
            if (!(element is Button)) return;
            var style = element.style;

            var align = style.unityTextAlign;
            if (align.keyword != StyleKeyword.Undefined || align.value != TextAnchor.MiddleCenter) return;

            var size = style.fontSize;
            if (size.keyword != StyleKeyword.Undefined || size.value.unit != LengthUnit.Pixel) return;

            var px = size.value.value;
            if (px <= 0f) return;

            var basePad = _buttonBasePaddingBottom.TryGetValue(id, out var stored) ? stored : 0f;
            var compensated = basePad + px * ButtonTextOpticalPaddingEm;

            style.paddingBottom = compensated;

            // box 缓存用于自动尺寸计算，要同步，否则 auto 高度会少算这段 padding
            var box = GetBox(id);
            box.PadBottom = compensated;
            RefreshBoxSize(id, element);
        }

        public void UISetText(int id, string text)
        {
            if (!_uiNodes.TryGetValue(id, out var element)) return;
            switch (element)
            {
                case Label label:
                    label.text = text;
                    break;
                case Button button:
                    button.text = text;
                    break;
            }
        }

        // ---------------------------------------------------------------- 九宫格（9-slice）

        private static Dictionary<string, UISliceEntry> _uiSlices;
        private static bool _uiSlicesLoaded;

        /// <summary>
        /// 懒加载切片表。`npm run assets` 会把 assets/slices.json 写成 Resources/haots/slices.bytes
        /// （.bytes 一定被导入为 TextAsset；.json 在个别工程里会被当成 DefaultAsset，Resources.Load 直接返回 null）。
        /// 加载失败时不写"已加载"标记，下次 setImage 会重试，避免首帧资源未就绪就永久判定为空。
        /// </summary>
        private static UISliceEntry GetUISlice(string src)
        {
            if (!_uiSlicesLoaded)
            {
                var loaded = new Dictionary<string, UISliceEntry>(StringComparer.Ordinal);
                try
                {
                    // 不能用裸 TextAsset：本文件 using 了 UnityEngine.TextCore.Text，
                    // 那里也有一个 TextAsset，会 CS0104 二义性
                    var asset = Resources.Load<UnityEngine.TextAsset>("haots/slices");
                    if (asset == null)
                    {
                        // 兼容早期版本生成的 .json（Resource 里两种扩展名同名会互相干扰，所以只作回退）
                        asset = Resources.Load<UnityEngine.TextAsset>("haots/slices.json");
                    }

                    if (asset == null)
                    {
                        Debug.LogError(
                            "[HaoTS] 找不到 Resources/haots/slices.bytes —— 九宫格不会生效。" +
                            "先在仓库根目录跑 npm run assets，等 Unity 导入完成后再进入 Play。");
                        return null;
                    }

                    var parsed = JsonUtility.FromJson<UISliceTable>(asset.text);
                    if (parsed?.slices != null)
                    {
                        foreach (var entry in parsed.slices)
                        {
                            if (entry == null || string.IsNullOrEmpty(entry.path)) continue;
                            loaded[entry.path] = entry;
                        }
                    }

                    _uiSlices = loaded;
                    _uiSlicesLoaded = true;
                    Debug.Log($"[HaoTS] 九宫格切片表已加载：{_uiSlices.Count} 条（{asset.name}）");
                }
                catch (Exception error)
                {
                    Debug.LogError($"[HaoTS] 解析切片表失败，九宫格已跳过：{error}");
                    return null;
                }
            }

            return _uiSlices != null && _uiSlices.TryGetValue(src, out var value) ? value : null;
        }

        /// <summary>
        /// UI Toolkit 的 `-unity-slice-*` 是 StyleInt（不是 StyleLength），只接受整数像素，
        /// 所以资产管线导出的 slices.json 也统一取整，保证两端数值一致。
        /// </summary>
        private static StyleInt SliceInt(float value)
        {
            return new StyleInt(Mathf.RoundToInt(value));
        }

        // ---------------------------------------------------------------- 图集（atlas）

        private static Dictionary<string, AtlasSpriteEntry> _atlasSprites;
        private static Dictionary<string, AtlasEntry> _atlasEntries;
        private static readonly Dictionary<string, Sprite> _atlasSpriteCache =
            new Dictionary<string, Sprite>(StringComparer.Ordinal);
        /// <summary>九宫格子图裁剪出的独立纹理（按 res:// 路径缓存）</summary>
        private static readonly Dictionary<string, Texture2D> _atlasTextureCache =
            new Dictionary<string, Texture2D>(StringComparer.Ordinal);
        private static bool _atlasLoaded;
#if UNITY_EDITOR
        /// <summary>每个 res:// 路径只打印一次九宫格诊断，避免刷屏</summary>
        private static readonly HashSet<string> _atlasSliceLogged = new HashSet<string>(StringComparer.Ordinal);
#endif

        /// <summary>
        /// 懒加载图集表（Resources/haots/atlas.bytes）。命中说明这张图已打进图集，
        /// 运行时不再有独立文件，需要从图集大图里切子图。
        /// </summary>
        private static AtlasSpriteEntry GetAtlasSpriteEntry(string src)
        {
            if (!_atlasLoaded)
            {
                _atlasLoaded = true;
                _atlasSprites = new Dictionary<string, AtlasSpriteEntry>(StringComparer.Ordinal);
                _atlasEntries = new Dictionary<string, AtlasEntry>(StringComparer.Ordinal);
                try
                {
                    var asset = Resources.Load<UnityEngine.TextAsset>("haots/atlas");
                    if (asset != null && !string.IsNullOrEmpty(asset.text))
                    {
                        var table = JsonUtility.FromJson<AtlasTable>(asset.text);
                        foreach (var atlas in table?.atlases ?? Array.Empty<AtlasEntry>())
                        {
                            if (atlas == null || string.IsNullOrEmpty(atlas.name)) continue;
                            _atlasEntries[atlas.name] = atlas;
                            foreach (var sprite in atlas.sprites ?? Array.Empty<AtlasSpriteEntry>())
                            {
                                if (sprite == null || string.IsNullOrEmpty(sprite.path)) continue;
                                sprite.atlasName = atlas.name;
                                _atlasSprites[sprite.path] = sprite;
                            }
                        }
                        Debug.Log($"[HaoTS] 图集已加载：{_atlasEntries.Count} 张 / {_atlasSprites.Count} 个碎图");
                    }
                    else
                    {
                        // 这条分支以前是静默的：图集表没导入 → 所有 res:// 贴图退回单图，
                        // 而单图进图集后已被管线删除 → 界面全是纯色块且 Console 干净。
                        Debug.LogWarning(
                            "[HaoTS] 图集表缺失：Resources/haots/atlas.bytes 未找到或内容为空。" +
                            "进图集的贴图会退回单图加载，而单图不会单独导出，UI 将只剩纯色块。" +
                            "请先跑 npm run assets，并等 Unity 完成导入（确认 atlas.bytes 被识别为 TextAsset）。");
                    }
                }
                catch (Exception error)
                {
                    Debug.LogError($"[HaoTS] 解析图集失败，九宫格与图集会失效：{error}");
                }
            }

            return _atlasSprites != null && _atlasSprites.TryGetValue(src, out var entry) ? entry : null;
        }

        private static Sprite GetAtlasSprite(AtlasSpriteEntry entry)
        {
            if (_atlasSpriteCache.TryGetValue(entry.path, out var cached)) return cached;

            var texture = Resources.Load<Texture2D>("haots/atlas/" + entry.atlasName);
            if (texture == null)
            {
                Debug.LogError($"[HaoTS] 找不到图集纹理 Resources/haots/atlas/{entry.atlasName}（先跑 npm run assets）");
                return null;
            }

            // Unity 纹理原点在左下，图集表里的 y 从顶部算，需要翻转
            var rect = new Rect(entry.x, texture.height - entry.y - entry.height, entry.width, entry.height);
            // Sprite 的 border 顺序是 (left, bottom, right, top)，正是 UI Toolkit 的九宫格切片
            var border = entry.sliced && entry.slice != null
                ? new Vector4(entry.slice.left, entry.slice.bottom, entry.slice.right, entry.slice.top)
                : Vector4.zero;

            var sprite = Sprite.Create(
                texture, rect, new Vector2(0.5f, 0.5f), 100f, 0, SpriteMeshType.FullRect, border);
            sprite.name = entry.path;
            _atlasSpriteCache[entry.path] = sprite;
            return sprite;
        }

        /// <summary>
        /// 把图集里的一块裁成独立 Texture2D（GPU 拷贝，不需要纹理开 Read/Write）。
        /// 九宫格必须走 Texture2D + `-unity-slice-*`，这是 UI Toolkit 唯一稳定生效的组合。
        /// </summary>
        private static Texture2D GetAtlasTexture(AtlasSpriteEntry entry)
        {
            if (_atlasTextureCache.TryGetValue(entry.path, out var cached) && cached != null) return cached;

            var atlas = Resources.Load<Texture2D>("haots/atlas/" + entry.atlasName);
            if (atlas == null)
            {
                Debug.LogError($"[HaoTS] 找不到图集纹理 Resources/haots/atlas/{entry.atlasName}（先跑 npm run assets）");
                return null;
            }

            // CopyTextureSupport 在 UnityEngine.Rendering 下（不在 UnityEngine）
            if ((SystemInfo.copyTextureSupport & UnityEngine.Rendering.CopyTextureSupport.Basic) == 0)
            {
                Debug.LogError("[HaoTS] 当前平台不支持 Graphics.CopyTexture，图集里的九宫格无法生效");
                return null;
            }

            var texture = new Texture2D(entry.width, entry.height, atlas.format, false)
            {
                name = $"haots-atlas:{entry.path}",
                filterMode = atlas.filterMode,
                wrapMode = TextureWrapMode.Clamp,
            };
            // Unity 纹理原点在左下，图集表里的 y 从顶部算
            var sourceY = atlas.height - entry.y - entry.height;
            Graphics.CopyTexture(
                atlas, 0, 0, entry.x, sourceY, entry.width, entry.height,
                texture, 0, 0, 0, 0);
            _atlasTextureCache[entry.path] = texture;
            return texture;
        }

        public void UISetImage(int id, string src)
        {
            if (!_uiNodes.TryGetValue(id, out var element) || !(element is Image image)) return;

            // 进了图集的图没有独立纹理，直接从图集大图取子图
            var atlasEntry = GetAtlasSpriteEntry(src);
            if (atlasEntry != null)
            {
                var atlasSprite = GetAtlasSprite(atlasEntry);
                if (atlasSprite != null)
                {
                    var sliceEntry = atlasEntry.sliced ? atlasEntry.slice : null;

                    if (sliceEntry != null)
                    {
                        // 九宫格把子区域裁成独立 Texture2D，再走单图同一条路径：
                        // UI Toolkit 的 -unity-slice-* 只对背景图的 Texture2D 生效；
                        // 2022.3 的 Background 也没有 Sprite 构造（CS1503），
                        // 而 Image.sprite 又不读 runtime 生成的 Sprite 的 border。
                        var slicedTexture = GetAtlasTexture(atlasEntry);
                        if (slicedTexture != null)
                        {
#if UNITY_EDITOR
                            if (_atlasSliceLogged.Add(src))
                            {
                                Debug.Log(
                                    $"[HaoTS] 图集九宫格 {src}：slice L{sliceEntry.left} T{sliceEntry.top} " +
                                    $"R{sliceEntry.right} B{sliceEntry.bottom}，裁剪自 {atlasEntry.atlasName} " +
                                    $"{atlasEntry.width}×{atlasEntry.height} 区域 ({atlasEntry.x},{atlasEntry.y})");
                            }
#endif
                            image.sprite = null;
                            image.image = null;
                            image.style.backgroundImage = new StyleBackground(slicedTexture);
                            image.style.unitySliceLeft = SliceInt(sliceEntry.left);
                            image.style.unitySliceTop = SliceInt(sliceEntry.top);
                            image.style.unitySliceRight = SliceInt(sliceEntry.right);
                            image.style.unitySliceBottom = SliceInt(sliceEntry.bottom);
                            image.scaleMode = ScaleMode.StretchToFill;
                            image.MarkDirtyRepaint();
                            return;
                        }
                    }

                    // 普通子图（或裁剪失败时的兜底）：Image.sprite + ScaleToFit
                    image.style.backgroundImage = StyleKeyword.Null;
                    image.style.unitySliceLeft = SliceInt(0f);
                    image.style.unitySliceTop = SliceInt(0f);
                    image.style.unitySliceRight = SliceInt(0f);
                    image.style.unitySliceBottom = SliceInt(0f);
                    image.scaleMode = ScaleMode.ScaleToFit;
                    image.image = null;
                    image.sprite = atlasSprite;
                    image.MarkDirtyRepaint();
                    return;
                }
            }

            var texture = Resources.Load<Texture2D>(ToResourcePath(src));
            var slice = GetUISlice(src);

            if (slice != null && texture != null)
            {
                // 关键：UI Toolkit 的 -unity-slice-* 只作用于 **background-image**
                // （官方文档里是 Background 区域的 slice 值），对 Image.image 这种
                // content 绘制完全无效。所以九宫格必须走背景图这条路，并把 image 清空，
                // 否则 content 会盖在九宫格背景上，看起来仍是整图拉伸。
                image.image = null;
                image.style.backgroundImage = new StyleBackground(texture);
                image.style.unitySliceLeft = SliceInt(slice.left);
                image.style.unitySliceTop = SliceInt(slice.top);
                image.style.unitySliceRight = SliceInt(slice.right);
                image.style.unitySliceBottom = SliceInt(slice.bottom);
                image.MarkDirtyRepaint();
                return;
            }

            // 普通图片：清掉背景与切片，回到 Image.image + ScaleToFit（对齐 Web 的 contain）
            image.style.backgroundImage = StyleKeyword.Null;
            image.style.unitySliceLeft = SliceInt(0f);
            image.style.unitySliceTop = SliceInt(0f);
            image.style.unitySliceRight = SliceInt(0f);
            image.style.unitySliceBottom = SliceInt(0f);
            image.scaleMode = ScaleMode.ScaleToFit;
            // 同 id 的节点可能刚从图集 Sprite 切回来，清掉才能只显示 image
            image.sprite = null;
            image.image = texture;
            image.MarkDirtyRepaint();
        }

        public void UISetVisible(int id, bool visible)
        {
            if (!_uiNodes.TryGetValue(id, out var element)) return;
            element.style.display = visible ? DisplayStyle.Flex : DisplayStyle.None;
        }

        public void UISetClickable(int id, bool clickable)
        {
            if (!_uiNodes.TryGetValue(id, out var element)) return;

            element.pickingMode = clickable ? PickingMode.Position : PickingMode.Ignore;
            if (clickable && !(element is Button))
            {
                element.RegisterCallback<ClickEvent>(_ => _pendingClicks.Enqueue(id));
            }
        }

        /// <summary>待处理的 UI 点击（避免在 UI Toolkit 事件派发过程中重建整棵树）</summary>
        private readonly Queue<int> _pendingClicks = new Queue<int>();

        /// <summary>由 HaoTSDriver 在每帧驱动 JS 之前调用</summary>
        public void FlushUiClicks()
        {
            if (_pendingClicks.Count == 0) return;

            // 先快照再清空：回调里会 rebuildUi → UIClear → 清空队列，
            // 边遍历边出队会抛 InvalidOperationException
            var pending = _pendingClicks.ToArray();
            _pendingClicks.Clear();

            foreach (var id in pending) OnUIClick?.Invoke(id);
        }

        /// <summary>
        /// 移除单个节点（结构 diff 用）。
        ///
        /// 子树由 TS 侧自底向上逐个移除，所以这里不需要递归；
        /// 但必须同时清掉按 id 缓存的三样东西（尺寸规格、待派发点击、节点表），
        /// 否则残留状态会串到后续复用的 id 上（历史上 UI 整片错乱就出在这里）。
        /// </summary>
        public void UIRemoveNode(int id)
        {
            if (!_uiNodes.TryGetValue(id, out var element)) return;

            _uiNodes.Remove(id);
            _uiBoxes.Remove(id);
            _nodeStyleIds.Remove(id);
            _buttonBasePaddingBottom.Remove(id);
            RemoveQueuedClick(id);

            element?.RemoveFromHierarchy();
        }

        /** 把队列里属于该 id 的点击丢掉（节点已经不存在了） */
        private void RemoveQueuedClick(int id)
        {
            if (_pendingClicks.Count == 0) return;
            if (!_pendingClicks.Contains(id)) return;

            var kept = _pendingClicks.Where(clickId => clickId != id).ToArray();
            _pendingClicks.Clear();
            foreach (var clickId in kept) _pendingClicks.Enqueue(clickId);
        }

        public void UIClear()
        {
            foreach (var pair in _uiNodes)
            {
                pair.Value?.RemoveFromHierarchy();
            }
            _uiNodes.Clear();

            // id 会从 1 重新分配，残留的点击会打到新节点上，必须清掉
            _pendingClicks.Clear();

            // 关键：box 尺寸缓存也是按 id 存的。不清的话，上一棵树里某个「width: 100%」的节点，
            // 会把这条宽度规格留给新树里同 id 的**完全不相干**的元素 ——
            // 表现就是重开/回城后按钮突然撑满整行、卡片高度错乱、文字重叠。
            _uiBoxes.Clear();
            _buttonBasePaddingBottom.Clear();

            // 样式表也一起清：节点 id 会从 1 重排，TS 侧同样会重置自己的 styleId 表
            _nodeStyleIds.Clear();
            _styleClasses.Clear();

            // 兜底：把根节点下所有残留清干净（上一局 / 上一个场景遗留的孤儿节点会让新 UI 叠在一起，
            // 表现就是「弹窗位置不对、没有居中」）
            var root = _uiRoot;
            if (root != null)
            {
                for (var i = root.childCount - 1; i >= 0; i--) root[i].RemoveFromHierarchy();
            }

            // 打印根节点尺寸：前几次必打，之后只在尺寸异常（0 / 非满屏）时打，
            // 弹窗错位或 UI 全空时先看这一行
            _uiClearCount++;
            var rootSize = _uiRoot?.resolvedStyle;
            // 只在根节点尺寸异常（0 或没挂上面板）时打；正常情况保持 Console 干净
            if (rootSize == null || rootSize.width <= 1f || rootSize.height <= 1f)
            {
                Debug.Log(
                    $"[HaoTS] UI 重建 #{_uiClearCount}：root={rootSize?.width}x{rootSize?.height}，" +
                    $"screen={Screen.width}x{Screen.height}，panel={(_uiRoot?.panel != null ? "ok" : "null")}");
            }

            // 布局自检：等两帧（TickBillboards 每帧调用）让 Yoga 算完，再找出「超出父级」的元素
            if (_uiClearCount <= 10) _layoutCheckFrames = 2;
        }

        private int _uiClearCount;

        /// <summary>等几帧再校验（UI Toolkit 的布局在下一个 layout pass 才结算）</summary>
        private int _layoutCheckFrames;

        /// <summary>由 HaoTSBridge.TickBillboards 每帧调用</summary>
        internal void TickLayoutCheck()
        {
            if (_layoutCheckFrames <= 0) return;
            if (--_layoutCheckFrames == 0) ValidateLayout();
        }

        /// <summary>
        /// 找出超出父级的元素（UI Toolkit 的 flex-shrink 默认 0，很容易把子元素顶到框外）。
        /// 只在重建后的前几次跑，避免常态开销。
        /// </summary>
        private void ValidateLayout()
        {
            var reported = 0;
            foreach (var pair in _uiNodes)
            {
                var element = pair.Value;
                if (element == null || element.parent == null) continue;

                var bounds = element.worldBound;
                var parent = element.parent.worldBound;
                if (bounds.width <= 0f || parent.width <= 0f) continue;

                var overflowRight = bounds.xMax - parent.xMax;
                var overflowLeft = parent.xMin - bounds.xMin;
                if (overflowRight <= 2f && overflowLeft <= 2f) continue;

                Debug.LogWarning(
                    $"[HaoTS] UI 溢出: #{pair.Key} {element.name} bounds=({bounds.x:0},{bounds.y:0}," +
                    $"{bounds.width:0}x{bounds.height:0}) 父级={parent.width:0}x{parent.height:0} " +
                    $"(左超 {overflowLeft:0} / 右超 {overflowRight:0})");

                if (++reported >= 5) break;
            }

            if (reported == 0) Debug.Log("[HaoTS] UI 布局自检通过：没有元素超出父级");

            // 只在按钮明显过宽时打（正常布局不打日志）。
            // 文本行盒需要时用菜单 HaoTSGame/诊断/打印 UI 文本度量 主动查。
            DumpButtons();
        }

        private static string GetText(VisualElement element)
        {
            switch (element)
            {
                case Button button: return button.text ?? string.Empty;
                case Label label: return label.text ?? string.Empty;
                default: return string.Empty;
            }
        }

        /// <summary>
        /// 菜单/调试用：打印当前所有文本节点的行盒（高度 / 字号 / padding / margin）。
        /// Web 端每行 = fontSize × 1.45~1.49；数值明显大于它，就说明字号或 padding 没对齐。
        /// </summary>
        public void DumpUiTextMetrics()
        {
            var builder = new StringBuilder();
            var count = 0;

            foreach (var pair in _uiNodes)
            {
                if (!(pair.Value is UnityEngine.UIElements.TextElement textElement)) continue;

                var style = textElement.resolvedStyle;
                builder.AppendLine(
                    $"[HaoTS] 文本 #{pair.Key} '{GetText(textElement)}' h={style.height:0.#} " +
                    $"font={style.fontSize:0.#} pad={style.paddingTop:0.#}/{style.paddingBottom:0.#} " +
                    $"margin={style.marginTop:0.#} ratio={(style.fontSize > 0 ? style.height / style.fontSize : 0):0.##}");

                if (++count >= 12) break;
            }

            if (count == 0)
            {
                Debug.Log("[HaoTS] 当前没有文本节点（先打开一个面板）");
                return;
            }

            Debug.Log(builder.ToString());
        }

        /// <summary>
        /// 行高诊断：打印几个 Label 的「实际行盒高度 / 字号 / margin」。
        /// Web 端实测每行 = fontSize × 1.49（12px → 17.9，11px → 16.4），
        /// Unity 侧数值应当在同一量级，否则就是字体度量没对齐。
        /// </summary>
        /// <summary>临时诊断：把按钮的最终尺寸/内边距/字号打出来，用于对齐 Web 与 Unity 的按钮大小</summary>
        private void DumpButtons()
        {
            var groups = 0;
            var builder = new StringBuilder();

            foreach (var pair in _uiNodes)
            {
                if (!(pair.Value is Button button)) continue;

                var parent = button.parent;
                if (parent == null) continue;

                var style = button.resolvedStyle;
                var parentStyle = parent.resolvedStyle;
                // 只报「按钮宽得离谱」的情况（超过父级 60%），正常布局不打日志
                if (parentStyle.width < 80f || style.width < parentStyle.width * 0.6f) continue;

                builder.AppendLine(
                    $"[HaoTS] 按钮过宽 #{pair.Key} '{button.text}' size={style.width:0.#}x{style.height:0.#} " +
                    $"pad={style.paddingLeft:0.#}/{style.paddingRight:0.#} font={style.fontSize:0.#} " +
                    $"grow={style.flexGrow:0.#} shrink={style.flexShrink:0.#} " +
                    $"parent={parent.name}({parentStyle.width:0.#}x{parentStyle.height:0.#} {parentStyle.flexDirection})");

                foreach (var child in parent.Children())
                {
                    var childStyle = child.resolvedStyle;
                    builder.AppendLine(
                        $"    ├ {child.GetType().Name} '{GetText(child)}' w={childStyle.width:0.#} " +
                        $"grow={childStyle.flexGrow:0.#} shrink={childStyle.flexShrink:0.#} " +
                        $"font={childStyle.fontSize:0.#} pad={childStyle.paddingLeft:0.#}/{childStyle.paddingRight:0.#}");
                }

                if (++groups >= 2) break;
            }

            if (groups > 0) Debug.Log(builder.ToString());
        }

        // ---------------------------------------------------------------- 取值解析

        private static float ToFloat(string value, float fallback)
        {
            if (string.IsNullOrWhiteSpace(value)) return fallback;
            return float.TryParse(value.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var result)
                ? result
                : fallback;
        }

        /// <summary>
        /// CSS 长度 → UI Toolkit Length。
        ///
        /// 规则（与 OneJS 一致）：
        ///   裸数字        → px（`100` ≡ `"100px"`）
        ///   px / %        → 直接映射
        ///   vw / vh       → 转成百分比（1vw = 父容器宽度的 1%，根节点即视口）
        ///   em / rem      → 按元素当前字号（回退 16px）换算成 px
        ///   auto          → StyleKeyword.Auto
        /// </summary>
        private static Length ToLength(string value, VisualElement element, bool allowAuto = true)
        {
            if (string.IsNullOrWhiteSpace(value)) return 0;

            var text = value.Trim().ToLowerInvariant();
            if (allowAuto && text == "auto") return new Length(0, LengthUnit.Percent); // 由调用方处理 Auto

            var (number, unit) = SplitNumberAndUnit(text);

            switch (unit)
            {
                case "px":
                case "":
                    return new Length(number, LengthUnit.Pixel);
                case "%":
                    return new Length(number, LengthUnit.Percent);
                case "vw":
                case "vh":
                    // 父容器百分比：根节点时即视口比例
                    return new Length(number, LengthUnit.Percent);
                case "em":
                case "rem":
                {
                    var fontSize = element != null && element.resolvedStyle.fontSize > 0f
                        ? element.resolvedStyle.fontSize
                        : 16f;
                    return new Length(number * fontSize, LengthUnit.Pixel);
                }
                default:
                    return new Length(number, LengthUnit.Pixel);
            }
        }

        // ---------------------------------------------------------------- content-box 模拟

        /// <summary>记录 width/height 的「CSS 原值」并立即重算外框尺寸</summary>
        private void SetSizeSpec(int id, VisualElement element, bool isWidth, string raw)
        {
            var box = GetBox(id);
            if (isWidth) box.WidthSpec = raw;
            else box.HeightSpec = raw;
            RefreshBoxSize(id, element);
        }

        /// <summary>把元素当前的边框宽度回读进 BoxMetrics（border 简写会改这四项）</summary>
        private void RecordBorder(int id, VisualElement element)
        {
            var style = element.style;
            var box = GetBox(id);
            box.BorderTop = style.borderTopWidth.value;
            box.BorderRight = style.borderRightWidth.value;
            box.BorderBottom = style.borderBottomWidth.value;
            box.BorderLeft = style.borderLeftWidth.value;
            RefreshBoxSize(id, element);
        }

        /// <summary>
        /// 重新写入 width/height。
        ///
        /// 注意：**不需要做 content-box 补偿** —— Web 端的 UI 元素同样设置了
        /// `box-sizing: border-box`（见 DomUIRenderer.createElement），
        /// 与 UI Toolkit 的盒模型一致，两边都是「width 含 padding + border」。
        /// 之前误判为 content-box 会导致 Unity 卡片比 Web 宽一圈。
        /// </summary>
        private void RefreshBoxSize(int id, VisualElement element)
        {
            var box = GetBox(id);
            if (box.WidthSpec != null) ApplyLength(v => element.style.width = v, box.WidthSpec, element);
            if (box.HeightSpec != null) ApplyLength(v => element.style.height = v, box.HeightSpec, element);
        }

        /// <summary>写入长度；auto 走 StyleKeyword.Auto，其它走数值</summary>
        private static void ApplyLength(Action<StyleLength> setter, string value,
            VisualElement element, bool allowAuto = true)
        {
            if (string.IsNullOrWhiteSpace(value)) return;
            if (allowAuto && value.Trim().Equals("auto", StringComparison.OrdinalIgnoreCase))
            {
                setter(new StyleLength(StyleKeyword.Auto));
                return;
            }
            setter(ToLength(value, element, allowAuto));
        }

        private static (float number, string unit) SplitNumberAndUnit(string text)
        {
            var index = 0;
            while (index < text.Length &&
                   (char.IsDigit(text[index]) || text[index] == '.' || text[index] == '-' ||
                    text[index] == '+' || text[index] == 'e' || text[index] == 'E'))
            {
                // 'e' 只在科学计数法里属于数字，这里简化处理：带 e 的极少数场景仍可解析
                index++;
            }

            var numberPart = text.Substring(0, index);
            var unitPart = text.Substring(index).Trim();
            var number = float.TryParse(numberPart, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed)
                ? parsed
                : 0f;
            return (number, unitPart);
        }

        /// <summary>
        /// 按空白拆分简写值，但**括号内部不拆**。
        ///
        /// 关键坑：`borderColor: 'rgba(255, 241, 234, 0.28)'` 如果按空格硬拆，会得到
        /// `rgba(255,` / `241,` / `234,` / `0.28)` 四段，每段都解析失败并回退白色，
        /// 于是 Unity 端的半透明边框变成不透明白边（Web 端仍是淡边）。
        /// </summary>
        private static List<string> SplitShorthand(string value)
        {
            var parts = new List<string>();
            if (string.IsNullOrWhiteSpace(value)) return parts;

            var current = new StringBuilder();
            var depth = 0;

            foreach (var ch in value.Trim())
            {
                if (ch == '(') depth++;
                else if (ch == ')' && depth > 0) depth--;

                if (depth == 0 && (ch == ' ' || ch == '\t'))
                {
                    if (current.Length > 0)
                    {
                        parts.Add(current.ToString());
                        current.Clear();
                    }
                    continue;
                }

                current.Append(ch);
            }

            if (current.Length > 0) parts.Add(current.ToString());
            return parts;
        }

        /// <summary>1~4 值简写展开（CSS 规则：上 右 下 左）</summary>
        private static void ApplyEdgeShorthand(string value, Action<string, string, string, string> apply)
        {
            if (string.IsNullOrWhiteSpace(value)) return;

            var parts = SplitShorthand(value);
            switch (parts.Count)
            {
                case 0: return;
                case 1:
                    apply(parts[0], parts[0], parts[0], parts[0]);
                    break;
                case 2:
                    apply(parts[0], parts[1], parts[0], parts[1]);
                    break;
                case 3:
                    apply(parts[0], parts[1], parts[2], parts[1]);
                    break;
                default:
                    apply(parts[0], parts[1], parts[2], parts[3]);
                    break;
            }
        }

        /// <summary>`border: 1px solid #fff` → 宽度 + 颜色（样式名忽略，UI Toolkit 无 border-style）</summary>
        private static void ApplyBorderShorthand(VisualElement element, string value)
        {
            if (string.IsNullOrWhiteSpace(value)) return;

            float width = 0f;
            var color = Color.clear;

            foreach (var token in SplitShorthand(value))
            {
                var lowered = token.ToLowerInvariant();
                if (lowered == "solid" || lowered == "dashed" || lowered == "dotted" || lowered == "none") continue;
                if (lowered == "transparent" || lowered.StartsWith("#") || lowered.StartsWith("rgb") ||
                    lowered.StartsWith("hsl") || char.IsLetter(lowered[0]))
                {
                    color = ToColor(token);
                    continue;
                }
                width = ToLength(token, element).value;
            }

            SetBorderWidth(element, width, width, width, width);
            if (color.a > 0f)
            {
                element.style.borderTopColor = color;
                element.style.borderRightColor = color;
                element.style.borderBottomColor = color;
                element.style.borderLeftColor = color;
            }
        }

        /// <summary>`flex: 1` / `flex: 1 1 auto`</summary>
        private static void ApplyFlexShorthand(IStyle style, string value)
        {
            if (string.IsNullOrWhiteSpace(value)) return;

            var parts = value.Trim().Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length >= 1) style.flexGrow = ToFloat(parts[0], 0f);
            if (parts.Length >= 2) style.flexShrink = ToFloat(parts[1], 1f);
            if (parts.Length >= 3 && parts[2] != "auto")
            {
                style.flexBasis = ToLength(parts[2], null, false);
            }
        }

        private static void ApplyTranslate(IStyle style, string value)
        {
            var parts = value.Trim().Trim('[', ']').Split(new[] { ' ', ',' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length == 0) return;

            var x = ToLength(parts[0], null, false);
            var y = parts.Length >= 2 ? ToLength(parts[1], null, false) : new Length(0, LengthUnit.Pixel);
            style.translate = new Translate(x, y);
        }

        private static void ApplyRotate(IStyle style, string value)
        {
            var text = value.Trim().ToLowerInvariant();
            if (text.EndsWith("turn", StringComparison.Ordinal))
            {
                style.rotate = new Rotate(Angle.Degrees(ToFloat(text.Replace("turn", ""), 0f) * 360f));
            }
            else if (text.EndsWith("rad", StringComparison.Ordinal))
            {
                style.rotate = new Rotate(Angle.Radians(ToFloat(text.Replace("rad", ""), 0f)));
            }
            else
            {
                style.rotate = new Rotate(Angle.Degrees(ToFloat(text.Replace("deg", ""), 0f)));
            }
        }

        private static void ApplyScale(IStyle style, string value)
        {
            var parts = value.Trim().Trim('[', ']').Split(new[] { ' ', ',' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length == 0) return;

            if (parts.Length == 1)
            {
                var uniform = ToFloat(parts[0], 1f);
                style.scale = new Scale(new Vector3(uniform, uniform, 1f));
                return;
            }

            style.scale = new Scale(new Vector3(
                ToFloat(parts[0], 1f),
                ToFloat(parts[1], 1f),
                1f));
        }

        /// <summary>
        /// CSS 颜色 → Unity Color。
        /// 支持 #RGB / #RGBA / #RRGGBB / #RRGGBBAA / rgb() / rgba() / hsl() / hsla() / 命名色 / transparent
        /// </summary>
        private static Color ToColor(string value)
        {
            if (string.IsNullOrWhiteSpace(value)) return Color.white;

            var text = value.Trim().ToLowerInvariant();
            if (text == "transparent") return new Color(0f, 0f, 0f, 0f);

            if (text.StartsWith("hsl", StringComparison.Ordinal))
            {
                var inner = text.Substring(text.IndexOf('(') + 1).TrimEnd(')');
                var parts = inner.Split(new[] { ',', ' ', '/' }, StringSplitOptions.RemoveEmptyEntries);
                if (parts.Length >= 3)
                {
                    var h = ToFloat(parts[0].Replace("deg", ""), 0f) / 360f;
                    var s = ToFloat(parts[1].Replace("%", ""), 0f) / 100f;
                    var l = ToFloat(parts[2].Replace("%", ""), 0f) / 100f;
                    var a = parts.Length >= 4 ? ToFloat(parts[3].Replace("%", ""), 1f) : 1f;
                    return HslaToColor(h, s, l, a);
                }
            }

            if (text.StartsWith("rgb", StringComparison.Ordinal))
            {
                var inner = text.Substring(text.IndexOf('(') + 1).TrimEnd(')');
                var parts = inner.Split(new[] { ',', ' ', '/' }, StringSplitOptions.RemoveEmptyEntries);
                if (parts.Length >= 3)
                {
                    var r = ParseChannel(parts[0]);
                    var g = ParseChannel(parts[1]);
                    var b = ParseChannel(parts[2]);
                    var a = parts.Length >= 4 ? ToFloat(parts[3], 1f) : 1f;
                    return new Color(r, g, b, a);
                }
            }

            // #RGB / #RRGGBB / #RRGGBBAA / 命名色：Unity 原生支持
            if (ColorUtility.TryParseHtmlString(text, out var parsed)) return parsed;

            if (WarnedStyleKeys.Add("color:" + text))
            {
                Debug.LogWarning($"[HaoTS] 无法解析颜色 `{value}`，已回退为白色");
            }
            return Color.white;
        }

        private static float ParseChannel(string text)
        {
            return text.EndsWith("%", StringComparison.Ordinal)
                ? Mathf.Clamp01(ToFloat(text.Replace("%", ""), 0f) / 100f)
                : Mathf.Clamp01(ToFloat(text, 0f) / 255f);
        }

        private static Color HslaToColor(float h, float s, float l, float a)
        {
            h = Mathf.Repeat(h, 1f);
            if (s <= 0f) return new Color(l, l, l, a);

            var q = l < 0.5f ? l * (1f + s) : l + s - l * s;
            var p = 2f * l - q;
            return new Color(HueToRgb(p, q, h + 1f / 3f), HueToRgb(p, q, h), HueToRgb(p, q, h - 1f / 3f), a);
        }

        private static float HueToRgb(float p, float q, float t)
        {
            if (t < 0f) t += 1f;
            if (t > 1f) t -= 1f;
            if (t < 1f / 6f) return p + (q - p) * 6f * t;
            if (t < 1f / 2f) return q;
            if (t < 2f / 3f) return p + (q - p) * (2f / 3f - t) * 6f;
            return p;
        }

        // ---------------------------------------------------------------- 枚举解析（接受 CSS 写法）

        /// <summary>
        /// 关键字归一化。
        ///
        /// 关键坑：TS 侧（packages/backend-unity/src/ui-uitoolkit.ts 的 ENUMS）下发的是
        /// **UI Toolkit 枚举名**（`SpaceBetween` / `FlexEnd` / `Stretch` / `MiddleCenter`），
        /// 而这里的解析原来是按 **CSS 关键字**（`space-between` / `flex-end`）写的。
        /// 两边词形不同（有无连字符），`SpaceBetween` 落到 default 分支后**静默回退成 flex-start**，
        /// 表现为：`justifyContent: 'space-between'` 不生效（结算面板标签和数值挤在左边）、
        /// `alignItems: 'flex-end'/'stretch'` 失效、`textAlign: 'center'` 变成左对齐。
        /// 统一去掉分隔符再比小写，两种写法都能命中。
        /// </summary>
        private static string Keyword(string value) =>
            string.IsNullOrEmpty(value)
                ? string.Empty
                : value.Replace("-", string.Empty).Replace("_", string.Empty).Trim().ToLowerInvariant();

        private static Position ParsePosition(string value)
        {
            switch (Keyword(value))
            {
                case "absolute":
                case "fixed": // UI Toolkit 无 fixed，按 absolute 处理
                    return Position.Absolute;
                default:
                    return Position.Relative;
            }
        }

        private static DisplayStyle ParseDisplay(string value)
        {
            var text = Keyword(value);
            return text == "none" ? DisplayStyle.None : DisplayStyle.Flex; // block/inline 都映射到 flex
        }

        private static Visibility ParseVisibility(string value)
        {
            var text = Keyword(value);
            return text == "hidden" || text == "collapse" ? Visibility.Hidden : Visibility.Visible;
        }

        private static Overflow ParseOverflow(string value)
        {
            var text = Keyword(value);
            return text == "hidden" || text == "scroll" || text == "auto" ? Overflow.Hidden : Overflow.Visible;
        }

        private static FlexDirection ParseFlexDirection(string value)
        {
            switch (Keyword(value))
            {
                case "column": return FlexDirection.Column;
                case "rowreverse": return FlexDirection.RowReverse;
                case "columnreverse": return FlexDirection.ColumnReverse;
                default: return FlexDirection.Row;
            }
        }

        private static Justify ParseJustify(string value)
        {
            switch (Keyword(value))
            {
                case "center":
                case "middle": return Justify.Center;
                case "flexend":
                case "end":
                case "right": return Justify.FlexEnd;
                case "spacebetween": return Justify.SpaceBetween;
                case "spacearound":
                case "spaceevenly": return Justify.SpaceAround; // space-evenly 无等价物，近似
                default: return Justify.FlexStart;
            }
        }

        private static Align ParseAlign(string value)
        {
            switch (Keyword(value))
            {
                case "auto": return Align.Auto;
                case "center":
                case "middle": return Align.Center;
                case "flexend":
                case "end":
                case "right":
                case "baseline": return Align.FlexEnd;
                case "stretch": return Align.Stretch;
                default: return Align.FlexStart;
            }
        }

        private static Wrap ParseWrap(string value)
        {
            switch (Keyword(value))
            {
                case "wrap": return Wrap.Wrap;
                case "wrapreverse": return Wrap.WrapReverse;
                default: return Wrap.NoWrap;
            }
        }

        /// <summary>CSS 的 left/center/right（以及 UI Toolkit 的 MiddleLeft/MiddleCenter/MiddleRight）→ TextAnchor</summary>
        private static TextAnchor ParseTextAlign(string value)
        {
            switch (Keyword(value))
            {
                case "center":
                case "middle":
                case "middlecenter": return TextAnchor.MiddleCenter;
                case "right":
                case "end":
                case "middleright": return TextAnchor.MiddleRight;
                case "lowerleft": return TextAnchor.LowerLeft;
                case "lowercenter": return TextAnchor.LowerCenter;
                case "lowerright": return TextAnchor.LowerRight;
                case "uppercenter": return TextAnchor.UpperCenter;
                case "upperright": return TextAnchor.UpperRight;
                default: return TextAnchor.MiddleLeft;
            }
        }

        /// <summary>CSS 的 400/700/bold 等 → FontStyle</summary>
        private static FontStyle ParseFontWeight(string value)
        {
            var text = value.Trim().ToLowerInvariant();
            switch (text)
            {
                case "bold":
                case "bolder":
                case "600":
                case "700":
                case "800":
                case "900":
                    return FontStyle.Bold;
                case "italic":
                    return FontStyle.Italic;
                default:
                    return FontStyle.Normal;
            }
        }

        private static FontStyle ParseFontStyle(string value)
        {
            var text = value.Trim().ToLowerInvariant();
            if (text.Contains("italic") && text.Contains("bold")) return FontStyle.BoldAndItalic;
            if (text.Contains("italic")) return FontStyle.Italic;
            if (text.Contains("bold")) return FontStyle.Bold;
            return FontStyle.Normal;
        }

        private static WhiteSpace ParseWhiteSpace(string value)
        {
            var text = value.Trim().ToLowerInvariant();
            return text == "nowrap" || text == "no-wrap" ? WhiteSpace.NoWrap : WhiteSpace.Normal;
        }

        private static TextOverflow ParseTextOverflow(string value)
        {
            var text = value.Trim().ToLowerInvariant();
            return text == "ellipsis" ? TextOverflow.Ellipsis : TextOverflow.Clip;
        }

        // ---------------------------------------------------------------- 边框工具

        private static void SetRadius(VisualElement element, Length radius)
        {
            element.style.borderTopLeftRadius = radius;
            element.style.borderTopRightRadius = radius;
            element.style.borderBottomLeftRadius = radius;
            element.style.borderBottomRightRadius = radius;
        }

        // 注意：UI Toolkit 的 border*Width 是 StyleFloat（不是 StyleLength），必须传像素数值
        private static void SetBorderWidth(VisualElement element, string top, string right, string bottom, string left)
        {
            SetBorderWidth(element,
                ToLength(top, element).value,
                ToLength(right, element).value,
                ToLength(bottom, element).value,
                ToLength(left, element).value);
        }

        private static void SetBorderWidth(VisualElement element, float top, float right, float bottom, float left)
        {
            element.style.borderTopWidth = top;
            element.style.borderRightWidth = right;
            element.style.borderBottomWidth = bottom;
            element.style.borderLeftWidth = left;
        }
    }

    /// <summary>assets/slices.bytes 的一条记录（四边统一是源图像素）</summary>
    [Serializable]
    internal sealed class UISliceEntry
    {
        public string path;
        public float left;
        public float top;
        public float right;
        public float bottom;
    }

    /// <summary>切片表顶层对象，直接喂给 JsonUtility.FromJson</summary>
    [Serializable]
    internal sealed class UISliceTable
    {
        public UISliceEntry[] slices;
    }

    /// <summary>图集里一张子图的九宫格切片</summary>
    [Serializable]
    internal sealed class AtlasSliceEntry
    {
        public int left;
        public int top;
        public int right;
        public int bottom;
    }

    /// <summary>图集里的一个碎图（atlasName 由加载时回填，不参与 JSON）</summary>
    [Serializable]
    internal sealed class AtlasSpriteEntry
    {
        public string path;
        public int x;
        public int y;
        public int width;
        public int height;
        public bool sliced;
        public AtlasSliceEntry slice;
        [NonSerialized] public string atlasName;
    }

    [Serializable]
    internal sealed class AtlasEntry
    {
        public string name;
        public string image;
        public int width;
        public int height;
        public AtlasSpriteEntry[] sprites;
    }

    [Serializable]
    internal sealed class AtlasTable
    {
        public AtlasEntry[] atlases;
    }
}
