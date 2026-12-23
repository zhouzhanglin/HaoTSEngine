<!-- haots-template: 19 -->
# __NAME__ 开发约定

- 游戏逻辑放在 `games/__SLUG__/src/`，通过 `@haots/core` 使用引擎接口。
- 平台后端仅在平台入口引用。数学类型使用框架的 Vec3、Quat、Mat4。
- 资源登记到 `assets/manifest.json`，代码使用 `res://` 路径。
- UI 按 1080×1920 设计分辨率使用锚点适配。优先加载 `.ugui.json` 配置并通过 key 绑定组件。
- 使用 `dt` 计时，场景退出时释放作用域和资产。补间系统需调用 attach。
- 框架源码和工具由 Studio 共享提供。项目扩展放在 `extensions/src/`，通过 `@project/<模块名>` 引用。
- 完成修改后运行 `npm run typecheck`、`npm test` 和 `npm run assets`。
- 平台差异使用 `@haots/core` 的 `getRuntimePlatform()`，在平台入口初始化后读取。桥接接入和清理方式见 `docs/FRAMEWORK.md`。
- 纹理路径继续使用原始 PNG 的 `res://` 路径。Studio 导出 ASTC，设备不支持时自动解码为 RGBA8。
- `library/` 是可删除的资源缓存，Studio 自动生成，勿提交到 Git。
- 普通 UGUI 节点使用 `transform.localRotation` 设置顺时针角度，单位为度，围绕 pivot 旋转。

## Hao2D

使用 `Hao2dAnimation` 加载 `res://hao2d/<项目名>/<骨架名>`。Native、iOS、Android 使用 C++ 播放器，Web 和微信使用 JS 播放器。将骨架、图集描述和图集图片放在同一资源目录，详情见 `docs/FRAMEWORK.md`。


## 共享框架与项目扩展

Desktop 提供共享的引擎源码和构建工具。本机框架路径由 Studio 写入 `.haots/`，项目命令通过 `haots.mjs` 调用。项目配置、游戏代码和资源保存在项目内。

可选扩展放在 `extensions/src/`，通过 `@project/<模块名>` 引用。预览、导出和 TypeScript 均支持该路径。


## AI 阅读与源码定位

- 先读 [项目上下文](docs/PROJECT-CONTEXT.md)、[框架说明](docs/FRAMEWORK.md) 、[API 索引](docs/haots-api/README.md) 和 [开发示例](docs/AI-RECIPES.md)。
- API 索引包含 TypeScript 声明和注释。优先使用包公开入口，内部模块仅供理解。
- 需要查实现时，读取 `.haots/framework.json` 的 `path`，再查看该目录下的 `packages/` 和 `tools/`。共享目录由 Studio 管理，避免直接修改。
- 如当前环境无法访问共享源码，使用项目内的 API 声明和示例。需要框架内部行为时说明无法验证的部分。
- 项目专属代码放在 `extensions/src/`，项目设计文档放在 `docs/`。将重要设计说明链接到本文件。
