import type { MemoryRecord, MemorySource } from '@recall/shared';

export interface PlatformOption {
  id: string;
  label: string;
  shortLabel: string;
  dotClass: string;
  chipActiveClass: string;
  badgeClass: string;
}

export const PLATFORM_OPTIONS: PlatformOption[] = [
  {
    id: 'github',
    label: 'GitHub',
    shortLabel: 'GitHub',
    dotClass: 'bg-amber-500',
    chipActiveClass: 'bg-amber-500/15 text-amber-800 border-amber-500/40 dark:text-amber-300 dark:border-amber-400/40',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200/80 dark:bg-amber-500/12 dark:text-amber-300 dark:border-amber-500/25',
  },
  {
    id: 'v2ex',
    label: 'V2EX',
    shortLabel: 'V2EX',
    dotClass: 'bg-sky-500',
    chipActiveClass: 'bg-sky-500/15 text-sky-800 border-sky-500/40 dark:text-sky-300 dark:border-sky-400/40',
    badgeClass: 'bg-sky-50 text-sky-800 border-sky-200/80 dark:bg-sky-500/12 dark:text-sky-300 dark:border-sky-500/25',
  },
  {
    id: 'note',
    label: '随手记',
    shortLabel: '随手记',
    dotClass: 'bg-indigo-500',
    chipActiveClass: 'bg-indigo-500/15 text-indigo-800 border-indigo-500/40 dark:text-indigo-300 dark:border-indigo-400/40',
    badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200/80 dark:bg-indigo-500/12 dark:text-indigo-300 dark:border-indigo-500/25',
  },
  {
    id: 'agent_chat',
    label: 'Agent 对话',
    shortLabel: 'Agent',
    dotClass: 'bg-teal-500',
    chipActiveClass: 'bg-teal-500/15 text-teal-800 border-teal-500/40 dark:text-teal-300 dark:border-teal-400/40',
    badgeClass: 'bg-teal-50 text-teal-800 border-teal-200/80 dark:bg-teal-500/12 dark:text-teal-300 dark:border-teal-500/25',
  },
  {
    id: 'wechat',
    label: '微信',
    shortLabel: '微信',
    dotClass: 'bg-emerald-500',
    chipActiveClass: 'bg-emerald-500/15 text-emerald-800 border-emerald-500/40 dark:text-emerald-300 dark:border-emerald-400/40',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200/80 dark:bg-emerald-500/12 dark:text-emerald-300 dark:border-emerald-500/25',
  },
];

export const ACTION_OPTIONS = [
  { id: 'starred', label: 'Star' },
  { id: 'favorited', label: '收藏' },
  { id: 'replied', label: '回复' },
  { id: 'thanked', label: '感谢' },
  { id: 'noted', label: '笔记' },
  { id: 'chatted', label: '对话' },
] as const;

export const PLATFORM_MAP: Record<string, PlatformOption> = Object.fromEntries(
  PLATFORM_OPTIONS.map((p) => [p.id, p])
);

export const ACTION_LABELS: Record<string, string> = {
  starred: 'Star 了项目',
  favorited: '收藏了主题',
  replied: '回复了主题',
  thanked: '发送了感谢',
  noted: '记录了随手记',
  chatted: '进行了对话',
};

export function getPlatformMeta(platform?: string): PlatformOption {
  const key = (platform ?? 'note').toLowerCase();
  return (
    PLATFORM_MAP[key] ?? {
      id: key,
      label: platform || '自定义来源',
      shortLabel: platform || '自定义',
      dotClass: 'bg-stone-500',
      chipActiveClass: 'bg-stone-500/15 text-stone-800 border-stone-500/40 dark:text-stone-200',
      badgeClass: 'bg-stone-100 text-stone-700 border-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:border-stone-700',
    }
  );
}

export interface NodeVisualStyle {
  nodeClass: string;
  labelClass: string;
  verb: string;
  kind: 'github_star' | 'v2ex_favorite' | 'v2ex_reply' | 'v2ex_thank' | 'note' | 'agent_chat' | 'wechat' | 'custom';
}

export function getActionVisual(record: Pick<MemoryRecord, 'source' | 'platform' | 'action' | 'counterpart'>): NodeVisualStyle {
  const platform = (record.platform || '').toLowerCase();
  const action = (record.action || '').toLowerCase();

  if (platform === 'github' || record.source === 'github_star') {
    return {
      kind: 'github_star',
      nodeClass: 'bg-amber-500 text-white shadow-sm shadow-amber-500/30 ring-4 ring-[#f7f5f2] dark:ring-[#0d0e11]',
      labelClass: 'text-amber-700 dark:text-amber-400',
      verb: 'Star 了开源项目',
    };
  }
  if (platform === 'v2ex' && (action === 'thanked' || record.source === 'v2ex_thank')) {
    return {
      kind: 'v2ex_thank',
      nodeClass: 'bg-rose-500 text-white shadow-sm shadow-rose-500/30 ring-4 ring-[#f7f5f2] dark:ring-[#0d0e11]',
      labelClass: 'text-rose-700 dark:text-rose-400',
      verb: record.counterpart ? `感谢了 @${record.counterpart} 的回复` : '感谢了 V2EX 回复',
    };
  }
  if (platform === 'v2ex' && (action === 'replied' || record.source === 'v2ex_reply')) {
    return {
      kind: 'v2ex_reply',
      nodeClass: 'bg-emerald-500 text-white shadow-sm shadow-emerald-500/30 ring-4 ring-[#f7f5f2] dark:ring-[#0d0e11]',
      labelClass: 'text-emerald-700 dark:text-emerald-400',
      verb: '回复了 V2EX 主题',
    };
  }
  if (platform === 'v2ex' || record.source === 'v2ex_favorite') {
    return {
      kind: 'v2ex_favorite',
      nodeClass: 'bg-sky-500 text-white shadow-sm shadow-sky-500/30 ring-4 ring-[#f7f5f2] dark:ring-[#0d0e11]',
      labelClass: 'text-sky-700 dark:text-sky-400',
      verb: '收藏了 V2EX 主题',
    };
  }
  if (platform === 'agent_chat') {
    return {
      kind: 'agent_chat',
      nodeClass: 'bg-teal-600 text-white shadow-sm shadow-teal-600/30 ring-4 ring-[#f7f5f2] dark:ring-[#0d0e11]',
      labelClass: 'text-teal-700 dark:text-teal-400',
      verb: record.counterpart ? `与 ${record.counterpart} 对话` : 'Agent 对话片段',
    };
  }
  if (platform === 'wechat') {
    return {
      kind: 'wechat',
      nodeClass: 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/30 ring-4 ring-[#f7f5f2] dark:ring-[#0d0e11]',
      labelClass: 'text-emerald-700 dark:text-emerald-400',
      verb: record.counterpart ? `微信 · ${record.counterpart}` : '微信记忆',
    };
  }
  if (platform === 'note' || record.source === 'note') {
    return {
      kind: 'note',
      nodeClass: 'bg-indigo-500 text-white shadow-sm shadow-indigo-500/30 ring-4 ring-[#f7f5f2] dark:ring-[#0d0e11]',
      labelClass: 'text-indigo-700 dark:text-indigo-400',
      verb: '记录了随手记',
    };
  }
  return {
    kind: 'custom',
    nodeClass: 'bg-stone-600 text-white shadow-sm shadow-stone-600/25 ring-4 ring-[#f7f5f2] dark:ring-[#0d0e11]',
    labelClass: 'text-stone-700 dark:text-stone-300',
    verb: `${record.platform} · ${ACTION_LABELS[record.action] ?? record.action}`,
  };
}

export function getSourceLabel(source: MemorySource | string): string {
  switch (source) {
    case 'github_star':
      return 'GitHub Star';
    case 'v2ex_favorite':
      return 'V2EX 收藏';
    case 'v2ex_reply':
      return 'V2EX 回复';
    case 'v2ex_thank':
      return 'V2EX 感谢';
    case 'note':
      return '随手记';
    default:
      return String(source);
  }
}

export const LANGUAGE_COLORS: Record<string, string> = {
  TypeScript: '#3178c6',
  JavaScript: '#e5c028',
  Python: '#3572A5',
  Rust: '#dea584',
  Go: '#00ADD8',
  Java: '#b07219',
  'C++': '#f34b7d',
  C: '#555555',
  'C#': '#178600',
  Swift: '#F05138',
  Kotlin: '#A97BFF',
  Vue: '#41b883',
  HTML: '#e34c26',
  CSS: '#563d7c',
  Shell: '#89e051',
  Zig: '#ec915c',
  Ruby: '#701516',
  PHP: '#4F5D95',
};

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function toLocalDateKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatTimeHHmm(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatDateGroupHeader(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const dateObj = new Date(y, m - 1, d);
  const weekday = WEEKDAYS_ZH[dateObj.getDay()] ?? '';
  const todayKey = toLocalDateKey(new Date().toISOString());
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = toLocalDateKey(yesterday.toISOString());

  const prefix = dateKey === todayKey ? '今天 · ' : dateKey === yesterdayKey ? '昨天 · ' : '';
  return `${prefix}${y}年${m}月${d}日 · ${weekday}`;
}

export function formatDateTimeFull(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${formatTimeHHmm(iso)}`;
}

export function formatDurationMs(startedAt: string, finishedAt: string | null): string {
  if (!finishedAt) return '进行中';
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  if (Number.isNaN(ms) || ms < 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${min}m ${rem}s`;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function getMonthRange(year: number, month: number): { from: string; to: string; days: number } {
  const days = new Date(year, month, 0).getDate();
  return {
    from: `${year}-${pad2(month)}-01`,
    to: `${year}-${pad2(month)}-${pad2(days)}`,
    days,
  };
}

export function getYearRange(year: number): { from: string; to: string } {
  return {
    from: `${year}-01-01`,
    to: `${year}-12-31`,
  };
}

export type QuickPresetId = 'today' | '7d' | '30d' | 'month' | 'year' | 'all';

export function computeQuickPreset(preset: QuickPresetId): { from: string; to: string } {
  const now = new Date();
  const today = toLocalDateKey(now.toISOString());

  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case '7d': {
      const start = new Date(now);
      start.setDate(start.getDate() - 6);
      return { from: toLocalDateKey(start.toISOString()), to: today };
    }
    case '30d': {
      const start = new Date(now);
      start.setDate(start.getDate() - 29);
      return { from: toLocalDateKey(start.toISOString()), to: today };
    }
    case 'month': {
      const y = now.getFullYear();
      const m = now.getMonth() + 1;
      const range = getMonthRange(y, m);
      return { from: range.from, to: range.to };
    }
    case 'year':
      return getYearRange(now.getFullYear());
    case 'all':
    default:
      return { from: '', to: '' };
  }
}

export function extractUrls(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/https?:\/\/[^\s<>)"'\]，。！？；：]+/g) ?? [];
  return Array.from(new Set(matches)).slice(0, 6);
}

export function formatStarCount(count: unknown): string | null {
  const num = typeof count === 'number' ? count : Number(count);
  if (!Number.isFinite(num) || num <= 0) return null;
  if (num >= 1000) return `${(num / 1000).toFixed(num >= 10000 ? 0 : 1)}k`;
  return String(num);
}

export function formatRelativeTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)} 天前`;
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
