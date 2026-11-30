import { Boxes, Clock3, FolderOpen, Trash2, Layers } from 'lucide-react';
import type { ProjectSummary } from '../../shared/types';
import { relativeTime, shortenPath, VARIANT_LABEL } from '../lib/format';
import { Badge } from './ui';

export function ProjectCard({
  project,
  onOpen,
  onRemove,
}: {
  project: ProjectSummary;
  onOpen: () => void;
  onRemove: () => void;
}): JSX.Element {
  return (
    <div className="group relative overflow-hidden rounded-2xl border border-white/[0.06] bg-ink-900/60 transition-all duration-200 hover:-translate-y-0.5 hover:border-accent-cyan/25 hover:shadow-glow">
      <div className="pointer-events-none absolute inset-0 bg-card-sheen opacity-70" />
      <div className="pointer-events-none absolute -right-10 -top-12 h-32 w-32 rounded-full bg-accent-gradient opacity-[0.16] blur-2xl transition-opacity duration-300 group-hover:opacity-30" />

      <button type="button" onClick={onOpen} className="relative block w-full p-5 text-left">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-[16px] font-medium text-[#E6EDF3]">{project.name}</div>
            <div className="mono mt-0.5 truncate text-[11px] text-[#5C6B7A]">{project.slug}</div>
          </div>
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-accent-cyan">
            <Boxes size={15} />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          <Badge tone="text-accent-cyan border-accent-cyan/25 bg-accent-cyan/10">
            <Layers size={10} /> {project.assetCount} 个资源
          </Badge>
          <Badge>
            <FolderOpen size={10} /> {project.exportCount} 个导出
          </Badge>
          {project.unityVariants.map((variant) => (
            <Badge key={variant} tone="text-accent-violet border-accent-violet/25 bg-accent-violet/10">
              {VARIANT_LABEL[variant] ?? variant}
            </Badge>
          ))}
        </div>

        <div className="mt-4 flex items-center gap-1.5 text-[11px] text-[#5C6B7A]">
          <Clock3 size={11} />
          最近导出 {relativeTime(project.lastExportAt)}
        </div>
        <div className="mono mt-1 truncate text-[10.5px] text-[#39434F]">{shortenPath(project.dir, 48)}</div>
      </button>

      <div className="relative flex items-center justify-between border-t border-white/[0.05] px-3 py-2">
        <button
          type="button"
          onClick={onOpen}
          className="rounded-lg px-2 py-1 text-[11px] text-[#9AA7B4] transition-colors hover:bg-white/[0.06] hover:text-[#E6EDF3]"
        >
          打开项目
        </button>
        <button
          type="button"
          onClick={onRemove}
          className="rounded-lg p-1.5 text-[#5C6B7A] opacity-0 transition-all hover:bg-danger/10 hover:text-danger group-hover:opacity-100"
          title="移到废纸篓"
        >
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  );
}
