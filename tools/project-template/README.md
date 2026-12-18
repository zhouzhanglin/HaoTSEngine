<!-- haots-template: 8 -->
# __NAME__

游戏代码位于 `games/__SLUG__/src/`，资源位于 `assets/`。框架 API 见 `docs/FRAMEWORK.md`，开发约定见 `AGENTS.md`。

```bash
npm run dev -- __SLUG__
npm run typecheck
npm run assets
```

通过 Studio 导出 Web、微信、Native、iOS 或 Android 工程。资源使用 `res://` 路径并登记到 `assets/manifest.json`。
