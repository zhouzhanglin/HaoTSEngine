import { useEffect, useRef, useState } from 'react';
import type { LogStream } from '../../shared/types';
import { api } from './ipc';

export interface LogEntry {
  key: number;
  taskId: string;
  stream: LogStream;
  text: string;
  at: number;
}

export interface RunningTask {
  id: string;
  label: string;
  startedAt: number;
}

/** 全局任务日志：订阅主进程推送，按行截断保留 */
export function useTaskLog(limit = 4000): {
  entries: LogEntry[];
  running: RunningTask[];
  clear: () => void;
} {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [running, setRunning] = useState<RunningTask[]>([]);
  const counter = useRef(0);

  useEffect(() => {
    const offLog = api.tasks.onLog((chunk) => {
      setEntries((prev) => {
        const next = prev.slice();
        for (const line of chunk.lines) {
          counter.current += 1;
          next.push({ key: counter.current, taskId: chunk.taskId, stream: chunk.stream, text: line, at: chunk.at });
        }
        return next.length > limit ? next.slice(next.length - limit) : next;
      });
    });

    const refresh = () => {
      void api.tasks.running().then(setRunning).catch(() => setRunning([]));
    };
    const offDone = api.tasks.onDone(refresh);
    refresh();
    const timer = window.setInterval(refresh, 1500);
    return () => {
      offLog();
      offDone();
      window.clearInterval(timer);
    };
  }, [limit]);

  return { entries, running, clear: () => setEntries([]) };
}
