# Native 游戏脚本加密

Native、Android 和 iOS 导出共用 `build-native.mjs`。构建结果中的 `game.js` 默认使用 ChaCha20-Poly1305 加密，保留原文件名。Web 和微信的游戏脚本保持原有格式。

文件依次包含 8 字节版本标识 `HAOTSJS1`、12 字节随机 nonce、16 字节认证标签和密文。版本标识同时作为附加认证数据。HaoEngineCpp 在 QuickJS 执行前验证标签并解密，校验失败时停止加载。旧版明文游戏包仍可加载。

导出端密钥位于 `tools/lib/native-script-encryption.mjs`，引擎密钥位于 HaoEngineCpp 的 `include/hao/script/BundleKey.hpp`。更换密钥时需同时更新两处，并重新编译运行器及 iOS、Android 模板库。密钥随客户端分发，具备分析客户端能力的人仍可提取密钥或运行时脚本。

仅重新导出脚本的项目也需要包含支持此格式的引擎版本。各平台导出的资源使用统一的偏移异或格式。

## 本地资源偏移异或

导出后的 `assets/` 和 `remote/` 文件以 `HAORES01` 加 4 字节随机种子作为文件头，后续字节按密钥、种子和原始文件偏移生成掩码并异或。文件名保持不变。HaoEngineCpp 通过可定位的 SDL 读取流按需原地解码，音频可分块读取。未加密的旧资源仍可读取。

Web、微信、Native、Android 和 iOS 共用此格式。Web 使用浏览器资源加载器解码图片、音频、字体、文本和模型资源。微信将图片和音频解码到用户目录的临时文件，重复加载复用文件，销毁引擎时清理。异常退出留下的文件会在下次使用时尝试清理。其他微信资源在内存中解码。微信远程资源预加载仅下载文件，使用时才解密。图片对象和解密缓冲区由使用方持有，平台层不长期保留。

Web 输出到 `assets/haores01/`，用于区分旧版明文资源地址。部署时上传完整导出目录。使用跨域 CDN 时需允许浏览器读取资源，并在内容安全策略中允许 `blob:` 图片。直接用自定义代码访问资源 URL 时需自行解码。

微信使用 `--cdn <资源基址>` 时，加密后的资源输出到工程目录旁的 `<工程目录>-cdn/assets/`，将该目录的内容上传到指定基址。远程资源仍输出到工程的 `remote/`，需上传到对应的远程基址。更新 CDN 时建议使用新的版本目录，并同步更新配置。微信远程资源读取需配置 downloadFile 合法域名。

旧项目仅更新资源前需要先同步代码。新版 Web 和微信加载器也支持旧版明文资源。Web 和微信的游戏脚本未启用原生端的脚本加密。

此方式用于降低直接打开资源文件的便利程度，没有认证能力，客户端密钥也可被提取。导出端掩码逻辑位于 `tools/lib/resource-offset-encryption.mjs`，Web 和微信共用 `packages/backend-three/src/resource-offset.ts`，原生端位于 HaoEngineCpp 的 `src/platform/ResourceFile.cpp`。修改密钥或算法时需同步各端并重新编译原生库。
