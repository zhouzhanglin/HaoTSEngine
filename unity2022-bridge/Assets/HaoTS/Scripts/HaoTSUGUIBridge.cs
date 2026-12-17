using System.Collections.Generic;
using TMPro;
using UnityEngine;
using UnityEngine.TextCore.LowLevel;
using UnityEngine.UI;

namespace HaoTS
{
    /// <summary>
    /// UGUI 复刻（P0）的 Unity 渲染桥。
    ///
    /// 分工约定：布局与交互状态机全部在 TS core 完成，
    /// 这里只把 core 下发的最终 rect / color / text 落到 UnityEngine.UI：
    /// - 绝不挂 LayoutGroup / CanvasScaler（布局不归 Unity 管）；
    /// - 所有子节点直接挂到 Canvas 下，坐标用 core 的世界 rect（Overlay 左上原点）；
    /// - 层级激活态由 core 算好（activeInHierarchy），这里只 SetActive。
    /// </summary>
    public partial class HaoTSBridge
    {
        private sealed class UGUINode
        {
            public GameObject Go;
            public RectTransform Rect;
            public int ParentId;
            public int CanvasId;
            public string Type;
            /// <summary>所属 Canvas 的 scaleFactor（裁剪矩形换算世界坐标用）</summary>
            public float CanvasScale = 1f;
            /// <summary>RectMask2D 裁剪：core 已把祖先链求成单一矩形（UI 坐标，y 向下）</summary>
            public bool ClipEnabled;
            public Rect ClipRect;
            /// <summary>Shadow / Outline 的叠加绘制副本（与其偏移量一一对应）</summary>
            public readonly List<GameObject> EffectClones = new List<GameObject>();
            public readonly List<Vector2> EffectOffsets = new List<Vector2>();
            /// <summary>资源里原始的 Sprite（协议给了 spriteBorder 时派生出带边框的副本）</summary>
            public Sprite BaseSprite;
            /// <summary>Image 绘制类型（0 Simple / 1 Sliced / 2 Tiled / 3 Filled，对齐 Image.Type）</summary>
            public int ImageType;
            /// <summary>0 Horizontal / 1 Vertical（对齐 Image.FillMethod 前两项）</summary>
            public int FillMethod;
            /// <summary>Horizontal: 0 Left / 1 Right；Vertical: 0 Bottom / 1 Top</summary>
            public int FillOrigin;
            public float FillAmount = 1f;
            public bool PreserveAspect;
            /// <summary>九宫格边框（贴图像素，Unity 顺序 left/bottom/right/top）</summary>
            public Vector4 Border;
            /// <summary>最近一次 UGUISetRect 下发的 UI 矩形（特效副本同步用）</summary>
            public float UiX;
            public float UiY;
            public float UiWidth = 100f;
            public float UiHeight = 100f;
            /// <summary>最近一次的 pivot（0..1，y 向下）—— localScale 的缩放中心</summary>
            public float UiPivotX = 0.5f;
            public float UiPivotY = 0.5f;
            /// <summary>局部缩放（围绕 pivot；副本是主节点的兄弟，不会级联，需手动同步）</summary>
            public float UiScaleX = 1f;
            public float UiScaleY = 1f;
            /// <summary>文本描边宽度（UI 像素，0 = 关闭）：换字体/字号后要用它重取 SDF 材质</summary>
            public float OutlineWidth;
            /// <summary>文本描边颜色（绝对值，语义同 Outline.effectColor）</summary>
            public Color OutlineColor = Color.black;
        }

        private readonly Dictionary<int, UGUINode> _uguiNodes = new Dictionary<int, UGUINode>();

        /// <summary>
        /// 加载失败过的 res:// 路径（每个只警告一次）。
        /// 进图集的图不会单独导出到 Resources，单图 fallback 必然为空——
        /// 没有这条日志时，"图集表没导入"在 Console 里完全静默，只能看到纯色块。
        /// </summary>
        private static readonly HashSet<string> _missingSprites = new HashSet<string>(System.StringComparer.Ordinal);

        /// <summary>协议指定九宫格边框时派生出的 Sprite 缓存（key = 原 Sprite 实例 + 四边）</summary>
        private static readonly Dictionary<string, Sprite> _uguiBorderSprites = new Dictionary<string, Sprite>();
        private GameObject _uguiFallbackCanvas;
        private int _uguiFallbackCanvasId = -1;
        /// <summary>
        /// UGUI 文本用 SDF 字体资产（TextMeshPro）：由 HaoTSFontAssets 生成到
        /// Resources/haots/fonts/*.asset（与 Web 的 'HaoTS Sans' 同一份 OTF）。
        /// 缺资产时回落到「OTF → 运行期动态 FontAsset」，再不行用内置字体的动态资产。
        /// </summary>
        private const string UGUIFontAssetRegularPath = "haots/fonts/NotoSansSC-Regular TMP SDF";
        private const string UGUIFontAssetBoldPath = "haots/fonts/NotoSansSC-Bold TMP SDF";
        /// <summary>OTF 回落源（资产管线同步进 Resources 的原始字体）</summary>
        private const string UGUIFontRegularPath = "haots/fonts/NotoSansSC-Regular";
        private const string UGUIFontBoldPath = "haots/fonts/NotoSansSC-Bold";
        /// <summary>
        /// 运行期动态生成 FontAsset 的采样字号（资产管线复用同一常量，避免两条路径不一致）。
        ///
        /// 45 号采样 + padding 10 时，SDF 图集里一个汉字的占位是 (sampling + 2 × padding)² = 65²，
        /// 1024 图集能排 15 × 15 ≈ 225 字；旧的 90/20 是 130²、只排得下 7 × 7 ≈ 49 字，
        /// 中文界面几十个字就得再开一张图集。
        /// 大字号标题（86px 这种）若发虚，就把这里与 padding 按 2 : 9 同比放大，两端一起重建。
        /// </summary>
        public const int UGUIFontSamplingPointSize = 45;
        /// <summary>
        /// 图集 padding：SDF 描边宽度上限 ≈ padding / (2 × sampling)（em）。
        /// 10 / (2 × 45) ≈ 0.111em，与 Web 端 0.09em 的描边口径对得上
        /// （Web 见 games/*/src/ui.ts 的 outlineWidthOf）。
        /// 关键：采样与 padding 必须同比（90/20 → 45/10），比值不变上限才不变；
        /// 只砍 padding 会把上限压到 0.056em，Web 的 0.09em 描边在 Unity 端会被削平。
        /// </summary>
        public const int UGUIFontAtlasPadding = 10;
        public const int UGUIFontAtlasSize = 1024;
        /// <summary>行高目标：与 Web 端 UGUI 文本（fontSize × 1.2）对齐</summary>
        private const float UGUILineHeightEm = 1.2f;

        private TMP_FontAsset _uguiFontAssetRegular;
        private TMP_FontAsset _uguiFontAssetBold;
        private static TMP_FontAsset _uguiFontAssetBuiltin;
        private bool _uguiFontMissingLogged;
        private bool _uguiTextEffectSkippedLogged;
        private static bool _uguiTmpSettingsChecked;
        private static bool _uguiTmpShaderMissingLogged;
        /// <summary>
        /// 非项目字体（CSS font-family）的运行期 FontAsset 缓存：同一个 Font 只生成一次图集。
        /// 用 Font 引用做键（不用 GetInstanceID：Unity 6.6 起该 API 已 Obsolete(error)）。
        /// </summary>
        private static readonly Dictionary<Font, TMP_FontAsset> _uguiRuntimeFontAssets =
            new Dictionary<Font, TMP_FontAsset>();

        /// <summary>UGUI 用的屏幕尺寸：始终是真实屏幕像素（UI Toolkit 的面板尺寸与 UGUI 无关）</summary>
        public float UGUIGetScreenWidth() => Screen.width;

        public float UGUIGetScreenHeight() => Screen.height;

        public void UGUICreateNode(int id, int parentId, string type, bool active)
        {
            if (_uguiNodes.ContainsKey(id)) return;

            var node = new UGUINode { ParentId = parentId, Type = type };
            if (type == "canvas")
            {
                node.Go = new GameObject("HaoTS_UGUI_Canvas_" + id);
                var canvas = node.Go.AddComponent<Canvas>();
                canvas.renderMode = RenderMode.ScreenSpaceOverlay;
                node.Rect = node.Go.GetComponent<RectTransform>();
                node.CanvasId = id;
            }
            else
            {
                node.CanvasId = FindUGUICanvasId(parentId);
                var parent = GetUGUICanvasRoot(node.CanvasId);
                if (parent == null)
                {
                    Debug.LogWarning("[HaoTS] UGUI 节点缺少根 Canvas，已自动创建兜底 Canvas");
                    node.CanvasId = EnsureUGUICallbackCanvas();
                    parent = GetUGUICanvasRoot(node.CanvasId);
                }

                node.Go = new GameObject("HaoTS_UGUI_" + id);
                node.Rect = node.Go.AddComponent<RectTransform>();
                ResetUGuiRect(node.Rect);
                node.Go.transform.SetParent(parent, false);

                if (type == "image") node.Go.AddComponent<Image>();
                else if (type == "rawImage") node.Go.AddComponent<RawImage>();
                else if (type == "mesh")
                {
                    if (node.Go.GetComponent<CanvasRenderer>() == null) node.Go.AddComponent<CanvasRenderer>();
                    node.Go.AddComponent<HaoTSMeshGraphic>();
                }
                // 文本用 TextMeshPro：只有 SDF 才有「贴合字形、随字号缩放」的真描边
                else if (type == "text") node.Go.AddComponent<TextMeshProUGUI>();
            }

            node.Go.SetActive(active);
            _uguiNodes[id] = node;
        }

        public void UGUIMoveNode(int id, int parentId, int siblingIndex)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            node.ParentId = parentId;

            var canvasId = FindUGUICanvasId(parentId);
            if (canvasId >= 0 && canvasId != node.CanvasId)
            {
                var parent = GetUGUICanvasRoot(canvasId);
                if (parent != null)
                {
                    node.CanvasId = canvasId;
                    node.Go.transform.SetParent(parent, false);
                }
            }

            var childCount = node.Go.transform.parent ? node.Go.transform.parent.childCount : 0;
            node.Go.transform.SetSiblingIndex(Mathf.Clamp(siblingIndex, 0, Mathf.Max(0, childCount - 1)));
        }

        /// <summary>
        /// 摆放节点矩形。core 下发的是「UI 左上角 + 尺寸 + pivot（0..1，y 向下）」；
        /// Unity 侧 anchoredPosition 是 pivot 相对锚点参考点（父左上角）的位置、y 向上，
        /// 所以 pivot = (pivotX, 1 - pivotY)、anchoredPosition = (x + pivotX*w, -y - pivotY*h)。
        /// pivot = 左上 (0,0) 时退化为旧的 (x, -y) 摆法。
        /// pivot 必须在这里设置：localScale（UGUISetScale）围绕它缩放。
        /// </summary>
        private static void ApplyUGUIRect(RectTransform rect, float x, float y, float width, float height,
            float pivotX, float pivotY)
        {
            rect.anchorMin = new Vector2(0f, 1f);
            rect.anchorMax = new Vector2(0f, 1f);
            rect.pivot = new Vector2(pivotX, 1f - pivotY);
            rect.anchoredPosition = new Vector2(x + pivotX * width, -y - pivotY * height);
            rect.sizeDelta = new Vector2(Mathf.Max(width, 1f), Mathf.Max(height, 1f));
        }

        public void UGUISetRect(int id, float x, float y, float width, float height, float pivotX, float pivotY)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Rect == null) return;
            if (node.Type == "canvas") return; // Overlay Canvas 的 RectTransform 由 Unity 驱动

            // 记录最近一次的 UI 值：UGUISetEffects / SyncUGUIEffectRects 用它同步副本
            node.UiX = x;
            node.UiY = y;
            node.UiWidth = width;
            node.UiHeight = height;
            node.UiPivotX = pivotX;
            node.UiPivotY = pivotY;

            ApplyUGUIRect(node.Rect, x, y, width, height, pivotX, pivotY);
            SyncUGUIEffectRects(node);
        }

        /// <summary>
        /// 局部缩放（对齐 Unity Transform.localScale：围绕 RectTransform.pivot 缩放，
        /// 不影响 rect 与子节点布局值，级联到子树）。
        /// 特效副本与主节点是兄弟关系，缩放不会级联，这里手动同步。
        /// </summary>
        public void UGUISetScale(int id, float x, float y)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            node.UiScaleX = x;
            node.UiScaleY = y;
            node.Rect.localScale = new Vector3(x, y, 1f);
            var scale = new Vector3(x, y, 1f);
            for (int i = 0; i < node.EffectClones.Count; i++)
            {
                if (node.EffectClones[i] != null) node.EffectClones[i].transform.localScale = scale;
            }
        }

        public void UGUISetColor(int id, float r, float g, float b, float a)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            var color = new Color(r, g, b, a);

            // Graphic 是 Image / RawImage / TMP_Text / HaoTSMeshGraphic 的公共基类，
            // 统一写 Graphic.color，避免自定义 MeshGraphic 漏掉染色与 CanvasGroup 淡入
            var graphic = node.Go.GetComponent<Graphic>();
            if (graphic != null) graphic.color = color;
        }

        /// <summary>RawImage / MeshGraphic 贴图（Texture 而非 Sprite，不做九宫格/填充）</summary>
        public void UGUISetTexture(int id, string path)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            var rawImage = node.Go.GetComponent<RawImage>();
            var meshGraphic = rawImage == null ? node.Go.GetComponent<HaoTSMeshGraphic>() : null;
            if (rawImage == null && meshGraphic == null) return;

            if (string.IsNullOrEmpty(path))
            {
                if (rawImage != null) rawImage.texture = null;
                if (meshGraphic != null) meshGraphic.SetTexture(null, new Vector4(0f, 0f, 1f, 1f));
                return;
            }

            // rt://<相机实体 id>：引用相机的离屏 RenderTexture（3D 模型渲进 UI）
            if (path.StartsWith("rt://", System.StringComparison.Ordinal))
            {
                var cameraIdText = path.Substring(5);
                Texture targetTex = null;
                if (int.TryParse(cameraIdText, out var cameraId) && _renderTextures.TryGetValue(cameraId, out var target))
                {
                    targetTex = target;
                }
                else
                {
                    Debug.LogWarning("[HaoTS] RawImage 引用的渲染纹理不存在: " + path +
                        "（相机实体要先 SetCameraRenderTarget）");
                }
                if (rawImage != null) rawImage.texture = targetTex;
                if (meshGraphic != null) meshGraphic.SetTexture(targetTex, new Vector4(0f, 0f, 1f, 1f));
                return;
            }

            var texture = Resources.Load<Texture2D>(ToResourcePath(path));
            if (texture == null && _missingSprites.Add(path))
            {
                Debug.LogWarning(
                    $"[HaoTS] RawImage 贴图加载失败：{path}（Resources/{ToResourcePath(path)} 不存在）。" +
                    "检查 Unity 是否已完成导入，或先跑 npm run assets。");
            }
            if (rawImage != null) rawImage.texture = texture;
            if (meshGraphic != null) meshGraphic.SetTexture(texture, new Vector4(0f, 0f, 1f, 1f));
        }

        /// <summary>RawImage 的 UV 区域（UV 空间，原点左下；可做子区域/平铺/滚动）</summary>
        public void UGUISetUVRect(int id, float x, float y, float width, float height)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            var rawImage = node.Go.GetComponent<RawImage>();
            if (rawImage == null) return;
            rawImage.uvRect = new Rect(x, y, width, height);
        }

        /// <summary>
        /// 材质预设：从 Resources/UI/&lt;name&gt; 加载 Material 赋给 Graphic（Image/RawImage/Text 通用）。
        /// name 为空 = 恢复默认材质。
        /// </summary>
        public void UGUISetMaterial(int id, string name)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            var graphic = node.Go.GetComponent<Graphic>();
            if (graphic == null) return;

            graphic.material = string.IsNullOrEmpty(name)
                ? null
                : Resources.Load<Material>($"UI/{name}");
        }

        public void UGUISetSprite(int id, string path)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            var meshGraphic = node.Go.GetComponent<HaoTSMeshGraphic>();
            if (meshGraphic != null)
            {
                if (string.IsNullOrEmpty(path))
                {
                    meshGraphic.SetTexture(null, new Vector4(0f, 0f, 1f, 1f));
                    return;
                }
                var meshAtlasEntry = GetAtlasSpriteEntry(path);
                if (meshAtlasEntry != null)
                {
                    var meshAtlasSprite = GetAtlasSprite(meshAtlasEntry);
                    if (meshAtlasSprite != null && meshAtlasSprite.texture != null)
                    {
                        var tex = meshAtlasSprite.texture;
                        var tr = meshAtlasSprite.textureRect;
                        var uvWin = new Vector4(
                            tr.xMin / tex.width,
                            tr.yMin / tex.height,
                            tr.xMax / tex.width,
                            tr.yMax / tex.height);
                        meshGraphic.SetTexture(tex, uvWin);
                        return;
                    }
                }
                var meshTex = Resources.Load<Texture2D>(ToResourcePath(path));
                meshGraphic.SetTexture(meshTex, new Vector4(0f, 0f, 1f, 1f));
                return;
            }
            var image = node.Go.GetComponent<Image>();
            if (image == null) return;

            if (string.IsNullOrEmpty(path))
            {
                node.BaseSprite = null;
                image.sprite = null;
                return;
            }

            var atlasEntry = GetAtlasSpriteEntry(path);
            if (atlasEntry != null)
            {
                var atlasSprite = GetAtlasSprite(atlasEntry);
                if (atlasSprite != null)
                {
                    node.BaseSprite = atlasSprite;
                    // 图集碎图的边框来自图集元数据（slice），Image 参数也要跟着刷新
                    ApplyUGUIImage(node);
                    return;
                }
            }

            var resourcePath = ToResourcePath(path);
            var sprite = Resources.Load<Sprite>(resourcePath);
            if (sprite == null)
            {
                var texture = Resources.Load<Texture2D>(resourcePath);
                if (texture != null)
                {
                    sprite = Sprite.Create(
                        texture,
                        new Rect(0f, 0f, texture.width, texture.height),
                        new Vector2(0.5f, 0.5f),
                        100f,
                        0,
                        SpriteMeshType.FullRect,
                        node.Border,
                        false);
                }
            }
            // 走到这里还为空 = 图集未命中 + Resources 没有单图：界面上会退化成纯色块，
            // 所以必须留一条日志，否则"改了贴图但 Unity 没图"完全无从排查。
            if (sprite == null && _missingSprites.Add(path))
            {
                Debug.LogWarning(
                    $"[HaoTS] Image 贴图加载失败：{path}（图集未命中，且 Resources/{resourcePath} 没有单图）。" +
                    "进图集的贴图不会单独导出，请确认 Resources/haots/atlas.bytes 已导入为 TextAsset，或先跑 npm run assets。");
            }

            image.sprite = sprite;
            node.BaseSprite = sprite;

            for (int i = 0; i < node.EffectClones.Count; i++)
            {
                var cloneImage = node.EffectClones[i] != null ? node.EffectClones[i].GetComponent<Image>() : null;
                if (cloneImage != null) cloneImage.sprite = sprite;
            }

            ApplyUGUIImage(node);
        }

        /// <summary>
        /// Image 绘制参数（Simple/Sliced/Tiled/Filled）。
        /// border 是贴图像素，与 Unity Sprite.border 同义，参数顺序 left/top/right/bottom（TS 侧习惯）。
        /// 四边全 0 表示「未指定」，按资源 / 图集元数据里的边框走；非 0 时派生带边框的 Sprite。
        /// </summary>
        public void UGUISetImage(int id, int type, int fillMethod, int fillOrigin, float fillAmount,
            bool preserveAspect, float borderLeft, float borderTop, float borderRight, float borderBottom)
        {
            if (!_uguiNodes.TryGetValue(id, out var node)) return;
            node.ImageType = Mathf.Clamp(type, 0, 3);
            // 0 Horizontal / 1 Vertical / 2 Radial360（对齐 Image.FillMethod）
            node.FillMethod = Mathf.Clamp(fillMethod, 0, 2);
            // Horizontal/Vertical 用 0/1，Radial360 用四向 0..3
            node.FillOrigin = Mathf.Clamp(fillOrigin, 0, 3);
            node.FillAmount = Mathf.Clamp01(fillAmount);
            node.PreserveAspect = preserveAspect;
            node.Border = new Vector4(borderLeft, borderBottom, borderRight, borderTop);
            ApplyUGUIImage(node);
        }

        /// <summary>把 Image 参数落到主图与 Shadow/Outline 副本上</summary>
        private static void ApplyUGUIImage(UGUINode node)
        {
            ApplyUGUIImageTo(node.Go, node);
            for (int i = 0; i < node.EffectClones.Count; i++) ApplyUGUIImageTo(node.EffectClones[i], node);
        }

        private static void ApplyUGUIImageTo(GameObject go, UGUINode node)
        {
            var image = go != null ? go.GetComponent<Image>() : null;
            if (image == null) return;

            image.sprite = ResolveUGUISprite(node);
            image.type = (Image.Type)node.ImageType;
            image.preserveAspect = node.PreserveAspect;
            if (node.ImageType == (int)Image.Type.Filled)
            {
                image.fillMethod = node.FillMethod == (int)Image.FillMethod.Vertical
                    ? Image.FillMethod.Vertical
                    : node.FillMethod == (int)Image.FillMethod.Radial360
                        ? Image.FillMethod.Radial360
                        : Image.FillMethod.Horizontal;
                image.fillOrigin = node.FillOrigin;
                image.fillAmount = node.FillAmount;
            }
            // Sliced/Tiled 的边框来自 Sprite.border，切图后必须刷新
            if (image.type == Image.Type.Sliced || image.type == Image.Type.Tiled) image.SetVerticesDirty();
        }

        /// <summary>
        /// 九宫格边框：Unity 的 Image 只读 Sprite.border（图集碎图的边框在 Sprite 元数据里），
        /// 协议显式给了非 0 边框时派生一份带边框的 Sprite，保证与 Web 端切法一致。
        /// </summary>
        private static Sprite ResolveUGUISprite(UGUINode node)
        {
            var source = node.BaseSprite;
            if (source == null)
            {
                // 兼容旧路径：sprite 由外部直接挂在 Image 上
                return null;
            }

            var border = node.Border;
            if (border.x <= 0f && border.y <= 0f && border.z <= 0f && border.w <= 0f) return source;
            if (source.border == border) return source;

            // Unity 6.5 起 GetInstanceID() 被标记为 Removed，调用直接报 CS0619，改用 64 位 GetEntityId()；
            // Unity 2022.3 与 6.0~6.4 仍只有 32 位 GetInstanceID()。
            // 该 ID 只用于进程内的派生 Sprite 缓存 key，不持久化、不解析，ToString() 拼接即可。
#if UNITY_6000_5_OR_NEWER
            var sourceId = source.GetEntityId().ToString();
#else
            var sourceId = source.GetInstanceID().ToString();
#endif
            var key = sourceId + "|" + border.x + "," + border.y + "," + border.z + "," + border.w;
            if (_uguiBorderSprites.TryGetValue(key, out var cached) && cached != null) return cached;

            var rect = source.rect;
            // Unity 对超过一半尺寸的边框会收缩，这里先钳制，避免切图异常
            var clamped = new Vector4(
                Mathf.Clamp(border.x, 0f, rect.width * 0.5f),
                Mathf.Clamp(border.y, 0f, rect.height * 0.5f),
                Mathf.Clamp(border.z, 0f, rect.width * 0.5f),
                Mathf.Clamp(border.w, 0f, rect.height * 0.5f));
            var pivot = new Vector2(
                rect.width > 0f ? source.pivot.x / rect.width : 0.5f,
                rect.height > 0f ? source.pivot.y / rect.height : 0.5f);
            var derived = Sprite.Create(
                source.texture,
                rect,
                pivot,
                source.pixelsPerUnit,
                0,
                SpriteMeshType.FullRect,
                clamped);
            derived.name = source.name + "@border";
            _uguiBorderSprites[key] = derived;
            return derived;
        }

        public void UGUISetText(int id, string text, int fontSize, string alignment)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            var label = node.Go.GetComponent<TextMeshProUGUI>();
            if (label == null) return;

            // TMP 没有基础资源会静默不渲染（编辑器）/ 空引用（真机），只报一次
            if (!_uguiTmpSettingsChecked)
            {
                _uguiTmpSettingsChecked = true;
                if (TMP_Settings.instance == null)
                {
                    Debug.LogError(
                        "[HaoTS] 缺少 TMP Settings：UGUI 文本无法渲染。" +
                        "执行菜单 HaoTSGame/资源/生成 UI 字体资产（FontAsset SDF） 会自动导入 TextMeshPro 基础资源。");
                }
            }

            // 默认用项目字体（NotoSansSC SDF）；UGUISetTextStyle 之后按需换成粗体档
            label.font = UGUIFontAsset(false);
            label.text = text;
            label.fontSize = Mathf.Max(fontSize, 1);
            label.alignment = ToUGUIAlignment(alignment);
            // 文本状态全部由 core 下发：wrap/overflow/richText 分别走
            // UGUISetTextOverflow / UGUISetTextStyle，这里不再塞一套本地默认值。
            label.enableAutoSizing = false;
            // 行高对齐 Web（fontSize × 1.2）：TMP 默认按字体的 ascent/descent 排，
            // 本项目 SDF 资产被归一成 1.49em，这里用 lineSpacing 补差
            label.lineSpacing = UGUILineSpacing(label.font);

            ApplyUGUITextOutline(label, node);
        }

        /// <summary>
        /// 字体样式：字体族（空 = 项目 NotoSansSC；非空按 Resources 路径 → haots/fonts → 系统字体解析）、
        /// FontStyle（0 Normal / 1 Bold / 2 Italic / 3 BoldAndItalic，与 core 协议枚举一致）、
        /// 富文本开关（true 时 Unity 原生解析 b/i/color/size 标签）。
        /// 需在 UGUISetText 之后调用：SetText 会重置 font 与 supportRichText。
        /// </summary>
        public void UGUISetTextStyle(int id, string font, int fontStyle, bool richText)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            var label = node.Go.GetComponent<TextMeshProUGUI>();
            if (label == null) return;

            // 粗体优先用项目的真实 Bold 字形（Web 端 700 也是 NotoSansSC-Bold），
            // 命中真实 Bold 资产时不再叠加合成加粗（笔画过粗、字宽与 Web 不符）
            var bold = fontStyle == 1 || fontStyle == 3;
            var resolved = ResolveUGUIFontAsset(font, bold);
            label.font = resolved;
            label.fontStyle = ToUGUIFontStyle(fontStyle, IsUGUIProjectFont(resolved));
            label.richText = richText;
            label.lineSpacing = UGUILineSpacing(resolved);

            // 换字体资产后描边材质必须重取（材质挂在字体资产上）
            ApplyUGUITextOutline(label, node);
        }

        /// <summary>
        /// 溢出模式（对齐 UGUI 语义）：
        /// horizontalOverflow 0=Wrap / 1=Overflow；verticalOverflow 0=Truncate / 1=Overflow。
        /// core 默认 Wrap + Truncate。
        /// </summary>
        public void UGUISetTextOverflow(int id, int horizontalOverflow, int verticalOverflow)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            var label = node.Go.GetComponent<TextMeshProUGUI>();
            if (label == null) return;

            SetUGUIWrap(label, horizontalOverflow != 1);
            label.overflowMode = verticalOverflow == 1 ? TextOverflowModes.Overflow : TextOverflowModes.Truncate;
        }

        /// <summary>
        /// 文本描边（真描边，不是 Shadow/Outline 的偏移副本）：width 是向外扩张的 UI 像素，
        /// 0 = 关闭。Unity 端落到 TMP 的 SDF 材质（_OutlineWidth / _OutlineColor），
        /// 材质由 HaoTSOutlineMaterials 按 (字体资产, 宽度, 字号, 颜色) 缓存复用。
        /// </summary>
        public void UGUISetTextOutline(int id, float width, float r, float g, float b, float a)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            var label = node.Go.GetComponent<TextMeshProUGUI>();
            if (label == null) return;

            node.OutlineWidth = Mathf.Max(width, 0f);
            node.OutlineColor = new Color(r, g, b, a);
            ApplyUGUITextOutline(label, node);
        }

        /// <summary>项目字体（Regular / Bold SDF）的懒加载；资产缺失时回落 OTF → 内置字体。</summary>
        private TMP_FontAsset UGUIFontAsset(bool bold)
        {
            if (bold && _uguiFontAssetBold != null) return _uguiFontAssetBold;
            if (!bold && _uguiFontAssetRegular != null) return _uguiFontAssetRegular;

            var assetPath = bold ? UGUIFontAssetBoldPath : UGUIFontAssetRegularPath;
            var loaded = Resources.Load<TMP_FontAsset>(assetPath);
            if (loaded != null)
            {
                if (bold) _uguiFontAssetBold = loaded;
                else _uguiFontAssetRegular = loaded;
                return loaded;
            }

            // 没有固化资产：用 OTF 现场生成动态 FontAsset（一次，之后走缓存）
            var source = Resources.Load<Font>(bold ? UGUIFontBoldPath : UGUIFontRegularPath);
            if (source != null)
            {
                var created = CreateUGUIRuntimeFontAsset(source);
                if (created != null)
                {
                    if (bold) _uguiFontAssetBold = created;
                    else _uguiFontAssetRegular = created;
                    if (!_uguiFontMissingLogged)
                    {
                        _uguiFontMissingLogged = true;
                        Debug.LogWarning(
                            "[HaoTS] 未找到 SDF 字体资产 Resources/" + assetPath +
                            "，已用 OTF 在运行期生成动态 FontAsset（描边宽度受图集 padding 限制）。" +
                            "执行菜单 HaoTSGame/资源/生成 UI 字体资产 可固化成资产。");
                    }
                    return created;
                }
            }

            if (!_uguiFontMissingLogged)
            {
                _uguiFontMissingLogged = true;
                Debug.LogWarning(
                    "[HaoTS] 未找到 UGUI 项目字体 Resources/" + (bold ? UGUIFontBoldPath : UGUIFontRegularPath) +
                    "，已回落到 Unity 内置字体（可能缺少中文字形）。请执行 npm run assets 同步字体资产。");
            }

            return UGUIFontBuiltinAsset();
        }

        /// <summary>内置字体的动态 FontAsset（只为「项目资产全丢」兜底，缺中文字形）。</summary>
        private static TMP_FontAsset UGUIFontBuiltinAsset()
        {
            if (_uguiFontAssetBuiltin != null) return _uguiFontAssetBuiltin;
            var builtin = Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf");
            _uguiFontAssetBuiltin = CreateUGUIRuntimeFontAsset(builtin);
            return _uguiFontAssetBuiltin;
        }

        /// <summary>
        /// Font → 动态 SDF FontAsset（每个源字体只生成一次并缓存）。
        /// 采样/padding 与 HaoTSFontAssets 生成资产时保持一致，避免两条路径的字形与描边上限不同。
        /// </summary>
        private static TMP_FontAsset CreateUGUIRuntimeFontAsset(Font source)
        {
            if (source == null) return null;
            if (_uguiRuntimeFontAssets.TryGetValue(source, out var cached) && cached != null) return cached;

            // CreateFontAsset 内部 `new Material(Shader.Find("TextMeshPro/Mobile/Distance Field"))`，
            // TMP 基础资源没导入时会抛 ArgumentNullException —— 这里挡掉并只报一次
            if (Shader.Find("TextMeshPro/Mobile/Distance Field") == null)
            {
                if (!_uguiTmpShaderMissingLogged)
                {
                    _uguiTmpShaderMissingLogged = true;
                    Debug.LogError(
                        "[HaoTS] 找不到 TMP 的 SDF shader（TextMeshPro/Mobile/Distance Field）：" +
                        "UGUI 文本无法渲染、描边不可用。执行菜单 HaoTSGame/资源/生成 UI 字体资产（FontAsset SDF）" +
                        "导入 TextMeshPro 基础资源。");
                }
                return null;
            }

            TMP_FontAsset created = null;
            try
            {
                created = TMP_FontAsset.CreateFontAsset(
                    source,
                    UGUIFontSamplingPointSize,
                    UGUIFontAtlasPadding,
                    GlyphRenderMode.SDFAA,
                    UGUIFontAtlasSize,
                    UGUIFontAtlasSize,
                    AtlasPopulationMode.Dynamic,
                    true);
            }
            catch (System.Exception e)
            {
                if (!_uguiTmpShaderMissingLogged)
                {
                    _uguiTmpShaderMissingLogged = true;
                    Debug.LogError("[HaoTS] TMP FontAsset 运行期创建失败（" + source.name + "）：" + e.Message);
                }
                return null;
            }

            if (created == null) return null;

            created.name = source.name + " SDF (Runtime)";
            _uguiRuntimeFontAssets[source] = created;
            return created;
        }

        private bool IsUGUIProjectFont(TMP_FontAsset fontAsset)
        {
            return fontAsset != null && (fontAsset == _uguiFontAssetRegular || fontAsset == _uguiFontAssetBold);
        }

        /// <summary>
        /// 字体解析链：空/项目家族名 → 项目 NotoSansSC（按字重）；
        /// 否则 Resources 原样 FontAsset 路径 → Resources/haots/fonts/&lt;name&gt; →
        /// 原始 Font（Resources/系统字体）现场转 FontAsset → 项目默认。
        /// </summary>
        private TMP_FontAsset ResolveUGUIFontAsset(string font, bool bold)
        {
            if (string.IsNullOrEmpty(font)) return UGUIFontAsset(bold);

            // font 在 Web 端是 CSS font-family（可能是 "A, B, sans-serif" 这样的候选列表），
            // Unity 端只认单个族名/路径，取第一个候选即可。
            var name = FirstFontFamily(font);
            if (name.Length == 0) return UGUIFontAsset(bold);
            if (string.Equals(name, "HaoTS Sans", System.StringComparison.OrdinalIgnoreCase)) return UGUIFontAsset(bold);

            var direct = Resources.Load<TMP_FontAsset>(name);
            if (direct != null) return direct;

            var fromFolder = Resources.Load<TMP_FontAsset>("haots/fonts/" + name);
            if (fromFolder != null) return fromFolder;

            var source = Resources.Load<Font>(name);
            if (source == null) source = Resources.Load<Font>("haots/fonts/" + name);
            if (source == null) source = Font.CreateDynamicFontFromOSFont(name, 16);
            if (source != null)
            {
                var created = CreateUGUIRuntimeFontAsset(source);
                if (created != null) return created;
            }

            return UGUIFontAsset(bold);
        }

        /// <summary>core 的 9 向对齐 → TMP 的 TextAlignmentOptions。</summary>
        private static TextAlignmentOptions ToUGUIAlignment(string alignment)
        {
            switch (alignment)
            {
                case "UpperLeft": return TextAlignmentOptions.TopLeft;
                case "UpperCenter": return TextAlignmentOptions.Top;
                case "UpperRight": return TextAlignmentOptions.TopRight;
                case "MiddleLeft": return TextAlignmentOptions.Left;
                case "MiddleRight": return TextAlignmentOptions.Right;
                case "LowerLeft": return TextAlignmentOptions.BottomLeft;
                case "LowerCenter": return TextAlignmentOptions.Bottom;
                case "LowerRight": return TextAlignmentOptions.BottomRight;
                default: return TextAlignmentOptions.Center;
            }
        }

        /// <summary>
        /// 自动换行开关。
        /// Unity 6 的 uGUI 2.x 把 enableWordWrapping 标成 Obsolete(error:true)，必须用 textWrappingMode；
        /// 2022 的 TMP 3.0.7 没有 TextWrappingModes，只能走旧属性。
        /// </summary>
        private static void SetUGUIWrap(TextMeshProUGUI label, bool wrap)
        {
#if UNITY_6000_0_OR_NEWER
            label.textWrappingMode = wrap ? TextWrappingModes.Normal : TextWrappingModes.NoWrap;
#else
            label.enableWordWrapping = wrap;
#endif
        }

        /// <summary>
        /// core 的 FontStyle（0 Normal/1 Bold/2 Italic/3 BoldAndItalic）→ TMP 的 FontStyles。
        /// projectFont = 已经换成了真实 Bold 字形资产，此时不能再叠加合成加粗。
        /// </summary>
        private static FontStyles ToUGUIFontStyle(int fontStyle, bool projectFont)
        {
            switch (fontStyle)
            {
                case 1: return projectFont ? FontStyles.Normal : FontStyles.Bold;
                case 2: return FontStyles.Italic;
                case 3: return projectFont ? FontStyles.Italic : (FontStyles.Bold | FontStyles.Italic);
                default: return FontStyles.Normal;
            }
        }

        /// <summary>
        /// 行高补偿：Web 端 UGUI 文本按 fontSize × 1.2 排版（CanvasTextMeasurer 与
        /// backend-three 的 applyText 同口径），TMP 按字体的 ascent/descent 排版。
        /// 本项目 SDF 资产的 faceInfo 被 NormalizeLineHeight 归一成 1.49em，
        /// 所以补 (1.2 - 1.49) em；TMP 的 lineSpacing 单位是 1/100 em（内部乘 fontSize × 0.01）。
        /// </summary>
        private static float UGUILineSpacing(TMP_FontAsset fontAsset)
        {
            if (fontAsset == null) return 0f;
            var face = fontAsset.faceInfo;
            if (face.pointSize <= 0f || face.lineHeight <= 0) return 0f;
            var nativeEm = (float)face.lineHeight / face.pointSize;
            return Mathf.Clamp((UGUILineHeightEm - nativeEm) * 100f, -100f, 100f);
        }

        /// <summary>
        /// 把节点的描边设置落到 TMP 材质：宽度 0 时恢复字体资产默认材质。
        /// 材质是共享缓存实例（fontSharedMaterial 不会 clone），宽度随字号换算在缓存内部完成。
        /// </summary>
        private static void ApplyUGUITextOutline(TextMeshProUGUI label, UGUINode node)
        {
            var fontAsset = label.font;
            if (fontAsset == null || fontAsset.material == null) return;

            if (node.OutlineWidth <= 0f || node.OutlineColor.a <= 0f)
            {
                if (label.fontSharedMaterial != fontAsset.material) label.fontSharedMaterial = fontAsset.material;
                return;
            }

            var material = HaoTSOutlineMaterials.Get(fontAsset, node.OutlineWidth, label.fontSize, node.OutlineColor);
            if (material != null && label.fontSharedMaterial != material) label.fontSharedMaterial = material;
        }

        /// <summary>取 CSS font-family 的第一个候选，去掉引号与首尾空白。</summary>
        private static string FirstFontFamily(string font)
        {
            var comma = font.IndexOf(',');
            var first = comma >= 0 ? font.Substring(0, comma) : font;
            return first.Trim().Trim('\'', '"').Trim();
        }

        /// <summary>
        /// Shadow / Outline：按 core 下发的 [x,y,r,g,b,a] 列表重建叠加副本。
        /// 副本与原节点同父、紧贴其前（渲染在底层），尺寸/内容随原节点同步。
        /// </summary>
        public void UGUISetEffects(int id, float[] data)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;

            // 文本不再建偏移副本：TMP 的每份副本都要重新生成网格（比 legacy Text 更贵），
            // 而且「偏移复制」本来就不是真描边 —— 文本描边走 UGUISetTextOutline 的 SDF 材质
            if (node.Type == "text")
            {
                ClearUGUIEffects(node);
                if (data != null && data.Length >= 6 && !_uguiTextEffectSkippedLogged)
                {
                    _uguiTextEffectSkippedLogged = true;
                    Debug.LogWarning(
                        "[HaoTS] Text 节点忽略 Shadow/Outline 偏移副本：文本描边请用 Text.outlineWidth" +
                        "（core 端设置，走 TMP 的 SDF 描边材质）");
                }
                return;
            }

            ClearUGUIEffects(node);

            if (data == null) return;
            int count = data.Length / 6;
            for (int i = 0; i < count; i++)
            {
                float dx = data[i * 6 + 0];
                float dy = data[i * 6 + 1];
                var color = new Color(data[i * 6 + 2], data[i * 6 + 3], data[i * 6 + 4], data[i * 6 + 5]);

                var cloneGo = new GameObject("HaoTS_UGUI_Effect_" + id + "_" + i);
                var cloneRect = cloneGo.AddComponent<RectTransform>();
                cloneGo.transform.SetParent(node.Go.transform.parent, false);
                cloneGo.transform.SetSiblingIndex(Mathf.Max(0, node.Go.transform.GetSiblingIndex()));
                ResetUGuiRect(cloneRect);

                var image = node.Go.GetComponent<Image>();
                if (image != null)
                {
                    var cloneImage = cloneGo.AddComponent<Image>();
                    cloneImage.sprite = image.sprite;
                    cloneImage.color = color;
                }
                else
                {
                    // 只有 Image/RawImage 支持偏移副本（文本走 SDF 描边材质，前面已 return）
                    UnityEngine.Object.Destroy(cloneGo);
                    continue;
                }

                node.EffectClones.Add(cloneGo);
                node.EffectOffsets.Add(new Vector2(dx, dy));
            }

            SyncUGUIEffectRects(node);
            // 新建副本同样要继承裁剪与 Image 绘制类型
            ApplyUGUIClip(node);
            ApplyUGUIImage(node);
        }

        /// <summary>
        /// Canvas 状态。renderMode：0=Overlay 1=ScreenSpaceCamera 2=WorldSpace；
        /// planeDistance 仅 ScreenSpaceCamera 使用；overrideSorting=true 时嵌套画布
        /// 脱离父排序、用 sortOrder 参与全局排序（根画布无意义）。
        /// 注意：WorldSpace 模式下面板是 3D 物体，本桥的指针换算（ScreenToUiPoint）
        /// 仍是「屏幕 → 面板」平面映射，不经过画布相机投影，3D 面板上的指针
        /// 命中需要应用侧自行接线（Web 端已由 hitTestWorld 射线求交支持）。
        /// </summary>
        public void UGUISetCanvas(int id, int renderMode, int sortOrder, float scaleFactor, float planeDistance, bool overrideSorting)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            var canvas = node.Go.GetComponent<Canvas>();
            if (canvas == null) return;

            canvas.renderMode = renderMode switch
            {
                1 => RenderMode.ScreenSpaceCamera,
                2 => RenderMode.WorldSpace,
                _ => RenderMode.ScreenSpaceOverlay,
            };
            canvas.planeDistance = Mathf.Max(planeDistance, 0.01f);
            canvas.sortingOrder = sortOrder;
            canvas.overrideSorting = overrideSorting;
            canvas.scaleFactor = Mathf.Max(scaleFactor, 0.0001f);
            node.CanvasScale = canvas.scaleFactor;
            ApplyUGUIClipForCanvas(id);
        }

        /// <summary>Canvas 尺寸/缩放变化后，重算该画布下所有已裁剪节点的 Canvas-space 裁剪矩形</summary>
        private void ApplyUGUIClipForCanvas(int canvasId)
        {
            foreach (var pair in _uguiNodes)
            {
                var target = pair.Value;
                if (target.CanvasId == canvasId && target.ClipEnabled) ApplyUGUIClip(target);
            }
        }

        /// <summary>
        /// WorldSpace 画布的 3D 摆放：position/欧拉角（度）+ 世界尺寸。
        /// 世界尺寸换算成 localScale（画布 RectTransform 尺寸 × scaleFactor → 世界单位）；
        /// 尺寸为 0 的轴不额外缩放。
        /// </summary>
        public void UGUISetCanvasWorld(int id, float px, float py, float pz, float ex, float ey, float ez, float width, float height)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            var canvas = node.Go.GetComponent<Canvas>();
            if (canvas == null) return;

            var t = node.Go.transform;
            t.localPosition = new Vector3(px, py, pz);
            t.localEulerAngles = new Vector3(ex, ey, ez);

            var rect = node.Go.GetComponent<RectTransform>();
            var baseWidth = Mathf.Max(rect.rect.width * canvas.scaleFactor, 0.0001f);
            var baseHeight = Mathf.Max(rect.rect.height * canvas.scaleFactor, 0.0001f);
            var sx = width > 0f ? width / baseWidth : 1f;
            var sy = height > 0f ? height / baseHeight : sx;
            // 画布自身的 localScale（UGUISetScale）也乘进来，级联到整个面板子树
            //（与 Web 端 applyCanvasTransform 的 sx × localScale 同口径）
            t.localScale = new Vector3(sx * node.UiScaleX, sy * node.UiScaleY, 1f);
        }

        /// <summary>
        /// ScreenSpaceCamera 模式的渲染相机：cameraId 为引擎实体 id（SetCamera 注册的对象），
        /// 取其 Camera 赋给 Canvas.worldCamera。需在 UGUISetCanvas 之后调用；
        /// Overlay / WorldSpace 模式忽略（WorldSpace 指针命中走应用侧 EventSystem 接线）。
        /// </summary>
        public void UGUISetCanvasCamera(int id, int cameraId)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            var canvas = node.Go.GetComponent<Canvas>();
            if (canvas == null) return;
            if (!_objects.TryGetValue(cameraId, out var go) || go == null) return;

            var camera = go.GetComponent<Camera>();
            if (camera != null) canvas.worldCamera = camera;
        }

        /// <summary>
        /// RectMask2D 裁剪：core 已把祖先链求成单一矩形，这里交给 CanvasRenderer 的矩形裁剪，
        /// 不做层级遮罩（Unity 端节点是扁平的，RectMask2D 组件无法跨兄弟生效）。
        /// </summary>
        public void UGUISetClipRect(int id, float x, float y, float width, float height, bool enabled)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            node.ClipEnabled = enabled;
            node.ClipRect = new Rect(x, y, Mathf.Max(width, 0f), Mathf.Max(height, 0f));
            ApplyUGUIClip(node);
        }

        /// <summary>
        /// RectMask2D 裁剪：core 下发的 ClipRect 是 UI 世界矩形（左上原点、y 向下）。
        /// CanvasRenderer.EnableRectClipping 最终写入 shader 的 _ClipRect，与 UI 顶点坐标
        /// （Canvas 顶点空间，中心为原点、y 向上）比较；它不是目标 RectTransform 的局部矩形。
        /// 同一 Canvas 下所有节点共用同一个 Canvas-space 矩形，主节点与特效副本都传它。
        /// </summary>
        private void ApplyUGUIClip(UGUINode node)
        {
            if (node.Go == null) return;

            if (!node.ClipEnabled)
            {
                ApplyUGUIClipTo(node.Go, default, false);
                foreach (var clone in node.EffectClones) ApplyUGUIClipTo(clone, default, false);
                return;
            }

            var canvasRect = CanvasClipRect(node);
            ApplyUGUIClipTo(node.Go, canvasRect, true);
            foreach (var clone in node.EffectClones) ApplyUGUIClipTo(clone, canvasRect, true);
        }

        /// <summary>
        /// UI 世界矩形（左上原点、y 向下）→ Canvas 顶点空间矩形：
        /// canvasRect.xMin/yMax 是 UI (0,0) 在该 Canvas 局部坐标里的位置，y 翻转。
        /// </summary>
        private Rect CanvasClipRect(UGUINode node)
        {
            if (!_uguiNodes.TryGetValue(node.CanvasId, out var canvasNode) || canvasNode.Rect == null)
                return default;
            var canvas = canvasNode.Rect.rect;
            var clip = node.ClipRect;
            return new Rect(
                canvas.xMin + clip.x,
                canvas.yMax - (clip.y + clip.height),
                Mathf.Max(clip.width, 0f),
                Mathf.Max(clip.height, 0f));
        }

        private static void ApplyUGUIClipTo(GameObject go, Rect localRect, bool enabled)
        {
            if (go == null) return;
            var canvasRenderer = go.GetComponent<CanvasRenderer>();
            if (canvasRenderer == null) return;
            if (enabled) canvasRenderer.EnableRectClipping(localRect);
            else canvasRenderer.DisableRectClipping();
        }

        /// <summary>
        /// 节点兄弟顺序（SetSiblingIndex）。TS 端已不再下发：core 的 renderOrder 是
        /// 多画布排序后的全局序号，与兄弟索引不同域；兄弟内相对顺序由创建序与
        /// UGUIMoveNode(siblingIndex) 维护，跨画布叠放由 canvas sortingOrder 处理。
        /// 方法保留供应用侧手动调整层级。
        /// </summary>
        public void UGUISetOrder(int id, int order)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            if (!node.Go.transform.parent) return;
            var count = node.Go.transform.parent.childCount;
            node.Go.transform.SetSiblingIndex(Mathf.Clamp(order, 0, Mathf.Max(0, count - 1)));
        }

        public void UGUISetActive(int id, bool active)
        {
            if (_uguiNodes.TryGetValue(id, out var node) && node.Go != null) node.Go.SetActive(active);
        }

        /// <summary>
        /// Mask.showMaskGraphic=false：遮罩图形本身不绘制（CanvasRenderer alpha 置 0），
        /// 但节点仍存在并参与 core 侧的命中测试；特效副本一起处理。
        /// </summary>
        public void UGUISetGraphicVisible(int id, bool visible)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            SetCanvasRendererAlpha(node.Go, visible ? 1f : 0f);
            foreach (var clone in node.EffectClones) SetCanvasRendererAlpha(clone, visible ? 1f : 0f);
        }

        private static void SetCanvasRendererAlpha(GameObject go, float alpha)
        {
            if (go == null) return;
            var canvasRenderer = go.GetComponent<CanvasRenderer>();
            if (canvasRenderer != null) canvasRenderer.SetAlpha(alpha);
        }

        public void UGUIRemoveNode(int id)
        {
            if (!_uguiNodes.TryGetValue(id, out var node)) return;
            _uguiNodes.Remove(id);
            ClearUGUIEffects(node);
            if (node.Go != null) UnityEngine.Object.Destroy(node.Go);
        }

        public void UGUIClear()
        {
            foreach (var node in _uguiNodes.Values)
            {
                ClearUGUIEffects(node);
                if (node.Go != null) UnityEngine.Object.Destroy(node.Go);
            }
            _uguiNodes.Clear();
            _uguiFallbackCanvas = null;
            _uguiFallbackCanvasId = -1;
            // 文本描边材质是纯运行期缓存（HideFlags.DontSave），随 UI 一起释放
            HaoTSOutlineMaterials.Clear();
        }

        private static void ClearUGUIEffects(UGUINode node)
        {
            foreach (var clone in node.EffectClones)
            {
                if (clone != null) UnityEngine.Object.Destroy(clone);
            }
            node.EffectClones.Clear();
            node.EffectOffsets.Clear();
        }

        /// <summary>把主节点的 rect / pivot / localScale 同步到全部特效副本（叠加各自偏移）</summary>
        private static void SyncUGUIEffectRects(UGUINode node)
        {
            var scale = new Vector3(node.UiScaleX, node.UiScaleY, 1f);
            for (int i = 0; i < node.EffectClones.Count; i++)
            {
                var cloneGo = node.EffectClones[i];
                if (cloneGo == null) continue;
                var cloneRect = cloneGo.GetComponent<RectTransform>();
                if (cloneRect == null) continue;
                var offset = node.EffectOffsets[i];
                ApplyUGUIRect(cloneRect, node.UiX + offset.x, node.UiY + offset.y,
                    node.UiWidth, node.UiHeight, node.UiPivotX, node.UiPivotY);
                cloneRect.localScale = scale;
            }
        }

        private static float[] DecodeFloatArray(string base64)
        {
            if (string.IsNullOrEmpty(base64)) return null;
            var bytes = System.Convert.FromBase64String(base64);
            var count = bytes.Length / 4;
            if (count == 0) return null;
            var result = new float[count];
            System.Buffer.BlockCopy(bytes, 0, result, 0, count * 4);
            return result;
        }

        private static int[] DecodeInt32Array(string base64)
        {
            if (string.IsNullOrEmpty(base64)) return null;
            var bytes = System.Convert.FromBase64String(base64);
            var count = bytes.Length / 4;
            if (count == 0) return null;
            var result = new int[count];
            System.Buffer.BlockCopy(bytes, 0, result, 0, count * 4);
            return result;
        }

        /// <summary>
        /// 自定义 UI 网格数据下发（MeshGraphic → HaoTSMeshGraphic）。
        /// 沿用 3D 动态网格的 Base64 二进制协议（Float32Array / Int32Array），
        /// 避免 Puerts V8 将普通 JS 数组封送给 C# float[]/int[] 时丢数据；
        /// 传空串即清空旧网格。
        /// </summary>
        public void UGUISetMesh(int id, string positionsB64, string uvsB64, string colorsB64, string indicesB64, bool normalized)
        {
            if (!_uguiNodes.TryGetValue(id, out var node) || node.Go == null) return;
            var meshGraphic = node.Go.GetComponent<HaoTSMeshGraphic>();
            if (meshGraphic == null) return;
            meshGraphic.SetMeshData(
                DecodeFloatArray(positionsB64),
                DecodeFloatArray(uvsB64),
                DecodeFloatArray(colorsB64),
                DecodeInt32Array(indicesB64),
                normalized);
        }

        private static void ResetUGuiRect(RectTransform rect)
        {
            rect.anchorMin = new Vector2(0f, 1f);
            rect.anchorMax = new Vector2(0f, 1f);
            rect.pivot = new Vector2(0f, 1f);
            rect.anchoredPosition = Vector2.zero;
            rect.sizeDelta = Vector2.one * 100f;
        }

        private int FindUGUICanvasId(int parentId)
        {
            var current = parentId;
            while (current >= 0 && _uguiNodes.TryGetValue(current, out var node))
            {
                if (node.Type == "canvas") return current;
                current = node.ParentId;
            }
            return -1;
        }

        private Transform GetUGUICanvasRoot(int canvasId)
        {
            if (canvasId < 0) return null;
            return _uguiNodes.TryGetValue(canvasId, out var node) ? node.Go.transform : null;
        }

        private int EnsureUGUICallbackCanvas()
        {
            if (_uguiFallbackCanvas != null && _uguiNodes.TryGetValue(_uguiFallbackCanvasId, out var existing))
            {
                return existing.Go != null ? _uguiFallbackCanvasId : -1;
            }

            _uguiFallbackCanvas = new GameObject("HaoTS_UGUI_Fallback");
            var canvas = _uguiFallbackCanvas.AddComponent<Canvas>();
            canvas.renderMode = RenderMode.ScreenSpaceOverlay;
            _uguiFallbackCanvasId = 0; // core 节点 id 从 1 开始，0 永远不会冲突
            _uguiNodes[_uguiFallbackCanvasId] = new UGUINode
            {
                Go = _uguiFallbackCanvas,
                Rect = _uguiFallbackCanvas.GetComponent<RectTransform>(),
                CanvasId = _uguiFallbackCanvasId,
                Type = "canvas",
            };
            return _uguiFallbackCanvasId;
        }
    }

    /// <summary>
    /// 自定义非矩形 UI 网格组件（对应 TS core 的 MeshGraphic）。
    /// 继承 MaskableGraphic，天然支持 Unity UGUI 的 Mask / RectMask2D / CanvasGroup / 合批与自定义 UI 材质。
    /// </summary>
    [RequireComponent(typeof(CanvasRenderer))]
    public sealed class HaoTSMeshGraphic : MaskableGraphic
    {
        private Texture _texture;
        private Vector4 _uvWindow = new Vector4(0f, 0f, 1f, 1f);
        private float[] _positions;
        private float[] _uvs;
        private float[] _colors;
        private int[] _indices;
        private bool _normalized;

        public override Texture mainTexture => _texture != null ? _texture : s_WhiteTexture;

        public void SetTexture(Texture texture, Vector4 uvWindow)
        {
            _texture = texture;
            _uvWindow = uvWindow;
            SetMaterialDirty();
            SetVerticesDirty();
        }

        public void SetMeshData(float[] positions, float[] uvs, float[] colors, int[] indices, bool normalized)
        {
            _positions = positions;
            _uvs = uvs;
            _colors = colors;
            _indices = indices;
            _normalized = normalized;
            SetVerticesDirty();
        }

        protected override void OnPopulateMesh(VertexHelper vh)
        {
            vh.Clear();
            if (_positions == null || _positions.Length < 6 || _indices == null || _indices.Length < 3)
            {
                return;
            }

            var rect = GetPixelAdjustedRect();
            int vertCount = _positions.Length / 2;
            bool hasUvs = _uvs != null && _uvs.Length >= vertCount * 2;
            bool hasColors = _colors != null && _colors.Length >= vertCount * 4;
            Color baseColor = color;

            for (int i = 0; i < vertCount; i++)
            {
                float px = _normalized ? _positions[i * 2] * rect.width : _positions[i * 2];
                float py = _normalized ? _positions[i * 2 + 1] * rect.height : _positions[i * 2 + 1];
                float u = hasUvs ? _uvs[i * 2] : 0f;
                float v = hasUvs ? _uvs[i * 2 + 1] : 0f;
                u = Mathf.Lerp(_uvWindow.x, _uvWindow.z, u);
                v = Mathf.Lerp(_uvWindow.y, _uvWindow.w, v);

                Color c = baseColor;
                if (hasColors)
                {
                    c.r *= _colors[i * 4];
                    c.g *= _colors[i * 4 + 1];
                    c.b *= _colors[i * 4 + 2];
                    c.a *= _colors[i * 4 + 3];
                }

                vh.AddVert(
                    new Vector3(rect.xMin + px, rect.yMax - py, 0f),
                    (Color32)c,
                    new Vector2(u, v));
            }

            int triCount = _indices.Length / 3;
            for (int i = 0; i < triCount; i++)
            {
                int a = _indices[i * 3];
                int b = _indices[i * 3 + 1];
                int c = _indices[i * 3 + 2];
                if (a >= 0 && b >= 0 && c >= 0 && a < vertCount && b < vertCount && c < vertCount)
                {
                    vh.AddTriangle(a, b, c);
                }
            }
        }
    }
}
