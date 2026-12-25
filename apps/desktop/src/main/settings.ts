import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AppSettings } from '../shared/types';
import { defaultProjectsRoot, settingsFilePath, userDataPath } from './paths';

export const DEFAULT_SETTINGS: AppSettings = {
  projectsRoot: defaultProjectsRoot(),
  // 空字符串 = 导出到 <项目>/exports/ 下；填了才作为统一导出根目录
  defaultExportRoot: '',
  // 空字符串 = 自动探测内置 native-runner 或同级 HaoEngineCpp/build/hao_runner
  nativeRunnerPath: '',
  // 空字符串 = 自动向上探测 HaoEngineCpp 源码目录（导出 iOS / Android 工程用）
  cppEngineDir: '',
  // 空字符串 = 自动探测 Android NDK / JDK 17 / Android SDK
  androidNdkPath: '',
  androidJdkPath: '',
  androidSdkPath: '',
  digestMode: 'fast',
  concurrency: 4,
  logLimit: 4000,
  autoSyncAssets: false,
  previewDevice: 'auto',
  previewLandscape: false,
  exportTab: 'web',
};

let cached: AppSettings | null = null;

function normalize(raw: Partial<AppSettings> | undefined): AppSettings {
  const merged = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
  return {
    projectsRoot: merged.projectsRoot || DEFAULT_SETTINGS.projectsRoot,
    defaultExportRoot: merged.defaultExportRoot || DEFAULT_SETTINGS.defaultExportRoot,
    nativeRunnerPath: typeof merged.nativeRunnerPath === 'string' ? merged.nativeRunnerPath.trim() : '',
    cppEngineDir: typeof merged.cppEngineDir === 'string' ? merged.cppEngineDir.trim() : '',
    androidNdkPath: typeof merged.androidNdkPath === 'string' ? merged.androidNdkPath.trim() : '',
    androidJdkPath: typeof merged.androidJdkPath === 'string' ? merged.androidJdkPath.trim() : '',
    androidSdkPath: typeof merged.androidSdkPath === 'string' ? merged.androidSdkPath.trim() : '',
    digestMode: merged.digestMode === 'sha1' ? 'sha1' : 'fast',
    concurrency: Math.min(16, Math.max(1, Number(merged.concurrency) || 4)),
    logLimit: Math.min(50000, Math.max(500, Number(merged.logLimit) || 4000)),
    autoSyncAssets: Boolean(merged.autoSyncAssets),
    previewDevice:
      typeof merged.previewDevice === 'string' && merged.previewDevice
        ? merged.previewDevice
        : DEFAULT_SETTINGS.previewDevice,
    previewLandscape: Boolean(merged.previewLandscape),
    exportTab:
      merged.exportTab === 'weixin' ||
      merged.exportTab === 'windows' ||
      merged.exportTab === 'macos' ||
      merged.exportTab === 'ios' ||
      merged.exportTab === 'android'
        ? merged.exportTab
        : 'web',
  };
}

export async function loadSettings(): Promise<AppSettings> {
  if (cached) return cached;
  try {
    const text = await readFile(settingsFilePath(), 'utf8');
    cached = normalize(JSON.parse(text));
  } catch {
    cached = { ...DEFAULT_SETTINGS };
  }
  return cached;
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const current = await loadSettings();
  const next = normalize({ ...current, ...patch });
  await mkdir(path.dirname(settingsFilePath()), { recursive: true });
  const tmp = `${settingsFilePath()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  await rename(tmp, settingsFilePath());
  cached = next;
  return next;
}

export function currentSettings(): AppSettings {
  return cached ?? { ...DEFAULT_SETTINGS };
}
