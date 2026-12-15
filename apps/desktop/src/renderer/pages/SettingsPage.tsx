import { FolderSearch, HardDrive, RefreshCw, Save, ShieldCheck, Terminal } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { AppSettings, FrameworkInfo } from '../../shared/types';
import { Badge, Button, Card, Field, Input, SectionTitle, Segmented, Spinner } from '../components/ui';
import { api, errorMessage } from '../lib/ipc';

export function SettingsPage({
  framework,
  onFrameworkChange,
}: {
  framework: FrameworkInfo | null;
  onFrameworkChange: (info: FrameworkInfo) => void;
}): JSX.Element {
  const [form, setForm] = useState<AppSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setForm(await api.settings.get());
      setError('');
    } catch (loadError) {
      setError(errorMessage(loadError));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function reloadFramework(): Promise<void> {
    try {
      const info = await api.framework.info();
      onFrameworkChange(info);
      setMessage('框架信息已刷新');
    } catch (infoError) {
      setError(errorMessage(infoError));
    }
  }

  async function save(): Promise<void> {
    if (!form) return;
    setSaving(true);
    setMessage('');
    setError('');
    try {
      setForm(await api.settings.update(form));
      setMessage('设置已保存');
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  }

  async function pickProjectsRoot(): Promise<void> {
    if (!form) return;
    const picked = await api.dialog.pickDirectory({ title: '选择默认项目根目录', defaultPath: form.projectsRoot });
    if (picked) setForm({ ...form, projectsRoot: picked });
  }

  async function pickExportRoot(): Promise<void> {
    if (!form) return;
    const picked = await api.dialog.pickDirectory({ title: '选择默认导出目录', defaultPath: form.defaultExportRoot });
    if (picked) setForm({ ...form, defaultExportRoot: picked });
  }

  async function pickNativeRunner(): Promise<void> {
    if (!form) return;
    const picked = await api.dialog.pickFile({ title: '选择 hao_runner 可执行文件' });
    if (picked) setForm({ ...form, nativeRunnerPath: picked });
  }

  async function pickCppEngineDir(): Promise<void> {
    if (!form) return;
    const picked = await api.dialog.pickDirectory({ title: '选择 HaoEngineCpp 源码目录', defaultPath: form.cppEngineDir });
    if (picked) setForm({ ...form, cppEngineDir: picked });
  }

  async function pickAndroidNdk(): Promise<void> {
    if (!form) return;
    const picked = await api.dialog.pickDirectory({ title: '选择 Android NDK 目录', defaultPath: form.androidNdkPath });
    if (picked) setForm({ ...form, androidNdkPath: picked });
  }

  async function pickAndroidJdk(): Promise<void> {
    if (!form) return;
    const picked = await api.dialog.pickDirectory({ title: '选择 JDK 目录（推荐 JDK 17）', defaultPath: form.androidJdkPath });
    if (picked) setForm({ ...form, androidJdkPath: picked });
  }

  async function pickAndroidSdk(): Promise<void> {
    if (!form) return;
    const picked = await api.dialog.pickDirectory({ title: '选择 Android SDK 目录', defaultPath: form.androidSdkPath });
    if (picked) setForm({ ...form, androidSdkPath: picked });
  }

  return (
    <div className="h-full overflow-auto px-8 pb-10 pt-14">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-[22px] font-semibold tracking-tight text-[#E6EDF3]">设置与日志</h1>
          <p className="text-[12px] text-[#5C6B7A]">框架、路径与任务行为；实时日志在窗口底部抽屉。</p>
        </div>
        <Button variant="ghost" icon={<RefreshCw size={13} />} onClick={() => void reloadFramework()}>
          刷新框架信息
        </Button>
      </div>

      {error ? (
        <div className="mt-4 rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] text-[#FCA5A5]">
          {error}
        </div>
      ) : null}
      {message ? (
        <div className="mt-4 rounded-xl border border-ok/25 bg-ok/10 px-3 py-2 text-[12px] text-ok">{message}</div>
      ) : null}

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3">
          <SectionTitle
            title="内置框架"
            subtitle="安装包自带，无需用户安装 Node / npm"
            action={
              <Badge tone="text-accent-cyan border-accent-cyan/25 bg-accent-cyan/10">
                {framework?.version ?? '—'}
              </Badge>
            }
          />
          {framework ? (
            <>
              <Info label="框架路径" value={framework.root} mono />
              <Info label="构建时间" value={framework.builtAt.replace('T', ' ').slice(0, 19)} />
              <Info label="平台 / 架构" value={`${framework.platform} / ${framework.arch}`} />
              <Info label="内置 Node" value={framework.nodeVersion} />
              <div className="space-y-1.5 pt-1">
                <Check ok={framework.nodeModules} label="构建依赖 esbuild / vite" />
                <Check ok={framework.puerts.core && framework.puerts.v8} label={`共享 Puerts（${framework.puerts.sizeMb} MB）`} />
                <Check
                  ok={Boolean(framework.nativeRunner?.exists)}
                  label={`Native 运行器 (hao_runner)`}
                />
                {framework.templates.map((template) => (
                  <Check
                    key={template.variant}
                    ok={template.exists}
                    label={`${template.variant} 模板${template.version ? ` · ${template.version}` : ''}`}
                  />
                ))}
              </div>
              <div className="flex gap-2 pt-1">
                <Button variant="ghost" icon={<FolderSearch size={13} />} onClick={() => void api.framework.reveal()}>
                  打开框架目录
                </Button>
              </div>
            </>
          ) : (
            <Spinner label="读取框架信息…" />
          )}
        </Card>

        <Card className="space-y-4">
          <SectionTitle title="路径" subtitle="默认路径只影响新建项目与新建导出" />
          {form ? (
            <>
              <Field label="默认项目根目录" hint="新建项目默认放在这里；每个项目仍是独立目录">
                <div className="flex gap-2">
                  <Input
                    value={form.projectsRoot}
                    onChange={(event) => setForm({ ...form, projectsRoot: event.target.value })}
                  />
                  <Button variant="ghost" icon={<FolderSearch size={13} />} onClick={() => void pickProjectsRoot()}>
                    选择
                  </Button>
                </div>
              </Field>
              <Field label="默认导出根目录" hint="留空时导出到 <项目>/exports/ 下；这里只是表单预填">
                <div className="flex gap-2">
                  <Input
                    value={form.defaultExportRoot}
                    onChange={(event) => setForm({ ...form, defaultExportRoot: event.target.value })}
                  />
                  <Button variant="ghost" icon={<FolderSearch size={13} />} onClick={() => void pickExportRoot()}>
                    选择
                  </Button>
                </div>
              </Field>
              <Field
                label="Native 运行器路径（可选）"
                hint="留空自动探测内置或同级 HaoEngineCpp/build/hao_runner"
              >
                <div className="flex gap-2">
                  <Input
                    value={form.nativeRunnerPath}
                    placeholder={framework?.nativeRunner?.path || '自动探测 hao_runner'}
                    onChange={(event) => setForm({ ...form, nativeRunnerPath: event.target.value })}
                  />
                  <Button variant="ghost" icon={<FolderSearch size={13} />} onClick={() => void pickNativeRunner()}>
                    选择
                  </Button>
                </div>
              </Field>
              <Field
                label="HaoEngineCpp 源码目录（可选）"
                hint="导出 iOS / Android 工程时使用；留空自动向上探测同级 HaoEngineCpp 目录"
              >
                <div className="flex gap-2">
                  <Input
                    value={form.cppEngineDir}
                    placeholder="自动探测 HaoEngineCpp"
                    onChange={(event) => setForm({ ...form, cppEngineDir: event.target.value })}
                  />
                  <Button variant="ghost" icon={<FolderSearch size={13} />} onClick={() => void pickCppEngineDir()}>
                    选择
                  </Button>
                </div>
              </Field>
              <Field
                label="Android NDK 路径（可选）"
                hint="默认已内置预编译 arm64-v8a 引擎（libmain.so），生成 APK 无需 NDK；仅源码重编 C++ 时使用"
              >
                <div className="flex gap-2">
                  <Input
                    value={form.androidNdkPath}
                    placeholder="自动探测 ANDROID_NDK_HOME / SDK NDK"
                    onChange={(event) => setForm({ ...form, androidNdkPath: event.target.value })}
                  />
                  <Button variant="ghost" icon={<FolderSearch size={13} />} onClick={() => void pickAndroidNdk()}>
                    选择
                  </Button>
                </div>
              </Field>
              <Field
                label="JDK 路径（推荐 JDK 17）"
                hint="Gradle 8.x 编译 APK 需 JDK 17 或 21（例：.../jdk-17.jdk/Contents/Home）；留空自动探测"
              >
                <div className="flex gap-2">
                  <Input
                    value={form.androidJdkPath}
                    placeholder="自动探测 JDK 17 / Android Studio JBR"
                    onChange={(event) => setForm({ ...form, androidJdkPath: event.target.value })}
                  />
                  <Button variant="ghost" icon={<FolderSearch size={13} />} onClick={() => void pickAndroidJdk()}>
                    选择
                  </Button>
                </div>
              </Field>
              <Field
                label="Android SDK 路径（可选）"
                hint="留空自动探测 ANDROID_HOME 或 ~/Library/Android/sdk"
              >
                <div className="flex gap-2">
                  <Input
                    value={form.androidSdkPath}
                    placeholder="自动探测 ~/Library/Android/sdk"
                    onChange={(event) => setForm({ ...form, androidSdkPath: event.target.value })}
                  />
                  <Button variant="ghost" icon={<FolderSearch size={13} />} onClick={() => void pickAndroidSdk()}>
                    选择
                  </Button>
                </div>
              </Field>
              <Field label="资源摘要方式" hint="fast = 路径 + 大小 + mtime；sha1 = 读内容，跨机器更可靠">
                <Segmented
                  value={form.digestMode}
                  options={[
                    { value: 'fast', label: '快速' },
                    { value: 'sha1', label: '内容 sha1' },
                  ]}
                  onChange={(value) => setForm({ ...form, digestMode: value })}
                />
              </Field>
              <Field label="日志保留行数" hint="只影响界面显示，不写入文件">
                <Input
                  type="number"
                  min={500}
                  max={50000}
                  value={form.logLimit}
                  onChange={(event) => setForm({ ...form, logLimit: Number(event.target.value) || 4000 })}
                />
              </Field>
              <Button variant="primary" icon={<Save size={14} />} loading={saving} onClick={() => void save()}>
                保存设置
              </Button>
            </>
          ) : (
            <Spinner label="读取设置…" />
          )}
        </Card>

        <Card className="space-y-3 lg:col-span-2">
          <SectionTitle title="日志与诊断" subtitle="所有子进程输出都会汇总到窗口底部的「任务日志」" />
          <div className="grid gap-2 text-[12px] text-[#9AA7B4] sm:grid-cols-2">
            <Bullet icon={<Terminal size={13} />} text="任务日志支持取消、清空与实时滚动；鼠标悬停时暂停自动滚动。" />
            <Bullet icon={<HardDrive size={13} />} text="导出的 Web 产物可直接静态托管；Unity 工程可被 Unity 直接打开。" />
            <Bullet icon={<ShieldCheck size={13} />} text="资源编辑器只监听 127.0.0.1，保存前自动备份 manifest.json。" />
            <Bullet icon={<RefreshCw size={13} />} text="「仅更新资源」会跳过摘要未变化的工程，避免无谓重建。" />
          </div>
        </Card>
      </div>
    </div>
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

function Check({ ok, label }: { ok: boolean; label: string }): JSX.Element {
  return (
    <div className="flex items-center gap-2 text-[12px]">
      <span className={`h-1.5 w-1.5 rounded-full ${ok ? 'bg-ok' : 'bg-warn'}`} />
      <span className={ok ? 'text-[#C7D2DE]' : 'text-warn'}>{label}</span>
      <span className="ml-auto text-[10.5px] text-[#5C6B7A]">{ok ? '就绪' : '缺失'}</span>
    </div>
  );
}

function Bullet({ icon, text }: { icon: JSX.Element; text: string }): JSX.Element {
  return (
    <div className="flex items-start gap-2 rounded-xl border border-white/[0.05] bg-ink-950/40 px-3 py-2.5">
      <span className="mt-0.5 text-accent-cyan">{icon}</span>
      <span className="leading-relaxed">{text}</span>
    </div>
  );
}
