# Web 资源说明编辑器

一个**完全独立、可有可无**的本地小工具：给 `assets/manifest.json` 的每个资产写用途描述、标签和九宫格（9-slice）信息，让 AI（以及后来接手的人）知道某张图是干什么的、该怎么拉伸。

- 零 npm 依赖、零构建步骤：`server.mjs` 用 Node 内置模块，`index.html` 内联 CSS/JS
- 编辑器**本身**独立：不参与框架构建；会随框架包分发（`npm run pack:framework` 带上目录和 `edit:assets` 脚本）
- 它写出的九宫格数据由 `npm run assets` 导出给框架两端消费（见下）；不启动编辑器、或删掉整个目录，框架仍一切照常，只是没有新的切片数据
- 删掉目录后只需从 `package.json` 移除 `edit:assets`、从 `packedPackageJson()` 移除同名脚本

> 框架包里 `assets/manifest.json` 只保留 UI 字体条目，所以解压后打开编辑器一开始只有几项；把自己的图片/音频放进 `assets/` 后，在树里对应目录点「登记」补进清单即可。

## 启动

```bash
npm run edit:assets                       # 默认 http://127.0.0.1:5199
node tools/asset-editor/server.mjs --port 6001
```

浏览器打开终端打印的地址，`Ctrl+C` 停止。

**端口冲突**：5199 被占用时不会抛 `EADDRINUSE` 堆栈——

- 如果占用者是另一个编辑器实例，会直接打印「编辑器已在运行：http://127.0.0.1:5199」并正常退出，打开该地址即可（避免两个实例同时写 manifest）
- 如果是别的程序，会提示换端口，例如 `npm run edit:assets -- --port 6001`
- 遗留的后台实例可用 `pkill -f "asset-editor/server.mjs"` 一次性停掉

## 它写什么

编辑器把元数据放在每个条目的 `notes` 里，**不碰资产管线依赖的 `path` / `source` / `unity`**：

```json
{
  "path": "res://textures/btn-start.png",
  "source": "textures/btn-start.png",
  "unity": "haots/textures/btn-start",
  "notes": {
    "description": "主菜单『开始游戏』按钮底图，常态蓝、按下变亮；不要用于弹窗按钮",
    "tags": ["ui", "button", "common"],
    "nineSlice": { "left": 28, "top": 20, "right": 28, "bottom": 20, "unit": "px" },
    "aiHint": "横向拉伸时中间文字区保持居中"
  }
}
```

| 字段 | 含义 |
| --- | --- |
| `description` | 主要用途，给 AI 读的核心信息 |
| `tags` | 便于筛选的关键词 |
| `nineSlice` | 相对原图四边的内缩距离，`unit` 可为 `px` 或 `%`（`%` 在导出时按原图尺寸换算成 px，仅支持 PNG/JPEG）。导出统一**四舍五入成整数**：Unity 的 `-unity-slice-*` 是 `StyleInt`，只接受整数像素 |
| `aiHint` | 额外提示 |

`notes` 整体可选：音频、字体条目可以只写描述和标签。

## 九宫格怎么生效

`nineSlice` 现在已经接进两端运行时，链路是「编辑器记录 → 资产管线导出 → 两端自动应用」：

```bash
npm run edit:assets   # 在编辑器里设好九宫格并保存
npm run assets        # 生成 assets/slices.json，同步到 Web 与两个 Unity 工程
```

| 环节 | 行为 |
| --- | --- |
| `tools/asset-pipeline/slices.mjs` | 从 `notes.nineSlice` 生成 `assets/slices.json`（按 `res://` 路径索引，四边统一 px） |
| Web `DomUIRenderer` | 加载 `/assets/slices.json`；命中切片表的 `image` 节点用 canvas 预渲染 9 块，再把结果贴回 `background-image`，四角保持原尺寸、中间拉伸 |
| Unity `HaoTSUIBridge.UISetImage` | 读 `Resources/haots/slices.bytes`（`.bytes` 保证被识别为 TextAsset）；命中后改用 `background-image` 并设置 `-unity-slice-left/top/right/bottom`（UI Toolkit 的切片只对背景图生效，对 `Image.image` 无效） |
| 未登记的图 | 保持原来的整图显示（Web `object-fit: contain`、Unity 默认拉伸），行为不变 |

**游戏代码不用改**：写 `image('res://ui/Btn_Blue.png')` 就会自动带九宫格。`UIStyle` 里没有也不需要 `nineSlice` 字段。
编辑器里改了数值后**必须重跑 `npm run assets`**，否则运行时读的还是旧切片表。

`tools/asset-pipeline/pipeline.mjs` 对 `notes` 的其它字段（`description` / `tags` / `aiHint`）一律忽略，只用于 AI 摘要。

## 图集（atlas）

在左侧树里**点目录名**（不是三角）选中目录，右侧就能把整个目录设成图集。配置写在 `manifest.json` 顶层：

```json
{
  "version": 1,
  "atlas": {
    "maxSize": 2048,
    "padding": 3,
    "powerOfTwo": true,
    "groups": [{ "dir": "ui", "name": "ui" }]
  },
  "assets": [
    { "path": "res://ui/Single_Banner.png", "source": "ui/Single_Banner.png", "atlasExclude": true }
  ]
}
```

| 字段 | 含义 |
| --- | --- |
| `atlas.groups[].dir` | 相对 `assets/` 的目录，包含子目录 |
| `atlas.groups[].name` | 图集名，产物是 `atlas/<name>.png` |
| `atlas.maxSize` | **单页**上限，默认 2048（2048×2048）；装不下会自动续页 |
| `atlas.padding` | 碎图间距，**默认 3px、最小 3px**（双线性采样下 2px 仍会把相邻碎图带进来）；可在目录面板的「碎图间距」里改 |
| `atlas.powerOfTwo` | 宽高是否取 2 的幂，默认 `true` |
| `assets[].atlasExclude` | `true` = 这张图不参与图集，仍单独导出（详情页勾「不参与图集」） |

**导出规则**

```bash
npm run edit:assets   # 选中目录 → 打开「打包成图集」→ 保存
npm run assets        # 打包图集 + 同步双端
```

- 已入图集的图**不再单独输出**到 Web / Unity，旧版本残留的单图会被自动清掉
- 标了 `atlasExclude` 的图照旧复制，路径不变
- **自动分页**：单页超过 `maxSize`（默认 2048×2048）时继续开新页，页名与目录名关联——
  单页是 `ui.png`，多页是 `ui-1.png` / `ui-2.png`…（目录 `ui/icons` 默认名 `ui-icons`，多页则是 `ui-icons-1`…）
- 产物：`assets/atlas/<页名>.png` + `assets/atlas.json`（Web 侧 `public/assets/atlas/` + `atlas.json`；Unity 侧 `Resources/haots/atlas/<页名>.png` + `atlas.bytes`）
- 九宫格图**可以**进图集：Unity 用 `Sprite.Create(..., border)` 把切片写进 Sprite，Web 用 canvas 分块绘制
- 单张图超过 `maxSize`、或不是 PNG（目前只支持 PNG）时会警告并保持单独导出

**运行时**

| 端 | 行为 |
| --- | --- |
| Web | `DomUIRenderer` 加载 `atlas.json`，命中后从图集大图取子区域用 canvas 画；普通子图按 contain，九宫格按 9 块拉伸 |
| Unity | 普通子图：`Sprite.Create` 的 Sprite 赋给 `Image.sprite` + `ScaleToFit`；九宫格：用 `Graphics.CopyTexture` 把子区域裁成独立 `Texture2D`，再走 **`background-image`（Texture2D）+ `-unity-slice-*`**（`Image.sprite` 的 runtime border 不生效，2022.3 的 `Background` 也没有 Sprite 构造） |
| Unity 纹理导入 | `HaoTSAtlasTexturePostprocessor` 对 `Resources/haots/atlas/` 下的 PNG 强制**关闭 Mipmap**、不做 NPOT 缩放、不压缩、Clamp；已导入过的旧图集在编译后自动补一次重导，也可用菜单 `HaoTSGame/资产/重导图集纹理（关闭 Mipmap）` |

游戏代码仍然只写 `image('res://ui/Icon_Coin.png')`，不需要知道它是不是在图集里。

> 图集与 `slices.json` 都是 `npm run assets` 的生成物，已加入 `.gitignore`；框架包里不带 `assets/atlas.json` / `assets/slices.json`（`assets/` 下只有 `fonts/` 与 `manifest.json`），需要时跑一次 `npm run assets` 生成。

## 远程资源（CDN）与 tag

在目录面板把某个目录勾成「远程资源（CDN）」即可（默认关闭）。配置写在 `manifest.json` 顶层：

```json
"remote": {
  "baseUrl": "https://cdn.example.com/haots",
  "dirs": [
    { "dir": "ui", "tags": ["ui", "common"] },
    { "dir": "audio/bgm", "tags": ["audio", "bgm"] }
  ]
}
```

| 字段 | 说明 |
| --- | --- |
| `remote.dirs[].dir` | 相对 `assets/` 的目录，**包含子目录**（与图集一致：设 `ui` 则 `ui/icons/` 也算远程） |
| `remote.dirs[].tags` | 该目录（含子目录）的标签，可多个；子目录会**继承**父目录的 tag（预加载取并集） |
| `remote.baseUrl` | CDN 基址；留空 = 同源 `remote/`。微信端可被 `weixin/config.json` 的 `remoteBase` 覆盖 |
| 根目录 | **不能**整体设远程（会拦下），CDN 基址在根目录面板填 |

**导出规则**

```bash
npm run edit:assets   # 选中目录 → 勾「该目录走远程（CDN）」→ 填 tags → 保存
npm run assets        # 写 public/remote/ + public/assets/remote.json
```

- 远程文件带内容 hash：`ui/Btn_Blue.png` → `public/remote/ui/Btn_Blue_3f2a1b9c.png`（下划线分隔，内容变则名字变，天然绕开缓存）；
- **图集继承**：目录既打图集又远程时，合并出的图集页也进 `remote/atlas/`（本地 `public/assets/atlas/` 只留非远程页）；
  若图集组目录是本地、组内却有远程资产，`npm run assets` 会给一条警告（页的归属由 `atlas.groups[].dir` 决定）；
- 清单 `public/assets/remote.json` 记录 `res://` → 相对 URL、`kind`（image/audio/model/text/atlas）、`tags`，随本地资源一起分发；
- **Hao2D 同样生效**：`assets/hao2d/` 设远程时，`*_ske.json` / `*_atlas.json` / 图集页 PNG 逐文件走 CDN
  （`res://hao2d/<项目>/<骨架>` 的用法不变），Unity 端仍保留本地副本；目录面板的「远程文件」计数已含这些未登记文件；
- Unity 端暂不接入：远程目录的资产在 Unity 侧仍按本地导出（行为不变）。

**运行时**

| 端 | 行为 |
| --- | --- |
| Web / 微信 | 启动读一次 `remote.json`；`res://` 命中的自动拼 CDN 地址，未命中走本地包，游戏代码不用改 |
| 预加载 | `engine.assets.preloadByTags(['ui', 'common'])` / `preloadByTag('audio')`：按 tag 并集预热，失败不抛错，并发默认 4 |
| 微信产物 | `weixin/remote/`（整目录上传 CDN，不进 `game.json` 分包、不计包体）；基址可用 `--remote-base` 或 `config.json` 的 `remoteBase` |

## 内存常驻（不卸载 / `persistent`）

默认情况下，切场景调用 `engine.assets.unloadUnused()` 会释放引用计数为 0 的纹理、音频、模型与 UGUI 静态图集页。
对于需要常驻内存的通用资源（如通用 UI 按钮、常驻 BGM、公共图标图集），可在编辑器中按**目录**或**单文件**勾选「不卸载（内存常驻）」：

```jsonc
{
  "persistent": {
    "dirs": ["ui/common", "audio/common"]
  },
  "assets": [
    { "path": "res://audio/bgm_main.mp3", "source": "audio/bgm_main.mp3", "persistent": true }
  ]
}
```

| 字段 | 说明 |
| --- | --- |
| `persistent.dirs` | 相对 `assets/` 的目录数组（默认空），**对子目录递归生效** |
| `assets[].persistent` | 单文件是否常驻，默认 `false`（未勾选时不写入字段） |

**图集继承与导出规则**

- **图集自动继承**：当某个打包图集的目录（`atlas.groups[].dir`）或其父目录勾选了「不卸载」，`npm run assets` 会自动把生成的图集元数据标为 `persistent: true`，并将所有图集页 `res://atlas/<name>.png` 加入常驻集合；
- **Web / 微信 / Native 产物**：`npm run assets` 把合并后的常驻路径列表写入 `public/assets/remote.json` 的 `persistent` 字段（无需配置 CDN 也会输出）；
- **Unity 产物**：写入 `Resources/haots/persistent.json.bytes`，Unity 运行时自动读取；
- **运行时配合**：场景内加载的资产用 `scope.trackAsset(handle)` 托管，切场景时先 `scope.dispose()` 归零引用计数，再调用 `await engine.assets.unloadUnused()` 卸载非 `persistent` 资源。

## UGUI 界面配置预览与可视化编辑（`.ugui.json`）

在资源树中选中 `.ugui.json`（或内容含 `"format": "haots-ugui"` 的 `.json` 文件，列表自动带 `UI` 角标）时，界面切换为三栏工作区：

- **左侧**：项目资源树（仍可随时切换查看其它图片 / 音频 / 目录配置）
- **中间**：节点层级树 + 按 `RectTransform` 规则实时渲染的 UI 预览画布（支持切换设计分辨率、缩放比例、辅助线框、添加预设节点、画布内点击选中、拖拽移动位置、拖右下角调整尺寸）
- **最右侧**：属性检查器（实时编辑节点名称、`key` 绑定键、激活状态、8 种锚点预设、`RectTransform` 及 `Image`/`Text`/`Button`/`CanvasGroup`/`Slider`/`Toggle`/`InputField`/`LayoutGroup`/`Shadow`/`Outline` 等组件属性；并可切到「资源说明」和「JSON」页签）
- 保存接口：`PUT /api/ugui/<source>`（校验路径在 `assets/` 内且含 `format: "haots-ugui"`，自动备份旧版到 `.cache/asset-editor/`，原子写回文件）

## 功能

- 左侧按 `assets/` 的**实际目录层级**显示树：目录可点击折叠/展开、带文件计数；搜索时自动展开命中文件所在的所有父目录
- 未登记文件显示在它**所属的目录**里并标「登记」，点一下自动按约定生成 `path` / `unity`；清单里登记了但源文件不存在的条目标「缺文件」
- 列表角标：「UI」（UGUI 界面配置）、「无描述」「9」（已设九宫格）、「A」（会进图集）、「单」（不参与图集）、「驻」（内存常驻/不卸载）、「登记」
- 右侧：图片预览（九宫格四条线可拖、也可直接填数字）、音频播放、单文件「不卸载」开关、三个契约字段只读展示
- 点目录名选中目录后，右侧可开启/关闭图集、改图集名、配置远程（CDN）与「不卸载（内存常驻）」开关，并看到入集与排除数量
- `Ctrl+S` 保存；保存前校验 `version` / `path` / `source` 唯一性与合法性；旧版本自动备份到 `.cache/asset-editor/`（最多保留 10 份）
- 「复制 AI 摘要」/「下载摘要」：生成 `res://` 路径 + 用途 + 标签 + 九宫格的 Markdown，方便直接贴给 AI；**摘要不落盘**

## 安全边界

| 项 | 约束 |
| --- | --- |
| 监听 | 只绑 `127.0.0.1` |
| 可写文件 | `assets/manifest.json` 与 `assets/` 内合法的 UGUI 配置 `.json`（`format: "haots-ugui"`），均采用同目录临时文件 + `rename` 原子替换 |
| 备份 | `.cache/asset-editor/`（已在 `.gitignore` 中） |
| 预览 | 只读 `assets/` 内文件，`resolve` 后必须仍在目录内，且禁止通过预览读 manifest |
| 请求 | JSON body 限 2MB，只接受 `application/json` |
| 校验 | 契约字段不合法直接拒绝保存并说明原因；未知字段原样保留，不会被清洗掉 |

## 卸载

```bash
rm -rf tools/asset-editor
```

再从根 `package.json` 删掉 `edit:assets` 那一行、从 `tools/pack-framework.mjs` 的 `packedPackageJson()` 脚本白名单里删掉 `'edit:assets'`（否则框架包会带一个指向不存在文件的脚本）。`manifest.json` 里已有的 `notes` 可以原样留着：描述字段不被运行时使用，`nineSlice` 仍会由 `npm run assets` 继续导出到切片表。
