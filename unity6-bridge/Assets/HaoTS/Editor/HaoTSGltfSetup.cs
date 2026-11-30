using System;
using System.Collections.Generic;
using UnityEditor;
using UnityEditor.PackageManager;
using UnityEditor.PackageManager.Requests;
using UnityEngine;

namespace HaoTS.Editor
{
    /// <summary>
    /// 一键安装 glTFast（`com.unity.cloud.gltfast`）—— 它是「glTF → 真 Prefab」的唯一依赖。
    ///
    /// 为什么用 PackageManager API 而不是写死版本号到 manifest：
    /// 版本与 Unity 版本强相关，硬编码会解析失败；`Client.Add(name)` 让 Unity 自己挑兼容版本。
    ///
    /// 菜单：HaoTSGame/资产/安装 glTFast
    /// 批处理：Unity -batchmode -quit -projectPath &lt;工程&gt; -executeMethod HaoTS.Editor.HaoTSGltfSetup.AddBatch
    /// （装包会触发一次域重载，batchmode 下 -quit 会在请求完成前退出，所以这里用 EditorApplication.Exit 收尾）
    /// </summary>
    public static class HaoTSGltfSetup
    {
        private const string PackageName = "com.unity.cloud.gltfast";

        /// <summary>
        /// 固定 6.18.0。选它的原因（都实测过）：
        /// - 6.0.0～6.14.1 的 versionDefines 只认老的 `com.atteneder.draco`（已从 npm 下架），
        ///   官方的 `com.unity.cloud.draco` 装了也不激活 → Draco 模型导入失败；
        /// - 6.15+ 改认 `com.unity.cloud.draco`（DRACO_IS_INSTALLED / DRACO_IS_RECENT）；
        /// - 6.14.x 在 batchmode 下导入带骨骼的 glb 会崩（SortAndNormalizeBoneWeightsJob 未 Complete），
        ///   6.18.0 实测正常（2 蒙皮 / 43 骨骼 / 14 条动画 + Draco 模型）。
        /// </summary>
        private const string PackageVersion = "6.18.0";

        private static AddRequest _request;

        /// <summary>
        /// 压缩/贴图扩展的解码器包（glTF 里用到才需要）。
        ///
        /// 版本是**同时兼容 Unity 2022.3 与 6000** 的那一档（查过 registry 的 `unity` 字段）：
        ///   draco 5.4.3（2022.3+，5.5.0 要 6000）、ktx 3.4.1（2020.3+，3.7.1 要 6000）、
        ///   meshopt 0.1.0-preview.6（2019.4+，0.3.x 要 6000）。
        /// 都装不上时只警告，不影响工程打开。
        /// </summary>
        private static readonly string[] CodecPackages =
        {
            // glTFast 6.18.0 对三个解码器都要求 "RECENT" 版本，低于它会直接 #error 编译失败：
            //   draco >= 5.4.0 / ktx >= 3.6.0 / meshopt >= 0.2.0-exp.1
            "com.unity.cloud.draco@5.4.3",          // KHR_draco_mesh_compression
            "com.unity.meshopt.decompress@0.2.0-exp.1", // EXT_meshopt_compression
            "com.unity.cloud.ktx@3.6.3",            // KHR_texture_basisu
        };

        private static readonly Queue<string> PendingPackages = new Queue<string>();

        [MenuItem("HaoTSGame/资产/安装 glTFast")]
        private static void AddFromMenu()
        {
            Add(exitWhenDone: false);
        }

        /// <summary>batchmode 入口：装完退出，成功 0 / 失败 1</summary>
        public static void AddBatch()
        {
            Add(exitWhenDone: true);
        }

        [MenuItem("HaoTSGame/资产/安装 glTF 解码器（Draco / meshopt / KTX2）")]
        private static void AddCodecsFromMenu()
        {
            AddCodecs(exitWhenDone: false);
        }

        /// <summary>batchmode 入口：按顺序装三个解码器包，全部结束才退出</summary>
        public static void AddCodecsBatch()
        {
            AddCodecs(exitWhenDone: true);
        }

        /// <summary>
        /// 安装解码器。不固定版本：这些包与 Unity 版本强相关，
        /// 让 PackageManager 自己挑兼容版本比写死更稳。
        /// </summary>
        private static void AddCodecs(bool exitWhenDone)
        {
            PendingPackages.Clear();
            foreach (var package in CodecPackages) PendingPackages.Enqueue(package);

            var failed = 0;

            void Next()
            {
                if (PendingPackages.Count == 0)
                {
                    if (failed == 0)
                    {
                        Debug.Log("[HaoTS] 解码器安装完成");
                    }
                    else
                    {
                        Debug.LogError(
                            $"[HaoTS] {failed}/{CodecPackages.Length} 个解码器安装失败。" +
                            "常见原因：UPM 连不上（国内需开启代理/Package Manager 代理设置），" +
                            "或版本与当前 Unity 不兼容。网络恢复后重跑 npm run models:codecs 即可");
                    }

                    if (exitWhenDone) EditorApplication.Exit(failed == 0 ? 0 : 1);
                    return;
                }

                var package = PendingPackages.Dequeue();
                Debug.Log($"[HaoTS] 正在安装 {package}…");

                var request = Client.Add(package);
                void Tick()
                {
                    if (!request.IsCompleted) return;
                    EditorApplication.update -= Tick;

                    if (request.Status == StatusCode.Success)
                    {
                        Debug.Log($"[HaoTS] 已安装 {request.Result.packageId}");
                    }
                    else
                    {
                        failed++;
                        Debug.LogWarning($"[HaoTS] {package} 安装失败：{request.Error?.message}（继续下一个）");
                    }

                    Next();
                }

                EditorApplication.update += Tick;
            }

            Next();
        }

        private static void Add(bool exitWhenDone)
        {
            if (_request != null)
            {
                Debug.LogWarning("[HaoTS] 上一次安装请求还没结束");
                return;
            }

            Debug.Log($"[HaoTS] 正在安装 {PackageName}@{PackageVersion}（需要联网，首次会拉几百 KB）…");
            _request = Client.Add($"{PackageName}@{PackageVersion}");

            void Tick()
            {
                if (_request == null || !_request.IsCompleted) return;

                EditorApplication.update -= Tick;

                if (_request.Status == StatusCode.Success)
                {
                    Debug.Log($"[HaoTS] 已安装 {_request.Result.packageId}");
                    if (!Application.isBatchMode)
                    {
                        EditorUtility.DisplayDialog("glTFast", "安装完成。现在可以用「导入 glTF 为 Prefab」。", "好");
                    }
                }
                else
                {
                    Debug.LogError(
                        $"[HaoTS] 安装 {PackageName} 失败：{_request.Error?.message}\n" +
                        "  可手动：Window/Package Manager → + → Add package by name → com.unity.cloud.gltfast");
                }

                _request = null;
                if (exitWhenDone) EditorApplication.Exit(0);
            }

            EditorApplication.update += Tick;
        }
    }
}
