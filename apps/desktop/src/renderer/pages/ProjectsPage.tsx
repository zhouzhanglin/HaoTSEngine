import { FolderOpen, FolderSearch, Plus, RefreshCw, Search, Settings2, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FrameworkInfo, ProjectSummary, UnityVariant } from '../../shared/types';
import { ProjectCard } from '../components/ProjectCard';
import { Badge, Button, EmptyState, Field, Input, Modal, Segmented, Spinner } from '../components/ui';
import { api, errorMessage } from '../lib/ipc';

const VARIANT_OPTIONS: Array<{ value: UnityVariant; label: string }> = [
  { value: 'unity6', label: 'Unity 6' },
  { value: 'unity2022', label: 'Unity 2022' },
];

export function ProjectsPage({
  onOpen,
  onSettings,
  framework,
}: {
  onOpen: (id: string) => void;
  onSettings: () => void;
  framework: FrameworkInfo | null;
}): JSX.Element {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [rootDir, setRootDir] = useState('');
  const [variant, setVariant] = useState<UnityVariant>('unity6');
  const [creating, setCreating] = useState(false);
  const [opening, setOpening] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<ProjectSummary | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setProjects(await api.projects.list());
      setError('');
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return projects;
    return projects.filter(
      (project) =>
        project.name.toLowerCase().includes(keyword) || project.slug.toLowerCase().includes(keyword),
    );
  }, [projects, query]);

  async function pickRoot(): Promise<void> {
    const picked = await api.dialog.pickDirectory({ title: '选择项目存放目录' });
    if (picked) setRootDir(picked);
  }

  async function submitCreate(): Promise<void> {
    if (!name.trim()) {
      setError('请填写项目名称');
      return;
    }
    setCreating(true);
    setError('');
    try {
      const record = await api.projects.create({
        name: name.trim(),
        rootDir: rootDir.trim() || undefined,
        unityVariant: variant,
      });
      setCreateOpen(false);
      setName('');
      setRootDir('');
      await load();
      onOpen(record.id);
    } catch (createError) {
      setError(errorMessage(createError));
    } finally {
      setCreating(false);
    }
  }

  async function openExisting(): Promise<void> {
    const picked = await api.dialog.pickDirectory({ title: '选择已有项目目录（包含项目根目录）' });
    if (!picked) return;
    setOpening(true);
    setError('');
    try {
      const record = await api.projects.open(picked);
      await load();
      onOpen(record.id);
    } catch (openError) {
      setError(errorMessage(openError));
    } finally {
      setOpening(false);
    }
  }

  async function confirmRemove(): Promise<void> {
    if (!removeTarget) return;
    try {
      await api.projects.remove(removeTarget.id);
      setRemoveTarget(null);
      await load();
    } catch (removeError) {
      setError(errorMessage(removeError));
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-white/[0.05] px-8 pb-5 pt-14">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1.5">
            <h1 className="text-[26px] font-semibold tracking-tight text-[#E6EDF3]">项目</h1>
            <p className="text-[12px] text-[#5C6B7A]">
              每个项目拥有独立资源与三端导出记录；客户端内置完整框架，安装即可用。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#5C6B7A]" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索项目名称或标识"
                className="field w-56 pl-8"
              />
            </div>
            <Button variant="ghost" icon={<RefreshCw size={13} />} onClick={() => void load()}>
              刷新
            </Button>
            <Button variant="ghost" icon={<FolderOpen size={13} />} loading={opening} onClick={() => void openExisting()}>
              打开已有项目
            </Button>
            <Button variant="ghost" icon={<Settings2 size={13} />} onClick={onSettings}>
              设置
            </Button>
            <Button variant="primary" icon={<Plus size={14} />} onClick={() => setCreateOpen(true)}>
              新建项目
            </Button>
          </div>
        </div>

        {error ? (
          <div className="mt-4 rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] text-[#FCA5A5]">
            {error}
          </div>
        ) : null}
      </div>

      <div className="flex-1 overflow-auto px-8 py-6">
        {loading ? (
          <div className="flex h-40 items-center justify-center">
            <Spinner label="读取项目列表…" />
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Sparkles size={20} />}
            title={projects.length === 0 ? '还没有项目' : '没有匹配的项目'}
            description={
              projects.length === 0
                ? '创建第一个项目：它会自带独立的资源清单与三端入口，随后可编辑资源、导出 Web / 微信 / Unity 工程。'
                : '换个关键词试试，或清空搜索框。'
            }
            action={
              projects.length === 0 ? (
                <Button variant="primary" icon={<Plus size={14} />} onClick={() => setCreateOpen(true)}>
                  创建项目
                </Button>
              ) : null
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {filtered.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                onOpen={() => onOpen(project.id)}
                onRemove={() => setRemoveTarget(project)}
              />
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center gap-3 border-t border-white/[0.05] px-8 py-3 text-[11px] text-[#5C6B7A]">
        <Badge tone="text-accent-cyan border-accent-cyan/25 bg-accent-cyan/10">框架 {framework?.version ?? '—'}</Badge>
        <span>
          Puerts {framework?.puerts.core && framework?.puerts.v8 ? `就绪 ${framework.puerts.sizeMb} MB` : '缺失'}
        </span>
        <span>
          Unity 模板{' '}
          {framework?.templates.filter((item) => item.exists).map((item) => item.version ?? item.variant).join(' / ') ||
            '缺失'}
        </span>
        <span className="ml-auto">{projects.length} 个项目</span>
      </div>

      <Modal
        open={createOpen}
        title="新建项目"
        description="项目目录只包含游戏代码、独立资源与导出产物，框架从客户端读取。"
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={creating} onClick={() => void submitCreate()}>
              创建并打开
            </Button>
          </>
        }
      >
        <Field label="项目名称" hint="会同时写入项目目录名；中文名称会自动生成安全标识">
          <Input
            autoFocus
            value={name}
            placeholder="例如：星轨突袭"
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submitCreate();
            }}
          />
        </Field>
        <Field label="项目位置" hint="留空使用客户端默认目录（可在设置里修改）">
          <div className="flex gap-2">
            <Input value={rootDir} placeholder="默认项目根目录" onChange={(event) => setRootDir(event.target.value)} />
            <Button variant="ghost" icon={<FolderSearch size={13} />} onClick={() => void pickRoot()}>
              选择
            </Button>
          </div>
        </Field>
        <Field label="默认 Unity 版本" hint="导出时仍可切换；两个版本共用同一份 Puerts">
          <Segmented value={variant} options={VARIANT_OPTIONS} onChange={setVariant} />
        </Field>
      </Modal>

      <Modal
        open={Boolean(removeTarget)}
        title="移除项目"
        description="项目目录会被移到系统废纸篓，已导出的工程不受影响。"
        onClose={() => setRemoveTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoveTarget(null)}>
              取消
            </Button>
            <Button variant="danger" onClick={() => void confirmRemove()}>
              移到废纸篓
            </Button>
          </>
        }
      >
        <div className="rounded-xl border border-white/[0.06] bg-ink-950/60 px-3 py-2.5">
          <div className="text-[13px] text-[#E6EDF3]">{removeTarget?.name}</div>
          <div className="mono mt-0.5 text-[11px] text-[#5C6B7A]">{removeTarget?.dir}</div>
        </div>
      </Modal>
    </div>
  );
}
