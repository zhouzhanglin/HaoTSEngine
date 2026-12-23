import { copyFile, lstat, mkdir, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

async function readJson(file: string): Promise<Record<string, any> | null> {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch { return null; }
}
async function writeJson(file: string, value: unknown) {
  await writeFile(file, JSON.stringify(value, null, 2) + '\n');
}

/** Refresh machine-local paths while keeping game settings and extensions in the project. */
export async function configureSharedFramework(project: string, framework: string): Promise<void> {
  // Older Studio versions linked project dependencies to the shared framework.
  // Remove only links whose target is identifiable as a framework directory.
  const modules = path.join(project, 'node_modules');
  if ((await lstat(modules).catch(() => null))?.isSymbolicLink()) {
    const target = path.resolve(project, await readlink(modules));
    if (target === path.join(framework, 'node_modules') ||
        (path.basename(target) === 'node_modules' && existsSync(path.join(path.dirname(target), 'framework.json')))) {
      await rm(modules, { force: true });
    }
  }
  const local = path.join(project, '.haots');
  await mkdir(local, { recursive: true });
  await writeJson(path.join(local, 'framework.json'), { path: framework });
  const paths: Record<string, string[]> = {
    '@project/*': [path.join(project, 'extensions/src/*')],
    vitest: [path.join(framework, 'node_modules/vitest')],
    'vitest/*': [path.join(framework, 'node_modules/vitest/*')],
  };
  const packages = await readdir(path.join(framework, 'packages'), { withFileTypes: true });
  for (const entry of packages) {
    if (!entry.isDirectory() || !existsSync(path.join(framework, 'packages', entry.name, 'src'))) continue;
    const src = path.join(framework, 'packages', entry.name, 'src');
    paths['@haots/' + entry.name] = [path.join(src, 'index.ts')];
    paths['@haots/' + entry.name + '/*'] = [path.join(src, '*')];
  }
  await writeJson(path.join(local, 'tsconfig.framework.json'), {
    extends: path.join(framework, 'tsconfig.base.json'),
    compilerOptions: { noEmit: true, baseUrl: project, paths },
  });

  const tsFile = path.join(project, 'tsconfig.json');
  const config = await readJson(tsFile);
  if (!config && !existsSync(tsFile)) {
    await writeJson(tsFile, {
      extends: './.haots/tsconfig.framework.json',
      include: ['games/**/*.ts', 'extensions/src/**/*.ts'],
      exclude: ['node_modules', 'dist'],
    });
  } else if (config) {
    // Migrate the framework's old relative mappings and retain project-specific settings.
    config.extends = config.extends === './tsconfig.base.json' ? './.haots/tsconfig.framework.json' : config.extends;
    const existing = config.compilerOptions?.paths ?? {};
    for (const [key, value] of Object.entries(existing)) {
      if (key in paths && Array.isArray(value) && value.every(v => typeof v === 'string' && /^\.?\/?packages\//.test(v))) {
        delete existing[key];
      }
    }
    if (Object.keys(existing).length) {
      config.compilerOptions = { ...config.compilerOptions, paths: { ...paths, ...existing } };
    } else if (config.compilerOptions) {
      delete config.compilerOptions.paths;
    }
    if (Array.isArray(config.include)) {
      config.include = config.include.filter((item: string) => !item.startsWith('packages/'));
      if (!config.include.includes('extensions/src/**/*.ts')) config.include.push('extensions/src/**/*.ts');
    }
    await writeJson(tsFile, config);
  }
  const launcher = path.join(project, 'haots.mjs');
  if (!existsSync(launcher)) {
    await copyFile(path.join(framework, 'tools/project-template/haots.mjs'), launcher);
  }
  const pkgFile = path.join(project, 'package.json');
  const pkg = await readJson(pkgFile);
  if (pkg?.scripts) {
    const scripts: Record<string, string> = {
      assets: 'node tools/asset-pipeline/pipeline.mjs',
      'edit:assets': 'node tools/asset-editor/server.mjs',
      dev: 'node tools/dev.mjs',
      'build:web': 'node tools/build-web.mjs',
      'build:weixin': 'node tools/build-weixin.mjs',
      'build:native': 'node tools/build-native.mjs',
      typecheck: 'tsc -p tsconfig.json --noEmit',
      test: 'npm run test --workspaces --if-present',
    };
    for (const [key, old] of Object.entries(scripts)) {
      if (pkg.scripts[key] === old) pkg.scripts[key] = 'node haots.mjs ' + key;
    }
    if (pkg.scripts.dev === 'node haots.mjs dev') {
      for (const key of ['build:native']) {
        if (!pkg.scripts[key]) pkg.scripts[key] = 'node haots.mjs ' + key;
      }
    }
    if (Array.isArray(pkg.workspaces)) pkg.workspaces = pkg.workspaces.filter((v: string) => v !== 'packages/*');
    await writeJson(pkgFile, pkg);
  }
  const record = await readJson(path.join(project, 'project.json'));
  if (record && typeof record.slug === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(record.slug)) {
    const gameFile = path.join(project, 'games', record.slug, 'package.json');
    const game = await readJson(gameFile);
    if (game) {
      let changed = false;
      for (const [name, version] of Object.entries(game.dependencies ?? {})) {
        if (name.startsWith('@haots/') && version === '*' && name in paths) {
          delete game.dependencies[name];
          changed = true;
        }
      }
      if (game.scripts?.dev === 'vite --port 5188 --host 0.0.0.0') {
        game.scripts.dev = 'node ../../haots.mjs dev';
        changed = true;
      }
      if (game.scripts?.test === 'vitest run --passWithNoTests') {
        game.scripts.test = 'node ../../haots.mjs test';
        changed = true;
      }
      if (changed) await writeJson(gameFile, game);
    }
  }

}
