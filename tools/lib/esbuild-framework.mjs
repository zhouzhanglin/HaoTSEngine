/**
 * esbuild 解析 `@haots/*` 的共享插件。
 *
 * 为什么需要：客户端里的「轻量项目」没有 node_modules，`@haots/core`
 * 这类 workspace 依赖无法按 Node 规则解析。这里把包名直接映射到框架
 * `packages/<pkg>/src/` 下的源码文件。
 *
 * 注意 `@haots/backend-three/ugui` 这类子路径：`src/ugui.ts` 与 `src/ugui/`
 * 可能同时存在，必须**优先文件**，否则 esbuild 会拿到目录并报
 * `Cannot read file "…": is a directory`。
 */
import { statSync } from 'node:fs';
import path from 'node:path';
import { projectExtensionRoot, resolveProjectExtension } from './project-extensions.mjs';

function isFile(target) {
  try {
    return statSync(target).isFile();
  } catch {
    return false;
  }
}

export function resolveHaotsSpecifier(frameworkRoot, specifier) {
  const match = specifier.match(/^@haots\/([^/]+)(?:\/(.+))?$/);
  if (!match) return null;
  const [, pkg, sub] = match;
  const base = path.join(frameworkRoot, 'packages', pkg, 'src');
  const target = sub ? path.join(base, sub) : path.join(base, 'index.ts');
  const candidates = [
    `${target}.ts`,
    `${target}.tsx`,
    path.join(target, 'index.ts'),
    path.join(target, 'index.tsx'),
    target,
  ];
  const hit = candidates.find((candidate) => isFile(candidate));
  return hit ?? null;
}

export function makeFrameworkResolvePlugin(frameworkRoot, gameDir) {
  return {
    name: 'haots-framework',
    setup(builder) {
      const extensions = gameDir ? projectExtensionRoot(gameDir) : '';
      builder.onResolve({ filter: /^@project\// }, args => {
        const target = resolveProjectExtension(extensions, args.path);
        if (!target) throw new Error('Project extension root not found for ' + args.path);
        return builder.resolve(target, { kind: args.kind, resolveDir: extensions });
      });
      builder.onResolve({ filter: /^@haots\// }, (args) => {
        const resolved = resolveHaotsSpecifier(frameworkRoot, args.path);
        return resolved ? { path: resolved } : null;
      });
    },
  };
}
