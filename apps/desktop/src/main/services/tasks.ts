import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { LogStream, TaskLogChunk, TaskResult } from '../../shared/types';
import { runNode, type NodeRunHandle } from './node-runner';

interface RunningTask {
  id: string;
  label: string;
  startedAt: number;
  handle: NodeRunHandle;
  pending: Array<{ stream: LogStream; line: string }>;
  timer: NodeJS.Timeout | null;
}

export interface StartTaskOptions {
  label: string;
  script: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
}

const FLUSH_MS = 60;
const MAX_LINES_PER_CHUNK = 400;

/**
 * 任务调度：串行化同一时刻的写操作由调用方决定，这里只负责
 * 子进程生命周期 + 日志节流 + 完成事件。
 */
class TaskManager extends EventEmitter {
  private readonly running = new Map<string, RunningTask>();
  private readonly externalPending = new Map<string, Array<{ stream: LogStream; line: string }>>();
  private readonly externalTimers = new Map<string, NodeJS.Timeout>();

  start(options: StartTaskOptions): Promise<TaskResult> {
    const id = randomUUID();
    const startedAt = Date.now();
    const handle = runNode({
      script: options.script,
      args: options.args,
      cwd: options.cwd,
      env: options.env,
      onLine: (line, stream) => this.push(id, stream, line),
    });

    const task: RunningTask = { id, label: options.label, startedAt, handle, pending: [], timer: null };
    this.running.set(id, task);

    const command = `${options.script} ${(options.args ?? []).join(' ')}`.trim();
    this.push(id, 'system', `[client] 任务开始：${options.label}`);
    this.push(id, 'system', `[client] $ ${command}`);

    return handle.promise.then(({ code, signal }) => {
      this.flush(id);
      const result: TaskResult = {
        taskId: id,
        ok: code === 0,
        code,
        signal: signal ?? null,
        startedAt,
        endedAt: Date.now(),
        summary: code === 0 ? `${options.label} 完成` : `${options.label} 失败（exit=${code ?? 'null'}）`,
      };
      this.running.delete(id);
      this.emit('done', result);
      return result;
    });
  }

  cancel(taskId: string): boolean {
    const task = this.running.get(taskId);
    if (!task) return false;
    task.handle.cancel();
    return true;
  }

  list(): Array<{ id: string; label: string; startedAt: number }> {
    return [...this.running.values()].map(({ id, label, startedAt }) => ({ id, label, startedAt }));
  }

  cancelAll(): void {
    for (const task of this.running.values()) task.handle.cancel();
  }

  /** 供预览 / 原生运行器 / 游戏 console 等非一次性任务向底部「任务日志」推送实时日志 */
  log(sourceId: string, stream: LogStream, lines: string | string[]): void {
    const items = Array.isArray(lines) ? lines : [lines];
    const queue = this.externalPending.get(sourceId) ?? [];
    for (const line of items) {
      if (!line) continue;
      queue.push({ stream, line });
    }
    if (queue.length === 0) return;
    this.externalPending.set(sourceId, queue);
    if (queue.length >= MAX_LINES_PER_CHUNK) {
      this.flushExternal(sourceId);
      return;
    }
    if (!this.externalTimers.has(sourceId)) {
      const timer = setTimeout(() => this.flushExternal(sourceId), FLUSH_MS);
      timer.unref?.();
      this.externalTimers.set(sourceId, timer);
    }
  }

  private flushExternal(sourceId: string): void {
    const timer = this.externalTimers.get(sourceId);
    if (timer) {
      clearTimeout(timer);
      this.externalTimers.delete(sourceId);
    }
    const pending = this.externalPending.get(sourceId);
    if (!pending || pending.length === 0) return;
    this.externalPending.delete(sourceId);

    const grouped = new Map<LogStream, string[]>();
    for (const item of pending) {
      const list = grouped.get(item.stream) ?? [];
      list.push(item.line);
      grouped.set(item.stream, list);
    }
    const at = Date.now();
    for (const [stream, lines] of grouped) {
      this.emit('log', { taskId: sourceId, stream, lines, at } satisfies TaskLogChunk);
    }
  }

  onLog(listener: (chunk: TaskLogChunk) => void): () => void {
    this.on('log', listener);
    return () => this.off('log', listener);
  }

  onDone(listener: (result: TaskResult) => void): () => void {
    this.on('done', listener);
    return () => this.off('done', listener);
  }

  private push(taskId: string, stream: LogStream, line: string): void {
    const task = this.running.get(taskId);
    if (!task) return;
    task.pending.push({ stream, line });
    if (task.pending.length >= MAX_LINES_PER_CHUNK) {
      this.flush(taskId);
      return;
    }
    if (!task.timer) {
      task.timer = setTimeout(() => this.flush(taskId), FLUSH_MS);
      task.timer.unref?.();
    }
  }

  private flush(taskId: string): void {
    const task = this.running.get(taskId);
    if (!task) return;
    if (task.timer) {
      clearTimeout(task.timer);
      task.timer = null;
    }
    if (task.pending.length === 0) return;

    const grouped = new Map<LogStream, string[]>();
    for (const item of task.pending) {
      const lines = grouped.get(item.stream) ?? [];
      lines.push(item.line);
      grouped.set(item.stream, lines);
    }
    task.pending = [];

    for (const [stream, lines] of grouped) {
      this.emit('log', { taskId, stream, lines, at: Date.now() } satisfies TaskLogChunk);
    }
  }
}

export const tasks = new TaskManager();
