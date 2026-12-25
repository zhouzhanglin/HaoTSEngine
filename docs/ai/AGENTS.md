# HaoTS 通用开发规范

3D UGUI 使用根 Canvas 的 `WorldSpace` 模式。配置、屏幕 HUD 共存、射线命中及模型遮挡规则见 [开发示例](AI-RECIPES.md) 的「3D UGUI 世界空间画布」小节。原生端需要同步包含新版 Raycaster 的运行器和平台模板。

HTTP 请求优先使用 `@haots/core` 的 `GameHttp`，统一错误、回调和重试规则见 [开发示例](AI-RECIPES.md) 的 HTTP 与本地文件小节。

- 游戏逻辑优先使用 `@haots/core` 的公开接口。平台后端放在各平台入口。
- 数学类型使用框架的 Vec3、Quat、Mat4。资源登记到 `assets/manifest.json`，通过 `res://` 引用。
- UGUI 优先加载 `.ugui.json` 预制体。使用锚点适配设计分辨率，旋转围绕 pivot。
- 使用 `dt` 计时。切换场景时释放作用域、资产句柄和 UI，清理事件订阅。补间系统需调用 attach。
- 平台入口初始化后使用 `getRuntimePlatform()`。原生和微信桥接示例见 [框架说明](FRAMEWORK.md)。
- Studio 生成 ASTC，设备不支持时解码为 RGBA8。源 PNG 路径保持不变。
- Hao2D GPU 实例化动画优先使用公开的 `createHao2dVatView`；先读 [开发示例](AI-RECIPES.md) 的 VAT 小节，使用 `assets/hao2d/` 下的 `.vat.json`，每帧 `update(dt)`，离开场景调用 `destroy()`。Native、iOS、Android 必须使用包含 VAT 桥接的新版运行器和模板库。
- API 查阅 [索引](../haots-api/README.md)，常用写法见 [开发示例](AI-RECIPES.md)。内部模块仅供理解，优先使用公开入口。
- 完成修改后运行 `npm run typecheck`、`npm test` 和 `npm run assets`。平台行为还需对应预览或导出验证。
