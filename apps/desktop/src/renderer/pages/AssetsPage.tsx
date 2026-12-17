import { FolderOpen, Info, RefreshCw, Wand2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Spinner } from '../components/ui';
import { api, errorMessage } from '../lib/ipc';

export function AssetsPage({ projectId }: { projectId: string }): JSX.Element {
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const open = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const info = await api.assets.openEditor(projectId);
      setUrl(info.url);
      setReloadKey((value) => value + 1);
    } catch (openError) {
      setError(errorMessage(openError));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void open();
  }, [open]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.05] px-6 pb-3 pt-14">
        <div className="space-y-0.5">
          <h1 className="text-[16px] font-medium text-[#E6EDF3]">资源编辑</h1>
          <p className="text-[11px] text-[#5C6B7A]">
            描述 / 标签 / 九宫格 / 图集分组 / 远程 CDN 目录 / UGUI 界面配置（.ugui.json）可视化预览与属性编辑。
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Badge tone="text-ok border-ok/25 bg-ok/10">独立资源</Badge>
          <Button
            variant="ghost"
            icon={<FolderOpen size={13} />}
            onClick={() => void api.projects.openFolder(projectId, 'assets')}
          >
            打开资源目录
          </Button>
          <Button variant="ghost" icon={<RefreshCw size={13} />} onClick={() => void open()} loading={loading}>
            重新加载
          </Button>
        </div>
      </div>

      {error ? (
        <div className="m-6 rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-[12px] text-[#FCA5A5]">
          {error}
          <div className="mt-1 text-[11px] text-[#9AA7B4]">
            若内置框架缺少 tools/asset-editor，请重新执行 prepare:framework。
          </div>
        </div>
      ) : loading ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner label="启动资源编辑器…" />
        </div>
      ) : (
        <iframe
          key={reloadKey}
          title="资源编辑器"
          src={url}
          className="flex-1 border-0 bg-ink-950"
          allow="clipboard-read; clipboard-write"
        />
      )}

      <div className="flex items-center gap-3 border-t border-white/[0.05] px-6 py-2.5 text-[11px] text-[#5C6B7A]">
        <Wand2 size={12} className="text-accent-cyan" />
        九宫格与图集会由「导出」时的资源管线自动应用到 Web / 微信 / Unity，游戏代码不需要额外参数。
        <span className="ml-auto flex items-center gap-1">
          <Info size={11} /> 编辑器只监听 127.0.0.1
        </span>
      </div>
    </div>
  );
}
