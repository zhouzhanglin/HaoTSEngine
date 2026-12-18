import { ExternalLink, MonitorPlay, Play, RefreshCw, Square } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { NativeRunInfo, PreviewInfo } from '../../shared/types';
import { Badge, Button, Card, SectionTitle, Segmented, Spinner } from '../components/ui';
import { api, errorMessage } from '../lib/ipc';

interface DevicePreset {
  id: string;
  label: string;
  width: number;
  height: number;
}

/** 常用浏览器视口（CSS 像素）；iframe 内部仍按项目的 1080×1920 + Expand 布局 */
const DEVICES: DevicePreset[] = [
  { id: 'auto', label: '自适应铺满', width: 0, height: 0 },
  { id: 'iphone-se', label: 'iPhone SE · 375×667', width: 375, height: 667 },
  { id: 'iphone-13', label: 'iPhone 13/14 · 390×844', width: 390, height: 844 },
  { id: 'iphone-16-pro', label: 'iPhone 16 Pro · 402×874', width: 402, height: 874 },
  { id: 'iphone-14-pro-max', label: 'iPhone 14 Pro Max · 430×932', width: 430, height: 932 },
  { id: 'pixel-7', label: 'Pixel 7 · 412×915', width: 412, height: 915 },
  { id: 'galaxy-s23', label: 'Galaxy S23 · 360×780', width: 360, height: 780 },
  { id: 'ipad-mini', label: 'iPad mini · 744×1133', width: 744, height: 1133 },
  { id: 'ipad-pro-11', label: 'iPad Pro 11 · 834×1194', width: 834, height: 1194 },
  { id: 'design', label: '设计稿 · 1080×1920', width: 1080, height: 1920 },
];

export function PreviewPage({ projectId }: { projectId: string }): JSX.Element {
  const [info, setInfo] = useState<PreviewInfo | null>(null);
  const [nativeInfo, setNativeInfo] = useState<NativeRunInfo | null>(null);
  const [nativeLoading, setNativeLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [deviceId, setDeviceId] = useState<string>('auto');
  const [landscape, setLandscape] = useState(false);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [frameSize, setFrameSize] = useState({ width: 0, height: 0 });

  const refresh = useCallback(async () => {
    try {
      const [state, nativeState] = await Promise.all([api.preview.state(), api.preview.nativeState()]);
      setInfo(state && state.projectId === projectId ? state : null);
      setNativeInfo(nativeState && nativeState.projectId === projectId ? nativeState : null);
    } catch (stateError) {
      setError(errorMessage(stateError));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setFrameSize({ width: rect.width, height: rect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // 恢复上一次的设备尺寸 / 方向（全局设置，重开客户端仍保留）
  useEffect(() => {
    void api.settings
      .get()
      .then((settings) => {
        if (settings.previewDevice && DEVICES.some((item) => item.id === settings.previewDevice)) {
          setDeviceId(settings.previewDevice);
        }
        setLandscape(Boolean(settings.previewLandscape));
      })
      .catch(() => {});
  }, []);

  async function start(): Promise<void> {
    setLoading(true);
    setError('');
    try {
      setInfo(await api.preview.start(projectId));
      setReloadKey((value) => value + 1);
    } catch (startError) {
      setError(errorMessage(startError));
    } finally {
      setLoading(false);
    }
  }

  async function reloadPreview(): Promise<void> {
    setError('');
    try {
      await api.preview.syncAssets(projectId);
    } catch (syncError) {
      setError(errorMessage(syncError));
    }
    setReloadKey((value) => value + 1);
  }

  async function stop(): Promise<void> {
    await api.preview.stop();
    setInfo(null);
  }

  async function startNative(): Promise<void> {
    setNativeLoading(true);
    setError('');
    try {
      const opts = isAuto ? undefined : { width: baseWidth, height: baseHeight };
      setNativeInfo(await api.preview.startNative(projectId, opts));
    } catch (nativeError) {
      setError(errorMessage(nativeError));
    } finally {
      setNativeLoading(false);
    }
  }

  async function stopNative(): Promise<void> {
    await api.preview.stopNative();
    setNativeInfo(null);
  }

  const device = DEVICES.find((item) => item.id === deviceId) ?? DEVICES[0];
  const baseWidth = landscape ? device.height : device.width;
  const baseHeight = landscape ? device.width : device.height;
  const isAuto = device.id === 'auto';
  const scale = isAuto
    ? 1
    : Math.min(
        1,
        Math.max(0.05, Math.min((frameSize.width - 48) / baseWidth, (frameSize.height - 48) / baseHeight)),
      );

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.05] px-6 pb-3 pt-14">
        <div className="space-y-0.5">
          <h1 className="text-[16px] font-medium text-[#E6EDF3]">本地预览</h1>
          <p className="text-[11px] text-[#5C6B7A]">
            启动项目自带的 Vite dev server，改代码后热更新；选设备尺寸检查 1080×1920 + Expand 的适配。
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <select
            value={deviceId}
            onChange={(event) => {
              const value = event.target.value;
              setDeviceId(value);
              void api.settings.update({ previewDevice: value });
            }}
            className="field w-[210px] cursor-pointer"
            title="模拟的浏览器视口尺寸"
          >
            {DEVICES.map((item) => (
              <option key={item.id} value={item.id} className="bg-ink-900">
                {item.label}
              </option>
            ))}
          </select>
          <Segmented
            value={landscape ? 'landscape' : 'portrait'}
            options={[
              { value: 'portrait', label: '竖屏' },
              { value: 'landscape', label: '横屏' },
            ]}
            onChange={(value) => {
              const next = value === 'landscape';
              setLandscape(next);
              void api.settings.update({ previewLandscape: next });
            }}
          />
          {info ? (
            <>
              <Badge tone="text-ok border-ok/25 bg-ok/10">运行中 · {info.port}</Badge>
              <Button
                variant="ghost"
                icon={<ExternalLink size={13} />}
                onClick={() => void api.shell.openExternal(info.url)}
              >
                浏览器打开
              </Button>
              <Button variant="ghost" icon={<RefreshCw size={13} />} onClick={() => void reloadPreview()}>
                刷新画面
              </Button>
              <Button variant="danger" icon={<Square size={12} />} onClick={() => void stop()}>
                停止
              </Button>
            </>
          ) : (
            <Button variant="primary" icon={<Play size={14} />} loading={loading} onClick={() => void start()}>
              启动预览
            </Button>
          )}
          {nativeInfo ? (
            <Button variant="danger" icon={<Square size={12} />} onClick={() => void stopNative()}>
              停止原生
            </Button>
          ) : (
            <Button
              variant="ghost"
              icon={<MonitorPlay size={13} />}
              loading={nativeLoading}
              onClick={() => void startNative()}
            >
              原生窗口运行
            </Button>
          )}
        </div>
      </div>

      {error ? (
        <div className="mx-6 mt-4 rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-[12px] text-[#FCA5A5]">
          {error}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 gap-4 p-6">
        <div
          ref={frameRef}
          className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden rounded-2xl border border-white/[0.06] bg-[radial-gradient(circle_at_50%_0%,rgba(34,211,238,0.08),transparent_55%),#0A0E14]"
        >
          {info ? (
            isAuto ? (
              <iframe key={reloadKey} title="游戏预览" src={info.url} className="h-full w-full border-0" />
            ) : (
              <div className="relative shrink-0" style={{ width: baseWidth * scale, height: baseHeight * scale }}>
                <div
                  className="absolute left-0 top-0 overflow-hidden rounded-[26px] bg-black shadow-[0_30px_80px_-30px_rgba(0,0,0,0.95)] ring-1 ring-white/15"
                  style={{ width: baseWidth, height: baseHeight, transform: `scale(${scale})`, transformOrigin: 'top left' }}
                >
                  <iframe
                    key={reloadKey}
                    title="游戏预览"
                    src={info.url}
                    className="block border-0 bg-white"
                    style={{ width: baseWidth, height: baseHeight }}
                  />
                </div>
              </div>
            )
          ) : (
            <button
              type="button"
              onClick={() => void start()}
              disabled={loading}
              className="group flex h-full w-full cursor-pointer flex-col items-center justify-center gap-3 text-center transition-colors hover:bg-white/[0.015] disabled:cursor-progress"
              title="启动本地预览"
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-gradient text-ink-950 shadow-[0_16px_50px_-18px_rgba(99,102,241,0.9)] transition-transform duration-150 group-hover:scale-105">
                <Play size={20} />
              </span>
              <span className="text-[14px] text-[#E6EDF3] transition-colors group-hover:text-accent-cyan">
                预览未启动
              </span>
              <span className="max-w-sm text-[11.5px] leading-relaxed text-[#5C6B7A]">
                预览会读取项目的 <span className="mono">games/&lt;项目&gt;/</span> 目录，并把
                <span className="mono"> @haots/* </span> 解析到项目自带的框架源码。
              </span>
              {loading ? (
                <Spinner label="准备中…" />
              ) : (
                <span className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-1 text-[11px] text-[#9AA7B4] transition-colors group-hover:border-accent-cyan/30 group-hover:text-accent-cyan">
                  点击启动
                </span>
              )}
            </button>
          )}
        </div>

        <div className="w-[280px] shrink-0 space-y-3">
          <Card className="space-y-2.5">
            <SectionTitle title="进程状态" />
            <Row label="Web 预览" value={info ? '运行中' : '未启动'} ok={Boolean(info)} />
            <Row label="端口" value={info ? String(info.port) : '—'} />
            <Row label="PID" value={info?.pid ? String(info.pid) : '—'} />
            <Row
              label="游戏 JS 堆"
              value={formatHeap(info?.memory?.jsHeapUsedBytes, info?.memory?.jsHeapTotalBytes)}
              mono
            />
            <Row
              label="纹理 / 几何体"
              value={info?.memory?.textureCount !== undefined && info.memory.geometryCount !== undefined
                ? `${info.memory.textureCount} / ${info.memory.geometryCount}` : '—'}
              mono
            />
            <Row label="Vite 内存" value={formatBytes(info?.memory?.serverRssBytes)} mono />
            {info && info.memory?.jsHeapUsedBytes === undefined ? (
              <p className="text-[11px] text-[#5C6B7A]">当前 WebView 未提供 JS 堆统计。</p>
            ) : null}
            <p className="text-[11px] text-[#5C6B7A]">纹理和几何体为渲染资源数量。</p>
            <Row label="Native 窗口" value={nativeInfo ? `运行中 (${nativeInfo.pid ?? '—'})` : '未启动'} ok={Boolean(nativeInfo)} />
            <Row label="Native 内存" value={formatBytes(nativeInfo?.memoryRssBytes)} mono />
            <Row label="地址" value={info?.url ?? '—'} mono />
          </Card>

          <Card className="space-y-2.5">
            <SectionTitle title="设备视口" subtitle="iframe 内部的逻辑尺寸仍是设计稿像素" />
            <Row label="预设" value={isAuto ? '自适应铺满' : device.label.split(' · ')[0]} />
            <Row
              label="视口"
              value={isAuto ? `${Math.round(frameSize.width)} × ${Math.round(frameSize.height)}` : `${baseWidth} × ${baseHeight}`}
              mono
            />
            <Row label="方向" value={isAuto ? '—' : landscape ? '横屏' : '竖屏'} />
            <Row label="显示比例" value={isAuto ? '100%' : `${Math.round(scale * 100)}%`} />
          </Card>

          <Card className="space-y-2">
            <SectionTitle title={nativeInfo && !info ? '原生引擎输出' : '开发服务器输出'} subtitle="最近 40 行" />
            <div className="mono h-[180px] overflow-auto rounded-lg border border-white/[0.05] bg-ink-950/60 p-2 text-[10.5px] leading-relaxed text-[#9AA7B4]">
              {((nativeInfo && !info ? nativeInfo.logs : info?.logs) ?? []).slice(-40).map((line, index) => (
                <div key={`${index}-${line.slice(0, 12)}`} className="whitespace-pre-wrap break-all">
                  {line}
                </div>
              ))}
              {!info && !nativeInfo ? <div className="py-6 text-center text-[#39434F]">启动后显示</div> : null}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

function formatHeap(used?: number, total?: number): string {
  if (!used || !Number.isFinite(used) || used <= 0) return '—';
  const usedStr = formatBytes(used);
  if (!total || !Number.isFinite(total) || total <= 0) return usedStr;
  return `${usedStr} / ${formatBytes(total)}`;
}

function Row({ label, value, ok, mono }: { label: string; value: string; ok?: boolean; mono?: boolean }): JSX.Element {
  return (
    <div className="flex items-center justify-between gap-3 text-[12px]">
      <span className="text-[#5C6B7A]">{label}</span>
      <span className={`${mono ? 'mono' : ''} truncate ${ok === undefined ? 'text-[#C7D2DE]' : ok ? 'text-ok' : 'text-[#5C6B7A]'}`}>
        {value}
      </span>
    </div>
  );
}
