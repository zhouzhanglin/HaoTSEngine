import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { NativeRunInfo } from '../../shared/types';
import { loadSettings } from '../settings';
import { resolveNativeRunnerPath } from './framework';
import { getProcessRssBytes } from './process-memory';
import { tasks } from './tasks';

interface NativeSession {
  child: ChildProcess;
  projectId: string;
  exportId?: string;
  bundleDir: string;
  runnerPath: string;
  logs: string[];
  startedAt: number;
}

let session: NativeSession | null = null;

export interface StartNativeOptions {
  projectId: string;
  exportId?: string;
  bundleDir: string;
  width?: number;
  height?: number;
}

export async function startNativeRunner(options: StartNativeOptions): Promise<NativeRunInfo> {
  stopNativeRunner();

  const settings = await loadSettings();
  const runnerPath = resolveNativeRunnerPath(settings.nativeRunnerPath);
  if (!runnerPath) {
    throw new Error(
      '找不到原生运行器 hao_runner。\n请在「设置」中指定 HaoEngineCpp/build/hao_runner 路径，或先编译 HaoEngineCpp。',
    );
  }
  if (!existsSync(path.join(options.bundleDir, 'game.js'))) {
    throw new Error(`原生包缺少 game.js：${options.bundleDir}`);
  }

  const args = ['--bundle', options.bundleDir];
  if (options.width && options.width > 0) args.push('--width', String(Math.round(options.width)));
  if (options.height && options.height > 0) args.push('--height', String(Math.round(options.height)));

  const child = spawn(runnerPath, args, {
    cwd: options.bundleDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const startCmd = `[native] $ ${runnerPath} ${args.join(' ')}`;
  const logs: string[] = [startCmd];
  tasks.log('native', 'system', startCmd);

  const pushText = (stream: 'stdout' | 'stderr') => (chunk: Buffer | string) => {
    const forwarded: string[] = [];
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      logs.push(line);
      if (logs.length > 400) logs.splice(0, logs.length - 400);
      forwarded.push(`[native] ${line}`);
    }
    if (forwarded.length > 0) tasks.log('native', stream, forwarded);
  };

  child.stdout?.on('data', pushText('stdout'));
  child.stderr?.on('data', pushText('stderr'));

  const current: NativeSession = {
    child,
    projectId: options.projectId,
    exportId: options.exportId,
    bundleDir: options.bundleDir,
    runnerPath,
    logs,
    startedAt: Date.now(),
  };
  session = current;

  child.on('exit', (code, signal) => {
    const exitMsg = `[native] 进程退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}）`;
    logs.push(exitMsg);
    tasks.log('native', code && code !== 0 ? 'stderr' : 'system', exitMsg);
    if (session?.child === child) session = null;
  });

  // 短暂确认进程未立即启动失败（例如缺少动态库 / 参数错误）
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };
    child.once('error', (err) => done(err));
    child.once('exit', (code) => {
      if (code !== 0) {
        done(new Error(`hao_runner 启动失败（code=${code ?? 'null'}）：\n${logs.slice(-20).join('\n')}`));
      } else {
        done();
      }
    });
    const timer = setTimeout(() => done(), 450);
    timer.unref?.();
  });

  const memoryRssBytes = await getProcessRssBytes(child.pid);
  return {
    projectId: current.projectId,
    exportId: current.exportId,
    bundleDir: current.bundleDir,
    runnerPath: current.runnerPath,
    pid: child.pid,
    logs: current.logs,
    memoryRssBytes,
  };
}

export function stopNativeRunner(): void {
  if (!session) return;
  const { child } = session;
  session = null;
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, 2000);
    timer.unref?.();
  }
}

export async function nativeRunnerState(): Promise<NativeRunInfo | null> {
  if (!session) return null;
  const current = session;
  const memoryRssBytes = await getProcessRssBytes(current.child.pid);
  if (session !== current) return null;
  return {
    projectId: current.projectId,
    exportId: current.exportId,
    bundleDir: current.bundleDir,
    runnerPath: current.runnerPath,
    pid: current.child.pid,
    logs: current.logs,
    memoryRssBytes,
  };
}
