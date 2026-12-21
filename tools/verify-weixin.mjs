/**
 * 微信小游戏后端的冒烟测试（不需要微信开发者工具，也不需要 WebGL）。
 *
 * 做法：把一段断言代码连同 `@haots/backend-weixin` 一起用 esbuild 打成 ESM，
 * 在 Node 里用一个 Mock `wx` 跑一遍。覆盖的都是「真机上最容易翻车、且与渲染无关」的部分：
 *
 * - 平台接缝：上屏画布只创建一次、离屏画布、包内文件读文本/二进制、像素比、系统字体；
 * - 存储：读写 / 缺失返回 null / clear 只清本命名空间；
 * - 输入：触摸坐标换算成设计稿像素、软键盘累计值 → 增量文本 / 退格；
 * - 音频：`InnerAudioContext` 播放与销毁；
 * - WXWebAssembly 垫片：二进制 instancing 返回 `{ instance, module }`；
 * - 物理懒加载：未 init 时 step 是 no-op、createBody 报可操作的错误、init 只加载一次。
 *
 * 用法：node tools/verify-weixin.mjs
 */
import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = path.join(root, '.cache/weixin-smoke');
await mkdir(cacheDir, { recursive: true });

const ENTRY = `
import assert from 'node:assert/strict';
import {
  installWeixinPlatform,
  getScreenCanvas,
  ensureAssetSubpackage,
  onAssetProgress,
  clearAssetCache,
} from '@haots/backend-weixin/platform';
import { setWeixinRuntimeConfig, getWeixinRuntimeConfig, resolveWeixinPixelRatio } from '@haots/backend-weixin';
import { getThreePlatform, registerBinaryUrl } from '@haots/backend-three/platform';
import {
  loadRemoteManifest,
  preloadRemoteTags,
  remoteBase,
  resolveAssetUrl,
  setRemoteBaseOverride,
  setRemoteManifest,
} from '@haots/backend-three/remote';
import { WeixinStorage } from '@haots/backend-weixin';
import { WeixinInput } from '@haots/backend-weixin';
import { WeixinAudio } from '@haots/backend-weixin';
import { DeferredRapierPhysics } from '@haots/backend-weixin';
import { installWXWebAssemblyShim } from '@haots/backend-weixin';

const harness = globalThis.__WX_TEST__;

async function main() {
  // ---- 平台接缝 ----
  // 真实构建会在 game.js 顶部注入 __HAOTS_WEIXIN__，这里模拟一份
  setWeixinRuntimeConfig({ assetBase: 'assets', assetSubpackage: 'assets' });
  installWeixinPlatform();
  const g = globalThis;
  assert.equal(g.__HAOTS_ASSET_BASE__, 'assets', '默认资产基址应是包内 assets');

  // 资产分包必须在安装时就开下载：游戏可能在 boot() 之前读包内文件（Hao2D 图集页）
  const progressSeen = [];
  const stopProgress = onAssetProgress((value) => progressSeen.push(value));
  await ensureAssetSubpackage();
  stopProgress();
  assert.ok(harness.subpackages.includes('assets'), 'install 时应立即开始下载资产分包');
  assert.ok(progressSeen.includes(0.5), 'loading 应收到下载中间进度');
  assert.equal(progressSeen.at(-1), 1, 'loading 最终进度应为 1');

  // ---- CDN：downloadFile + 进程内缓存 ----
  const remoteBuffer = await getThreePlatform().loadArrayBuffer('https://cdn.example.com/x.bin');
  assert.deepEqual([...new Uint8Array(remoteBuffer)], [9, 8, 7], 'CDN 资源应能下载并读到字节');
  await getThreePlatform().loadArrayBuffer('https://cdn.example.com/x.bin');
  assert.equal(harness.downloadCalls(), 1, '同一 URL 只应下载一次（并发/重复请求走缓存）');
  clearAssetCache();

  // ---- 远程资源（CDN）：清单解析 + 按 tag 预加载 ----
  harness.files.set(
    'assets/remote.json',
    JSON.stringify({
      version: 1,
      baseUrl: 'https://cdn.example.com/haots',
      entries: {
        'res://ui/x.png': { url: 'ui/x_abcd1234.png', kind: 'image', tags: ['ui'] },
        'res://audio/b.wav': { url: 'audio/b_1234abcd.wav', kind: 'audio', tags: ['audio', 'ui'] },
      },
    }),
  );
  setRemoteBaseOverride('https://cdn2.example.com/hao');
  const remoteManifest = await loadRemoteManifest();
  assert.ok(remoteManifest?.entries['res://ui/x.png'], '应能读到 assets 分包里的 remote.json');
  assert.equal(
    resolveAssetUrl('res://ui/x.png'),
    'https://cdn2.example.com/hao/ui/x_abcd1234.png',
    'config 的 remoteBase 应覆盖清单 baseUrl',
  );
  assert.equal(
    resolveAssetUrl('res://ui/missing.png'),
    'assets/ui/missing.png',
    '未命中清单时仍走包内 assets 路径',
  );

  const downloadsBefore = harness.downloadCalls();
  const preload = await preloadRemoteTags(['ui', 'audio']);
  assert.deepEqual(preload, { total: 2, loaded: 2, failed: 0 }, '多 tag 取并集并全部预热成功');
  assert.equal(harness.downloadCalls() - downloadsBefore, 1, '音频走下载（图片走 createImage）');
  await getThreePlatform().loadArrayBuffer('https://cdn2.example.com/hao/audio/b_1234abcd.wav');
  assert.equal(harness.downloadCalls() - downloadsBefore, 1, '预加载过的资源不应重复下载');
  setRemoteBaseOverride('https://cdn.mock/haots'); // 恢复 config.json 的值
  harness.files.delete('assets/remote.json');

  // ---- 按需模块（libs 分包）----
  assert.equal(typeof getThreePlatform().loadModule, 'function', '微信端应提供按需模块加载钩子');
  assert.ok(g.THREE, 'install 时应把宿主 three 挂到全局，供 libs 共用同一实例');
  const hao2dModule = await getThreePlatform().loadModule('hao2d');
  assert.ok(hao2dModule && 'Hao2dThreeRuntime' in hao2dModule, 'loadModule(hao2d) 应返回运行库');
  assert.ok(harness.subpackages.includes('libs'), '按需加载前应先下载 libs 分包');
  const gltfModule = await getThreePlatform().loadModule('gltf');
  assert.equal(typeof gltfModule.GLTFLoader, 'function', 'loadModule(gltf) 应返回 GLTFLoader');

  // ---- config.json 运行时生效（改了不用重新 build:weixin，重新编译即可）----
  const effective = getWeixinRuntimeConfig();
  assert.equal(effective.retina, true, 'config.json 的 retina 应在运行时覆盖构建注入值');
  assert.equal(effective.pixelRatio, 2, 'config.json 的 pixelRatio 应生效');
  assert.equal(effective.fontWeight, 'synthetic', 'config.json 的 fontWeight 应生效');
  assert.equal(effective.assetSubpackage, 'assets', '结构性项（分包）仍以构建产物为准');
  assert.equal(
    effective.remoteBase,
    'https://cdn.mock/haots',
    'config.json 的 remoteBase 应被读到（不依赖 game.js 注入）',
  );
  assert.equal(
    remoteBase(),
    'https://cdn.mock/haots',
    'installWeixinPlatform() 时就应应用 remoteBase（游戏可能在 boot 前就用资源）',
  );

  // ---- 分辨率三档：retina true = dpr(≤3)，false = 2x 标准档，pixelRatio 显式优先 ----
  assert.equal(resolveWeixinPixelRatio({}, 3), 2, '默认（retina 关）是 2x 标准档，不是 1x');
  assert.equal(resolveWeixinPixelRatio({ retina: false }, 3), 2);
  assert.equal(resolveWeixinPixelRatio({ retina: true }, 3), 3, 'retina 打开时按设备 dpr（上限 3x）');
  assert.equal(resolveWeixinPixelRatio({ retina: true }, 4), 3, '3x 以上不再放大');
  assert.equal(resolveWeixinPixelRatio({ retina: true }, 2), 2, '2x 屏上不会超采样');
  assert.equal(resolveWeixinPixelRatio({ pixelRatio: 2 }, 3), 2, '可用 pixelRatio 固定档位');
  assert.equal(resolveWeixinPixelRatio({ pixelRatio: 1 }, 3), 1, '1x 只能显式指定');
  assert.equal(resolveWeixinPixelRatio({ pixelRatio: 1.5 }, 3), 1.5, '显式 pixelRatio 优先');

  const screen = getScreenCanvas();
  assert.ok(screen, '上屏画布应已创建');
  assert.equal(harness.screenCanvasCalls(), 1, 'wx.createCanvas() 只应调用一次（后续都是离屏）');
  const offscreen = getThreePlatform().createCanvas();
  assert.notEqual(offscreen, screen, '后续画布必须是离屏画布');

  assert.equal(await getThreePlatform().loadText('assets/atlas.json'), '{"atlases":[]}');
  const buffer = await getThreePlatform().loadArrayBuffer('assets/a.bin');
  assert.deepEqual([...new Uint8Array(buffer)], [1, 2, 3, 4]);
  assert.equal(await getThreePlatform().exists('assets/atlas.json'), true);
  assert.equal(await getThreePlatform().exists('assets/none.json'), false);
  assert.equal(getThreePlatform().devicePixelRatio(), 2);
  assert.equal(getThreePlatform().fontFamily, 'sans-serif', '微信端必须用系统字体');
  assert.equal(getThreePlatform().isSameOrigin('assets/ui.png'), true, '包内资源都算同源');

  const image = await getThreePlatform().loadImage('assets/ui/x.png');
  assert.equal(image.width, 4, 'loadImage 应走 wx.createImage');

  // ---- 资源偏移格式：文字、二进制、图片与音频临时文件 ----
  const vector = '48414f5245533031785634122084611b84d976bf833885429d15b4b0194bd27ad55f6b8ec5a768c92ce59683d9';
  const makeEncrypted = () => Uint8Array.from(vector.match(/../g).map(x => parseInt(x, 16))).buffer;
  g.__HAOTS_OFFSET_RESOURCES__ = true;
  installWeixinPlatform();
  setRemoteManifest(remoteManifest);
  const remoteUrl = resolveAssetUrl('res://audio/b.wav');
  const originalDownload = harness.files.get('wxfile://tmp_remote');
  harness.files.set('wxfile://tmp_remote', makeEncrypted());
  const downloadCount = harness.downloadCalls();
  assert.deepEqual(await preloadRemoteTags(['ui']), { total: 2, loaded: 2, failed: 0 });
  assert.equal(harness.tempFiles.size, 0, '预下载不生成解密文件');
  const firstBuffer = await getThreePlatform().loadArrayBuffer(remoteUrl);
  const secondBuffer = await getThreePlatform().loadArrayBuffer(remoteUrl);
  assert.notEqual(firstBuffer, secondBuffer, '远程解密缓冲区不由平台长期持有');
  assert.equal(new TextDecoder().decode(secondBuffer), 'HaoTS resource vector 0123456789!');
  assert.equal(harness.downloadCalls(), downloadCount + 2, '预下载文件应被后续读取复用');
  harness.files.set('wxfile://tmp_remote', originalDownload);
  harness.files.set('assets/test.txt', makeEncrypted());
  harness.files.set('assets/test.png', makeEncrypted());
  harness.files.set('assets/test.wav', makeEncrypted());
  assert.equal(await getThreePlatform().loadText('assets/test.txt'), 'HaoTS resource vector 0123456789!');
  const decoded = await getThreePlatform().loadArrayBuffer('assets/test.txt');
  assert.equal(new TextDecoder().decode(decoded), 'HaoTS resource vector 0123456789!');
  assert.equal(harness.tempFiles.size, 0, '普通二进制只在内存解码，不写临时文件');
  const encryptedImage = await getThreePlatform().loadImage('assets/test.png');
  assert.ok(encryptedImage.currentSrc.startsWith('/wxfs/haots-resource-'));
  assert.equal(harness.tempFiles.size, 1, '只有 wx.createImage 所需的图片写入一个临时文件');
  const [imageA, imageB] = await Promise.all([
    getThreePlatform().loadImage('assets/test.png'),
    getThreePlatform().loadImage('assets/test.png'),
  ]);
  assert.equal(imageA, imageB, '并发图片加载应合并');
  assert.notEqual(imageA, encryptedImage, '已完成的图片不由平台长期持有');
  assert.equal(imageA.currentSrc, encryptedImage.currentSrc, '图片重新加载复用解密文件');
  const encryptedAudio = new WeixinAudio('assets');
  const audioHandle = await encryptedAudio.play('res://test.wav');
  const firstAudioFile = harness.audios.at(-1).src;
  assert.ok(audioHandle > 0);
  assert.ok(firstAudioFile.startsWith('/wxfs/haots-resource-'));
  const repeatedAudioHandle = await encryptedAudio.play('res://test.wav');
  assert.ok(repeatedAudioHandle > 0);
  assert.equal(harness.audios.at(-1).src, firstAudioFile, '重复音效复用解密文件');
  assert.equal(harness.tempFiles.size, 2, '重复播放不应重复写音频文件');
  encryptedAudio.stop(audioHandle);
  encryptedAudio.stop(repeatedAudioHandle);
  clearAssetCache();
  assert.equal(harness.tempFiles.size, 0, '清理资源缓存时删除本次会话的解密文件');
  g.__HAOTS_OFFSET_RESOURCES__ = false;
  installWeixinPlatform();

  // ---- 浏览器全局（Hao2D 运行库依赖）----
  assert.equal(typeof g.Image, 'function', 'Hao2D 用 typeof Image 判断能否解码图集页');
  assert.equal(typeof g.Blob, 'function');
  const blob = new g.Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
  const objectUrl = g.URL.createObjectURL(blob);
  assert.ok(String(objectUrl).startsWith('/wxfs/'), '图集页字节应落到临时文件（createImage 对本地路径最稳）');
  const page = new g.Image();
  page.src = objectUrl;
  await page.decode();
  assert.equal(page.width, 4, 'decode() 应等到图片真正加载完成');
  assert.equal(page.height, 4);
  g.URL.revokeObjectURL(objectUrl);
  assert.equal(harness.tempFiles.has(objectUrl), false, 'revokeObjectURL 应删掉临时文件');

  // Hao2D 图集页：登记过资产 URL 的字节，垫片的 createObjectURL 直接返回该路径（不落盘、不转 base64）
  const pageBytes = new Uint8Array([0]);
  registerBinaryUrl(pageBytes, 'assets/hao2d/demo/demo_0.png');
  const directUrl = g.URL.createObjectURL(new g.Blob([pageBytes], { type: 'image/png' }));
  assert.equal(directUrl, 'assets/hao2d/demo/demo_0.png', '图集页应直接走代码包路径');
  assert.equal(harness.tempFiles.size, 0, '直接 URL 不应产生临时文件');

  // ---- 存储 ----
  const storage = new WeixinStorage('haots');
  assert.equal(storage.kind, 'weixin');
  storage.setString('save', '{"v":1}');
  assert.equal(storage.getString('save'), '{"v":1}');
  assert.equal(storage.getString('missing'), null, '不存在的键返回 null（小游戏是空串）');
  harness.storage.set('other:keep', 'x');
  storage.clear();
  assert.equal(storage.getString('save'), null);
  assert.equal(harness.storage.get('other:keep'), 'x', 'clear 只清本命名空间');

  // ---- 输入：触摸 ----
  const input = new WeixinInput({
    uiScale: () => 0.5,
    screenSize: () => ({ width: 1080, height: 1920 }),
    devicePixelRatio: () => 2,
  });
  assert.equal(input.viewport.width, 2160, '视口是设计稿像素（1080 / 0.5）');
  assert.equal(input.viewport.height, 3840);

  harness.handlers.touchstart({ changedTouches: [{ identifier: 7, clientX: 540, clientY: 960 }] });
  assert.equal(input.pointer.down, true);
  assert.equal(input.pointer.x, 1080);
  assert.equal(input.pointer.y, 1920);
  assert.equal(input.pointer.downX, 1080);

  harness.handlers.touchmove({ changedTouches: [{ identifier: 7, clientX: 700, clientY: 1000 }] });
  assert.equal(input.pointer.x, 1400);

  harness.handlers.touchend({ changedTouches: [{ identifier: 7, clientX: 700, clientY: 1000 }] });
  assert.equal(input.pointer.down, false);

  // ---- 输入：软键盘 ----
  input.beginTextCapture({ multiline: false });
  assert.equal(harness.keyboard.visible, true);
  harness.handlers.keyboardInput({ value: 'abc' });
  assert.equal(input.text, 'abc');
  harness.handlers.keyboardInput({ value: 'abcd' });
  assert.equal(input.text, 'abcd', '累计值只应追加增量');
  harness.handlers.keyboardInput({ value: 'ab' });
  assert.equal(input.isKeyPressed('Backspace'), true, '缩短时应补 Backspace');
  input.endTextCapture();
  assert.equal(harness.keyboard.visible, false);

  // ---- 音频 ----
  const audio = new WeixinAudio();
  const handle = await audio.play('res://audio/hit.wav', { volume: 0.5, loop: false });
  assert.ok(handle > 0);
  const context = harness.audios.at(-1);
  assert.equal(context.src, 'assets/audio/hit.wav');
  assert.equal(context.volume, 0.5);
  assert.equal(context.played, true);
  audio.stop(handle);
  assert.equal(context.destroyed, true);

  // ---- WXWebAssembly 垫片 ----
  installWXWebAssemblyShim();
  const instantiated = await globalThis.WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109]), {});
  assert.ok(instantiated.instance, '垫片必须返回 { instance, module } 形状');
  assert.equal(instantiated.instance.exports.__smoke, true);

  // ---- 物理懒加载 ----
  const calls = { load: 0, init: 0, step: 0 };
  const fakeWorld = {
    kind: 'rapier',
    ready: true,
    async init() { calls.init++; },
    createBody() { return { id: 1 }; },
    createCharacter() { return { handle: 1 }; },
    step() { calls.step++; },
    raycast() { return null; },
    dispose() {},
  };
  const physics = new DeferredRapierPhysics({
    loadModule: async () => ({
      createRapierPhysics: () => fakeWorld,
      preloadRapier: async () => { calls.load++; },
    }),
  });
  assert.equal(physics.ready, false, '未 init 前不应就绪');
  physics.step(0.016);
  assert.equal(calls.step, 0, '未 init 时 step 必须是 no-op');
  assert.throws(() => physics.createBody(null, { type: 'sphere', radius: 1 }), /engine\\.physics\\.init/, '未 init 时给可操作的错误');
  await physics.init();
  assert.equal(calls.load, 1);
  assert.equal(calls.init, 1);
  assert.equal(physics.ready, true);
  await physics.init();
  assert.equal(calls.load, 1, '重复 init 不应重复加载内核');
  physics.step(0.016);
  assert.equal(calls.step, 1);
  physics.dispose();

  console.log(
    '[verify-weixin] 全部通过：平台 / 存储 / 输入 / 音频 / WXWebAssembly / 物理懒加载 / 浏览器全局 / 分包时序 / Hao2D 图集页 / loading 进度 / retina 默认值 / 远程资源 / 加密音频缓存 / 按需模块',
  );
}

main().catch((error) => {
  console.error('[verify-weixin] 失败：', error);
  process.exit(1);
});
`;

const RUNNER = `
const files = new Map([
  ['assets/atlas.json', '{"atlases":[]}'],
  ['assets/slices.json', '{"slices":[]}'],
  ['assets/a.bin', new Uint8Array([1, 2, 3, 4]).buffer],
  // CDN 下载后的临时文件（路径带 scheme，不能被当成包内相对路径改写）
  ['wxfile://tmp_remote', new Uint8Array([9, 8, 7]).buffer],
]);
let downloadCalls = 0;

const makeCanvas = () => ({
  width: 1,
  height: 1,
  getContext: () => ({
    measureText: (text) => ({ width: String(text).length * 10 }),
    fillRect() {},
    fillText() {},
    clearRect() {},
  }),
});

let screenCanvasCalls = 0;
const handlers = {};
const storage = new Map();
const audios = [];
const keyboard = { visible: false, options: null };
const tempFiles = new Set();
const subpackages = [];

const wx = {
  createCanvas() {
    screenCanvasCalls++;
    return makeCanvas();
  },
  createOffscreenCanvas({ width = 1, height = 1 } = {}) {
    const canvas = makeCanvas();
    canvas.width = width;
    canvas.height = height;
    return canvas;
  },
  createImage() {
    // 真实宿主在 onload 之后才有 width/height，这里保持一致
    const image = { width: 0, height: 0, onload: null, onerror: null, currentSrc: '' };
    Object.defineProperty(image, 'src', {
      configurable: true,
      get: () => image.currentSrc,
      set: (value) => {
        image.currentSrc = value;
        setTimeout(() => {
          image.width = 4;
          image.height = 4;
          if (image.onload) image.onload();
        }, 0);
      },
    });
    return image;
  },
  createInnerAudioContext() {
    const context = {
      src: '',
      loop: false,
      volume: 1,
      playbackRate: 1,
      played: false,
      destroyed: false,
      play() { context.played = true; },
      stop() {},
      pause() {},
      destroy() { context.destroyed = true; },
      onEnded(callback) { context.onEndedCallback = callback; },
      onError(callback) { context.onErrorCallback = callback; },
    };
    audios.push(context);
    return context;
  },
  getFileSystemManager() {
    return {
      readFile({ filePath, success, fail }) {
        const value = files.get(filePath);
        if (value === undefined) {
          fail({ errMsg: 'readFile:fail no such file ' + filePath });
          return;
        }
        success({ data: value });
      },
      access({ path, success, fail }) {
        if (files.has(path)) success();
        else fail();
      },
      writeFileSync(filePath, data) {
        tempFiles.add(filePath);
        files.set(filePath, data);
      },
      unlinkSync(filePath) {
        tempFiles.delete(filePath);
        files.delete(filePath);
      },
      readFileSync(filePath, encoding) {
        // 包内 config.json：用于验证「免重建调参」
        if (filePath === 'config.json') {
          return JSON.stringify({
            retina: true,
            pixelRatio: 2,
            fontWeight: 'synthetic',
            remoteBase: 'https://cdn.mock/haots',
          });
        }
        const value = files.get(filePath);
        if (value === undefined) throw new Error('readFileSync:fail ' + filePath);
        return typeof value === 'string' && encoding ? value : value;
      },
    };
  },
  env: { USER_DATA_PATH: '/wxfs' },
  downloadFile({ success }) {
    downloadCalls++;
    setTimeout(() => success({ statusCode: 200, tempFilePath: 'wxfile://tmp_remote' }), 0);
  },
  request({ fail }) { fail({ errMsg: 'request:fail smoke test' }); },
  getWindowInfo() { return { windowWidth: 1080, windowHeight: 1920, pixelRatio: 2 }; },
  getStorageSync(key) { return storage.has(key) ? storage.get(key) : ''; },
  setStorageSync(key, value) { storage.set(key, value); },
  removeStorageSync(key) { storage.delete(key); },
  getStorageInfoSync() { return { keys: [...storage.keys()] }; },
  onTouchStart(cb) { handlers.touchstart = cb; },
  onTouchMove(cb) { handlers.touchmove = cb; },
  onTouchEnd(cb) { handlers.touchend = cb; },
  onTouchCancel(cb) { handlers.touchcancel = cb; },
  offTouchStart() {}, offTouchMove() {}, offTouchEnd() {}, offTouchCancel() {},
  showKeyboard(options) {
    keyboard.visible = true;
    keyboard.options = options;
    options.success && options.success();
  },
  hideKeyboard() { keyboard.visible = false; },
  onKeyboardInput(cb) { handlers.keyboardInput = cb; },
  onKeyboardConfirm(cb) { handlers.keyboardConfirm = cb; },
  onKeyboardComplete(cb) { handlers.keyboardComplete = cb; },
  offKeyboardInput() {}, offKeyboardConfirm() {}, offKeyboardComplete() {},
  loadSubpackage({ name, success }) {
    subpackages.push(name);
    const listeners = [];
    // 模拟真实宿主的进度回调：注册在先、回调异步
    setTimeout(() => {
      for (const listener of listeners) listener({ progress: 0.5 });
      if (success) success();
    }, 0);
    return { onProgressUpdate: (callback) => listeners.push(callback) };
  },
  onWindowResize() {}, offWindowResize() {}, onHide() {}, offHide() {}, onShow() {}, offShow() {},
};

globalThis.__WX_TEST__ = {
  files,
  handlers,
  audios,
  storage,
  keyboard,
  tempFiles,
  subpackages,
  screenCanvasCalls: () => screenCanvasCalls,
  downloadCalls: () => downloadCalls,
};
globalThis.wx = wx;

// 小游戏模块作用域里的 require：libs 分包 / 物理分包都靠它
globalThis.require = (filePath) => {
  if (filePath === 'libs/hao2d.js') return { Hao2dThreeRuntime: { createView() {} } };
  if (filePath === 'libs/gltf.js') return { GLTFLoader: class GLTFLoader {} };
  if (filePath === 'physics/rapier.js') {
    return {
      createRapierPhysics: () => ({ kind: 'rapier', ready: true, step() {}, dispose() {} }),
      preloadRapier: async () => {},
    };
  }
  throw new Error('require 未命中: ' + filePath);
};

// 还原「小游戏里没有这些」的前提：Node 自带 Blob / URL.createObjectURL
try {
  delete globalThis.Blob;
  delete globalThis.URL.createObjectURL;
  delete globalThis.URL.revokeObjectURL;
} catch {
  /* 只读就保持原样 */
}
globalThis.WXWebAssembly = {
  Module: class Module {
    constructor(bytes) { this.bytes = bytes; }
  },
  Instance: class Instance {
    constructor(module) { this.module = module; this.exports = { __smoke: true }; }
  },
  Memory: class Memory {},
  Table: class Table {},
  Global: class Global {},
  CompileError: Error,
  RuntimeError: Error,
};

await import('./bundle.mjs');
`;

const entryFile = path.join(cacheDir, 'entry.ts');
const bundleFile = path.join(cacheDir, 'bundle.mjs');
const runnerFile = path.join(cacheDir, 'run.mjs');
await writeFile(entryFile, ENTRY, 'utf8');
await writeFile(runnerFile, RUNNER, 'utf8');

try {
  await build({
    entryPoints: [entryFile],
    outfile: bundleFile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node18',
    external: ['node:assert', 'node:assert/strict'],
    logLevel: 'warning',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
} catch (error) {
  console.error('[verify-weixin] 冒烟代码打包失败：', error.message);
  process.exit(1);
}

const result = spawnSync(process.execPath, [runnerFile], { stdio: 'inherit', cwd: cacheDir });
process.exit(result.status ?? 1);
