using System;
using UnityEngine;
using UnityEngine.Experimental.Rendering;
using UnityEngine.Rendering;

namespace HaoTS
{
    /// <summary>
    /// 环境贴图 / IBL（partial HaoTSBridge）。
    ///
    /// 为什么不用 `RenderSettings.skybox` + `AmbientMode.Skybox`：
    /// 那条路要依赖天空盒 shader 被打进包（`Shader.Find` 在真机上找不到就直接没有环境光），
    /// 而本框架的相机是 `SolidColor` 清屏，本来也不显示天空盒。这里改成：
    ///
    ///   1. 运行时把等距柱状贴图转成 Cubemap → `RenderSettings.customReflectionTexture`（镜面反射）；
    ///   2. 上下半球各算一个平均色 → 全局常量给自定义 shader 做**半球环境光**（漫反射）；
    ///   3. 全场平均色 → 常量 SH 探针，让 glTF 模型自带的 URP/Lit 材质也有环境光。
    ///
    /// 与 three 的 `PMREMGenerator` 相比是**近似**：漫反射用上下半球两色插值，
    /// 不做真正的辐照度卷积。视觉上足够，逐像素不可能一致。
    ///
    /// 贴图路径：`Resources/haots/env/&lt;名字&gt;`，由 `npm run assets` 从 `assets/env/` 同步。
    /// </summary>
    public partial class HaoTSBridge
    {
        /// <summary>Cubemap 边长：128 足够反射用，且转换耗时可控</summary>
        private const int EnvironmentCubemapSize = 128;

        /// <summary>等距柱状贴图先降采样到这个宽度再读回：全尺寸 HDR 读回太慢</summary>
        private const int EnvironmentSourceMaxWidth = 1024;

        /// <summary>求平均前钳制的亮度上限：太阳盘这种极端值会把半球平均拉爆</summary>
        private const float EnvironmentMaxRadiance = 32f;

        private Cubemap _environmentCubemap;
        private bool _hasEnvironment;
        private string _environmentPath;
        private float _environmentIntensity = 1f;
        private Color _environmentSky;
        private Color _environmentGround;
        private Color _environmentAverage;

        /// <summary>
        /// 设置环境贴图。返回是否加载成功（失败时已打日志，游戏可据此降级）。
        /// `path` 用框架的虚拟路径（如 `res://env/studio.hdr`），传空表示清除。
        /// </summary>
        public bool SetEnvironment(string path, float intensity)
        {
            if (string.IsNullOrEmpty(path))
            {
                ClearEnvironment();
                return true;
            }

            _environmentIntensity = Mathf.Max(0f, intensity);

            // 同一张图只改强度：不重建 Cubemap
            if (_hasEnvironment && _environmentPath == path && _environmentCubemap != null)
            {
                ApplyEnvironment();
                return true;
            }

            var resourceName = ToEnvironmentResourceName(path);
            var texture = Resources.Load<Texture2D>(resourceName);
            if (texture == null)
            {
                Debug.LogWarning(
                    $"[HaoTS] 找不到环境贴图 {path}（期望 Resources/{resourceName}）。" +
                    "把 .hdr/.png 放到 assets/env/ 后执行 npm run assets。");
                return false;
            }

            Texture2D readable = null;
            try
            {
                readable = MakeReadable(texture);
                if (readable == null) return false;

                var pixels = readable.GetPixels();
                var width = readable.width;
                var height = readable.height;

                var sky = AverageHemisphere(pixels, width, height, true);
                var ground = AverageHemisphere(pixels, width, height, false);
                var cubemap = BuildCubemap(pixels, width, height, _environmentIntensity);

                if (_environmentCubemap != null) UnityEngine.Object.Destroy(_environmentCubemap);

                _environmentCubemap = cubemap;
                _environmentSky = sky;
                _environmentGround = ground;
                _environmentAverage = (sky + ground) * 0.5f;
                _environmentPath = path;
                _hasEnvironment = true;

                ApplyEnvironment();

                Debug.Log(
                    $"[HaoTS] 环境贴图已加载: {path}（天空 {_environmentSky.r:F3}/{_environmentSky.g:F3}/" +
                    $"{_environmentSky.b:F3}，地面 {_environmentGround.r:F3}/{_environmentGround.g:F3}/" +
                    $"{_environmentGround.b:F3}，强度 {_environmentIntensity:F2}）");
                return true;
            }
            catch (Exception e)
            {
                Debug.LogError($"[HaoTS] 环境贴图处理失败: {path}：{e}");
                return false;
            }
            finally
            {
                if (readable != null) UnityEngine.Object.Destroy(readable);
            }
        }

        /// <summary>清除环境贴图，退回框架的常量环境光</summary>
        public void ClearEnvironment()
        {
            _hasEnvironment = false;
            _environmentPath = null;

            Shader.SetGlobalFloat("_HaoTSEnvEnabled", 0f);
            Shader.SetGlobalVector("_HaoTSEnvSky", Vector4.zero);
            Shader.SetGlobalVector("_HaoTSEnvGround", Vector4.zero);

            if (_environmentCubemap != null)
            {
                UnityEngine.Object.Destroy(_environmentCubemap);
                _environmentCubemap = null;
            }

            // 恢复常量环境光（customReflectionTexture 也在 ApplyAmbient 里被清掉）
            ApplyAmbient();
        }

        /// <summary>
        /// 环境贴图写入的 RenderSettings 会被场景 Lighting Settings 回填，
        /// 与常量环境光一样需要低频自愈。
        /// </summary>
        private void EnsureEnvironment()
        {
            if (Time.unscaledTime - _lastAmbientFix < 0.25f) return;

            var same = RenderSettings.ambientMode == AmbientMode.Custom
                       && RenderSettings.customReflectionTexture == _environmentCubemap
                       && RenderSettings.skybox == null;

            if (same) return;

            _lastAmbientFix = Time.unscaledTime;
            ApplyEnvironment();
        }

        private void ApplyEnvironment()
        {
            if (!_hasEnvironment || _environmentCubemap == null) return;

            Shader.SetGlobalFloat("_HaoTSEnvEnabled", 1f);
            Shader.SetGlobalVector("_HaoTSEnvSky", (Vector4)_environmentSky);
            Shader.SetGlobalVector("_HaoTSEnvGround", (Vector4)_environmentGround);

            // 常量探针：给模型自带的 URP/Lit 材质兜底（自定义 shader 用的是半球常量）
            var probe = new SphericalHarmonicsL2();
            probe.AddAmbientLight(_environmentAverage);

            RenderSettings.ambientMode = AmbientMode.Custom;
            RenderSettings.ambientProbe = probe;
            RenderSettings.ambientLight = _environmentAverage;
            // 相机是 SolidColor 清屏，天空盒不参与显示；这里显式清掉避免它反过来覆盖探针
            RenderSettings.skybox = null;
            RenderSettings.defaultReflectionMode = DefaultReflectionMode.Custom;
            RenderSettings.customReflectionTexture = _environmentCubemap;
            // 强度已经乘进 Cubemap 与半球常量，避免再乘一次
            RenderSettings.reflectionIntensity = 1f;

            // 不调用它，URP 的 SH / 反射探针常量不会刷新
            DynamicGI.UpdateEnvironment();
        }

        /// <summary>`res://env/x.hdr` → `haots/env/x`（Resources 相对路径，不含扩展名）</summary>
        private static string ToEnvironmentResourceName(string path)
        {
            var normalized = path.StartsWith("res:") ? path.Substring(4).TrimStart('/') : path;
            var dot = normalized.LastIndexOf('.');
            if (dot > 0) normalized = normalized.Substring(0, dot);
            return "haots/" + normalized;
        }

        /// <summary>
        /// 把任意 Texture2D 变成可读的线性像素。
        ///
        /// 不依赖导入设置的 Read/Write Enabled：Blit 到 HDR RenderTexture 再 ReadPixels，
        /// 对 sRGB 贴图也顺便完成 sRGB→Linear（RT 是 Linear 的）。
        /// </summary>
        private static Texture2D MakeReadable(Texture2D source)
        {
            var width = Mathf.Min(source.width, EnvironmentSourceMaxWidth);
            if (width <= 0) return null;

            var height = Mathf.Max(1, Mathf.RoundToInt(width * (source.height / (float)source.width)));

            var previous = RenderTexture.active;
            RenderTexture target = null;
            Texture2D readable = null;
            try
            {
                target = RenderTexture.GetTemporary(
                    width, height, 0, RenderTextureFormat.DefaultHDR, RenderTextureReadWrite.Linear);
                Graphics.Blit(source, target);
                RenderTexture.active = target;

                readable = new Texture2D(width, height, TextureFormat.RGBAFloat, false, true);
                readable.ReadPixels(new Rect(0, 0, width, height), 0, 0);
                readable.Apply();
                return readable;
            }
            catch (Exception e)
            {
                Debug.LogWarning("[HaoTS] 环境贴图读回失败（可能是贴图类型不支持）：" + e.Message);
                if (readable != null) UnityEngine.Object.Destroy(readable);
                return null;
            }
            finally
            {
                RenderTexture.active = previous;
                if (target != null) RenderTexture.ReleaseTemporary(target);
            }
        }

        /// <summary>
        /// 等距柱状贴图 → Cubemap。
        ///
        /// 方向约定按 Unity 的 Cubemap 采样规则（与 D3D/GL 的 cube map 表一致）：
        /// 每个 face 的像素先还原成方向向量，再按 `atan2(z,x)/2π+0.5`、`asin(y)/π+0.5`
        /// 回到等距柱状的 UV —— 这与 three 的 `equirectUv` 是同一个映射。
        /// `Cubemap.SetPixels` 的行序自下而上，所以 t 用 `1 - (j+0.5)/size`。
        /// </summary>
        private static Cubemap BuildCubemap(Color[] pixels, int width, int height, float intensity)
        {
            // 用 GraphicsFormat 而不是 TextureFormat：浮点格式天然是线性，
            // 不依赖 Cubemap 的 `(int, TextureFormat, bool, bool)` 重载（那个重载不是所有版本都有），
            // 而这个写法在 URP 自己的 Runtime 代码里就是这么用的。
            var cubemap = new Cubemap(
                EnvironmentCubemapSize, GraphicsFormat.R16G16B16A16_SFloat, TextureCreationFlags.None);
            var size = EnvironmentCubemapSize;
            var face = new Color[size * size];

            for (var f = 0; f < 6; f++)
            {
                for (var j = 0; j < size; j++)
                {
                    for (var i = 0; i < size; i++)
                    {
                        var s = (i + 0.5f) / size * 2f - 1f;
                        var t = 1f - (j + 0.5f) / size * 2f;

                        var direction = FaceDirection(f, s, t);
                        var color = SampleEquirectangular(pixels, width, height, direction);
                        color.r = Mathf.Min(color.r, EnvironmentMaxRadiance) * intensity;
                        color.g = Mathf.Min(color.g, EnvironmentMaxRadiance) * intensity;
                        color.b = Mathf.Min(color.b, EnvironmentMaxRadiance) * intensity;
                        color.a = 1f;

                        face[j * size + i] = color;
                    }
                }

                cubemap.SetPixels(face, (CubemapFace)f);
            }

            cubemap.Apply(false, false);
            return cubemap;
        }

        /// <summary>face 序号与 `CubemapFace` 枚举一致：+X, -X, +Y, -Y, +Z, -Z</summary>
        private static Vector3 FaceDirection(int face, float s, float t)
        {
            switch (face)
            {
                case 0: return new Vector3(1f, -t, -s);
                case 1: return new Vector3(-1f, -t, s);
                case 2: return new Vector3(s, 1f, t);
                case 3: return new Vector3(s, -1f, -t);
                case 4: return new Vector3(s, -t, 1f);
                default: return new Vector3(-s, -t, -1f);
            }
        }

        private static Color SampleEquirectangular(Color[] pixels, int width, int height, Vector3 direction)
        {
            var d = direction.normalized;
            var u = Mathf.Atan2(d.z, d.x) / (2f * Mathf.PI) + 0.5f;
            var v = Mathf.Asin(Mathf.Clamp(d.y, -1f, 1f)) / Mathf.PI + 0.5f;

            var x = Mathf.Clamp(Mathf.FloorToInt(u * width), 0, width - 1);
            var y = Mathf.Clamp(Mathf.FloorToInt(v * height), 0, height - 1);
            return pixels[y * width + x];
        }

        /// <summary>
        /// 半球平均色。等距柱状投影每一行对应不同的立体角（极地更小），
        /// 权重必须乘 `cos(lat)`，否则天空色会被高纬度区域稀释。
        /// </summary>
        private static Color AverageHemisphere(Color[] pixels, int width, int height, bool upper)
        {
            double r = 0;
            double g = 0;
            double b = 0;
            double total = 0;

            for (var y = 0; y < height; y++)
            {
                var latitude = ((y + 0.5f) / height - 0.5f) * Mathf.PI;
                if (upper != (latitude >= 0f)) continue;

                var weight = Mathf.Cos(latitude);
                if (weight <= 0f) continue;

                var row = y * width;
                for (var x = 0; x < width; x++)
                {
                    var color = pixels[row + x];
                    r += Mathf.Min(color.r, EnvironmentMaxRadiance) * weight;
                    g += Mathf.Min(color.g, EnvironmentMaxRadiance) * weight;
                    b += Mathf.Min(color.b, EnvironmentMaxRadiance) * weight;
                    total += weight;
                }
            }

            if (total <= 0) return Color.black;
            return new Color((float)(r / total), (float)(g / total), (float)(b / total), 1f);
        }
    }
}
