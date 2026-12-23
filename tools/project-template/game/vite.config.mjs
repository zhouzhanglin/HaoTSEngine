import path from 'node:path';
import { fileURLToPath } from 'node:url';
/**
 * 轻量项目模板的 Vite 配置。
 *
 * 关键点：**不 import vite**，只导出一个普通对象 —— 轻量项目目录里没有
 * node_modules，客户端用内置框架的 vite 启动它；这里只负责把 `@haots/*`
 * 指回框架源码，并允许 dev server 读取框架目录。
 */
const framework = process.env.HAOTS_FRAMEWORK || '';

const PACKAGES = ['core', 'backend-three', 'backend-native', 'backend-weixin', 'physics-rapier'];

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const alias = framework
  ? [{ find: 'three/addons', replacement: path.join(framework, 'node_modules/three/examples/jsm') },
    { find: /^@project\//, replacement: `${projectRoot}/extensions/src/` }, ...PACKAGES.map((name) => ({
      find: new RegExp(`^@haots/${name}(/.*)?$`),
      replacement: `${framework}/packages/${name}/src$1`,
    }))]
  : [];

export default {
  server: {
    host: '0.0.0.0',
    port: 5188,
    fs: {
      allow: [projectRoot, process.cwd(), ...(framework ? [framework] : [])],
    },
  },
  resolve: {
    alias,
    dedupe: ['three'],
  },
};
