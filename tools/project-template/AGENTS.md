<!-- haots-template: 10 -->
# __NAME__ 开发约定

- 游戏逻辑放在 `games/__SLUG__/src/`，通过 `@haots/core` 使用引擎接口。
- 平台后端仅在平台入口引用。数学类型使用框架的 Vec3、Quat、Mat4。
- 资源登记到 `assets/manifest.json`，代码使用 `res://` 路径。
- UI 按 1080×1920 设计分辨率使用锚点适配。优先加载 `.ugui.json` 配置并通过 key 绑定组件。
- 使用 `dt` 计时，场景退出时释放作用域和资产。补间系统需调用 attach。
- `packages/`、`tools/` 和 `docs/` 由 Studio 更新。
- 完成修改后运行 `npm run typecheck`、`npm test` 和 `npm run assets`。
- 平台差异使用 `@haots/core` 的 `getRuntimePlatform()`，在平台入口初始化后读取。桥接接入和清理方式见 `docs/FRAMEWORK.md`。
