import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { NativeRunInfo } from '../../shared/types';
import { loadSettings } from '../settings';
import { resolveNativeRunnerPath } from './framework';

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

  const logs: string[] = [`[native] $ ${runnerPath} ${args.join(' ')}`];
  const pushText = (chunk: Buffer | string) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      logs.push(line);
      if (logs.length > 400) logs.splice(0, logs.length - 400);
    }
  };

  child.stdout?.on('data', pushText);
  child.stderr?.on('data', pushText);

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
    logs.push(`[native] 进程退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}）`);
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

  return {
    projectId: current.projectId,
    exportId: current.exportId,
    bundleDir: current.bundleDir,
    runnerPath: current.runnerPath,
    pid: child.pid,
    logs: current.logs,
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

export function nativeRunnerState(): NativeRunInfo | null {
  if (!session) return null;
  return {
    projectId: session.projectId,
    exportId: session.exportId,
    bundleDir: session.bundleDir,
    runnerPath: session.runnerPath,
    pid: session.child.pid,
    logs: session.logs,
  };
}
