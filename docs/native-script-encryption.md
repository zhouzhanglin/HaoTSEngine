# Native 游戏脚本加密

Native、Android 和 iOS 导出共用 `build-native.mjs`。构建结果中的 `game.js` 默认使用 ChaCha20-Poly1305 加密，保留原文件名。Web 和微信导出流程保持原有行为。

文件依次包含 8 字节版本标识 `HAOTSJS1`、12 字节随机 nonce、16 字节认证标签和密文。版本标识同时作为附加认证数据。HaoEngineCpp 在 QuickJS 执行前验证标签并解密，校验失败时停止加载。旧版明文游戏包仍可加载。

导出端密钥位于 `tools/lib/native-script-encryption.mjs`，引擎密钥位于 HaoEngineCpp 的 `include/hao/script/BundleKey.hpp`。更换密钥时需同时更新两处，并重新编译运行器及 iOS、Android 模板库。密钥随客户端分发，具备分析客户端能力的人仍可提取密钥或运行时脚本。

仅重新导出脚本的项目也需要包含支持此格式的引擎版本。资源文件和远程资源配置沿用原有格式。
