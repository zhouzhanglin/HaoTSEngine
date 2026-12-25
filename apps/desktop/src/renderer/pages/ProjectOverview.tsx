import {
  ArrowUpRight,
  FolderOpen,
  Image as ImageIcon,
  Play,
  RefreshCw,
  ShieldCheck,
  UploadCloud,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { FrameworkInfo, ProjectRecord, ProjectSummary } from '../../shared/types';
import { Badge, Button, Card, SectionTitle, Spinner } from '../components/ui';
import { formatTime, relativeTime, shortenPath, TYPE_LABEL, TYPE_TONE } from '../lib/format';
import { api, errorMessage } from '../lib/ipc';

type Tab = 'overview' | 'assets' | 'export' | 'preview';

export function ProjectOverview({
  projectId,
  framework,
  onNavigate,
}: {
  projectId: string;
  framework: FrameworkInfo | null;
  onNavigate: (tab: Tab) => void;
}): JSX.Element {
  const [record, setRecord] = useState<ProjectRecord | null>(null);
  const [summary, setSummary] = useState<ProjectSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [nextRecord, list] = await Promise.all([api.projects.get(projectId), api.projects.list()]);
      setRecord(nextRecord);
      setSummary(list.find((item) => item.id === projectId) ?? null);
      setError('');
    } catch (loadError) {
      setError(errorMessage(loadError));
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function syncAssets(): Promise<void> {
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const results = await api.exports.sync(projectId);
      setMessage(results.map((item) => item.task.summary ?? '').join('；') || '没有需要同步的导出工程');
      await load();
    } catch (syncError) {
      setError(errorMessage(syncError));
    } finally {
      setBusy(false);
    }
  }

  async function changeAiDocsMode(): Promise<void> {
    if (!record) return;
    const mode = record.aiDocsMode === 'offline' ? 'shared' : 'offline';
    setBusy(true);
    setError('');
    setMessage('');
    try {
      setRecord(await api.projects.setAiDocsMode(projectId, mode));
      setMessage(mode === 'offline' ? '离线资料已同步到项目。' : '已切换到共享文档。');
    } catch (err) {
      setError(errorMessage(err));
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (!record) {
    return (
      <div className="flex h-full items-center justify-center">
        {error ? <div className="text-[12px] text-danger">{error}</div> : <Spinner label="读取项目…" />}
      </div>
    );
  }

  const recent = [...record.exports].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);

  return (
    <div className="h-full overflow-auto px-8 pb-10 pt-14">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <h1 className="text-[24px] font-semibold tracking-tight text-[#E6EDF3]">{record.name}</h1>
            <Badge tone="text-accent-cyan border-accent-cyan/25 bg-accent-cyan/10">{record.slug}</Badge>
          </div>
          <p className="text-[12px] text-[#5C6B7A]">
            创建于 {formatTime(record.createdAt)} · 最近更新 {relativeTime(record.updatedAt)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" icon={<FolderOpen size={13} />} onClick={() => void api.projects.openFolder(projectId)}>
            打开项目文件夹
          </Button>
          <Button variant="ghost" icon={<RefreshCw size={13} />} onClick={() => void load()}>
            刷新
          </Button>
        </div>
      </div>

      {error ? (
        <div className="mt-4 rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] text-[#FCA5A5]">
          {error}
        </div>
      ) : null}
      {message ? (
        <div className="mt-4 rounded-xl border border-ok/25 bg-ok/10 px-3 py-2 text-[12px] text-ok">{message}</div>
      ) : null}

      <div className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="资源条目" value={`${summary?.assetCount ?? 0}`} hint="manifest 中登记的资产" />
            <Metric label="图集页" value={`${summary?.atlasPages ?? 0}`} hint="自动打包的图集页数量" />
            <Metric label="导出工程" value={`${record.exports.length}`} hint="Web / 微信 / Native" />
            <Metric label="最近导出" value={relativeTime(summary?.lastExportAt)} hint="最后一次成功导出" />
          </div>

          <Card className="space-y-4">
            <SectionTitle title="快捷操作" subtitle="最常用的四条工作流" />
            <div className="grid gap-2 sm:grid-cols-2">
              <Action
                icon={<ImageIcon size={15} />}
                title="编辑资源"
                description="描述 / 标签 / 九宫格 / 图集 / 远程目录"
                onClick={() => onNavigate('assets')}
              />
              <Action
                icon={<UploadCloud size={15} />}
                title="导出工程"
                description="Web、微信、Windows / macOS、iOS、Android"
                onClick={() => onNavigate('export')}
              />
              <Action
                icon={<Play size={15} />}
                title="本地预览"
                description="启动 Vite dev server 并内嵌试玩"
                onClick={() => onNavigate('preview')}
              />
              <Action
                icon={<RefreshCw size={15} />}
                title="同步资源与代码"
                description="增量同步有变化的资源，并重打所有导出工程的代码包"
                loading={busy}
                onClick={() => void syncAssets()}
              />
            </div>
          </Card>

          <Card className="space-y-3">
            <SectionTitle title="AI 开发资料" subtitle="默认引用 Studio 共享文档，离线模式会复制到项目" />
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12px] text-[#A7B4C2]">
                当前模式：{record.aiDocsMode === 'offline' ? '离线资料' : '共享文档'}
              </span>
              <Button variant="subtle" onClick={() => void changeAiDocsMode()} disabled={busy}>
                {record.aiDocsMode === 'offline' ? '切换到共享' : '同步离线资料'}
              </Button>
            </div>
          </Card>

          <Card className="space-y-3">
            <SectionTitle
              title="导出时间线"
              subtitle="按类型分色；相对路径记录在 project.json 里，可随项目整体搬移"
              action={
                <Button variant="subtle" className="h-7 px-2 text-[11px]" onClick={() => onNavigate('export')}>
                  管理导出
                </Button>
              }
            />
            {recent.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/[0.08] px-4 py-8 text-center text-[12px] text-[#5C6B7A]">
                还没有导出记录。先在「导出」页生成一个 Web 工程。
              </div>
            ) : (
              <div className="space-y-1.5">
                {recent.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void api.exports.reveal(projectId, item.id)}
                    className="flex w-full items-center gap-3 rounded-xl border border-white/[0.05] bg-ink-950/40 px-3 py-2.5 text-left transition-colors hover:border-white/[0.12] hover:bg-white/[0.03]"
                  >
                    <Badge tone={TYPE_TONE[item.type]} className="shrink-0">
                      {TYPE_LABEL[item.type]}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-[12.5px] text-[#E6EDF3]">{item.name}</span>
                    <span className="mono hidden max-w-[240px] truncate text-[10.5px] text-[#5C6B7A] md:block">
                      {shortenPath(item.relPath, 40)}
                    </span>
                    <span className="shrink-0 text-[10.5px] text-[#5C6B7A]">{relativeTime(item.createdAt)}</span>
                    <ArrowUpRight size={12} className="shrink-0 text-[#39434F]" />
                  </button>
                ))}
              </div>
            )}
          </Card>
        </div>

        <div className="space-y-4">
          <Card className="space-y-3">
            <SectionTitle title="项目信息" />
            <Info label="项目路径" value={summary?.dir ?? ''} mono />
            <Info label="框架版本" value={record.frameworkVersion || framework?.version || '—'} />
            <Info label="资源摘要" value={`${record.assets.digest.slice(0, 12)} · ${record.assets.mode}`} mono />
            <Info label="摘要时间" value={formatTime(record.assets.digestAt)} />
          </Card>

          <Card className="space-y-2.5">
            <SectionTitle title="健康检查" subtitle="导出前的环境自检" />
            <Health ok={Boolean(framework?.nodeModules)} label="构建依赖（esbuild / vite）" />

            <Health ok={record.exports.length > 0} label="至少一个导出工程" />
          </Card>
        </div>
      </div>
    </div>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint: string }): JSX.Element {
  return (
    <div className="rounded-xl border border-white/[0.06] bg-ink-900/60 px-4 py-3">
      <div className="text-[11px] text-[#5C6B7A]">{label}</div>
      <div className="mt-1 text-[20px] font-medium tracking-tight text-[#E6EDF3]">{value}</div>
      <div className="mt-0.5 text-[10.5px] text-[#39434F]">{hint}</div>
    </div>
  );
}

function Action({
  icon,
  title,
  description,
  loading,
  onClick,
}: {
  icon: JSX.Element;
  title: string;
  description: string;
  loading?: boolean;
  onClick: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={loading}
      className="group flex items-start gap-3 rounded-xl border border-white/[0.06] bg-ink-950/40 px-3.5 py-3 text-left transition-all hover:border-accent-cyan/25 hover:bg-white/[0.03] disabled:opacity-50"
    >
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-accent-cyan transition-colors group-hover:border-accent-cyan/30">
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-[13px] text-[#E6EDF3]">{title}</span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-[#5C6B7A]">{description}</span>
      </span>
    </button>
  );
}

function Info({ label, value, mono = false }: { label: string; value: string; mono?: boolean }): JSX.Element {
  return (
    <div className="space-y-0.5">
      <div className="text-[10.5px] uppercase tracking-wider text-[#39434F]">{label}</div>
      <div className={`break-all text-[12px] text-[#C7D2DE] ${mono ? 'mono' : ''}`}>{value || '—'}</div>
    </div>
  );
}

function Health({ ok, label }: { ok: boolean; label: string }): JSX.Element {
  return (
    <div className="flex items-center gap-2 text-[12px]">
      <ShieldCheck size={13} className={ok ? 'text-ok' : 'text-warn'} />
      <span className={ok ? 'text-[#C7D2DE]' : 'text-warn'}>{label}</span>
      <span className="ml-auto text-[10.5px] text-[#5C6B7A]">{ok ? '就绪' : '缺失'}</span>
    </div>
  );
}
