using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using UnityEngine;

namespace HaoTS
{
    /// <summary>
    /// JS 包的加密密钥（32 字节：前 16 字节做 AES-128-CBC，后 16 字节做 HMAC-SHA256）。
    ///
    /// 构建脚本 `tools/build-unity.mjs` 会**解析本文件**里的 4 段 16 进制分片 + 异或掩码，
    /// 还原出同一把钥匙来加密产物，因此密钥只有这一处定义，不会漂移。
    /// 换密钥：只改下面 5 个常量，构建与运行自动一致。
    ///
    /// 为什么不用 AesGcm：`System.Security.Cryptography.AesGcm` 在部分 IL2CPP 平台
    /// （尤其老版本 iOS/Android）会抛 PlatformNotSupportedException；
    /// `Aes` + `HMACSHA256` 是 IL2CPP 全平台可用的组合。
    ///
    /// 注意：密钥必须在客户端，这只能抬高逆向门槛，不是安全边界；
    /// 真正值钱的规则请放到 C# 或服务端。
    /// </summary>
    internal static class HaoTSBundleKey
    {
        // 每段 16 位十六进制（8 字节），四段拼成 32 字节，再整体异或 Mask
        private const string Part1 = "6f1d2c3b4a596877";
        private const string Part2 = "1a2b3c4d5e6f7081";
        private const string Part3 = "9f8e7d6c5b4a3928";
        private const string Part4 = "0a1b2c3d4e5f6071";
        private const string Mask = "5a";

        private static byte[] _cached;

        internal static byte[] GetKey()
        {
            if (_cached != null) return _cached;

            var hex = Part1 + Part2 + Part3 + Part4;
            var mask = Convert.ToByte(Mask, 16);
            var key = new byte[hex.Length / 2];
            for (var i = 0; i < key.Length; i++)
            {
                key[i] = (byte)(Convert.ToByte(hex.Substring(i * 2, 2), 16) ^ mask);
            }

            _cached = key;
            return _cached;
        }

        internal static byte[] GetCipherKey()
        {
            var key = new byte[16];
            Array.Copy(GetKey(), 0, key, 0, 16);
            return key;
        }

        internal static byte[] GetMacKey()
        {
            var key = new byte[16];
            Array.Copy(GetKey(), 16, key, 0, 16);
            return key;
        }
    }

    /// <summary>
    /// 包加载：从 `Resources/haots/&lt;包名&gt;.bytes` 同步读（TextAsset），
    /// 加密包在内存里解密再交给 Puerts（明文不落盘）；不使用 StreamingAssets。
    ///
    /// 包格式：`[16 字节 IV][AES-128-CBC 密文][32 字节 HMAC-SHA256]`，
    /// HMAC 覆盖 `IV + 密文`，与 tools/bundle-key.mjs 完全一致。
    /// </summary>
    // public：Editor 目录下的自检脚本编译在另一个程序集里，internal 跨不过去
    public static class HaoTSBundle
    {
        private const int IvSize = 16;
        private const int MacSize = 32;

        /// <summary>
        /// 从 `Resources` 里的 TextAsset 同步读包（`Assets/HaoTS/Resources/haots/&lt;名&gt;.bytes`）。
        ///
        /// 为什么用 Resources：`Resources.Load` 是**同步**的，没有协程、没有 I/O 等待，
        /// 各平台行为完全一致（TextAsset 打包进资源里）；Android 上也不必用
        /// `UnityWebRequest` 去读 apk 内的 `jar:file://` 路径。
        /// </summary>
        public static bool TryLoadTextAsset(string bundleFileName, out string code, out string error)
        {
            code = null;
            error = null;

            // haots-my-game.js → haots/haots-my-game
            var baseName = Path.GetFileNameWithoutExtension(bundleFileName);
            var asset = Resources.Load<TextAsset>("haots/" + baseName);
            if (asset == null)
            {
                error = $"Resources/haots/{baseName}.bytes 不存在（npm run build:unity 会生成）";
                return false;
            }

            var raw = asset.bytes;
            try
            {
                // 先按加密包解，失败再按明文（--no-encrypt 构建的产物）
                code = Decode(raw, true);
                return true;
            }
            catch (Exception)
            {
                try
                {
                    code = Decode(raw, false);
                    return true;
                }
                catch (Exception e)
                {
                    error = $"TextAsset 既不是有效密文也不是明文：{e.Message}";
                    return false;
                }
            }
        }

        /// <summary>字节 → 明文 JS。`encrypted=false` 按 UTF-8 直接解。</summary>
        public static string Decode(byte[] raw, bool encrypted)
        {
            if (!encrypted)
            {
                return Encoding.UTF8.GetString(raw);
            }

            if (raw == null || raw.Length <= IvSize + MacSize)
            {
                throw new InvalidDataException("加密包损坏（长度不足）");
            }

            var bodyLength = raw.Length - IvSize - MacSize;
            if (!VerifyMac(raw, bodyLength))
            {
                throw new InvalidDataException("加密包校验失败（密钥不匹配或文件被改动）");
            }

            var iv = new byte[IvSize];
            Array.Copy(raw, 0, iv, 0, IvSize);

            using var aes = Aes.Create();
            aes.Key = HaoTSBundleKey.GetCipherKey();
            aes.IV = iv;
            aes.Mode = CipherMode.CBC;
            aes.Padding = PaddingMode.PKCS7;

            using var decryptor = aes.CreateDecryptor();
            var plain = decryptor.TransformFinalBlock(raw, IvSize, bodyLength);
            return Encoding.UTF8.GetString(plain);
        }

        private static bool VerifyMac(byte[] raw, int bodyLength)
        {
            using var hmac = new HMACSHA256(HaoTSBundleKey.GetMacKey());
            var expected = hmac.ComputeHash(raw, 0, IvSize + bodyLength);

            var diff = 0;
            for (var i = 0; i < MacSize; i++)
            {
                diff |= expected[i] ^ raw[raw.Length - MacSize + i];
            }
            return diff == 0;
        }
    }
}
