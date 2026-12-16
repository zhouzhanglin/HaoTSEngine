import { ChevronDown, ChevronUp, Loader2, Square, Trash2, Terminal } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { api } from '../lib/ipc';
import type { LogEntry, RunningTask } from '../lib/useTaskLog';
import { Button } from './ui';

const STREAM_COLOR: Record<string, string> = {
  stdout: 'text-[#C7D2DE]',
  stderr: 'text-[#FCA5A5]',
  system: 'text-accent-cyan/80',
};

export function TaskDrawer({
  open,
  onToggle,
  entries,
  running,
  onClear,
}: {
  open: boolean;
  onToggle: () => void;
  entries: LogEntry[];
  running: RunningTask[];
  onClear: () => void;
}): JSX.Element {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const paused = useRef(false);

  useEffect(() => {
    if (!open || paused.current) return;
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [entries, open]);

  const errors = entries.filter((entry) => entry.stream === 'stderr').length;

  return (
    <div className="shrink-0 border-t border-white/[0.06] bg-ink-950/80 backdrop-blur-xl">
      <div className="flex h-10 items-center gap-3 px-4">
        <button
          type="button"
          onClick={onToggle}
          className="flex items-center gap-2 text-[12px] text-[#9AA7B4] transition-colors hover:text-[#E6EDF3]"
        >
          {open ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          <Terminal size={13} />
          任务日志
        </button>

        {running.length > 0 ? (
          <span className="flex items-center gap-1.5 text-[11px] text-accent-cyan">
            <Loader2 size={12} className="animate-spin" />
            {running[0].label}
            {running.length > 1 ? ` +${running.length - 1}` : ''}
          </span>
        ) : (
          <span className="text-[11px] text-[#5C6B7A]">
            {entries.length > 0 ? `${entries.length} 行日志` : '空闲'}
          </span>
        )}

        {errors > 0 ? <span className="text-[11px] text-danger">{errors} 行错误</span> : null}

        <div className="ml-auto flex items-center gap-1">
          {running.map((task) => (
            <Button
              key={task.id}
              variant="subtle"
              className="h-7 px-2 text-[11px]"
              icon={<Square size={11} />}
              onClick={() => void api.tasks.cancel(task.id)}
            >
              取消
            </Button>
          ))}
          <Button variant="subtle" className="h-7 px-2" icon={<Trash2 size={12} />} onClick={onClear}>
            清空
          </Button>
        </div>
      </div>

      {open ? (
        <div
          className="mono h-[260px] overflow-auto border-t border-white/[0.04] px-4 py-2 text-[11.5px] leading-[1.7]"
          onMouseEnter={() => {
            paused.current = true;
          }}
          onMouseLeave={() => {
            paused.current = false;
          }}
        >
          {entries.length === 0 ? (
            <div className="py-8 text-center text-[#5C6B7A]">导出、资源管线、Web / Native 游戏预览日志会实时显示在这里</div>
          ) : (
            entries.map((entry) => (
              <div key={entry.key} className="flex gap-3">
                <span className="shrink-0 text-[#39434F]">
                  {new Date(entry.at).toLocaleTimeString('zh-CN', { hour12: false })}
                </span>
                <span className={`whitespace-pre-wrap break-all ${STREAM_COLOR[entry.stream] ?? ''}`}>
                  {entry.text}
                </span>
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>
      ) : null}
    </div>
  );
}
