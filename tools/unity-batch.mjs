/**
 * 用 batchmode 调起 Unity 执行一个 Editor 方法，等它跑完并返回退出码。
 *
 * 为什么要它：有些事只能在 Unity 里做（导入 glTF、生成 Prefab、烘焙），
 * Node 侧只能「把源文件放好 + 调起来 + 读日志」。
 *
 * 找 Unity 的顺序：
 *   1. 环境变量 `UNITY_PATH`
 *   2. `-unity <path>` 参数
 *   3. 工程 `ProjectSettings/ProjectVersion.txt` 对应版本的 Hub 安装路径
 *   4. `/Applications/Unity/Unity.app/Contents/MacOS/Unity`
 *
 * 用法：
 *   node tools/unity-batch.mjs --project unity6-bridge --method HaoTS.Editor.HaoTSGltfImport.ImportBatch
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { root } from './unity-projects.mjs';

/** 工程要求的编辑器版本（读 ProjectVersion.txt） */
export async function projectVersion(project) {
  try {
    const text = await readFile(path.join(root, project, 'ProjectSettings/ProjectVersion.txt'), 'utf8');
    return /m_EditorVersion:\s*(\S+)/.exec(text)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** 扫一遍本机装了哪些 Unity（Hub 布局 + 独立安装） */
export function installedEditors() {
  const found = [];
  const push = (executable, version) => {
    if (executable && version && !found.some((item) => item.version === version)) {
      found.push({ executable, version });
    }
  };

  // 独立安装：/Applications/Unity/<version>/Unity.app 或 /Applications/Unity/Unity.app
  const standaloneRoot = '/Applications/Unity';
  if (existsSync(standaloneRoot)) {
    for (const entry of readdirSync(standaloneRoot)) {
      if (entry === 'Unity.app') {
        const executable = path.join(standaloneRoot, entry, 'Contents/MacOS/Unity');
        if (existsSync(executable)) push(executable, guessVersion(executable) ?? 'unknown');
        continue;
      }
      const executable = path.join(standaloneRoot, entry, 'Unity.app/Contents/MacOS/Unity');
      if (existsSync(executable)) push(executable, entry);
    }
  }

  // Hub：/Applications/Unity/Hub/Editor/<version>/Unity.app
  for (const hub of ['/Applications/Unity/Hub/Editor', `${process.env.HOME}/Applications/Unity/Hub/Editor`]) {
    if (!existsSync(hub)) continue;
    for (const entry of readdirSync(hub)) {
      const executable = path.join(hub, entry, 'Unity.app/Contents/MacOS/Unity');
      if (existsSync(executable)) push(executable, entry);
    }
  }

  // Linux 常见路径
  if (existsSync('/opt/unity/Editor/Unity')) push('/opt/unity/Editor/Unity', 'unknown');

  return found;
}

/** 从工程记录里反查独立安装的版本号（目录名不一定带版本） */
function guessVersion(executable) {
  const versionFile = path.join(path.dirname(executable), '../..', 'Resources/version.txt');
  try {
    if (!existsSync(versionFile)) return null;
    const text = readFileSync(versionFile, 'utf8');
    return /version:\s*(\S+)/.exec(text)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** 版本比较只看 major.minor（2022.3.62f3c1 ↔ 2022.3.62f3 视为同一代） */
function sameGeneration(a, b) {
  if (!a || !b) return false;
  const slice = (value) => value.split('.').slice(0, 2).join('.');
  return slice(a) === slice(b);
}

/**
 * 找到能开这个工程的编辑器。
 *
 * 为什么不能"随便找个 Unity 打开"：用 2022 开 6000 的工程会触发降级/损坏提示，
 * batchmode 下直接失败甚至改坏 Library。所以**版本代（major.minor）必须匹配**，
 * 找不到就抛 `EditorUnavailableError`，由调用方决定跳过还是报错。
 */
export class EditorUnavailableError extends Error {
  constructor(project, required) {
    super(
      `工程 ${project} 需要 Unity ${required}，本机没有装这一代。\n` +
        '  已装的：' +
        (installedEditors().map((item) => item.version).join(', ') || '（未检测到）') +
        '\n  用 UNITY_PATH=/path/to/Unity 指定，或在有该版本的机器上执行。',
    );
    this.name = 'EditorUnavailableError';
    this.project = project;
    this.required = required;
  }
}

export async function resolveUnity(project, override) {
  const required = await projectVersion(project);
  const editors = installedEditors();

  if (override) {
    if (!existsSync(override)) throw new Error(`UNITY_PATH 指向的编辑器不存在：${override}`);
    return override;
  }

  const match = editors.find((item) => sameGeneration(item.version, required));
  if (match) return match.executable;

  throw new EditorUnavailableError(project, required ?? 'unknown');
}

/**
 * 工程是否正被编辑器打开。
 *
 * Unity 在工程根放 `Temp/UnityLockfile`；不先查的话，batchmode 会白启动 40 秒
 * 再抛 "another Unity instance is running with this project open"。
 */
export function isProjectLocked(project) {
  return existsSync(path.join(root, project, 'Temp/UnityLockfile'));
}

/** 跑一次 batchmode，返回 { code, log } */
export async function runUnity({ project, method, unity, timeoutMs = 20 * 60 * 1000, extraArgs = [] }) {
  // 先查版本：本机没有这一代编辑器时，「关掉 Unity 再来」是没用的建议
  const executable = await resolveUnity(project, unity);

  if (isProjectLocked(project)) {
    throw new Error(
      `工程 ${project} 正被 Unity 编辑器打开（Temp/UnityLockfile 存在）。\n` +
        '  关掉该工程的 Unity 窗口后重试；或复制一份工程给 batchmode 用。',
    );
  }
  const args = [
    '-batchmode',
    '-nographics',
    '-projectPath',
    path.join(root, project),
    '-executeMethod',
    method,
    // -executeMethod 之后的自定义参数会被 Unity 原样留给 C# 的 Environment.GetCommandLineArgs()
    ...extraArgs,
    '-logFile',
    '-',
  ];

  return new Promise((resolve) => {
    const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', (data) => chunks.push(data));
    child.stderr.on('data', (data) => chunks.push(data));

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? -1 : code, log: Buffer.concat(chunks).toString('utf8') });
    });
  });
}

// ---------------------------------------------------------------- CLI

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const project = argValue('--project', 'unity6-bridge');
  const method = argValue('--method', 'HaoTS.Editor.HaoTSGltfImport.ImportBatch');
  const skipIfUnavailable = args.includes('--skip-if-unavailable');
  const extraArgs = [];
  for (const flag of ['--scene', '--bundle']) {
    const value = argValue(flag, null);
    if (value) extraArgs.push(`-${flag.slice(2)}`, value);
  }

  let result;
  try {
    result = await runUnity({ project, method, unity: argValue('--unity', undefined), extraArgs });
  } catch (error) {
    if (skipIfUnavailable && error instanceof EditorUnavailableError) {
      console.warn(`[unity-batch] 跳过 ${project}：${error.message.split('\n')[0]}`);
      process.exit(0);
    }
    throw error;
  }

  console.log(result.log);
  console.log(`[unity-batch] ${project} / ${method} → 退出码 ${result.code}`);
  process.exit(result.code === 0 ? 0 : 1);
}
