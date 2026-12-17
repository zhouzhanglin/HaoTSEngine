import { ExternalLink, FolderSearch, FolderUp, Package, Play, RefreshCw, Trash2, UploadCloud, Zap } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ExportType, ProjectRecord, UnityVariant } from '../../shared/types';
import { Badge, Button, Field, Input, Modal, SectionTitle, Segmented, Spinner } from '../components/ui';
import { formatTime, relativeTime, shortenPath, TYPE_LABEL, TYPE_TONE, VARIANT_LABEL } from '../lib/format';
import { api, errorMessage } from '../lib/ipc';

const TYPES: Array<{ value: ExportType; label: string }> = [
  { value: 'web', label: 'Web' },
  { value: 'weixin', label: '微信小游戏' },
  { value: 'unity', label: 'Unity 工程' },
  { value: 'native', label: 'Native (C++)' },
  { value: 'ios', label: 'iOS (Xcode)' },
  { value: 'android', label: 'Android (Studio)' },
];

const VARIANTS: Array<{ value: UnityVariant; label: string }> = [
  { value: 'unity6', label: 'Unity 6' },
  { value: 'unity2022', label: 'Unity 2022' },
];

interface FormState {
  web: { name: string; base: string; compressPng: boolean };
  weixin: { name: string; cdn: string; appid: string; compressPng: boolean };
  unity: { name: string; variant: UnityVariant; compressPng: boolean };
  native: { name: string; compressPng: boolean };
  ios: { name: string; bundleId: string; deploymentTarget: string; compressPng: boolean };
  android: { name: string; packageId: string; minSdk: string; targetSdk: string; buildApk: boolean; compressPng: boolean };
}

export function ExportPage({ projectId }: { projectId: string }): JSX.Element {
  const [record, setRecord] = useState<ProjectRecord | null>(null);
  const [type, setType] = useState<ExportType>('web');
  const [outRoot, setOutRoot] = useState('');
  const [forms, setForms] = useState<FormState>({
    web: { name: 'web-v1', base: '', compressPng: true },
    weixin: { name: 'weixin-v1', cdn: '', appid: '', compressPng: true },
    unity: { name: 'unity6-v1', variant: 'unity6', compressPng: false },
    native: { name: 'native-v1', compressPng: false },
    ios: { name: 'ios-v1', bundleId: 'com.haots.game', deploymentTarget: '16.0', compressPng: false },
    android: { name: 'android-v1', packageId: 'com.haots.game', minSdk: '24', targetSdk: '34', buildApk: false, compressPng: false },
  });
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [buildingApkId, setBuildingApkId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [removeTarget, setRemoveTarget] = useState<{ id: string; name: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setRecord(await api.projects.get(projectId));
      setError('');
    } catch (loadError) {
      setError(errorMessage(loadError));
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void api.settings
      .get()
      .then((settings) => {
        if (settings.defaultExportRoot) setOutRoot((current) => current || settings.defaultExportRoot);
        if (settings.exportTab) setType(settings.exportTab);
      })
      .catch(() => {});
  }, []);

  const list = useMemo(() => (record?.exports ?? []).filter((item) => item.type === type), [record, type]);

  async function pickOutRoot(): Promise<void> {
    const picked = await api.dialog.pickDirectory({ title: '选择导出根目录' });
    if (picked) setOutRoot(picked);
  }

  async function create(): Promise<void> {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (type === 'web') {
        await api.exports.create(projectId, {
          type,
          name: forms.web.name.trim(),
          outRoot: outRoot.trim() || undefined,
          base: forms.web.base.trim() || undefined,
          compressPng: forms.web.compressPng,
        });
      } else if (type === 'weixin') {
        await api.exports.create(projectId, {
          type,
          name: forms.weixin.name.trim(),
          outRoot: outRoot.trim() || undefined,
          cdn: forms.weixin.cdn.trim() || undefined,
          appid: forms.weixin.appid.trim() || undefined,
          compressPng: forms.weixin.compressPng,
        });
      } else if (type === 'native') {
        await api.exports.create(projectId, {
          type,
          name: forms.native.name.trim(),
          outRoot: outRoot.trim() || undefined,
          compressPng: forms.native.compressPng,
        });
      } else if (type === 'ios') {
        await api.exports.create(projectId, {
          type,
          name: forms.ios.name.trim(),
          outRoot: outRoot.trim() || undefined,
          bundleId: forms.ios.bundleId.trim() || undefined,
          deploymentTarget: forms.ios.deploymentTarget.trim() || undefined,
          compressPng: forms.ios.compressPng,
        });
      } else if (type === 'android') {
        const res = await api.exports.create(projectId, {
          type,
          name: forms.android.name.trim(),
          outRoot: outRoot.trim() || undefined,
          packageId: forms.android.packageId.trim() || undefined,
          minSdk: Number.parseInt(forms.android.minSdk, 10) || 24,
          targetSdk: Number.parseInt(forms.android.targetSdk, 10) || 34,
          buildApk: forms.android.buildApk,
          compressPng: forms.android.compressPng,
        });
        if (res.record?.meta?.apkPath) {
          setMessage(`Android 工程导出并生成 APK 完成：${res.record.meta.apkPath}`);
          await load();
          return;
        }
      } else {
        await api.exports.create(projectId, {
          type,
          name: forms.unity.name.trim(),
          outRoot: outRoot.trim() || undefined,
          unityVariant: forms.unity.variant,
          compressPng: forms.unity.compressPng,
        });
      }
      setMessage('导出完成，记录已写入 project.json');
      await load();
    } catch (createError) {
      setError(errorMessage(createError));
    } finally {
      setBusy(false);
    }
  }

  async function syncAll(): Promise<void> {
    setSyncing(true);
    setError('');
    setMessage('');
    try {
      const results = await api.exports.sync(projectId);
      setMessage(results.map((item) => item.task.summary ?? '').join('；') || '没有可同步的导出工程');
      await load();
    } catch (syncError) {
      setError(errorMessage(syncError));
    } finally {
      setSyncing(false);
    }
  }

  async function syncOne(exportId: string): Promise<void> {
    setSyncing(true);
    setError('');
    try {
      const results = await api.exports.sync(projectId, { exportIds: [exportId] });
      setMessage(results.map((item) => item.task.summary ?? '').join('；'));
      await load();
    } catch (syncError) {
      setError(errorMessage(syncError));
    } finally {
      setSyncing(false);
    }
  }

  async function runNative(exportId: string, name: string): Promise<void> {
    setRunningId(exportId);
    setError('');
    setMessage('');
    try {
      const info = await api.exports.runNative(projectId, exportId);
      setMessage(`已启动原生窗口：${name}${info.pid ? `（PID ${info.pid}）` : ''}`);
    } catch (runError) {
      setError(errorMessage(runError));
    } finally {
      setRunningId(null);
    }
  }

  async function buildApk(exportId: string, name: string): Promise<void> {
    setBuildingApkId(exportId);
    setError('');
    setMessage('');
    try {
      const res = await api.exports.buildAndroidApk(projectId, exportId);
      setMessage(res.apkPath ? `APK 编译成功（${name}）：${res.apkPath}` : `APK 编译完成（${name}）`);
      await load();
      if (res.apkPath) {
        void api.shell.showItemInFolder(res.apkPath);
      }
    } catch (buildError) {
      setError(errorMessage(buildError));
    } finally {
      setBuildingApkId(null);
    }
  }

  async function remove(): Promise<void> {
    if (!removeTarget) return;
    try {
      await api.exports.remove(projectId, removeTarget.id);
      setRemoveTarget(null);
      await load();
    } catch (removeError) {
      setError(errorMessage(removeError));
    }
  }

  if (!record) {
    return (
      <div className="flex h-full items-center justify-center">
        {error ? <div className="text-[12px] text-danger">{error}</div> : <Spinner label="读取项目…" />}
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto px-8 pb-10 pt-14">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-[22px] font-semibold tracking-tight text-[#E6EDF3]">导出中心</h1>
          <p className="text-[12px] text-[#5C6B7A]">
            资源摘要 <span className="mono text-accent-cyan">{record.assets.digest.slice(0, 12)}</span>
            · 点「同步」会重打代码包，并只把有变化的资源写入工程
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" icon={<RefreshCw size={13} />} onClick={() => void load()}>
            刷新
          </Button>
          <Button variant="primary" icon={<Zap size={14} />} loading={syncing} onClick={() => void syncAll()}>
            同步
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

      <div className="mt-5">
        <Segmented
          value={type}
          options={TYPES}
          onChange={(value) => {
            setType(value);
            void api.settings.update({ exportTab: value });
          }}
        />
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
        <div className="panel space-y-4 p-4">
          <SectionTitle title={`新建 ${TYPE_LABEL[type]} 导出`} subtitle="工程名同时作为导出目录名" />

          {type === 'web' ? (
            <>
              <Field label="工程名" hint="例如 web-v1 / campaign-2026">
                <Input
                  value={forms.web.name}
                  onChange={(event) => setForms({ ...forms, web: { ...forms.web, name: event.target.value } })}
                />
              </Field>
              <Field label="资源基址（可选）" hint="留空用相对路径 ./assets，放任意子目录都能用">
                <Input
                  value={forms.web.base}
                  placeholder="例如 /game/ 或 https://cdn.example.com/web/"
                  onChange={(event) => setForms({ ...forms, web: { ...forms.web, base: event.target.value } })}
                />
              </Field>
            </>
          ) : null}

          {type === 'weixin' ? (
            <>
              <Field label="工程名" hint="微信开发者工具导入该目录即可预览">
                <Input
                  value={forms.weixin.name}
                  onChange={(event) =>
                    setForms({ ...forms, weixin: { ...forms.weixin, name: event.target.value } })
                  }
                />
              </Field>
              <Field label="资源 CDN（可选）" hint="填写后资源走远程；留空则打进 assets 分包（≤30MB）">
                <Input
                  value={forms.weixin.cdn}
                  placeholder="https://cdn.example.com/haots"
                  onChange={(event) =>
                    setForms({ ...forms, weixin: { ...forms.weixin, cdn: event.target.value } })
                  }
                />
              </Field>
              <Field label="AppID（可选）" hint="留空沿用上次工程配置，最后回退 touristappid">
                <Input
                  value={forms.weixin.appid}
                  placeholder="wx0000000000000000"
                  onChange={(event) =>
                    setForms({ ...forms, weixin: { ...forms.weixin, appid: event.target.value } })
                  }
                />
              </Field>
            </>
          ) : null}

          {type === 'unity' ? (
            <>
              <Field label="工程名" hint="Unity 工程目录名与 productName 都用它">
                <Input
                  value={forms.unity.name}
                  onChange={(event) => setForms({ ...forms, unity: { ...forms.unity, name: event.target.value } })}
                />
              </Field>
              <Field label="Unity 版本" hint="完整工程副本，含共享 Puerts，可被 Unity 直接打开">
                <Segmented
                  value={forms.unity.variant}
                  options={VARIANTS}
                  onChange={(value) => setForms({ ...forms, unity: { ...forms.unity, variant: value } })}
                />
              </Field>
            </>
          ) : null}

          {type === 'native' ? (
            <Field label="工程名" hint="输出 game.js + assets/ + remote/，可直接交给 HaoEngineCpp 运行">
              <Input
                value={forms.native.name}
                onChange={(event) => setForms({ ...forms, native: { ...forms.native, name: event.target.value } })}
              />
            </Field>
          ) : null}

          {type === 'ios' ? (
            <>
              <Field label="工程名 / App 名称" hint="生成 Xcode 工程并自动将游戏包嵌入 .app/bundle">
                <Input
                  value={forms.ios.name}
                  onChange={(event) => setForms({ ...forms, ios: { ...forms.ios, name: event.target.value } })}
                />
              </Field>
              <Field label="Bundle ID" hint="例如 com.yourteam.mygame（Xcode 自动签名使用）">
                <Input
                  value={forms.ios.bundleId}
                  placeholder="com.haots.game"
                  onChange={(event) => setForms({ ...forms, ios: { ...forms.ios, bundleId: event.target.value } })}
                />
              </Field>
              <Field label="iOS 最低版本" hint="默认 16.0（arm64 真机，QuickJS 无 JIT 符合 App Store 规范）">
                <Input
                  value={forms.ios.deploymentTarget}
                  placeholder="16.0"
                  onChange={(event) =>
                    setForms({ ...forms, ios: { ...forms.ios, deploymentTarget: event.target.value } })
                  }
                />
              </Field>
            </>
          ) : null}

          {type === 'android' ? (
            <>
              <Field label="工程名 / App 名称" hint="生成完整 Android Studio Gradle 工程并嵌入 assets/bundle">
                <Input
                  value={forms.android.name}
                  onChange={(event) => setForms({ ...forms, android: { ...forms.android, name: event.target.value } })}
                />
              </Field>
              <Field label="包名 (Application ID)" hint="例如 com.yourteam.mygame">
                <Input
                  value={forms.android.packageId}
                  placeholder="com.haots.game"
                  onChange={(event) =>
                    setForms({ ...forms, android: { ...forms.android, packageId: event.target.value } })
                  }
                />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="minSdk" hint="推荐 24 (Android 7.0)">
                  <Input
                    value={forms.android.minSdk}
                    placeholder="24"
                    onChange={(event) =>
                      setForms({ ...forms, android: { ...forms.android, minSdk: event.target.value } })
                    }
                  />
                </Field>
                <Field label="targetSdk" hint="推荐 34 (Android 14)">
                  <Input
                    value={forms.android.targetSdk}
                    placeholder="34"
                    onChange={(event) =>
                      setForms({ ...forms, android: { ...forms.android, targetSdk: event.target.value } })
                    }
                  />
                </Field>
              </div>
              <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-white/[0.06] bg-ink-950/50 px-3 py-2 text-[12px] text-[#C7D2DE]">
                <input
                  type="checkbox"
                  className="accent-accent-cyan"
                  checked={forms.android.buildApk}
                  onChange={(event) =>
                    setForms({ ...forms, android: { ...forms.android, buildApk: event.target.checked } })
                  }
                />
                <span>导出后直接编译生成 APK（仅需 JDK 17 + Android SDK，无需 NDK）</span>
              </label>
            </>
          ) : null}

          <Field label="输出根目录（可选）" hint="留空写到 <项目>/exports/<类型>/ 下">
            <div className="flex gap-2">
              <Input value={outRoot} placeholder="默认项目 exports 目录" onChange={(event) => setOutRoot(event.target.value)} />
              <Button variant="ghost" icon={<FolderSearch size={13} />} onClick={() => void pickOutRoot()}>
                选择
              </Button>
            </div>
          </Field>

          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-white/[0.06] bg-ink-950/50 px-3 py-2 text-[12px] text-[#C7D2DE]">
            <input
              type="checkbox"
              className="accent-accent-cyan"
              checked={forms[type].compressPng}
              onChange={(event) =>
                setForms({ ...forms, [type]: { ...forms[type], compressPng: event.target.checked } })
              }
            />
            <span>PNG 无损压缩（仅压缩导出产物，不改动原图）</span>
          </label>

          <Button
            variant="primary"
            className="w-full"
            icon={<UploadCloud size={14} />}
            loading={busy}
            onClick={() => void create()}
          >
            开始导出
          </Button>
          <p className="text-[11px] leading-relaxed text-[#5C6B7A]">
            {type === 'unity'
              ? '会复制 Unity 模板与约 260MB 的 Puerts，首次导出可能稍慢；之后改代码或资源都用「同步」。'
              : type === 'weixin'
                ? '会重新打包主包、物理分包与资源分包，并校验 4MB / 30MB 包体上限。'
                : type === 'native'
                  ? '打包为精简 IIFE（剥离 three.js 与 rapier.wasm）并复制资源，可一键用 HaoEngineCpp 原生窗口运行，或拷贝到 Android / iOS 工程。'
                  : type === 'ios'
                    ? '生成完整 iOS Xcode 工程（SDL2 + GLES 3.0 + QuickJS 无 JIT + Jolt），打开 Xcode 选 Team 即可真机运行；后续改代码点「同步」只更新 bundle。'
                    : type === 'android'
                      ? '生成完整 Android Studio 工程（已内置预编译 Release 版 arm64-v8a libmain.so，无需 NDK / CMake），可直接用 Android Studio 打开或点「生成 APK」秒级打包；后续改代码点「同步」只更新 assets/bundle。'
                      : '会打包 game_<hash>.js 与全 hash 资源目录，可直接静态托管或丢到 CDN。'}
          </p>
        </div>

        <div className="panel flex min-h-[320px] flex-col p-4">
          <SectionTitle
            title={`${TYPE_LABEL[type]} 导出记录`}
            subtitle={`${list.length} 个工程 · 相对路径记录在项目里`}
            action={
              <Button
                variant="subtle"
                className="h-7 px-2"
                icon={<FolderUp size={12} />}
                onClick={() => void api.projects.openFolder(projectId, 'exports')}
              >
                打开导出目录
              </Button>
            }
          />

          <div className="mt-3 space-y-2">
            {list.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/[0.08] px-4 py-12 text-center text-[12px] text-[#5C6B7A]">
                还没有 {TYPE_LABEL[type]} 导出。填写左侧表单并开始导出。
              </div>
            ) : (
              list.map((item) => {
                const stale = Boolean(item.assetDigest && item.assetDigest !== record.assets.digest);
                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-white/[0.06] bg-ink-950/40 px-3.5 py-3 transition-colors hover:border-white/[0.12]"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={TYPE_TONE[item.type]}>{TYPE_LABEL[item.type]}</Badge>
                      {item.unityVariant ? <Badge>{VARIANT_LABEL[item.unityVariant]}</Badge> : null}
                      <span className="text-[13px] text-[#E6EDF3]">{item.name}</span>
                      {stale ? (
                        <Badge tone="text-warn border-warn/30 bg-warn/10">资源有更新</Badge>
                      ) : (
                        <Badge tone="text-ok border-ok/25 bg-ok/10">已是最新</Badge>
                      )}
                      <span className="ml-auto text-[10.5px] text-[#5C6B7A]">
                        创建 {formatTime(item.createdAt)}
                      </span>
                    </div>
                    <div className="mono mt-1.5 break-all text-[10.5px] text-[#5C6B7A]">{item.relPath}</div>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[10.5px] text-[#39434F]">
                      <span>最近同步 {relativeTime(item.lastAssetSyncAt)}</span>
                      {item.meta?.base ? <span>base {shortenPath(item.meta.base, 28)}</span> : null}
                      {item.meta?.cdn ? <span>cdn {shortenPath(item.meta.cdn, 28)}</span> : null}
                      {item.meta?.appid ? <span>appid {item.meta.appid}</span> : null}
                      {item.meta?.bundleId ? <span>bundleId {item.meta.bundleId}</span> : null}
                      {item.meta?.packageId ? <span>package {item.meta.packageId}</span> : null}
                      <div className="ml-auto flex items-center gap-1">
                        {item.type === 'native' ? (
                          <Button
                            variant="ghost"
                            className="h-7 border-ok/35 bg-ok/10 px-2 text-[11px] text-ok hover:border-ok/60 hover:bg-ok/20"
                            icon={<Play size={11} />}
                            loading={runningId === item.id}
                            onClick={() => void runNative(item.id, item.name)}
                          >
                            运行
                          </Button>
                        ) : null}
                        {item.type === 'ios' ? (
                          <Button
                            variant="ghost"
                            className="h-7 border-[#60A5FA]/35 bg-[#60A5FA]/10 px-2 text-[11px] text-[#60A5FA] hover:border-[#60A5FA]/60 hover:bg-[#60A5FA]/20"
                            icon={<ExternalLink size={11} />}
                            onClick={() => void api.exports.openIosXcode(projectId, item.id)}
                          >
                            Xcode 打开
                          </Button>
                        ) : null}
                        {item.type === 'android' ? (
                          <>
                            <Button
                              variant="ghost"
                              className="h-7 border-[#34D399]/35 bg-[#34D399]/10 px-2 text-[11px] text-[#34D399] hover:border-[#34D399]/60 hover:bg-[#34D399]/20"
                              icon={<Package size={11} />}
                              loading={buildingApkId === item.id}
                              onClick={() => void buildApk(item.id, item.name)}
                            >
                              生成 APK
                            </Button>
                            <Button
                              variant="ghost"
                              className="h-7 border-[#60A5FA]/35 bg-[#60A5FA]/10 px-2 text-[11px] text-[#60A5FA] hover:border-[#60A5FA]/60 hover:bg-[#60A5FA]/20"
                              icon={<ExternalLink size={11} />}
                              onClick={() => void api.exports.openAndroidStudio(projectId, item.id)}
                            >
                              Studio 打开
                            </Button>
                            {item.meta?.apkPath ? (
                              <Button
                                variant="subtle"
                                className="h-7 px-2 text-[11px] text-[#34D399]"
                                onClick={() => void api.shell.showItemInFolder(item.meta!.apkPath!)}
                              >
                                定位 APK
                              </Button>
                            ) : null}
                          </>
                        ) : null}
                        <Button
                          variant="ghost"
                          className="h-7 border-accent-cyan/35 bg-accent-cyan/10 px-2 text-[11px] text-accent-cyan hover:border-accent-cyan/60 hover:bg-accent-cyan/20"
                          icon={<Zap size={11} />}
                          loading={syncing}
                          onClick={() => void syncOne(item.id)}
                        >
                          同步
                        </Button>
                        <Button
                          variant="subtle"
                          className="h-7 px-2 text-[11px]"
                          onClick={() => void api.exports.reveal(projectId, item.id)}
                        >
                          定位
                        </Button>
                        <Button
                          variant="subtle"
                          className="h-7 px-2 text-[11px] text-[#FCA5A5]"
                          icon={<Trash2 size={11} />}
                          onClick={() => setRemoveTarget({ id: item.id, name: item.name })}
                        >
                          移除记录
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      <Modal
        open={Boolean(removeTarget)}
        title="移除导出记录"
        description="只删除 project.json 里的记录，不会删除磁盘上的工程目录。"
        onClose={() => setRemoveTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoveTarget(null)}>
              取消
            </Button>
            <Button variant="danger" onClick={() => void remove()}>
              移除记录
            </Button>
          </>
        }
      >
        <div className="rounded-xl border border-white/[0.06] bg-ink-950/60 px-3 py-2.5 text-[13px] text-[#E6EDF3]">
          {removeTarget?.name}
        </div>
      </Modal>
    </div>
  );
}
