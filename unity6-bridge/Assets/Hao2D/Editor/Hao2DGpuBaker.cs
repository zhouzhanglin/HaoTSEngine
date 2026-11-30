using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEngine;

namespace Hao2D.Editor
{
    /// <summary>
    /// GPU 资产的编辑器烘焙入口：调用 <see cref="Hao2DGpuSampler"/> 产出数据，
    /// 落盘成 <see cref="Hao2DGpuAsset"/>（模板 Mesh / 位置纹理 / 颜色纹理作为子资产），
    /// 并为每个 (图集, blend) 生成/更新一个使用 Hao2D/GpuInstanced 的材质变体。
    ///
    /// 不修改任何既有转换器与导入器：.hao2d 的导入流程保持原样，烘焙按需触发。
    /// </summary>
    public static class Hao2DGpuBaker
    {
        public const string ShaderName = "Hao2D/GpuInstanced";

        /// <summary>默认输出路径：与源 .hao2d 同目录的 &lt;名称&gt;_Gpu.asset。</summary>
        public static string DefaultOutPath(Hao2DAsset src)
        {
            string path = src != null ? AssetDatabase.GetAssetPath(src) : null;
            if (string.IsNullOrEmpty(path)) return "";
            string dir = Path.GetDirectoryName(path);
            string name = Path.GetFileNameWithoutExtension(path);
            return (dir + "/" + name + "_Gpu.asset").Replace('\\', '/');
        }

        /// <summary>执行烘焙。返回是否成功。警告与摘要都会打到 Console。</summary>
        public static bool BakeAsset(Hao2DAsset src, string outPath, Hao2DGpuSampler.Options opt, bool log = true)
        {
            if (src == null) { Debug.LogError("[Hao2D] GPU 烘焙失败：源 Hao2DAsset 为空。"); return false; }
            if (string.IsNullOrEmpty(outPath)) outPath = DefaultOutPath(src);
            if (string.IsNullOrEmpty(outPath)) { Debug.LogError("[Hao2D] GPU 烘焙失败：无法确定输出路径。"); return false; }

            var res = Hao2DGpuSampler.Bake(src, opt);
            for (int i = 0; i < res.warnings.Count; ++i) Debug.LogWarning("[Hao2D GPU 烘焙] " + res.warnings[i]);
            if (!res.ok)
            {
                Debug.LogError("[Hao2D] GPU 烘焙失败：" + src.name + "（详见上方警告）。");
                return false;
            }

            // ---- 主资产（复用已有资产，保持 GUID / 场景引用不变）----
            var gpu = AssetDatabase.LoadAssetAtPath<Hao2DGpuAsset>(outPath);
            bool created = gpu == null;
            if (created) gpu = ScriptableObject.CreateInstance<Hao2DGpuAsset>();

            // 清掉上一次烘焙留下的子资产（Mesh / Texture2D），避免重复累积
            var existing = AssetDatabase.LoadAllAssetsAtPath(outPath);
            if (existing != null)
                for (int i = 0; i < existing.Length; ++i)
                {
                    var o = existing[i];
                    if (o == null || ReferenceEquals(o, gpu) || o is Material) continue;
                    Object.DestroyImmediate(o, true);
                }

            gpu.source = src;
            gpu.templateMesh = res.mesh;
            gpu.animTex = res.animTex;
            gpu.colorTex = res.colorTex;
            gpu.atlasTextures = src.textures;
            gpu.animations = res.animations;
            gpu.subMeshes = res.subMeshes;
            gpu.vertexCount = res.vertexCount;
            gpu.totalFrames = res.totalFrames;
            gpu.bakeFps = res.bakeFps;
            gpu.colorsBaked = res.colorsBaked;
            gpu.bounds = res.bounds;

            if (created) AssetDatabase.CreateAsset(gpu, outPath);
            else EditorUtility.SetDirty(gpu);

            res.mesh.name = Path.GetFileNameWithoutExtension(outPath) + "_Mesh";
            res.animTex.name = Path.GetFileNameWithoutExtension(outPath) + "_Anim";
            AssetDatabase.AddObjectToAsset(res.mesh, gpu);
            AssetDatabase.AddObjectToAsset(res.animTex, gpu);
            if (res.colorTex != null)
            {
                res.colorTex.name = Path.GetFileNameWithoutExtension(outPath) + "_Color";
                AssetDatabase.AddObjectToAsset(res.colorTex, gpu);
            }

            // ---- 材质变体（独立 .mat，保证 Shader 进包、参数可手改）----
            string dir = Path.GetDirectoryName(outPath).Replace('\\', '/');
            string baseName = Path.GetFileNameWithoutExtension(outPath);
            var mats = new Material[res.matSlots.Length];
            for (int i = 0; i < res.matSlots.Length; ++i)
            {
                var slot = res.matSlots[i];
                Texture2D tex = null;
                if (slot.textureIndex >= 0 && src.textures != null && slot.textureIndex < src.textures.Length)
                    tex = src.textures[slot.textureIndex];

                string matPath = dir + "/" + baseName + "_" + slot.textureIndex + "_" + slot.blend + ".mat";
                mats[i] = EnsureMaterial(matPath, tex, slot.blend, res.colorsBaked, res.animTex, res.colorTex, res.warnings);
            }
            gpu.materials = mats;
            EditorUtility.SetDirty(gpu);

            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();

            if (log)
            {
                long bytes = (long)res.vertexCount * res.totalFrames * (res.colorsBaked ? 12L : 8L);
                Debug.Log("[Hao2D] GPU 烘焙完成：" + outPath +
                    "\n  顶点数 " + res.vertexCount +
                    "  总帧数 " + res.totalFrames + "（" + res.bakeFps + " fps）" +
                    "  动画 " + res.animations.Length +
                    "  子网格 " + res.subMeshes.Length +
                    "  材质 " + mats.Length +
                    "\n  位置" + (res.colorsBaked ? "+颜色" : "") + "纹理约 " + (bytes / 1024f / 1024f).ToString("0.0") + " MB" +
                    "  包围盒 " + res.bounds.size.x.ToString("0.00") + " x " + res.bounds.size.y.ToString("0.00") + "（骨架单位）",
                    gpu);
            }
            return true;
        }

        static Material EnsureMaterial(string matPath, Texture2D atlas, BlendMode blend, bool colorsBaked,
            Texture2D animTex, Texture2D colorTex, List<string> warnings)
        {
            var shader = Shader.Find(ShaderName);
            if (shader == null)
            {
                warnings.Add("找不到 Shader「" + ShaderName + "」，材质未生成（请确认 Hao2DGpu.shader 已导入）。");
                return null;
            }

            var mat = AssetDatabase.LoadAssetAtPath<Material>(matPath);
            bool created = mat == null;
            if (created) mat = new Material(shader);
            else if (mat.shader != shader) mat.shader = shader;

            BlendsOf(blend, out int src, out int dst, warnings);

            mat.mainTexture = atlas;
            mat.SetTexture("_AnimTex", animTex);
            mat.SetTexture("_ColorTex", colorTex);
            mat.SetFloat("_ColorsBaked", colorsBaked ? 1f : 0f);
            mat.SetFloat("_SrcBlend", src);
            mat.SetFloat("_DstBlend", dst);
            mat.enableInstancing = true;

            if (created) AssetDatabase.CreateAsset(mat, matPath);
            else EditorUtility.SetDirty(mat);
            return mat;
        }

        /// <summary>
        /// 混合因子（= UnityEngine.Rendering.BlendMode 的整数值，由 ShaderLab 的 Blend [_SrcBlend] [_DstBlend] 使用）。
        /// 基准是 Sprites/Default 的预乘 alpha（One / OneMinusSrcAlpha），保证与 Hao2DRenderer 外观一致。
        /// </summary>
        static void BlendsOf(BlendMode blend, out int src, out int dst, List<string> warnings)
        {
            switch (blend)
            {
                case BlendMode.Additive:
                    src = (int)UnityEngine.Rendering.BlendMode.One;
                    dst = (int)UnityEngine.Rendering.BlendMode.One;
                    break;
                case BlendMode.Multiply:
                    src = (int)UnityEngine.Rendering.BlendMode.DstColor;
                    dst = (int)UnityEngine.Rendering.BlendMode.Zero;
                    break;
                case BlendMode.Screen:
                    src = (int)UnityEngine.Rendering.BlendMode.OneMinusSrcColor;
                    dst = (int)UnityEngine.Rendering.BlendMode.One;
                    break;
                case BlendMode.Normal:
                    src = (int)UnityEngine.Rendering.BlendMode.One;
                    dst = (int)UnityEngine.Rendering.BlendMode.OneMinusSrcAlpha;
                    break;
                default:
                    // Erase / Below / None 依赖多 Pass 或目标 alpha 操作，Instancing 单 Pass 无法表达
                    // （Mask 混合模式已移除；多边形遮罩见 Hao2DGpuSampler 的 Clipping 跳过逻辑）
                    src = (int)UnityEngine.Rendering.BlendMode.One;
                    dst = (int)UnityEngine.Rendering.BlendMode.OneMinusSrcAlpha;
                    warnings.Add("混合模式 " + blend + " 暂不支持，已按 Normal 处理。");
                    break;
            }
        }
    }

    /// <summary>烘焙参数窗口：选动画、设烘焙帧率、是否烘焙颜色动画。</summary>
    public class Hao2DGpuBakerWindow : EditorWindow
    {
        Hao2DAsset _target;
        float _bakeFps = 30f;
        bool _bakeColors = true;
        string _outPath = "";
        readonly List<bool> _animSel = new List<bool>();
        Hao2DAsset _animListOwner;
        Vector2 _scroll;

        [MenuItem("Assets/Hao2D/GPU Instancing/烘焙 GPU 资产…", false, 130)]
        static void Open()
        {
            var src = Selection.activeObject as Hao2DAsset;
            var w = GetWindow<Hao2DGpuBakerWindow>(true, "Hao2D GPU 烘焙", true);
            w.SetTarget(src);
            w.Show();
        }

        [MenuItem("Assets/Hao2D/GPU Instancing/烘焙 GPU 资产…", true)]
        static bool OpenValidate() { return Selection.activeObject is Hao2DAsset; }

        void SetTarget(Hao2DAsset src)
        {
            _target = src;
            _outPath = Hao2DGpuBaker.DefaultOutPath(src);
            if (_bakeFps <= 0f) _bakeFps = src != null && src.frameRate > 0f ? src.frameRate : 30f;
            SyncAnimList();
        }

        void SyncAnimList()
        {
            if (_animListOwner == _target) return;
            _animListOwner = _target;
            _animSel.Clear();
            if (_target != null && _target.animations != null)
                for (int i = 0; i < _target.animations.Length; ++i) _animSel.Add(true);
        }

        void OnGUI()
        {
            EditorGUILayout.Space(4);
            _target = (Hao2DAsset)EditorGUILayout.ObjectField("源 .hao2d 资源", _target, typeof(Hao2DAsset), false);
            SyncAnimList();

            if (_target == null)
            {
                EditorGUILayout.HelpBox("请在 Project 窗口选中一个 .hao2d 资源，再执行 Assets/Hao2D/GPU Instancing/烘焙 GPU 资产…", MessageType.Info);
                return;
            }

            EditorGUILayout.LabelField("源资源", _target.name + "（" + _target.armatureName + "）");
            _bakeFps = EditorGUILayout.FloatField("烘焙帧率", _bakeFps);
            if (_bakeFps < 1f) _bakeFps = 1f;
            _bakeColors = EditorGUILayout.Toggle("烘焙顶点色动画", _bakeColors);

            EditorGUILayout.Space(4);
            EditorGUILayout.LabelField("要烘焙的动画", EditorStyles.boldLabel);
            _scroll = EditorGUILayout.BeginScrollView(_scroll, GUILayout.Height(120));
            if (_target.animations != null)
                for (int i = 0; i < _target.animations.Length; ++i)
                {
                    var a = _target.animations[i];
                    if (a == null) continue;
                    _animSel[i] = EditorGUILayout.ToggleLeft(
                        a.name + "   (" + a.duration.ToString("0.###") + "s, " + Mathf.Max(2, Mathf.RoundToInt(a.duration * _bakeFps) + 1) + " 帧)",
                        _animSel[i]);
                }
            EditorGUILayout.EndScrollView();

            EditorGUILayout.Space(4);
            EditorGUILayout.BeginHorizontal();
            _outPath = EditorGUILayout.TextField("输出资产", _outPath);
            if (GUILayout.Button("重置", GUILayout.Width(50))) _outPath = Hao2DGpuBaker.DefaultOutPath(_target);
            EditorGUILayout.EndHorizontal();

            // 规模预估
            var names = SelectedAnimations();
            int frames = EstimateFrames();
            EditorGUILayout.HelpBox("预计烘焙 " + frames + " 帧；顶点数取决于所有插槽的附件总和（烘焙后可在 Console 查看）。" +
                "纹理高度上限 " + SystemInfo.maxTextureSize + "，超限请降低帧率或减少动画。", MessageType.None);

            EditorGUILayout.Space(6);
            using (new EditorGUI.DisabledScope(names == null || names.Count == 0))
            {
                if (GUILayout.Button("开始烘焙", GUILayout.Height(28)))
                {
                    var opt = new Hao2DGpuSampler.Options
                    {
                        bakeFps = _bakeFps,
                        animations = names != null ? names.ToArray() : null,
                        bakeColors = _bakeColors,
                    };
                    if (Hao2DGpuBaker.BakeAsset(_target, _outPath, opt))
                    {
                        var obj = AssetDatabase.LoadAssetAtPath<Hao2DGpuAsset>(_outPath);
                        EditorGUIUtility.PingObject(obj);
                        Selection.activeObject = obj;
                    }
                }
            }
        }

        List<string> SelectedAnimations()
        {
            var list = new List<string>();
            if (_target == null || _target.animations == null) return list;
            for (int i = 0; i < _target.animations.Length && i < _animSel.Count; ++i)
                if (_animSel[i] && _target.animations[i] != null) list.Add(_target.animations[i].name);
            return list;
        }

        /// <summary>窗口里的帧数预估（真正帧数由 Sampler 用同一公式计算）。</summary>
        int EstimateFrames()
        {
            int frames = 0;
            if (_target == null || _target.animations == null) return 0;
            for (int i = 0; i < _target.animations.Length && i < _animSel.Count; ++i)
            {
                var a = _target.animations[i];
                if (!_animSel[i] || a == null) continue;
                float d = a.duration > 0f ? a.duration : 1f;
                frames += Mathf.Max(2, Mathf.RoundToInt(d * Mathf.Max(_bakeFps, 1f)) + 1);
            }
            return frames;
        }
    }
}
