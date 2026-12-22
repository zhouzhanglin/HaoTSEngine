<!-- haots-template: 16 -->
# __NAME__ 开发约定

- 游戏逻辑放在 `games/__SLUG__/src/`，通过 `@haots/core` 使用引擎接口。
- 平台后端仅在平台入口引用。数学类型使用框架的 Vec3、Quat、Mat4。
- 资源登记到 `assets/manifest.json`，代码使用 `res://` 路径。
- UI 按 1080×1920 设计分辨率使用锚点适配。优先加载 `.ugui.json` 配置并通过 key 绑定组件。
- 使用 `dt` 计时，场景退出时释放作用域和资产。补间系统需调用 attach。
- `packages/`、`tools/` 和 `docs/` 由 Studio 更新。
- 完成修改后运行 `npm run typecheck`、`npm test` 和 `npm run assets`。
- 平台差异使用 `@haots/core` 的 `getRuntimePlatform()`，在平台入口初始化后读取。桥接接入和清理方式见 `docs/FRAMEWORK.md`。
- 纹理路径继续使用原始 PNG 的 `res://` 路径。Studio 导出 ASTC，设备不支持时自动解码为 RGBA8。
- `library/` 是可删除的资源缓存，Studio 自动生成，勿提交到 Git。
- 普通 UGUI 节点使用 `transform.localRotation` 设置顺时针角度，单位为度，围绕 pivot 旋转。

## Hao2D

使用 `Hao2dAnimation` 加载 `res://hao2d/<项目名>/<骨架名>`。Native、iOS、Android 使用 C++ 播放器，Web 和微信使用 JS 运行库。将骨架、图集描述和图集图片放在同一资源目录，详情见 `docs/FRAMEWORK.md`。
