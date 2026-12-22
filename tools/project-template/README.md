<!-- haots-template: 16 -->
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

## 纹理导出

Studio 导出 ASTC 纹理，设备不支持时自动解码为 RGBA8。代码继续使用原有的 `res://...png` 路径。ASTC 为有损压缩，导出后请检查细小文字和透明边缘。

项目的 `library/astc/` 按图片内容和编码配置缓存 ASTC。再次导出会复用缓存，图片或编码代码变化时自动生成新缓存。可以随时删除 `library/`，下次导出会重建。该目录不进入导出包，并由 Git 忽略。

## 微信导出

运行 `npm run build:weixin -- <游戏名>`，默认输出到 `dist/weixin/<游戏名>/`。
可用 `--out <目录>` 指定输出位置，修改该目录的 `config.json` 后重新导出生效。
Desktop 导出写入项目的 `exports/weixin/`。

## UGUI 旋转

通过 `transform.localRotation` 设置顺时针角度，单位为度。使用 `tweens.ugui(node).rotateTo(degrees, duration)` 可补间旋转。

## Hao2D

使用 `Hao2dAnimation` 加载 `res://hao2d/<项目名>/<骨架名>`。Native、iOS、Android 使用 C++ 播放器，Web 和微信使用 JS 运行库。将骨架、图集描述和图集图片放在同一资源目录，详情见 `docs/FRAMEWORK.md`。
