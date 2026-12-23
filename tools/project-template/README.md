<!-- haots-template: 21 -->
# __NAME__

游戏代码位于 `games/__SLUG__/src/`，资源位于 `assets/`。

```bash
npm run dev
npm run typecheck
npm run assets
```

通过 Studio 导出 Web、微信、Native、iOS 或 Android 工程。项目配置、资源和扩展保存在项目内，框架及工具由 Studio 共享提供。

## 开发资料

阅读 [项目上下文](docs/PROJECT-CONTEXT.md) 和 [开发约定](AGENTS.md)。框架文档位于 Studio 共享目录。需要脱离 Studio 使用时，在项目概览启用离线资料。

## 项目扩展

可选扩展放在 `extensions/src/`，通过 `@project/<模块名>` 引用。资源使用 `res://` 路径并登记到 `assets/manifest.json`。

`library/` 保存可重新生成的资源缓存。
