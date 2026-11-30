import { spawn } from 'node:child_process';
import type { LogStream } from '../../shared/types';

export interface NodeRunOptions {
  script: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  onLine?: (line: string, stream: LogStream) => void;
}

export interface NodeRunHandle {
  promise: Promise<{ code: number | null; signal: NodeJS.Signals | null; pid?: number }>;
  cancel: () => void;
  pid: number | undefined;
}

/**
 * 用 Electron 自带的 Node 执行 `tools/*.mjs`。
 *
 * `ELECTRON_RUN_AS_NODE=1` 让 Electron 可执行文件退化成纯 Node 运行时，
 * 于是安装包里不需要再带一份独立的 node。
 */
export function runNode(options: NodeRunOptions): NodeRunHandle {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    NODE_OPTIONS: '',
    FORCE_COLOR: '0',
    ...options.env,
  };

  const child = spawn(process.execPath, [options.script, ...(options.args ?? [])], {
    cwd: options.cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const handleLine = options.onLine ?? (() => {});
  let stdoutBuffer = '';
  let stderrBuffer = '';

  const emit = (buffer: string, stream: LogStream, flush = false): string => {
    const parts = buffer.split(/\r\n|\n|\r/);
    const rest = flush ? '' : (parts.pop() ?? '');
    for (const line of parts) {
      if (line.length > 0) handleLine(line, stream);
    }
    return rest;
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdoutBuffer = emit(stdoutBuffer + chunk, 'stdout');
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderrBuffer = emit(stderrBuffer + chunk, 'stderr');
  });

  let cancelled = false;
  const cancel = () => {
    if (cancelled || child.killed) return;
    cancelled = true;
    handleLine('[client] 已请求取消任务，正在结束子进程…', 'system');
    child.kill('SIGTERM');
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, 3000);
    timer.unref?.();
  };

  const promise = new Promise<{ code: number | null; signal: NodeJS.Signals | null; pid?: number }>(
    (resolve) => {
      child.on('error', (error) => {
        handleLine(`[client] 子进程启动失败：${error.message}`, 'stderr');
        resolve({ code: null, signal: null, pid: child.pid });
      });
      child.on('close', (code, signal) => {
        emit(stdoutBuffer, 'stdout', true);
        emit(stderrBuffer, 'stderr', true);
        stdoutBuffer = '';
        stderrBuffer = '';
        handleLine(`[client] 进程结束：exit=${code ?? 'null'}${signal ? ` signal=${signal}` : ''}`, 'system');
        resolve({ code, signal, pid: child.pid });
      });
    },
  );

  return { promise, cancel, pid: child.pid };
}
