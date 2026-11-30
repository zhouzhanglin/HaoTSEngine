# weixin/ —— 微信小游戏工程（第三端）

这个目录是**运行目标**：游戏代码在 `games/<名字>/`，`npm run build:weixin -- <名字>`
把代码与资源生成到这里，然后用微信开发者工具「导入项目」打开本目录即可预览 / 上传。

```
游戏代码 (games/<名字>/src/game.ts)        ← 只依赖 @haots/core，三端共用
        │
        ├── src/web/main.ts      →  @haots/backend-three   （浏览器）
        ├── src/unity/main.ts    →  @haots/backend-unity   （Unity / Puerts）
        └── src/weixin/main.ts   →  @haots/backend-weixin  （微信小游戏）
```

## 目录结构

| 路径 | 是否入库 | 说明 |
| --- | --- | --- |
| `game.js` | 否（生成物） | 主包：游戏 + three 渲染件，**不含 Rapier / Hao2D / GLTFLoader**；顶部有构建注入的运行配置。`--split` 时这里只剩引导脚本，代码在 `bundle/main.js` |
| `libs/` | 否（生成物，分包） | 按需模块：`hao2d.js`（2D 骨骼运行库）+ `gltf.js`（GLTFLoader），**用到才下载** |
| `config.json` | **是（手改）** | 运行配置：`retina`（默认 false）、引擎默认项、启动 loading。改完重新构建生效 |
| `loading.png` | 是（自带占位，可整张替换） | 启动 loading 底图（**必须在主包内**，不要放 `assets/` 分包） |
| `game.json` | 是（构建时重写） | 竖屏、分包声明、`iOSHighPerformance`（只放官方字段） |
| `project.config.json` | 是（构建时重写） | `compileType: game`、appid、基础库版本 |
| `physics/rapier.js` | 否（生成物） | 物理分包：Rapier + 内嵌 wasm（约 2MB），**用到物理才下载** |
| `physics/game.js` | 否（生成物） | 分包占位入口（微信要求分包根目录必须有 `game.js`） |
| `assets/**` | 否（生成物） | 资源分包：`games/<名字>/public/assets` 的镜像（`res://` 路径不变） |
| `assets/game.js` | 否（生成物） | 同上，资源分包的占位入口 |
| `assets/remote.json` | 否（生成物） | 远程资源清单（`res://` → CDN 相对 URL + tags），随分包分发 |
| `remote/**` | 否（生成物，**不进代码包**） | 远程资源（文件名带内容 hash）：整体上传 CDN，不出现在 `game.json` 分包里 |

## 构建

```bash
npm install
npm run assets                        # 生成各游戏的 public/assets（res:// 的唯一真源）
npm run build:weixin -- air-strike    # 生成 weixin/ 下的产物
npm run verify:weixin                 # 不需要开发者工具的冒烟（Mock wx）
```

| 参数 | 作用 |
| --- | --- |
| `--cdn <地址>` | **整体**走 CDN：资源不复制进包，`__HAOTS_WEIXIN__.assetBase` 指向该地址（需要在小游戏后台配置资源域名） |
| `--remote-base <地址>` | **部分**走 CDN：只把 manifest 里 `remote.dirs` 标记的目录复制到 `weixin/remote/`；该地址会**写进 `weixin/config.json` 的 `remoteBase`**（不注入 `game.js`） |
| `--no-physics` | 不生成物理分包；游戏里 `physics: 'off'` 或干脆不用物理 |
| `--no-assets` | 不复制资源（自己另外部署） |
| `--with-fonts` | 复制 `assets/fonts/`（默认剔除：微信端 UI 用系统字体） |
| `--no-minify` | 不压缩（排查混淆问题） |
| `--split` | `game.js` 退化成 200 字节引导脚本，代码移到 `bundle/main.js`（主包总量不变） |
| `--no-libs` | 不生成 `libs` 分包，Hao2D / GLTFLoader 回到主包（只用于排查） |
| `--appid <id>` / `--lib <版本>` | 临时覆盖 `project.config.json` 里的 appid / 基础库版本（不传则沿用已有值，不会重置） |
| `--out <目录>` | 输出到别的目录（默认 `weixin/`） |

构建会做包体校验：**主包 > 4MB** 或 **主包 + 分包 > 30MB** 直接报错，并提示改用 `--cdn`。

## 运行配置（`config.json` → 注入 `game.js` 顶部）

`config.json` 是唯一真源。构建时整份注入成 `game.js` 的第一行，**运行时还会再读一次这个文件**：

- 可调项（`retina` / `pixelRatio` / `antialias` / `shadows` / `fontWeight` / `loading` / `holdLoading` / `holdLoadingTimeoutMs`）
  **改完只需在开发者工具里重新编译，不用再跑 `build:weixin`**；
- **入口不要显式传 `antialias` / `shadows`**：引擎里取值是 `options ?? config`，
  入口传参优先级更高，会直接覆盖 `config.json`（这是「改了 config.json 没反应」最常见的原因）；
- 结构性项（`assetBase` 与各分包名）**必须由构建决定** —— 它们要和产物目录一致，
  改它们请走 `--cdn` / `--no-physics` 等构建参数。

启动时会打印一行生效值，调参时先看它：

```text
[HaoTSGame] 运行配置：retina=on，pixelRatio=2，fontWeight=auto，assets=assets，loading=on
```

```js
globalThis.__HAOTS_WEIXIN__ = {"retina":false,"antialias":false,"shadows":false,
  "loading":{"title":"加载中"},"assetBase":"assets","assetSubpackage":"assets",...};
```

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `retina` | `false` | **分辨率档位**：`true` = 按设备 dpr（上限 3x，最清晰）；`false` = **2x 标准档**（3x 屏上略软，只付 3x 的 44% 填充率）。注意 false **不是 1x** |
| `pixelRatio` | 无 | 固定渲染倍数（1~3），优先级最高。想要 1x（极低端兜底）写 `1`；想 3x 屏也固定 2x 写 `2` |
| `appid` | `""` | 小游戏 appid（`wx` 开头）。**构建/工程配置，不注入游戏包**；留空则沿用上次 `project.config.json`，最后才回退 `touristappid` |
| `renderTextureCompat` | false | RenderTexture 兼容模式。`false` = **自动探测**（启动时用 4×4 探针 RT 试带深度附件的 FBO，报错才在本机降级）；`true` = 强制去掉深度附件（个别机型探测不准时兜底，代价是预览模型失去深度排序） |
| `fontWeight` | `"auto"` | 粗体策略：`auto` 运行时探测画布是否真支持 `bold`；`native` 直接用原生加粗；`synthetic` 强制合成粗体 |
| `antialias` | false | 引擎选项未传时的默认值 |
| `shadows` | false | 同上 |
| `loading` | `{ "image": "loading.png", "minDurationMs": 800, "fadeMs": 300 }` | 启动 loading 屏（底图 + 进度条，**无文字**）；`false` 关闭。可配 `image` / `imageFit`(`cover`/`contain`) / `background` / `barColor` / `trackColor` / `barWidthRatio` / `barHeight` / `barOffset` / `minDurationMs` / `fadeMs` |
| `holdLoading` | false | true = boot 完成后不自动关 loading，由游戏调 `engine.finishLoading()`；`bootGame()` 用它覆盖首场景资源预热 |
| `holdLoadingTimeoutMs` | 30000 | `holdLoading` 兜底超时（毫秒），超时仍未 `finishLoading()` 就自动关闭，避免 loading 永久盖住画面 |
| `assetBase` | `assets` | 写成 `https://…` 等价于 `--cdn`（不复制资源进包） |
| `remoteBase` | `""` | **远程资源（部分 CDN）基址**，覆盖 `assets/manifest.json` 的 `remote.baseUrl`。**只从 `config.json` 读，不写进 `game.js`**（避免域名进代码包、也避免改了不生效）；`installWeixinPlatform()` 时就应用，游戏在 `boot()` 之前用资源也拿得到 |

> `retina` 刻意不写进 `game.json`：那个文件由微信校验，只放官方字段；自定义参数走
> `config.json` → `game.js`，同一个开关既能被引擎读到，也能被抓包时一眼看到。

## 启动 loading（底图 + 进度条）

引擎创建后立刻显示（GL 已就绪，不依赖系统弹层）。**没有文字**，只有：

- 一张**底图**：`loading.png` 放 `weixin/` 根目录，`config.json` 写 `"loading": { "image": "loading.png" }`；
  必须放**主包**（loading 显示时 `assets` 分包还没下载完），默认 `cover` 铺满（可改 `contain`）；
  图不存在时只显示 `background` 纯色 + 进度条，不会报错卡住。
- 一个**进度条**：资产分包下载前走「不确定态」滑块动画（避免卡在 0% 的错觉），
  拿到进度后变成确定态填充。

```text
Native 主包下载 → 发生在 main.ts 之前，TS 无法测量（这一段只有不确定态滑块）
main.ts 执行    → createWeixinEngine() 显示底图 + 滑块动画
boot()          → 资产分包 / manifest / 引擎进度 0→60%
bootGame()      → firstSceneTags 预热 60→100%
waitForFirstFrame() → 贴图 / 模型 / UGUI 图片就绪并画过两帧
finishLoading() → 等满「最短显示时长」(minDurationMs，默认 800ms)
                 → 淡出 (fadeMs，默认 300ms) → 释放 GL 资源
```

三个要点：

- **盖在游戏之上**：loading 是叠加层 —— 主循环先渲游戏，再 `clearDepth` + `autoClear=false` 把 loading 叠上去，
  所以淡出过程中游戏画面在下面正常跑（不会「黑一下再亮」）；
- **不会一闪而过**：引擎初始化常常只要几十毫秒，最短显示时长保证它至少完整显示 800ms，再从 1 → 0 透明度淡出。
  嫌慢就调小 `minDurationMs`；`fadeMs: 0` 表示直接移除；
- **这是启动 loading，不是游戏内切场景 loading**：它只覆盖到第一个界面可用。后续登录 → 大厅 → 关卡请自己做游戏内 loading。

首场景远程资源用 `bootGame()` 预热，loading 会一直留到资源就绪：

```ts
import { bootGame } from '@haots/core';
import { createWeixinEngine } from '@haots/backend-weixin';
import { createGame, FIRST_SCENE_TAGS } from '../game';

const engine = createWeixinEngine({ holdLoading: true });
createGame(engine);
void bootGame(engine, {
  firstSceneTags: FIRST_SCENE_TAGS, // remote.dirs[].tags
  onProgress: ({ value }) => engine.setLoadingProgress(value),
}).then(() => engine.finishLoading());
```

首场景资源多时把 `config.json` 的 `holdLoadingTimeoutMs` 调大；入口忘了 `finishLoading()` 时它会兜底关闭。

也可以 `createWeixinEngine({ loading: false })` 完全关掉，或传对象只改样式（`barColor` / `barWidthRatio` / `barOffset` …）。

## 性能红线：不要在热路径调原生桥

`wx.getWindowInfo()` / `wx.getSystemInfoSync()` 这类同步原生调用单次约 **40µs**。UI 的
`screenScale()` 回调在每个节点的 rect 更新里都会调用一次 —— 早期实现每次都走桥，
1200 节点的页面滚动一帧就是 200+ 次原生调用（实测 `core 同步` 11ms、`apply` 10ms）。
现在 `weixinWindowSize()` 与 `platform.devicePixelRatio()` 都是**首次读取 + `onWindowResize` 失效**的缓存。

同类需要注意的还有：时间源（`performance.now()`）、存储读写、`wx.createImage` —— 任何「每帧 × 每节点」的调用都不能走桥。

## 包体构成（谁占地方）

构建输出会按上传口径打印主包 / 总包。典型构成（air-strike）：

| 包 | 体积 | 内容 | 何时下载 |
| --- | --- | --- | --- |
| 主包 | ~0.9 MB | `three`（~720KB）+ core + 渲染件 + **游戏代码（~30KB）** + 底图 | 启动 |
| `libs/` | ~0.13 MB | Hao2D 运行库（84KB）+ GLTFLoader（43KB） | 第一次用 2D 骨骼 / 模型 |
| `physics/` | ~2 MB | Rapier + wasm | `engine.physics.init()` |
| `assets/` | 视资源 | `public/assets` 镜像（不含字体） | 启动时预下载 |

所以 `game.js` 大是因为**引擎（three）在里面**，不是游戏代码。
`libs` 里的两个模块通过 `platform.loadModule()` 按需 `require`，
产物从全局 `THREE` 取引擎实例，不会出现第二份 three。

`--split` 只是把入口挪成引导脚本（`game.js` 200 字节 + `bundle/main.js`），
主包总量不变；想真正拆成「引擎包 / 业务包」需要共享同一份 `@haots/core` 实例（模块注册表），
拆错会出现两份 core，`instanceof` 判定失效，所以暂不做。

## 资源策略

1. 默认全部走 `assets` 分包：`res://` 路径与 Web / Unity 完全一致，游戏代码不用改；
2. **超限就切换 CDN**（下一节）—— 构建会直接报错并提示；
3. **部分目录走 CDN**：在 `npm run edit:assets` 里把目录勾成「远程」，产物进 `weixin/remote/`
   （文件名带内容 hash，不进分包），本地资源仍在 `assets` 分包；基址写 `config.json` 的 `remoteBase`；
4. **字体不打包**：项目里的 `NotoSansSC-*.otf` 合计约 16MB，微信端 UI 统一用系统字体
   （`backend-weixin/src/platform.ts` 的 `fontFamily = sans-serif`）。要在 canvas 里画项目字体，
   需要自己 `wx.loadFont()` 并把它接进平台字体族。

## CDN（资源超出微信包体时）

开关二选一（等价，`--cdn` 优先）：

```bash
npm run build:weixin -- air-strike --cdn https://cdn.example.com/air-strike
```

```json
// weixin/config.json
{ "assetBase": "https://cdn.example.com/air-strike" }
```

构建行为：**不再复制 `public/assets`**、`game.json` 里去掉 `assets` 分包、
`__HAOTS_WEIXIN__.assetBase` 指向该地址（`assetSubpackage: null`，启动时不下载资源分包）。
`res://a/b.png` 的原样拼成 `https://cdn.example.com/air-strike/a/b.png` —— **CDN 目录结构必须镜像
`games/<游戏>/public/assets/`**（`npm run assets` 的产物直接传上去即可，`fonts/` 不用传）。

运行时各类型资源的加载方式：

| 资源 | 通道 | 后台需要配置的域名 |
| --- | --- | --- |
| 图片（png/jpg，含图集页） | `wx.createImage().src = https://…` | 一般无需白名单（真机再确认一次） |
| 二进制（glb / hnk / 骨骼数据） | `wx.downloadFile` → 临时文件 → `readFile` | **downloadFile 合法域名** |
| 文本 / JSON（atlas.json、slices.json、`*_ske.json`） | `wx.request` | **request 合法域名** |

同一 URL 的资源会做**进程内缓存 + 并发去重**（同一张图被多个实体使用时只下载一次；
失败不缓存，可重试）。缓存只在本次会话有效，不落盘，避免版本不一致。

其他注意点：

- 必须 HTTPS，且小游戏后台「开发设置 → 服务器域名」里配好上面两类域名（否则真机报 `url not in domain list`）；
- 两种远程模式：

| 模式 | 开关 | 覆盖范围 | 产物 |
| --- | --- | --- | --- |
| 整体 CDN | `--cdn <url>` 或 `config.assetBase` | 全部资源 | 不复制 `assets`，`assetBase` 指向 CDN |
| 部分 CDN（推荐） | `config.remoteBase`（或构建时 `--remote-base`，等价于写进 config） | 只有 manifest 里 `remote.dirs` 标记的目录 | `weixin/assets` 分包 + `weixin/remote/`（待上传） |

  部分 CDN 模式下 `res://` 路径不变：运行时先查 `assets/remote.json`，命中就拼 CDN 地址，
  没命中走分包；`remote/` 里的文件名带内容 hash（`ui/Btn_3f2a1b9c.png`），上传即可，不用怕缓存；
- CDN 模式没有离线兜底：弱网首屏会等网络，建议 `loading.minDurationMs` 之外的超时提示自己补；
- 体积守卫：主包 > 4MB 或总包 > 30MB 时构建直接失败并提示改用 `--cdn`。

## 物理（默认懒加载）

微信端**保留 Rapier**，但主包不带它：

```ts
await engine.boot();            // 不加载物理
await engine.physics.init();    // 真正要用物理时：下载 physics 分包 + 实例化 wasm
const body = engine.physics.createBody(entity, { type: 'box', halfExtents: { x: 1, y: 1, z: 1 } });
```

- 全程不调用 `init()`、也不创建刚体 → 这 2MB 永远不下载（`step()` 是 no-op）；
- 未 `init()` 就 `createBody()` 会抛错并提示先 `await engine.physics.init()`；
- 重复 `init()` 只加载一次；下载失败会清掉状态，允许重试；
- wasm 通过 `WXWebAssembly` 实例化（iOS 的 JavaScriptCore 没有标准 `WebAssembly`），
  垫片在 `backend-weixin/src/wasm.ts`。

## 与另外两端的差异

| 项 | 微信小游戏 | 说明 |
| --- | --- | --- |
| 渲染 | WebGL2（three r163+ 只支持 WebGL2） | iOS 需要高性能模式；`game.json` 已写 `iOSHighPerformance: true`，若仍拿不到上下文请按官方文档开「高性能+」（`iOSHighPerformance+`） |
| 分辨率 | `retina` 三档 | `true` = 设备 dpr（≤3x）；`false`（默认）= 2x 标准档；`"pixelRatio": 1` 才是 1x。改完重新编译即可（运行时读 `config.json`） |
| 启动 | 独立 GL loading 屏 | 底图 + 进度条（无文字，不依赖字体），进度取资产分包的真实下载量 |
| 声明式 UI | **不支持** | `engine.ui` 用空渲染器，调用只打印一次提示；UI 一律用 `engine.ugui` |
| 字体 | 系统字体 | 不加载项目 OTF；**粗体**默认 `auto`：微信 iOS 的原生 canvas 常忽略 `font-weight`（加粗和常规一样），探测不到差异时 UGUI 会自动合成粗体（同一段再画一次、右移 6% 字号）。要钉死用 `config.json` 的 `fontWeight` |
| 输入 | 触摸 / 软键盘 | `input.pointer`、`input.viewport` 仍是**设计稿像素**（1080×1920 + Expand），与 Web / Unity 同口径 |
| 浏览器全局 | 平台补齐 `Image` / `Blob` / `URL.createObjectURL` | Hao2D 的 three 运行库靠 `typeof Image` 判断能否解码图集页，缺了会退化成「只有灰剪影、没有贴图」。见 `backend-weixin/src/web-globals.ts` |
| Hao2D 图集页 | 传**真字节** + 登记资产 URL | 运行库只收 PNG 字节、内部走 `Blob` + `createObjectURL`。宿主自带这两个全局时（开发者工具）走原生 blob；没有时（真机）垫片直接返回代码包路径。启动后打印一次 `[HaoTSGame] 图集页加载方式：…` |
| 资产分包时序 | `installWeixinPlatform()` 就开始下载 | 所有包内 IO（文本/二进制/图片）都先 `await ensureAssetSubpackage()`，所以游戏在 `boot()` 之前建 Hao2D 视图也不会读空 |
| 音频 | `InnerAudioContext` | 并发上下文有上限（约 10），循环音效注意复用 |
| 存储 | `wx.getStorageSync` | `engine.storage.kind === 'weixin'`，单个 key 1MB / 总量 10MB |
| 声明式资产基址 | `__HAOTS_WEIXIN__.assetBase` | 构建脚本注入 `game.js` 顶部 |

## 支持矩阵（审计结果）

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 渲染 / three | ✅ | WebGL2；分辨率三档；文本按帧缓冲 1:1 光栅 |
| UGUI（图集/九宫格/富文本/输入框/合批） | ✅ | 与 Web / Unity 同一份实现 |
| 声明式 UI（`engine.ui`） | ⚠️ 不支持 | `NullUIRenderer`，调用只打印一次提示 |
| 触摸 / 软键盘 | ✅ | 多点触摸；软键盘支持多行与 `characterLimit`；坐标为设计稿像素 |
| 音频 | ✅ | `InnerAudioContext`；来电中断（`onAudioInterruptionBegin`）未处理 |
| 存储 | ✅ | `wx.*StorageSync`，命名空间隔离，失败退内存 |
| 资源分包 / CDN | ✅ | `assets` 分包默认；`--cdn` 切 CDN；同 URL 内存缓存 + 并发去重 |
| 字体 | ✅（系统字体） | 不打包 OTF；`bold` 不支持时自动合成 |
| 物理（Rapier） | ✅ 懒加载 | `physics` 分包 + `WXWebAssembly`；未 `init()` 时 `step` 是 no-op |
| 3D 模型（GLTF） | ✅ 按需 | `libs/gltf.js`，首次用到才下载 |
| Hao2D 骨骼 | ✅ 按需 | `libs/hao2d.js` + 代码包路径加载图集页 |
| 启动 loading | ✅ | 底图 + 进度条，最短 800ms，300ms 淡出，叠加在游戏上 |
| 生命周期 | ✅ | `onShow/onHide` 暂停恢复；`dispose` 释放纹理 / 监听 |
| 构建 | ✅ | 主包 / 总包体积校验，`game.json`、`project.config.json` 生成 |
| 冒烟测试 | ✅ | `npm run verify:weixin`（Mock `wx`，不依赖开发者工具） |
| 分享 / 广告 / 支付 / 开放数据域 | ⚠️ 未封装 | 游戏可在 `src/weixin/main.ts` 里直接调 `wx` API |

已知限制（除 WebGL2 外）：

- `engine.ui` 在小游戏里不渲染，UI 一律用 `engine.ugui`；
- 字体是系统字体，加粗在 iOS 上靠合成，字形与 Unity 端不完全一致；
- 首次用物理 / Hao2D / 模型各有一次分包下载（2MB / 0.13MB），弱网会有一次停顿；
- CDN 模式要在小游戏后台配 `downloadFile` / `request` 合法域名；
- 软键盘只有「整串值」，不做选区与光标拖拽，删除靠长度差补 `Backspace`；
- `"pixelRatio": 1` 在 3x 屏上必然糊（1x 只做极低端兜底）。

## 真机验证清单

代码层面已经兜住的部分（构建 + 冒烟可验证）：主包不含 Rapier、分包体积、触摸坐标换算、
软键盘增量、存储命名空间、`WXWebAssembly` 垫片形状。

**必须在真机上确认**的三件事（这三条决定能不能上线）：

1. **WebGL2**：iOS 普通模式 / 高性能 / 高性能+ 各进一次，是否都能出画面；
   拿不到上下文时控制台会打印明确提示（不是白屏）。
2. **WXWebAssembly + Rapier**：用一个用到物理的游戏跑一次 `await engine.physics.init()`，
   确认 `physics/rapier.js` 下载成功、`createBody` 不报错；若 `WXWebAssembly.Module` 不接受二进制，
   需要按官方文档改成「wasm 文件路径 + `WXWebAssembly.instantiate(path)`」的路线
   （这时要换用非 compat 的 `@dimforge/rapier3d`，只影响 `packages/backend-weixin/src/wasm.ts`）。
3. **文件白名单**：`.glb` / `.hdr` / `.exr` 若不在上传白名单内，这些资源必须走 `--cdn`；
4. **Hao2D 贴图**：用带 2D 骨骼的游戏看一眼图集页是否正常（不是灰剪影）——
   这条走的是「字节 → 临时文件 → `wx.createImage` → `THREE.Texture`」，与 UGUI 的贴图路径不同。

## 排错

| 现象 | 原因 / 处理 |
| --- | --- |
| `game.json: 未找到 ["subpackages"][0]["root"] 对应的 /physics/game.js 文件` | 分包少了入口文件。重新跑 `npm run build:weixin`（会为每个分包写 `game.js` 占位）；手改过 game.json 时注意 root 必须与实际目录一致 |
| 启动即报「拿不到 WebGL2 上下文」 | 微信版本 < 8.0.45 / iOS < 15.5，或没开高性能模式 |
| 白屏但无报错 | 先看 `game.json` 的 `subpackages` 是否与实际产出目录一致（重新跑一次构建即可） |
| 资源 404 / 读不到 | 资源没跑 `npm run assets`，或用了 `--cdn` 但地址不对（看 `__HAOTS_WEIXIN__.assetBase`） |
| Hao2D 动画只有灰色剪影 / 没有贴图 | 先看控制台：`[HaoTSGame] 图集页加载方式：…`（应为「资产 URL」）与 `图片解码失败/超时：<路径>`。再确认 `weixin/assets/hao2d/<项目>/` 里有 `*_atlas.json` 与图集页 PNG（`npm run assets` 的产物） |
| 物理报「物理内核尚未加载」 | 忘了 `await engine.physics.init()` |
| 物理分包加载失败 | `--no-physics` 构建过，或 `game.json` 里没有 `physics` 分包 |
| 点击位置偏移 | 检查有没有绕开 `input.pointer` 自己读屏幕坐标（框架坐标是设计稿像素） |
| 每次构建后 appid 变了 | 已修：`appid` 现在取 `--appid` > `config.json` 的 `appid` > 上次 `project.config.json` > `touristappid`，构建只覆盖构建管理项（`compileType` / `projectname` / `libVersion`），其它字段原样保留。构建日志会打印 `appid=…（来源：…）` |
| 改了 `config.json` 没效果 | 先看启动日志的 `运行配置：…` 一行（已含 `antialias` / `shadows`）是否是新值。没变化说明跑的是旧包：开发者工具「清缓存 → 全部清除」后重新编译；再看游戏入口 `createWeixinEngine()` 有没有显式传 `antialias` / `shadows`（入口参数会覆盖 config.json）；改的是结构性项（`assetBase`/分包名）则必须重新 `build:weixin` |
| 加粗和常规看不出区别 | 微信 iOS 的 canvas 会忽略 `font-weight`。默认 `fontWeight: "auto"` 会探测并自动合成；个别机型探测不准时改成 `"synthetic"`（强制合成）或 `"native"`（相信原生） |
| 画面 / 文字发糊 | 先看启动日志 `@Nx` 与 `缓冲`：`@1x` 说明显式设了 `"pixelRatio": 1`（这是真 1x，3 倍屏上必然糊）；默认/`retina: false` 是 2x，`retina: true` 是设备 dpr。文本光栅化已按**渲染缓冲倍数** 1:1 生成，不会再有额外下采样 |
| 画面 / 文字发糊（其他） | 1）看启动日志 `@Nx（retina on/off，设备 dpr …，缓冲 W×H）`：`@1x` 说明没开 retina 或没重新构建；2）设备 dpr 3 但缓冲只有逻辑尺寸的 2 倍 → 被放大 1.5 倍，改 `"pixelRatio": 3`；3）出现 `渲染缓冲与请求不一致` 警告说明平台固定了主画布尺寸，只能用平台接受的值；4）开发者工具的预览面板会缩放显示，最终以真机为准 |
