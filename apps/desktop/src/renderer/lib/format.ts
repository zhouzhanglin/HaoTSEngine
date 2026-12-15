export function formatTime(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function relativeTime(value?: string): string {
  if (!value) return '从未';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return formatTime(value);
}

/** 中间省略，保留路径首尾，方便辨认导出目录 */
export function shortenPath(value: string, max = 56): string {
  if (value.length <= max) return value;
  const head = Math.floor((max - 3) / 2);
  const tail = max - 3 - head;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export const TYPE_LABEL: Record<string, string> = {
  web: 'Web',
  weixin: '微信',
  unity: 'Unity',
  native: 'Native',
  ios: 'iOS',
  android: 'Android',
};

export const TYPE_TONE: Record<string, string> = {
  web: 'text-accent-cyan border-accent-cyan/30 bg-accent-cyan/10',
  weixin: 'text-ok border-ok/30 bg-ok/10',
  unity: 'text-accent-violet border-accent-violet/30 bg-accent-violet/10',
  native: 'text-warn border-warn/30 bg-warn/10',
  ios: 'text-[#60A5FA] border-[#60A5FA]/30 bg-[#60A5FA]/10',
  android: 'text-[#34D399] border-[#34D399]/30 bg-[#34D399]/10',
};

export const VARIANT_LABEL: Record<string, string> = {
  unity6: 'Unity 6',
  unity2022: 'Unity 2022',
};
