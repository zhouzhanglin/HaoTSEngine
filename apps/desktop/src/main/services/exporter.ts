import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type {
  CreateExportReq,
  ExportRecord,
  ExportRunResult,
  SyncAssetsReq,
  TaskResult,
} from '../../shared/types';
import { toRelPath } from '../paths';
import { loadSettings } from '../settings';
import { digestDirectory } from './digest';
import { requireFrameworkRoot } from './framework';
import {
  addExport,
  exportDirOf,
  projectPaths,
  readProject,
  touchAssets,
  writeProject,
  type ProjectPaths,
} from './projects';
import { tasks } from './tasks';

const ASSET_PIPELINE_VERSION = 2;

function fakeTask(summary: string, ok = true): TaskResult {
  const now = Date.now();
  return { taskId: `local-${now}`, ok, code: ok ? 0 : 1, signal: null, startedAt: now, endedAt: now, summary };
}

/** 跑一个 tools/*.mjs；失败时抛错，日志已通过 tasks 推送 */
async function runTask(framework: string, label: string, script: string, args: string[]): Promise<TaskResult> {
  const result = await tasks.start({
    label,
    script: path.join(framework, 'tools', script),
    args,
    cwd: framework,
  });
  if (!result.ok) {
    throw new Error(`${label} 失败（exit=${result.code ?? 'null'}），请在日志面板查看详情`);
  }
  return result;
}

function pipelineArgs(
  project: ProjectPaths,
  options: { webPublic?: string },
): string[] {
  const args = ['--assets', project.assetsDir, '--library', path.join(project.dir, 'library')];
  if (options.webPublic) args.push('--web-public', options.webPublic);
  return args;
}

function assertExportName(name: string): string {
  const value = name.trim();
  if (!value) throw new Error('工程名不能为空');
  if (value === '.' || value === '..' || /[\\/]/.test(value)) {
    throw new Error('工程名不能包含路径分隔符');
  }
  return value;
}

/** 新导出：完整构建一次，并把结果写进 project.json */
export async function createExport(projectId: string, req: CreateExportReq): Promise<ExportRunResult> {
  const framework = requireFrameworkRoot();
  const settings = await loadSettings();
  const project = await projectPaths(projectId);
  const name = assertExportName(req.name);

  const targetRoot = req.outRoot
    ? path.resolve(req.outRoot)
    : path.join(project.exportsDir, req.type);
  const outDir = path.join(targetRoot, name);
  const createdByUs = !existsSync(outDir);

  try {
    const webPublic = path.join(project.gameDir, 'public');

    if (req.type === 'web') {
      await runTask(
        framework,
        '生成项目资源',
        'asset-pipeline/pipeline.mjs',
        pipelineArgs(project, { webPublic }),
      );
      const args = ['--game-dir', project.gameDir, '--out', outDir, '--framework', framework];
      if (req.base) args.push('--base', req.base);
      await runTask(framework, `导出 Web：${name}`, 'build-web.mjs', args);
    } else if (req.type === 'weixin') {
      await runTask(
        framework,
        '生成项目资源',
        'asset-pipeline/pipeline.mjs',
        pipelineArgs(project, { webPublic }),
      );
      const args = ['--game-dir', project.gameDir, '--out', outDir, '--framework', framework];
      if (req.cdn) args.push('--cdn', req.cdn);
      if (req.appid) args.push('--appid', req.appid);
      await runTask(framework, `导出微信：${name}`, 'build-weixin.mjs', args);
    } else if (req.type === 'native') {
      await runTask(
        framework,
        '生成项目资源',
        'asset-pipeline/pipeline.mjs',
        pipelineArgs(project, { webPublic }),
      );
      const args = ['--game-dir', project.gameDir, '--out', outDir, '--framework', framework];
      await runTask(framework, `导出 Native：${name}`, 'build-native.mjs', args);
    } else if (req.type === 'windows' || req.type === 'macos') {
      await runTask(
        framework,
        '生成项目资源',
        'asset-pipeline/pipeline.mjs',
        pipelineArgs(project, { webPublic }),
      );
      const args = [
        '--platform',
        req.type,
        '--game-dir',
        project.gameDir,
        '--out',
        outDir,
        '--framework',
        framework,
        '--name',
        name,
      ];
      if (req.type === 'macos') {
        if (req.arch) args.push('--arch', req.arch);
        if (req.bundleId) args.push('--bundle-id', req.bundleId);
      }
      if (settings.cppEngineDir) args.push('--cpp-engine', settings.cppEngineDir);
      await runTask(
        framework,
        req.type === 'windows' ? `导出 Windows 绿色版：${name}` : `导出 macOS 绿色版：${name}`,
        'export-desktop-portable.mjs',
        args,
      );
    } else if (req.type === 'ios') {
      await runTask(
        framework,
        '生成项目资源',
        'asset-pipeline/pipeline.mjs',
        pipelineArgs(project, { webPublic }),
      );
      const args = [
        '--game-dir',
        project.gameDir,
        '--out',
        outDir,
        '--framework',
        framework,
        '--name',
        name,
      ];
      if (req.bundleId) args.push('--bundle-id', req.bundleId);
      if (req.deploymentTarget) args.push('--deployment-target', req.deploymentTarget);
      if (settings.cppEngineDir) args.push('--cpp-engine', settings.cppEngineDir);
      await runTask(framework, `导出 iOS Xcode 工程：${name}`, 'export-ios-project.mjs', args);
    } else if (req.type === 'android') {
      await runTask(
        framework,
        '生成项目资源',
        'asset-pipeline/pipeline.mjs',
        pipelineArgs(project, { webPublic }),
      );
      const args = [
        '--game-dir',
        project.gameDir,
        '--out',
        outDir,
        '--framework',
        framework,
        '--name',
        name,
      ];
      if (req.packageId) args.push('--package-id', req.packageId);
      if (req.minSdk) args.push('--min-sdk', String(req.minSdk));
      if (req.targetSdk) args.push('--target-sdk', String(req.targetSdk));
      if (settings.cppEngineDir) args.push('--cpp-engine', settings.cppEngineDir);
      if (settings.androidNdkPath) args.push('--ndk-dir', settings.androidNdkPath);
      if (settings.androidJdkPath) args.push('--jdk-dir', settings.androidJdkPath);
      if (settings.androidSdkPath) args.push('--sdk-dir', settings.androidSdkPath);
      if (req.buildApk) args.push('--build-apk');
      await runTask(
        framework,
        req.buildApk ? `导出 Android 工程并编译 APK：${name}` : `导出 Android Studio 工程：${name}`,
        'export-android-project.mjs',
        args,
      );

    } else {
      throw new Error(`不支持的导出类型：${String(req.type)}`);
    }
  } catch (error) {
    // 只回滚本次新建的目录；覆盖已有目录时保留现场便于排查
    if (createdByUs) await rm(outDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  const safeAppName = name.replace(/[^A-Za-z0-9_-]/g, '') || 'HaoGame';
  const portableAppName = name.trim().replace(/[\\/:*?"<>|]/g, '_') || 'HaoGame';
  const expectedApk = req.type === 'android' && req.buildApk ? path.join(outDir, `${safeAppName}-debug.apk`) : '';
  const apkPath = expectedApk && existsSync(expectedApk) ? expectedApk : undefined;
  const expectedApp =
    req.type === 'windows'
      ? path.join(outDir, `${portableAppName}.exe`)
      : req.type === 'macos'
        ? path.join(outDir, `${portableAppName}.app`)
        : '';
  const appPath = expectedApp && existsSync(expectedApp) ? expectedApp : undefined;

  const digest = await digestDirectory(project.assetsDir, settings.digestMode);
  const now = new Date().toISOString();
  const record: ExportRecord = {
    id: randomUUID(),
    type: req.type,
    name,
    relPath: toRelPath(project.dir, outDir),
    createdAt: now,
    lastAssetSyncAt: now,
    assetDigest: digest,
    assetPipelineVersion: ASSET_PIPELINE_VERSION,
    meta: {
      base: req.base,
      cdn: req.cdn,
      appid: req.appid,
      bundleId: req.bundleId,
      deploymentTarget: req.deploymentTarget,
      packageId: req.packageId,
      minSdk: req.minSdk,
      targetSdk: req.targetSdk,
      apkPath,
      arch: req.type === 'macos' ? (req.arch ?? 'universal') : req.type === 'windows' ? 'x64' : undefined,
      appPath,
    },
  };
  await addExport(projectId, record);
  await touchAssets(projectId, digest, settings.digestMode);

  return { task: fakeTask(`导出完成：${name}`), record };
}

/**
 * 同步到已导出的工程：重建有变化的资源，并**重新打包代码包**。
 *
 * 资源按摘要增量（没变化就不重写）；代码每次都重打，所以改完 `src/**` 点一次也能生效。
 */
export async function syncAssets(projectId: string, req?: SyncAssetsReq): Promise<ExportRunResult[]> {
  const framework = requireFrameworkRoot();
  const settings = await loadSettings();
  const project = await projectPaths(projectId);
  const record = await readProject(projectId);
  const mode = req?.mode ?? settings.digestMode;
  const digest = await digestDirectory(project.assetsDir, mode);

  const all = record.exports ?? [];
  const selected = req?.exportIds?.length ? all.filter((item) => req.exportIds?.includes(item.id)) : all;
  const results: ExportRunResult[] = [];
  const present: ExportRecord[] = [];
  const pending: ExportRecord[] = [];

  for (const item of selected) {
    if (!existsSync(exportDirOf(project, item))) {
      results.push({ task: fakeTask(`${item.name}：导出目录不存在，已跳过`, false), record: item });
      continue;
    }
    present.push(item);
    if (item.assetDigest !== digest || !item.lastAssetSyncAt || item.assetPipelineVersion !== ASSET_PIPELINE_VERSION) pending.push(item);
  }

  // 同步变化的资源，各平台共用同一次生成结果。
  const assetFailedIds = new Set<string>();
  if (pending.length > 0) {
    const needsWebPublic = pending.some((item) =>
      ['web', 'weixin', 'native', 'windows', 'macos', 'ios', 'android'].includes(item.type),
    );
    await runTask(framework, '同步项目资源', 'asset-pipeline/pipeline.mjs', pipelineArgs(project, {
      webPublic: needsWebPublic ? path.join(project.gameDir, 'public') : undefined,
    }));

    for (const item of pending) {
      const dir = exportDirOf(project, item);
      try {
        if (item.type === 'web') {
          const args = [
            '--game-dir',
            project.gameDir,
            '--out',
            dir,
            '--framework',
            framework,
            '--assets-only',
          ];
          if (item.meta?.base) args.push('--base', item.meta.base);
          await runTask(framework, `更新 Web 资源：${item.name}`, 'build-web.mjs', args);
        } else if (item.type === 'weixin') {
          const args = [
            '--game-dir',
            project.gameDir,
            '--out',
            dir,
            '--framework',
            framework,
            '--assets-only',
          ];
          if (item.meta?.cdn) args.push('--cdn', item.meta.cdn);
          if (item.meta?.appid) args.push('--appid', item.meta.appid);
          await runTask(framework, `更新微信资源：${item.name}`, 'build-weixin.mjs', args);
        } else if (item.type === 'native') {
          await runTask(framework, `更新 Native 资源：${item.name}`, 'build-native.mjs', [
            '--game-dir',
            project.gameDir,
            '--out',
            dir,
            '--framework',
            framework,
            '--assets-only',
          ]);
        } else if (item.type === 'windows' || item.type === 'macos') {
          await runTask(
            framework,
            item.type === 'windows' ? `更新 Windows 绿色版资源：${item.name}` : `更新 macOS 绿色版资源：${item.name}`,
            'export-desktop-portable.mjs',
            [
              '--platform',
              item.type,
              '--game-dir',
              project.gameDir,
              '--out',
              dir,
              '--framework',
              framework,
              '--assets-only',
            ],
          );
        } else if (item.type === 'ios') {
          await runTask(framework, `更新 iOS 资源：${item.name}`, 'export-ios-project.mjs', [
            '--game-dir',
            project.gameDir,
            '--out',
            dir,
            '--framework',
            framework,
            '--assets-only',
          ]);
        } else if (item.type === 'android') {
          await runTask(framework, `更新 Android 资源：${item.name}`, 'export-android-project.mjs', [
            '--game-dir',
            project.gameDir,
            '--out',
            dir,
            '--framework',
            framework,
            '--assets-only',
          ]);
        } else {
          throw new Error(`不支持的导出类型：${String(item.type)}`);
        }
      } catch (error) {
        assetFailedIds.add(item.id);
        results.push({
          task: fakeTask(`${item.name}：资源同步失败 - ${(error as Error).message}`, false),
          record: item,
        });
      }
    }
  }

  // 2) 代码：每次都重打，保证「只改了代码点同步」也能生效
  const syncedAt = new Date().toISOString();
  const succeededIds = new Set<string>();
  for (const item of present) {
    if (assetFailedIds.has(item.id)) continue;
    try {
      await runCodeSync(framework, project, projectId, item);
    } catch (error) {
      results.push({
        task: fakeTask(`${item.name}：代码同步失败 - ${(error as Error).message}`, false),
        record: item,
      });
      continue;
    }
    succeededIds.add(item.id);
    const resourceChanged = pending.includes(item);
    results.push({
      task: fakeTask(
`${item.name}：${resourceChanged ? '资源与代码均已同步' : '资源未变化，代码已重打'}`,
      ),
      record: { ...item, lastAssetSyncAt: syncedAt, assetDigest: digest, assetPipelineVersion: ASSET_PIPELINE_VERSION },
    });
  }

  const latest = await readProject(projectId);
  const updatedExports = latest.exports.map((item) => {
    if (!succeededIds.has(item.id)) return item;
    return { ...item, lastAssetSyncAt: syncedAt, assetDigest: digest, assetPipelineVersion: ASSET_PIPELINE_VERSION };
  });
  await writeProject({ ...latest, exports: updatedExports });
  await touchAssets(projectId, digest, mode);
  return results;
}

/**
 * 重新打包单个导出工程的代码包，写入已有工程（不复制工程、不重建资源）。
 *
 */
async function runCodeSync(
  framework: string,
  project: ProjectPaths,
  projectId: string,
  item: ExportRecord,
): Promise<void> {
  const dir = exportDirOf(project, item);
  if (item.type === 'web') {
    const args = ['--game-dir', project.gameDir, '--out', dir, '--framework', framework, '--code-only'];
    if (item.meta?.base) args.push('--base', item.meta.base);
    await runTask(framework, `更新 Web 代码：${item.name}`, 'build-web.mjs', args);
  } else if (item.type === 'weixin') {
    const args = ['--game-dir', project.gameDir, '--out', dir, '--framework', framework, '--code-only'];
    if (item.meta?.cdn) args.push('--cdn', item.meta.cdn);
    if (item.meta?.appid) args.push('--appid', item.meta.appid);
    await runTask(framework, `更新微信代码：${item.name}`, 'build-weixin.mjs', args);
  } else if (item.type === 'native') {
    const args = ['--game-dir', project.gameDir, '--out', dir, '--framework', framework, '--code-only'];
    await runTask(framework, `更新 Native 代码：${item.name}`, 'build-native.mjs', args);
  } else if (item.type === 'windows' || item.type === 'macos') {
    const args = [
      '--platform',
      item.type,
      '--game-dir',
      project.gameDir,
      '--out',
      dir,
      '--framework',
      framework,
      '--code-only',
    ];
    await runTask(
      framework,
      item.type === 'windows' ? `更新 Windows 绿色版代码：${item.name}` : `更新 macOS 绿色版代码：${item.name}`,
      'export-desktop-portable.mjs',
      args,
    );
  } else if (item.type === 'ios') {
    const args = ['--game-dir', project.gameDir, '--out', dir, '--framework', framework, '--code-only'];
    await runTask(framework, `更新 iOS 代码：${item.name}`, 'export-ios-project.mjs', args);
  } else if (item.type === 'android') {
    const args = ['--game-dir', project.gameDir, '--out', dir, '--framework', framework, '--code-only'];
    await runTask(framework, `更新 Android 代码：${item.name}`, 'export-android-project.mjs', args);

  } else {
    throw new Error(`不支持的导出类型：${String(item.type)}`);
  }
}

/** 将项目 assets/ 同步到 games/<slug>/public/，确保 Web 预览与「刷新画面」拿到最新 UGUI 配置与资源 */
export async function syncPreviewAssets(projectId: string): Promise<void> {
  const framework = requireFrameworkRoot();
  const project = await projectPaths(projectId);
  const webPublic = path.join(project.gameDir, 'public');
  await runTask(framework, '同步预览资源', 'asset-pipeline/pipeline.mjs', pipelineArgs(project, { webPublic }));
}

/** 为「本地预览 → 原生窗口运行」快速构建临时 Native 包（不污染 project.json 导出记录） */
export async function buildQuickNativeBundle(projectId: string): Promise<string> {
  const framework = requireFrameworkRoot();
  const project = await projectPaths(projectId);
  const webPublic = path.join(project.gameDir, 'public');
  const outDir = path.join(project.exportsDir, '.native-preview');
  await runTask(framework, '同步原生预览资源', 'asset-pipeline/pipeline.mjs', pipelineArgs(project, { webPublic }));
  await runTask(framework, '构建原生预览包', 'build-native.mjs', [
    '--game-dir',
    project.gameDir,
    '--out',
    outDir,
    '--framework',
    framework,
  ]);
  return outDir;
}

/** 为已导出的 Android Studio 工程直接编译 APK */
export async function buildAndroidApk(
  projectId: string,
  exportId: string,
): Promise<{ task: TaskResult; apkPath?: string }> {
  const framework = requireFrameworkRoot();
  const settings = await loadSettings();
  const project = await projectPaths(projectId);
  const record = await readProject(projectId);
  const target = record.exports.find((item) => item.id === exportId);
  if (!target || target.type !== 'android') throw new Error('Android 导出记录不存在');

  const outDir = exportDirOf(project, target);
  if (!existsSync(outDir)) throw new Error(`Android 工程目录不存在：${outDir}`);

  const args = [
    '--out',
    outDir,
    '--framework',
    framework,
    '--name',
    target.name,
    '--build-apk-only',
  ];
  if (settings.cppEngineDir) args.push('--cpp-engine', settings.cppEngineDir);
  if (settings.androidNdkPath) args.push('--ndk-dir', settings.androidNdkPath);
  if (settings.androidJdkPath) args.push('--jdk-dir', settings.androidJdkPath);
  if (settings.androidSdkPath) args.push('--sdk-dir', settings.androidSdkPath);

  const task = await runTask(framework, `编译 APK：${target.name}`, 'export-android-project.mjs', args);
  const safeAppName = target.name.replace(/[^A-Za-z0-9_-]/g, '') || 'HaoGame';
  const expectedApk = path.join(outDir, `${safeAppName}-debug.apk`);
  const apkPath = existsSync(expectedApk) ? expectedApk : undefined;

  if (apkPath) {
    const latest = await readProject(projectId);
    const updatedExports = latest.exports.map((item) =>
      item.id === exportId ? { ...item, meta: { ...(item.meta ?? {}), apkPath } } : item,
    );
    await writeProject({ ...latest, exports: updatedExports });
  }
  return { task, apkPath };
}

/** 导出完整工作区（框架 + 当前项目），便于备份 / 交接 */
export async function exportWorkspace(projectId: string, targetDir: string): Promise<TaskResult> {
  const framework = requireFrameworkRoot();
  const project = await projectPaths(projectId);
  const out = path.resolve(targetDir);
  return runTask(framework, '导出完整工作区', 'export-workspace.mjs', [
    '--project',
    project.dir,
    '--out',
    out,
    '--framework',
    framework,
    '--force',
  ]);
}
