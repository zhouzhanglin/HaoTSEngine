<!-- haots-template: 10 -->
# __NAME__

游戏代码位于 `games/__SLUG__/src/`，资源位于 `assets/`。框架 API 见 `docs/FRAMEWORK.md`，开发约定见 `AGENTS.md`。

```bash
npm run dev -- __SLUG__
npm run typecheck
npm run assets
```

通过 Studio 导出 Web、微信、Native、iOS 或 Android 工程。资源使用 `res://` 路径并登记到 `assets/manifest.json`。

## 平台与桥接

游戏入口初始化后，从 `@haots/core` 调用 `getRuntimePlatform()` 获取缓存的 `runtime` 和 `os`。微信与系统类型分别判断，例如 `runtime === 'weixin'` 和 `os === 'ios'`。

原生端使用 `@haots/backend-native` 的 `jsCallNative`、`onNativeEvent`。微信端使用 `@haots/backend-weixin` 的 `wxCallNative`、`onWxEvent`、`registerGameMethod`。订阅和注册返回清理函数。示例及宿主接入说明见 `docs/FRAMEWORK.md`。
