import {
  ArrowLeft,
  Boxes,
  Image as ImageIcon,
  LayoutDashboard,
  Play,
  Settings,
  UploadCloud,
} from 'lucide-react';
import type { CSSProperties } from 'react';
import { useCallback, useEffect, useState } from 'react';
import type { FrameworkInfo } from '../shared/types';
import { TaskDrawer } from './components/TaskDrawer';
import { api } from './lib/ipc';
import { useTaskLog } from './lib/useTaskLog';
import { AssetsPage } from './pages/AssetsPage';
import { ExportPage } from './pages/ExportPage';
import { PreviewPage } from './pages/PreviewPage';
import { ProjectOverview } from './pages/ProjectOverview';
import { ProjectsPage } from './pages/ProjectsPage';
import { SettingsPage } from './pages/SettingsPage';

type ProjectTab = 'overview' | 'assets' | 'export' | 'preview';

type Route =
  | { page: 'projects' }
  | { page: 'settings' }
  | { page: 'project'; id: string; tab: ProjectTab };

const DRAG_STYLE: CSSProperties = { WebkitAppRegion: 'drag' } as CSSProperties;
const NO_DRAG_STYLE: CSSProperties = { WebkitAppRegion: 'no-drag' } as CSSProperties;

const TABS: Array<{ key: ProjectTab; label: string; icon: JSX.Element }> = [
  { key: 'overview', label: '概览', icon: <LayoutDashboard size={14} /> },
  { key: 'assets', label: '资源', icon: <ImageIcon size={14} /> },
  { key: 'export', label: '导出', icon: <UploadCloud size={14} /> },
  { key: 'preview', label: '预览', icon: <Play size={14} /> },
];

export function App(): JSX.Element {
  const [route, setRoute] = useState<Route>({ page: 'projects' });
  const [framework, setFramework] = useState<FrameworkInfo | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const { entries, running, clear } = useTaskLog();

  useEffect(() => {
    void api.framework
      .info()
      .then(setFramework)
      .catch((error) => console.error('[framework]', error));
  }, []);

  useEffect(() => {
    if (running.length > 0) setDrawerOpen(true);
  }, [running.length]);

  const openProject = useCallback((id: string, tab: ProjectTab = 'overview') => {
    setRoute({ page: 'project', id, tab });
  }, []);

  const activeProjectId = route.page === 'project' ? route.id : undefined;

  return (
    <div className="flex h-full flex-col bg-ink-950">
      <div className="fixed inset-x-0 top-0 z-40 h-12" style={DRAG_STYLE} />
      <div className="flex min-h-0 flex-1">
        <aside className="relative flex w-[232px] shrink-0 flex-col border-r border-white/[0.05] bg-ink-900/50 pt-12">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-card-sheen opacity-60" />

          <div className="relative px-4 pb-4" style={DRAG_STYLE}>
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent-gradient text-ink-950 shadow-[0_10px_30px_-12px_rgba(34,211,238,0.8)]">
                <Boxes size={18} />
              </div>
              <div className="leading-tight">
                <div className="text-[14px] font-semibold tracking-wide text-[#E6EDF3]">HaoTS Studio</div>
                <div className="text-[10.5px] text-[#5C6B7A]">游戏工程控制台</div>
              </div>
            </div>
          </div>

          <nav className="relative flex-1 space-y-1 px-3">
            <button
              type="button"
              onClick={() => setRoute({ page: 'projects' })}
              style={NO_DRAG_STYLE}
              className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] transition-colors ${
                route.page === 'projects'
                  ? 'bg-white/[0.07] text-[#E6EDF3]'
                  : 'text-[#9AA7B4] hover:bg-white/[0.04] hover:text-[#E6EDF3]'
              }`}
            >
              <Boxes size={14} />
              全部项目
            </button>

            {activeProjectId ? (
              <>
                <button
                  type="button"
                  onClick={() => setRoute({ page: 'projects' })}
                  className="mt-3 flex w-full items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] text-[#5C6B7A] transition-colors hover:text-[#9AA7B4]"
                >
                  <ArrowLeft size={11} />
                  返回项目列表
                </button>
                <div className="px-3 pb-1 pt-2 text-[10px] uppercase tracking-[0.18em] text-[#39434F]">
                  当前项目
                </div>
                {TABS.map((tab) => {
                  const active = route.page === 'project' && route.tab === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => openProject(activeProjectId, tab.key)}
                      className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] transition-colors ${
                        active
                          ? 'bg-white/[0.07] text-[#E6EDF3]'
                          : 'text-[#9AA7B4] hover:bg-white/[0.04] hover:text-[#E6EDF3]'
                      }`}
                    >
                      {tab.icon}
                      {tab.label}
                    </button>
                  );
                })}
              </>
            ) : null}
          </nav>

          <div className="relative space-y-1 border-t border-white/[0.05] p-3">
            <button
              type="button"
              onClick={() => setRoute({ page: 'settings' })}
              className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] transition-colors ${
                route.page === 'settings'
                  ? 'bg-white/[0.07] text-[#E6EDF3]'
                  : 'text-[#9AA7B4] hover:bg-white/[0.04] hover:text-[#E6EDF3]'
              }`}
            >
              <Settings size={14} />
              设置与日志
            </button>
            <div className="px-3 pt-2 text-[10.5px] text-[#39434F]">
              {framework ? `框架 ${framework.version} · ${framework.platform}/${framework.arch}` : '正在读取框架信息…'}
            </div>
          </div>
        </aside>

        <main className="relative min-w-0 flex-1 overflow-hidden">
          <div key={route.page === 'project' ? `${route.id}:${route.tab}` : route.page} className="h-full animate-fade-up">
            {route.page === 'projects' ? (
              <ProjectsPage onOpen={openProject} onSettings={() => setRoute({ page: 'settings' })} framework={framework} />
            ) : route.page === 'settings' ? (
              <SettingsPage framework={framework} onFrameworkChange={setFramework} />
            ) : (
              <ProjectShell id={route.id} tab={route.tab} framework={framework} onOpenProject={openProject} />
            )}
          </div>
        </main>
      </div>

      <TaskDrawer
        open={drawerOpen}
        onToggle={() => setDrawerOpen((value) => !value)}
        entries={entries}
        running={running}
        onClear={clear}
      />
    </div>
  );
}

function ProjectShell({
  id,
  tab,
  framework,
  onOpenProject,
}: {
  id: string;
  tab: ProjectTab;
  framework: FrameworkInfo | null;
  onOpenProject: (id: string, tab?: ProjectTab) => void;
}): JSX.Element {
  if (tab === 'assets') return <AssetsPage projectId={id} />;
  if (tab === 'export') return <ExportPage projectId={id} />;
  if (tab === 'preview') return <PreviewPage projectId={id} />;
  return <ProjectOverview projectId={id} framework={framework} onNavigate={(next) => onOpenProject(id, next)} />;
}
