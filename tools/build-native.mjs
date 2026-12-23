/**
 * 把 games/<游戏> 打包成 HaoEngineCpp 可直接运行的原生包：
 *   dist/native/<游戏>/
 *     game.js     单文件 IIFE（剔除 three.js 与 rapier.wasm，直连 C++ THREE 与 Jolt）
 *     assets/**   games/<游戏>/public/assets 的完整镜像（含字体、图集、九宫格、音频、Hao2D、模型）
 *
 * 用法：
 *   npm run build:native -- ugui-demo
 *   npm run build:native -- air-strike --out /tmp/air-strike-native
 */
import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeFrameworkResolvePlugin } from './lib/esbuild-framework.mjs';
import { encryptNativeScript } from './lib/native-script-encryption.mjs';
import { encryptResourceTree } from './lib/resource-offset-encryption.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const valueFlags = new Set(['--out', '--game-dir', '--framework']);
const positionals = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--') continue;
  if (valueFlags.has(args[i])) { i++; continue; }
  if (!args[i].startsWith('-')) positionals.push(args[i]);
}

const gameDirArg = argValue('--game-dir', '');
const game = gameDirArg ? path.basename(path.resolve(root, gameDirArg)) : positionals[0];
if (!game) {
  console.error('用法: node tools/build-native.mjs <游戏名> [--out <目录>] [--no-minify]');
  process.exit(2);
}

const frameworkRoot = path.resolve(root, argValue('--framework', '.'));
const gameDir = gameDirArg ? path.resolve(root, gameDirArg) : path.join(root, 'games', game);
const outDir = path.resolve(root, argValue('--out', path.join('dist/native', game)));
const minify = !args.includes('--no-minify');
const codeOnly = args.includes('--code-only');
const assetsOnly = args.includes('--assets-only');

await mkdir(outDir, { recursive: true });

// If game doesn't have src/native/main.ts, synthesize a standard zero-boilerplate bootstrap entry via stdin
const explicitEntry = path.join(gameDir, 'src/native/main.ts');
const hasExplicitEntry = existsSync(explicitEntry);
const tmpDir = path.join(os.tmpdir(), 'haots-native-build');
await mkdir(tmpDir, { recursive: true });

const syntheticEntrySource = `import { bootGame } from '@haots/core';
import { installNativePlatform } from '@haots/backend-native/platform';
import { createNativeEngine } from '@haots/backend-native';
import { createGame } from './src/game';

installNativePlatform();
const engine = createNativeEngine({ shadows: true, antialias: true });
const game = createGame(engine);
void bootGame(engine).catch((err) => console.error('[HaoTS Native] 启动失败', err));
const g = globalThis as Record<string, unknown>;
g.__HAOTS_NATIVE_GAME__ = { engine, game };
g.HaoTSGameState = () => ({
  ...(typeof (game as { state?: () => Record<string, unknown> })?.state === 'function'
    ? (game as { state: () => Record<string, unknown> }).state()
    : {}),
  physics: engine.physics.kind ?? 'native-physics',
  platform: 'native-sdl2',
});
`;

// Redirect `import * as THREE from 'three'` to C++ globalThis.THREE
const threeShim = path.join(tmpDir, 'three-native-shim.js');
await writeFile(
  threeShim,
  `const T = globalThis.THREE;
export default T;
export const {
  NoBlending, NormalBlending, AdditiveBlending, SubtractiveBlending, MultiplyBlending, CustomBlending,
  AddEquation, SubtractEquation, ReverseSubtractEquation, ZeroFactor, OneFactor, SrcColorFactor,
  OneMinusSrcColorFactor, SrcAlphaFactor, OneMinusSrcAlphaFactor, DstAlphaFactor, OneMinusDstAlphaFactor,
  DstColorFactor, OneMinusDstColorFactor, FrontSide, BackSide, DoubleSide,
  RepeatWrapping, ClampToEdgeWrapping, MirroredRepeatWrapping,
  NearestFilter, NearestMipmapNearestFilter, NearestMipmapLinearFilter, LinearFilter, LinearMipmapNearestFilter, LinearMipmapLinearFilter,
  UnsignedByteType, ByteType, ShortType, UnsignedShortType, IntType, UnsignedIntType, FloatType, HalfFloatType,
  DepthFormat, DepthStencilFormat, RedFormat, RGBAFormat, RGBFormat,
  UVMapping, CubeReflectionMapping, EquirectangularReflectionMapping,
  NoToneMapping, LinearToneMapping, ReinhardToneMapping, CineonToneMapping, ACESFilmicToneMapping, NeutralToneMapping,
  BasicShadowMap, PCFShadowMap, PCFSoftShadowMap, LoopOnce, LoopRepeat, LoopPingPong,
  NoColorSpace, SRGBColorSpace, LinearSRGBColorSpace,
  MathUtils, Vector2, Vector3, Quaternion, Euler, Matrix4, Color, Plane, Layers,
  Texture, DataTexture, CompressedTexture, CanvasTexture, DepthTexture, WebGLRenderTarget, PMREMGenerator,
  InterleavedBuffer, BufferAttribute, InterleavedBufferAttribute,
  BufferGeometry, PlaneGeometry, BoxGeometry, SphereGeometry, CylinderGeometry, ConeGeometry, CapsuleGeometry,
  Material, MeshBasicMaterial, MeshStandardMaterial, LineBasicMaterial, ShaderMaterial,
  Object3D, Group, Scene, Mesh, InstancedMesh, Line, LineSegments, Points,
  Camera, PerspectiveCamera, OrthographicCamera,
  Light, AmbientLight, DirectionalLight, PointLight, SpotLight,
  AnimationClip, AnimationAction, AnimationMixer, Raycaster, WebGLRenderer
} = T;
// Three.js format enum, also available when the native THREE host omits it.
export const RGBA_ASTC_6x6_Format = T.RGBA_ASTC_6x6_Format ?? 37812;
`,
  'utf8',
);

const rgbeStub = path.join(tmpDir, 'rgbe-native-stub.js');
await writeFile(
  rgbeStub,
  `export class RGBELoader {
  parse(buffer) {
    const tex = globalThis.__HAOTS_NATIVE__.parseRgbe(buffer);
    return { width: tex._image?.width || 256, height: tex._image?.height || 128, data: new Float32Array(4), type: globalThis.THREE.FloatType };
  }
}
`,
  'utf8',
);

const gltfStub = path.join(tmpDir, 'gltf-native-stub.js');
await writeFile(
  gltfStub,
  `export class GLTFLoader {
  async parseAsync(buffer, path = '') { return globalThis.__HAOTS_NATIVE__.parseGltf(buffer, path); }
}
`,
  'utf8',
);

const outJs = path.join(outDir, 'game.js');
if (!assetsOnly) {
const result = await build({
  write: false,
  ...(hasExplicitEntry
    ? { entryPoints: [explicitEntry] }
    : { stdin: { contents: syntheticEntrySource, resolveDir: gameDir, loader: 'ts', sourcefile: 'native-entry.ts' } }),
  outfile: outJs,
  bundle: true,
  format: 'iife',
  target: 'es2020',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  legalComments: 'none',
  charset: 'utf8',
  minify,
  sourcemap: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  absWorkingDir: gameDir,
  resolveExtensions: ['.ts', '.tsx', '.mjs', '.js', '.json'],
  nodePaths: [path.join(gameDir, 'node_modules'), path.join(frameworkRoot, 'node_modules')],
  plugins: [
    {
      name: 'haots-native-externals',
      setup(b) {
        b.onResolve({ filter: /^three$/ }, () => ({ path: threeShim }));
        // Native hosts provide the C++ player. Keep the JavaScript runtime out of native bundles.
        b.onResolve({ filter: /hao2d-three\.js$/ }, () => ({ path: 'hao2d-native-only', namespace: 'hao2d-native' }));
        b.onLoad({ filter: /.*/, namespace: 'hao2d-native' }, () => ({
          contents: 'export const Hao2dThreeRuntime = undefined;', loader: 'js',
        }));
        b.onResolve({ filter: /RGBELoader\.js$/ }, () => ({ path: rgbeStub }));
        b.onResolve({ filter: /GLTFLoader\.js$/ }, () => ({ path: gltfStub }));
      },
    },
    makeFrameworkResolvePlugin(frameworkRoot, gameDir),
  ],
});
await writeFile(outJs, encryptNativeScript(result.outputFiles[0].contents));
}

if (!codeOnly) {
  // Copy public/assets -> outDir/assets and public/remote -> outDir/remote
  const srcAssets = path.join(gameDir, 'public/assets');
  const dstAssets = path.join(outDir, 'assets');
  await rm(dstAssets, { recursive: true, force: true });
  if (existsSync(srcAssets)) {
    await cp(srcAssets, dstAssets, { recursive: true });
  }
  const srcRemote = path.join(gameDir, 'public/remote');
  const dstRemote = path.join(outDir, 'remote');
  await rm(dstRemote, { recursive: true, force: true });
  if (existsSync(srcRemote)) {
    await cp(srcRemote, dstRemote, { recursive: true });
  }
  // Native（Desktop / Android / iOS）已把 remote/ 完整打进本地 bundle/remote/；
  // 若项目为 Web/微信配了 https:// CDN baseUrl，这里必须清空，防止 C++ 本地读文件收到 http URL 失败
  const nativeRemoteManifest = path.join(dstAssets, 'remote.json');
  if (existsSync(nativeRemoteManifest)) {
    try {
      const parsed = JSON.parse(await readFile(nativeRemoteManifest, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.baseUrl) {
        parsed.baseUrl = '';
        await writeFile(nativeRemoteManifest, JSON.stringify(parsed), 'utf8');
      }
    } catch {
      // ignore malformed remote.json
    }
  }
  // Ensure NotoSansSC fonts are available in native bundle
  const frameworkFonts = path.join(frameworkRoot, 'assets/fonts');
  const dstFonts = path.join(dstAssets, 'fonts');
  if (existsSync(frameworkFonts) && !existsSync(dstFonts)) {
    await mkdir(dstAssets, { recursive: true });
    await cp(frameworkFonts, dstFonts, { recursive: true });
  }
  await encryptResourceTree(dstAssets);
  await encryptResourceTree(dstRemote);
}

if (existsSync(outJs)) {
  const info = await stat(outJs);
  console.log(`[native] ${game} 打包完成 → ${outDir}`);
  console.log(`[native] game.js: ${(info.size / 1024).toFixed(1)} KB（已剥离 three.js 与 rapier.wasm）`);
} else {
  console.log(`[native] ${game} 资源同步完成 → ${outDir}`);
}
